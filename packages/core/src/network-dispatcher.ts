/**
 * The process-wide HTTP dispatcher. It sends each request direct or through the proxy that the current `ProxyPlan`
 * names for that destination, and swaps the plan without touching requests already in flight. It never falls back to
 * a direct connection when the proxy fails, and it never writes proxy settings into `process.env`, so child
 * processes (bash, MCP servers) are not affected.
 */

import { EventEmitter } from "node:events";
import * as undici from "undici";
import { classifyNetworkError } from "./network-proxy-error.ts";
import type { NetworkProxyProblem } from "./network-proxy-mode.ts";
import { type ProxyEndpoint, type ProxyPlan, resolveProxyPlan, routeFor, sameEndpoint } from "./network-proxy-plan.ts";
import { readSystemProxy } from "./system-proxy.ts";

/** Node's 250 ms default can cut off valid connection attempts on high-latency routes. */
const CONNECT_ATTEMPT_TIMEOUT_MS = 2_000;

/** The status shown to the user changes at most this often while a broken proxy fails every request. */
const DEFAULT_NOTIFY_INTERVAL_MS = 1_000;

export type RoutingDispatcherOptions = {
	/** Minimum gap between two `onProblem` notifications; the latest value is always the one delivered. */
	readonly notifyIntervalMs?: number;
};

export type ProxyProblemListener = (problem: NetworkProxyProblem | null) => void;

type ProxyEntry = { readonly endpoint: ProxyEndpoint; readonly agent: undici.ProxyAgent };

type Active = {
	readonly plan: ProxyPlan;
	/** One agent per distinct endpoint; `http` and `https` share it when they name the same proxy. */
	readonly proxies: readonly ProxyEntry[];
};

const noop = (): void => {};

// undici can emit an internal "error" on a client while it terminates a streaming response body. The body stream
// still rejects for the caller; this listener only keeps EventEmitter's unhandled-"error" rule from crashing the process.
function quiet<T extends undici.Dispatcher>(dispatcher: T): T {
	EventEmitter.prototype.on.call(dispatcher, "error", noop);
	return dispatcher;
}

function createClient(origin: string | URL, options: object): undici.Dispatcher {
	return quiet(new undici.Client(origin, options as undici.Client.Options));
}

function createOriginDispatcher(origin: string | URL, options: object): undici.Dispatcher {
	const poolOptions = options as undici.Pool.Options;
	if (poolOptions.connections === 1) return createClient(origin, poolOptions);
	return quiet(new undici.Pool(origin, { ...poolOptions, factory: createClient }));
}

// undici types the connector options with a required `port`, which the connector fills in per request.
const connectOptions = {
	autoSelectFamilyAttemptTimeout: CONNECT_ATTEMPT_TIMEOUT_MS,
} as undici.buildConnector.BuildOptions;

function createDirectAgent(): undici.Agent {
	return quiet(new undici.Agent({ allowH2: false, connect: connectOptions, factory: createOriginDispatcher }));
}

function createProxyAgent(endpoint: ProxyEndpoint): undici.ProxyAgent {
	const { auth } = endpoint;
	return quiet(
		new undici.ProxyAgent({
			uri: endpoint.url,
			...(auth ? { token: `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString("base64")}` } : {}),
			allowH2: false,
			// Plain-HTTP destinations also use a CONNECT tunnel, as before undici 8.7.
			proxyTunnel: true,
			proxyTls: connectOptions,
			requestTls: connectOptions,
			clientFactory: createClient,
			factory: createOriginDispatcher,
		}),
	);
}

/** Routes each request by the current plan. Replace the plan with `update`; close it with `close` / `destroy`. */
export class RoutingDispatcher extends undici.Dispatcher {
	readonly #direct = createDirectAgent();
	readonly #listeners = new Set<ProxyProblemListener>();
	readonly #notifyIntervalMs: number;

	/** Agents of earlier plans that are still finishing their in-flight requests. */
	readonly #retired = new Set<undici.ProxyAgent>();
	#active: Active;
	#planEpoch = 0;
	#closed = false;
	#problem: NetworkProxyProblem | null = null;
	#lastNotified = 0;
	#timer: NodeJS.Timeout | undefined;

