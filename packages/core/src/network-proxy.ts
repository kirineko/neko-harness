/**
 * The network proxy settings of a runtime: what the user saved, the plan that follows from it (together with the
 * environment and the operating system), the status shown to the user, and the connectivity test. It drives the
 * `RoutingDispatcher` that carries the requests and holds no connections itself.
 */

import type { CredentialStore } from "@earendil-works/pi-ai";
import { defineDoc } from "@earendil-works/pi-durable";
import * as undici from "undici";
import type { RoutingDispatcher } from "./network-dispatcher.ts";
import { classifyNetworkError } from "./network-proxy-error.ts";
import {
	DEFAULT_NETWORK_PROXY_MODE,
	isNetworkProxyMode,
	NETWORK_PROXY_LIMITS,
	type NetworkProxyInput,
	type NetworkProxyMode,
	type NetworkProxyPassword,
	type NetworkProxyState,
	type NetworkProxyTestResult,
	type NetworkProxyTestState,
	networkProxyProblemMessage,
	parseProxyUrl,
	validateCustomInput,
} from "./network-proxy-mode.ts";
import {
	describePlan,
	type ProxyAuth,
	type ProxyPlan,
	type ResolveProxyInput,
	resolveProxyPlan,
	routeFor,
	type SystemProxyInfo,
	samePlan,
} from "./network-proxy-plan.ts";
import { readSystemProxy } from "./system-proxy.ts";

/** Credential id of the proxy password. The colon keeps it apart from every provider id. */
export const NETWORK_PROXY_CREDENTIAL_ID = "neko:network-proxy";
/** How often `system` mode looks at the operating system's proxy settings again. */
export const SYSTEM_PROXY_POLL_MS = 15_000;
/** Each connectivity target gets this long. */
export const NETWORK_TEST_TIMEOUT_MS = 5_000;

/** The update lookup goes here, so the connectivity test covers it next to the default model service. */
export const NETWORK_TEST_UPDATE_ORIGIN = "https://registry.npmjs.org";

export const NETWORK_PROXY_INVALID = "NETWORK_PROXY_INVALID";
export const NETWORK_PROXY_STORAGE = "NETWORK_PROXY_STORAGE";

/** What is stored in the settings document. The password lives in the credential store, never here. */
export type SavedNetworkProxy = {
	/** `null`: the user never saved a mode, so the default applies. */
	mode: NetworkProxyMode | null;
	custom: { url: string; username: string | null; bypass: string[] } | null;
};

/** The saved settings (root conversation). `custom` survives a switch to another mode and goes with a reset. */
export const NetworkProxyDoc = defineDoc<SavedNetworkProxy>({
	kind: "app.neko.network-proxy",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ mode: null, custom: null }),
});

/** Where the settings are kept; one `save` is one atomic write. */
export type NetworkProxyStore = {
	load(): Promise<SavedNetworkProxy>;
	save(next: SavedNetworkProxy): Promise<void>;
};

export type NetworkProxyServiceOptions = {
	readonly store: NetworkProxyStore;
	readonly credentials: CredentialStore;
	readonly dispatcher: RoutingDispatcher;
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** Reads the operating system's proxy; defaults to the real reader. */
	readonly readSystem?: () => Promise<SystemProxyInfo | null>;
	readonly pollIntervalMs?: number;
	/** The destinations of the connectivity test. They are decided on this side, never by a client. */
	readonly testTargets?: () => Promise<readonly URL[]>;
	readonly testTimeoutMs?: number;
};

type CredentialChange =
	| { readonly kind: "none" }
	| { readonly kind: "set"; readonly value: string }
	| { readonly kind: "clear" };

const IDLE_TEST: NetworkProxyTestState = { state: "idle", results: [] };

export class NetworkProxyService {
	readonly #store: NetworkProxyStore;
	readonly #credentials: CredentialStore;
	readonly #dispatcher: RoutingDispatcher;
	readonly #env: Readonly<Record<string, string | undefined>>;
	readonly #readSystem: () => Promise<SystemProxyInfo | null>;
	readonly #pollMs: number;
	readonly #testTargets: () => Promise<readonly URL[]>;
	readonly #testTimeoutMs: number;
	readonly #listeners = new Set<(state: NetworkProxyState) => void>();
	readonly #stopProblems: () => void;
	#saved: SavedNetworkProxy = { mode: null, custom: null };
	#plan: ProxyPlan;
	#hasPassword = false;
	#credentialsUnavailable = false;
	#checkedAt = 0;
	#test: NetworkProxyTestState = IDLE_TEST;
	/** Bumped whenever the effective settings change, so a test that started earlier can tell its result is stale. */
	#generation = 0;
	#testRun: Promise<void> | undefined;
	#testAbort: AbortController | undefined;
	#queue: Promise<unknown> = Promise.resolve();
	#timer: NodeJS.Timeout | undefined;
	#closed = false;

	private constructor(options: NetworkProxyServiceOptions) {
		this.#store = options.store;
		this.#credentials = options.credentials;
		this.#dispatcher = options.dispatcher;
		this.#env = options.env ?? process.env;
		this.#readSystem = options.readSystem ?? (() => readSystemProxy({ env: this.#env }));
		this.#pollMs = options.pollIntervalMs ?? SYSTEM_PROXY_POLL_MS;
		this.#testTargets = options.testTargets ?? (async () => []);
		this.#testTimeoutMs = options.testTimeoutMs ?? NETWORK_TEST_TIMEOUT_MS;
		this.#plan = options.dispatcher.plan;
		this.#stopProblems = options.dispatcher.onProblem(() => this.#emit());
	}

	/** Loads the saved settings and puts their plan into the dispatcher before returning. */
	static async open(options: NetworkProxyServiceOptions): Promise<NetworkProxyService> {
		const service = new NetworkProxyService(options);
		await service.#initialize();
		return service;
	}

	/** The status as the user sees it. It never contains a password. */
	state(): NetworkProxyState {
		const custom = this.#saved.custom;
		return {
			mode: this.#saved.mode ?? DEFAULT_NETWORK_PROXY_MODE,
			modeSource: this.#saved.mode === null ? "default" : "saved",
			custom: custom
				? {
						url: custom.url,
						...(custom.username === null ? {} : { username: custom.username }),
						hasPassword: this.#hasPassword,
						bypass: [...custom.bypass],
					}
				: null,
			effective: {
				...describePlan(this.#plan),
				...(this.#credentialsUnavailable ? { credentialsUnavailable: true } : {}),
				checkedAt: this.#checkedAt,
			},
			lastProxyError: this.#dispatcher.lastProblem(),
			test: this.#test,
		};
	}

	/** Calls `listener` after every change of the status. Returns the unsubscribe function. */
	subscribe(listener: (state: NetworkProxyState) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/** Validates, then saves, then applies. Any failure leaves the saved settings and the plan as they were. */
	set(input: NetworkProxyInput): Promise<NetworkProxyState> {
		return this.#serialized(async () => {
			const { next, change } = this.#prepare(input);
			await this.#persist(next, change);
			return this.#settingsChanged();
		});
	}

	/** Forgets the saved mode, the custom configuration and the proxy password. */
	reset(): Promise<NetworkProxyState> {
		return this.#serialized(async () => {
			await this.#persist({ mode: null, custom: null }, { kind: "clear" });
			return this.#settingsChanged();
		});
	}

	/** Probes the targets once with the current settings. A call during a running test joins that test. */
	async test(): Promise<NetworkProxyState> {
		if (this.#closed) return this.state();
		let run = this.#testRun;
		if (!run) {
			const abort = new AbortController();
			this.#testAbort = abort;
			run = this.#runTest(abort.signal).finally(() => {
				if (this.#testRun === run) {
					this.#testRun = undefined;
					this.#testAbort = undefined;
				}
			});
			this.#testRun = run;
		}
		await run;
		return this.state();
	}

	close(): void {
		this.#closed = true;
		this.#cancelTest();
		this.#stopProblems();
		this.#listeners.clear();
		clearInterval(this.#timer);
		this.#timer = undefined;
	}

	#cancelTest(): void {
		const abort = this.#testAbort;
		this.#testRun = undefined;
		this.#testAbort = undefined;
		abort?.abort();
	}

	async #initialize(): Promise<void> {
		this.#saved = sanitize(await this.#store.load());
		this.#hasPassword = this.#saved.custom?.username ? (await this.#readPassword()) !== undefined : false;
		this.#plan = await this.#resolve();
		this.#dispatcher.update(this.#plan);
		this.#syncPolling();
	}

	/** Runs one operation after the previous one; a failure of one does not stop the next. */
	#serialized<T>(operation: () => Promise<T>): Promise<T> {
		const run = this.#queue.then(operation, operation);
		this.#queue = run.catch(() => {});
		return run;
	}

	#prepare(input: NetworkProxyInput): { next: SavedNetworkProxy; change: CredentialChange } {
		if (!isNetworkProxyMode(input.mode)) throw invalid("The proxy mode is not valid.");
		let custom = this.#saved.custom;
		let change: CredentialChange = { kind: "none" };
		if (input.custom) {
			const checked = validateCustomInput(input.custom);
			if (!checked.ok) throw invalid(networkProxyProblemMessage(checked.problem));
			const { url, username, bypass } = checked.value;
			custom = { url: url.url, username: username ?? null, bypass: [...bypass] };
			// No account name means no authentication, so a saved password would be dead weight.
			change = username === undefined ? { kind: "clear" } : passwordChange(input.custom.password);
		}
		if (input.mode === "custom" && custom === null)
			throw invalid(networkProxyProblemMessage({ code: "custom-required" }));
		return { next: { mode: input.mode, custom }, change };
	}

	/** Credential first, then the document; if the document fails, the credential goes back to what it was. */
	async #persist(next: SavedNetworkProxy, change: CredentialChange): Promise<void> {
		const rollback = await this.#writeCredential(change);
		try {
			await this.#store.save(next);
		} catch {
			await rollback?.().catch(() => {});
			throw storage("The proxy settings could not be saved.");
		}
		this.#saved = next;
		if (change.kind === "set") this.#hasPassword = true;
		else if (change.kind === "clear") this.#hasPassword = false;
	}

	async #writeCredential(change: CredentialChange): Promise<(() => Promise<void>) | undefined> {
		if (change.kind === "none") return undefined;
		let previous: Awaited<ReturnType<CredentialStore["read"]>>;
		try {
			previous = await this.#credentials.read(NETWORK_PROXY_CREDENTIAL_ID);
		} catch {
			throw storage("The proxy password could not be saved.");
		}
		if (change.kind === "clear" && previous === undefined) return undefined;
		try {
			if (change.kind === "set") {
				await this.#credentials.modify(NETWORK_PROXY_CREDENTIAL_ID, async () => ({
					type: "api_key",
					key: change.value,
				}));
			} else {
				await this.#credentials.delete(NETWORK_PROXY_CREDENTIAL_ID);
			}
		} catch {
			throw storage("The proxy password could not be saved.");
		}
		return async () => {
			if (previous === undefined) await this.#credentials.delete(NETWORK_PROXY_CREDENTIAL_ID);
			else await this.#credentials.modify(NETWORK_PROXY_CREDENTIAL_ID, async () => previous);
		};
	}

	/** Applies saved settings that just changed: a new plan, no stale test result, polling as the mode needs. */
	async #settingsChanged(): Promise<NetworkProxyState> {
		this.#generation++;
		this.#cancelTest();
		this.#test = IDLE_TEST;
		this.#plan = await this.#resolve();
		this.#dispatcher.update(this.#plan);
		this.#syncPolling();
		this.#emit();
		return this.state();
	}

	/** The plan for the saved settings, with fresh environment, system proxy and password. */
	async #resolve(): Promise<ProxyPlan> {
		const mode = this.#saved.mode ?? DEFAULT_NETWORK_PROXY_MODE;
		const system = mode === "system" ? await this.#readSystem() : null;
		this.#checkedAt = Date.now();
		this.#credentialsUnavailable = false;
		let custom: ResolveProxyInput["custom"] = null;
		const saved = this.#saved.custom;
		if (mode === "custom" && saved) {
			let auth: ProxyAuth | undefined;
			if (saved.username !== null) {
				const password = await this.#readPassword();
				if (password === undefined && this.#credentialsUnavailable) auth = undefined;
				else auth = { username: saved.username, password: password ?? "" };
			}
			custom = { url: saved.url, ...(auth ? { auth } : {}), bypass: saved.bypass };
		}
		return resolveProxyPlan({ mode, custom, env: this.#env, system });
	}

	/** The saved password, `undefined` when there is none or the store cannot be read (then it flags the problem). */
	async #readPassword(): Promise<string | undefined> {
		try {
			const credential = await this.#credentials.read(NETWORK_PROXY_CREDENTIAL_ID);
			return credential?.type === "api_key" && credential.key ? credential.key : undefined;
		} catch {
			this.#credentialsUnavailable = true;
			return undefined;
		}
	}

	#syncPolling(): void {
		const wanted = !this.#closed && (this.#saved.mode ?? DEFAULT_NETWORK_PROXY_MODE) === "system";
		if (wanted && !this.#timer) {
			this.#timer = setInterval(() => void this.#poll(), this.#pollMs);
			this.#timer.unref();
		} else if (!wanted && this.#timer) {
			clearInterval(this.#timer);
			this.#timer = undefined;
		}
	}

	async #poll(): Promise<void> {
		if (this.#closed) return;
		await this.#serialized(() => this.#refresh()).catch(() => {});
	}

	/** Reads the environment and the system proxy again; a changed plan replaces the old one and voids test results. */
	async #refresh(options: { cancelTest?: boolean } = {}): Promise<void> {
		if (this.#closed || (this.#saved.mode ?? DEFAULT_NETWORK_PROXY_MODE) !== "system") return;
		const plan = await this.#resolve();
		if (samePlan(plan, this.#plan)) return;
		this.#generation++;
		if (options.cancelTest !== false) this.#cancelTest();
		this.#test = IDLE_TEST;
		this.#plan = plan;
		this.#dispatcher.update(plan);
		this.#emit();
	}

	async #runTest(signal: AbortSignal): Promise<void> {
		await this.#serialized(() => this.#refresh({ cancelTest: false })).catch(() => {});
		if (signal.aborted || this.#closed) return;
		const generation = this.#generation;
		this.#test = { state: "running", results: [] };
		this.#emit();
		const plan = this.#plan;
		let results: NetworkProxyTestResult[] = [];
		try {
			const targets = await this.#testTargets();
			if (signal.aborted || this.#closed) return;
			results = await Promise.all(targets.map((target) => this.#probe(target, plan, signal)));
		} finally {
			// A change of settings during the run has already reset the state; its result must not overwrite that.
			if (generation === this.#generation && !signal.aborted && !this.#closed) {
				this.#test = { state: "done", at: Date.now(), results };
				this.#emit();
			}
		}
	}

	/** One GET without credentials; any HTTP response, whatever its status, proves the way is open. */
	async #probe(target: URL, plan: ProxyPlan, signal: AbortSignal): Promise<NetworkProxyTestResult> {
		const via = routeFor(target, plan).route === "proxy" ? "proxy" : "direct";
		const started = performance.now();
		try {
			const response = await undici.fetch(target.origin, {
				dispatcher: this.#dispatcher,
				method: "GET",
				redirect: "manual",
				signal: AbortSignal.any([signal, AbortSignal.timeout(this.#testTimeoutMs)]),
			});
			await response.body?.cancel().catch(() => {});
			return { host: target.host, via, ok: true, status: response.status, ms: elapsed(started) };
		} catch (error) {
			return {
				host: target.host,
				via,
				ok: false,
				ms: elapsed(started),
				error: classifyNetworkError(error, via === "proxy").code,
			};
		}
	}

	#emit(): void {
		if (this.#closed) return;
		const state = this.state();
		for (const listener of this.#listeners) {
			try {
				listener(state);
			} catch {
				// A broken subscriber must not stop the others or the operation that changed the state.
			}
		}
	}
}

/** The default model service's origin (when it is an http(s) address) and the update source, each once. */
export function networkTestTargets(modelBaseUrl: string | undefined): URL[] {
	const targets: URL[] = [];
	for (const candidate of [modelBaseUrl, NETWORK_TEST_UPDATE_ORIGIN]) {
		if (candidate === undefined) continue;
		let url: URL;
		try {
			url = new URL(candidate);
		} catch {
			continue;
		}
		if (url.protocol !== "http:" && url.protocol !== "https:") continue;
		if (!targets.some((target) => target.origin === url.origin)) targets.push(new URL(url.origin));
	}
	return targets;
}

const elapsed = (started: number): number => Math.max(0, Math.round(performance.now() - started));

function passwordChange(password: NetworkProxyPassword): CredentialChange {
	if (password.kind === "set") return { kind: "set", value: password.value };
	return password.kind === "clear" ? { kind: "clear" } : { kind: "none" };
}

const invalid = (message: string): Error => new Error(`${NETWORK_PROXY_INVALID}: ${message}`);
const storage = (message: string): Error => new Error(`${NETWORK_PROXY_STORAGE}: ${message}`);

/** The document may come from another version or be damaged; unusable parts count as never saved. */
function sanitize(value: SavedNetworkProxy | undefined): SavedNetworkProxy {
	const mode = isNetworkProxyMode(value?.mode) ? value.mode : null;
	const custom = value?.custom;
	if (!custom || typeof custom.url !== "string" || !parseProxyUrl(custom.url).ok) {
		return { mode: mode === "custom" ? null : mode, custom: null };
	}
	const bypass = Array.isArray(custom.bypass)
		? custom.bypass
				.filter(
					(entry): entry is string =>
						typeof entry === "string" && entry.length <= NETWORK_PROXY_LIMITS.bypassEntryChars,
				)
				.slice(0, NETWORK_PROXY_LIMITS.bypassEntries)
		: [];
	return {
		mode,
		custom: {
			url: custom.url,
			username: typeof custom.username === "string" && custom.username !== "" ? custom.username : null,
			bypass,
		},
	};
}