	constructor(plan: ProxyPlan, options: RoutingDispatcherOptions = {}) {
		super();
		this.#notifyIntervalMs = options.notifyIntervalMs ?? DEFAULT_NOTIFY_INTERVAL_MS;
		this.#active = { plan, proxies: this.#build(plan, []) };
	}

	get plan(): ProxyPlan {
		return this.#active.plan;
	}

	/** The latest failure on the link to a proxy, or `null` once a proxied request succeeds or the plan changes. */
	lastProblem(): NetworkProxyProblem | null {
		return this.#problem;
	}

	/** Listens for changes of `lastProblem`, at most one call per interval. Returns the unsubscribe function. */
	onProblem(listener: ProxyProblemListener): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/** Applies a new plan to later requests; requests already running finish on the plan they started with. */
	update(plan: ProxyPlan): void {
		const previous = this.#active;
		const proxies = this.#build(plan, previous.proxies);
		this.#active = { plan, proxies };
		this.#planEpoch++;
		for (const entry of previous.proxies) {
			if (proxies.some((item) => item.agent === entry.agent)) continue;
			this.#retired.add(entry.agent);
			entry.agent
				.close()
				.catch(noop)
				.finally(() => this.#retired.delete(entry.agent));
		}
		if (this.#problem) this.#setProblem(null);
	}

	override dispatch(options: undici.Dispatcher.DispatchOptions, handler: undici.Dispatcher.DispatchHandler): boolean {
		if (this.#closed) return rejectClosed(handler, new undici.errors.ClientClosedError());
		const target = parseOrigin(options.origin);
		const decision = target ? routeFor(target, this.#active.plan) : undefined;
		if (decision?.route !== "proxy") return this.#direct.dispatch(options, handler);
		const entry = this.#active.proxies.find((item) => sameEndpoint(item.endpoint, decision.endpoint));
		// Unreachable: every endpoint of the plan has an agent. Failing is safer than guessing a direct connection.
		if (!entry) throw new Error("No proxy agent for the planned endpoint");
		this.#observe(handler, new URL(entry.endpoint.url).host, this.#planEpoch);
		return entry.agent.dispatch(options, handler);
	}

	override close(callback: () => void): void;
	override close(): Promise<void>;

	override close(callback?: () => void): Promise<void> | void {
		return this.#finish(callback, (dispatcher) => dispatcher.close());
	}

	override destroy(error: Error | null, callback: () => void): void;
	override destroy(callback: () => void): void;
	override destroy(error: Error | null): Promise<void>;
	override destroy(): Promise<void>;

	override destroy(first?: Error | null | (() => void), second?: () => void): Promise<void> | void {
		const callback = typeof first === "function" ? first : second;
		const error = typeof first === "function" ? null : (first ?? null);
		return this.#finish(callback, (dispatcher) => dispatcher.destroy(error));
	}

	/** Reuses agents whose endpoint did not change, so a changed bypass list keeps its warm connections. */
	#build(plan: ProxyPlan, previous: readonly ProxyEntry[]): ProxyEntry[] {
		const entries: ProxyEntry[] = [];
		for (const endpoint of [plan.http, plan.https]) {
			if (!endpoint || entries.some((item) => sameEndpoint(item.endpoint, endpoint))) continue;
			const reused = previous.find((item) => sameEndpoint(item.endpoint, endpoint));
			entries.push({ endpoint, agent: reused?.agent ?? createProxyAgent(endpoint) });
		}
		return entries;
	}

	#finish(
		callback: (() => void) | undefined,
		stop: (dispatcher: undici.Dispatcher) => Promise<void>,
	): Promise<void> | void {
		this.#closed = true;
		clearTimeout(this.#timer);
		this.#timer = undefined;
		const all = [this.#direct, ...this.#active.proxies.map((item) => item.agent), ...this.#retired];
		// An agent retired by `update` may already be closed; there is nothing left to stop on it.
		const done = Promise.all(all.map((dispatcher) => stop(dispatcher).catch(noop))).then(noop);
		if (!callback) return done;
		done.then(callback, callback);
	}

	/** Watches a proxied request: a response proves the proxy works; a proxy-link failure is recorded and still thrown. */
	#observe(handler: undici.Dispatcher.DispatchHandler, proxyHost: string, epoch: number): void {
		const onStart = handler.onResponseStart;
		const onError = handler.onResponseError;
		handler.onResponseStart = (...args) => {
			if (epoch === this.#planEpoch && this.#problem) this.#setProblem(null);
			return onStart?.apply(handler, args);
		};
		handler.onResponseError = (...args) => {
			if (epoch === this.#planEpoch) {
				const failure = classifyNetworkError(args[1], true);
				if (failure.proxy) this.#setProblem({ code: failure.code, host: proxyHost, at: Date.now() });
			}
			return onError?.apply(handler, args);
		};
	}

	#setProblem(problem: NetworkProxyProblem | null): void {
		this.#problem = problem;
		if (this.#timer || this.#listeners.size === 0) return;
		const wait = this.#lastNotified + this.#notifyIntervalMs - Date.now();
		if (wait <= 0) {
			this.#notify();
			return;
		}
		// The delayed call reads the latest value, so a burst of failures collapses into one notification.
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			this.#notify();
		}, wait);
		this.#timer.unref();
	}

	#notify(): void {
		this.#lastNotified = Date.now();
		for (const listener of this.#listeners) {
			try {
				listener(this.#problem);
			} catch {
				// A broken listener must not stop the request that triggered the notification.
			}
		}
	}
}

function parseOrigin(origin: undici.Dispatcher.DispatchOptions["origin"]): URL | undefined {
	if (origin === undefined) return undefined;
	try {
		return typeof origin === "string" ? new URL(origin) : origin;
	} catch {
		return undefined;
	}
}

function rejectClosed(handler: undici.Dispatcher.DispatchHandler, error: Error): false {
	if (!handler.onResponseError) throw error;
	handler.onResponseError(null as never, error);
	return false;
}

// ---- process-wide installation ----

const originalFetch = globalThis.fetch;
let installed: { readonly dispatcher: RoutingDispatcher; readonly previous: undici.Dispatcher } | undefined;

/** The plan for "follow the system": proxy environment variables first, then the operating system's proxy. */
export async function followSystemPlan(
	env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<ProxyPlan> {
	return resolveProxyPlan({ mode: "system", env, system: await readSystemProxy({ env }) });
}

/**
 * Makes a `RoutingDispatcher` the process-wide dispatcher for `fetch`. Only a process entry point calls this, never a
 * library, because it changes global state. Calling it again keeps the installed dispatcher and only replaces its plan.
 */
export function installNetworkDispatcher(plan: ProxyPlan, options?: RoutingDispatcherOptions): RoutingDispatcher {
	if (installed) {
		installed.dispatcher.update(plan);
		return installed.dispatcher;
	}
	const dispatcher = new RoutingDispatcher(plan, options);
	installed = { dispatcher, previous: undici.getGlobalDispatcher() };
	undici.setGlobalDispatcher(dispatcher);
	// Keep `fetch` and the dispatcher on one undici implementation: Node's bundled fetch can otherwise read responses
	// from this package's dispatcher without decompressing them. A `fetch` the host replaced on purpose stays.
	if (globalThis.fetch === originalFetch) undici.install();
	return dispatcher;
}

/** The dispatcher installed by `installNetworkDispatcher`, if any. */
export function installedNetworkDispatcher(): RoutingDispatcher | undefined {
	return installed?.dispatcher;
}

/** Puts the previous global dispatcher back and closes the installed one. `fetch` stays on undici. */
export async function uninstallNetworkDispatcher(): Promise<void> {
	if (!installed) return;
	const { dispatcher, previous } = installed;
	installed = undefined;
	undici.setGlobalDispatcher(previous);
	await dispatcher.close();
}
