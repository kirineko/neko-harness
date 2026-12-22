import dns from "node:dns";
import http from "node:http";
import net from "node:net";
import * as undici from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestCatalog } from "../src/catalog-request.ts";
import { createQuotaReader } from "../src/model-quota.ts";
import { RoutingDispatcher } from "../src/network-dispatcher.ts";
import type { NetworkProxyProblem } from "../src/network-proxy-mode.ts";
import { type ProxyAuth, type ProxyPlan, resolveProxyPlan } from "../src/network-proxy-plan.ts";

/** A name that no resolver knows and that the built-in loopback rule does not cover; `stubDns` points it at 127.0.0.1. */
const HOST = "upstream.test";

type Seen = { line: string; headers: Record<string, string> };
type ProxyBehavior = "tunnel" | "407" | "close-after-200";

const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	vi.restoreAllMocks();
	for (const close of closers.splice(0).reverse()) await close();
});

function listen(server: net.Server & { closeAllConnections?: () => void }): Promise<number> {
	return new Promise((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
		closers.push(
			() =>
				new Promise<void>((done) => {
					server.close(() => done());
					server.closeAllConnections?.();
				}),
		);
	});
}

/** An origin that records how often it was reached; `hold` keeps a response open until `release()`. */
async function startOrigin(options: { hold?: boolean } = {}) {
	let hits = 0;
	const waiting: Array<() => void> = [];
	const server = http.createServer((_request, response) => {
		hits++;
		const finish = () => response.end("origin");
		if (options.hold) waiting.push(finish);
		else finish();
	});
	const port = await listen(server);
	return {
		port,
		hits: () => hits,
		release: () => {
			for (const finish of waiting.splice(0)) finish();
		},
	};
}

/** A forward proxy that understands only CONNECT, recording what it was asked. */
async function startProxy(initial: ProxyBehavior, originPort?: number) {
	let behavior = initial;
	const seen: Seen[] = [];
	const server = net.createServer((client) => {
		client.on("error", () => {});
		let head = "";
		const onData = (chunk: Buffer) => {
			head += chunk.toString("latin1");
			if (!head.includes("\r\n\r\n")) return;
			client.off("data", onData);
			const [line = "", ...rest] = head.split("\r\n\r\n")[0]?.split("\r\n") ?? [];
			const headers: Record<string, string> = {};
			for (const header of rest) {
				const at = header.indexOf(":");
				headers[header.slice(0, at).toLowerCase()] = header.slice(at + 1).trim();
			}
			seen.push({ line, headers });
			if (behavior === "407") {
				client.end(
					'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="x"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
				);
			} else if (behavior === "close-after-200" || originPort === undefined) {
				client.end("HTTP/1.1 200 Connection Established\r\n\r\n");
			} else {
				const upstream = net.connect(originPort, "127.0.0.1", () => {
					client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
					client.pipe(upstream).pipe(client);
				});
				upstream.on("error", () => client.destroy());
				client.on("error", () => upstream.destroy());
			}
		};
		client.on("data", onData);
	});
	const port = await listen(server);
	return {
		port,
		url: `http://127.0.0.1:${port}`,
		seen,
		behave: (next: ProxyBehavior) => {
			behavior = next;
		},
	};
}

/** A port with nothing listening on it. */
async function deadPort(): Promise<number> {
	const server = net.createServer();
	const port = await new Promise<number>((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
	});
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

function stubDns(): void {
	const real = dns.lookup;
	vi.spyOn(dns, "lookup").mockImplementation(((host: string, options: unknown, callback?: unknown) => {
		const done = (typeof options === "function" ? options : callback) as (...args: unknown[]) => void;
		const wantsAll = typeof options === "object" && options !== null && (options as { all?: boolean }).all === true;
		if (host === HOST) {
			if (wantsAll) done(null, [{ address: "127.0.0.1", family: 4 }]);
			else done(null, "127.0.0.1", 4);
			return {};
		}
		return (real as (...args: unknown[]) => unknown)(host, options, callback);
	}) as typeof dns.lookup);
}

function planFor(proxyUrl: string | undefined, options: { auth?: ProxyAuth; bypass?: string[] } = {}): ProxyPlan {
	if (proxyUrl === undefined) return resolveProxyPlan({ mode: "direct", env: {}, system: null });
	return resolveProxyPlan({
		mode: "custom",
		custom: { url: proxyUrl, ...(options.auth ? { auth: options.auth } : {}), bypass: options.bypass ?? [] },
		env: {},
		system: null,
	});
}

function dispatcherFor(plan: ProxyPlan, notifyIntervalMs?: number): RoutingDispatcher {
	const dispatcher = new RoutingDispatcher(plan, notifyIntervalMs === undefined ? {} : { notifyIntervalMs });
	closers.push(() => dispatcher.destroy());
	return dispatcher;
}

const get = (dispatcher: RoutingDispatcher, url: string) =>
	undici.fetch(url, { dispatcher, signal: AbortSignal.timeout(8000) }).then(async (response) => ({
		status: response.status,
		body: await response.text(),
	}));

/** Every name, code and message along an error's cause chain, for asserting that nothing secret is in there. */
function dump(error: unknown, depth = 0): string {
	if (typeof error !== "object" || error === null || depth > 6) return String(error);
	const e = error as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown; errors?: unknown[] };
	const own = `${String(e.name)} ${String(e.code)} ${String(e.message)}`;
	const children = [e.cause, ...(Array.isArray(e.errors) ? e.errors : [])].filter((child) => child !== undefined);
	return [own, ...children.map((child) => dump(child, depth + 1))].join(" | ");
}

const failure = (promise: Promise<unknown>): Promise<unknown> =>
	promise.then(
		() => {
			throw new Error("expected the request to fail");
		},
		(error: unknown) => error,
	);

async function until(check: () => boolean, ms = 3000): Promise<void> {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("timed out waiting for the condition");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

beforeEach(() => stubDns());

describe("RoutingDispatcher routing", () => {
	it("sends an HTTP destination through a CONNECT tunnel carrying the proxy credentials", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		const dispatcher = dispatcherFor(planFor(proxy.url, { auth: { username: "alice", password: "p:w d" } }));

		await expect(get(dispatcher, `http://${HOST}:${origin.port}/x`)).resolves.toEqual({ status: 200, body: "origin" });

		expect(proxy.seen).toHaveLength(1);
		expect(proxy.seen[0]?.line).toBe(`CONNECT ${HOST}:${origin.port} HTTP/1.1`);
		expect(proxy.seen[0]?.headers["proxy-authorization"]).toBe(
			`Basic ${Buffer.from("alice:p:w d").toString("base64")}`,
		);
		expect(origin.hits()).toBe(1);
	});

	it("sends an HTTPS destination through CONNECT with the proxy credentials", async () => {
		const proxy = await startProxy("close-after-200");
		const dispatcher = dispatcherFor(planFor(proxy.url, { auth: { username: "bob", password: "secret" } }));

		// The fake proxy ends the tunnel right after accepting it, so the request fails; what matters is the CONNECT.
		await failure(get(dispatcher, `https://${HOST}/v1/chat`));

		expect(proxy.seen[0]?.line).toBe(`CONNECT ${HOST}:443 HTTP/1.1`);
		expect(proxy.seen[0]?.headers["proxy-authorization"]).toBe(`Basic ${Buffer.from("bob:secret").toString("base64")}`);
	});

	it("sends no Proxy-Authorization when the proxy has no credentials", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		const dispatcher = dispatcherFor(planFor(proxy.url));

		await get(dispatcher, `http://${HOST}:${origin.port}/`);

		expect(proxy.seen[0]?.headers["proxy-authorization"]).toBeUndefined();
	});

	it("connects directly to a destination on the bypass list", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		const dispatcher = dispatcherFor(planFor(proxy.url, { bypass: [HOST] }));

		await expect(get(dispatcher, `http://${HOST}:${origin.port}/`)).resolves.toEqual({ status: 200, body: "origin" });

		expect(proxy.seen).toHaveLength(0);
		expect(origin.hits()).toBe(1);
	});

	it("connects directly to loopback destinations whatever the plan says", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		const dispatcher = dispatcherFor(planFor(proxy.url));

		await expect(get(dispatcher, `http://127.0.0.1:${origin.port}/`)).resolves.toEqual({ status: 200, body: "origin" });
		await expect(get(dispatcher, `http://localhost:${origin.port}/`)).resolves.toEqual({ status: 200, body: "origin" });

		expect(proxy.seen).toHaveLength(0);
	});

	it("goes direct when the plan has no proxy", async () => {
		const origin = await startOrigin();
		const dispatcher = dispatcherFor(planFor(undefined));

		await expect(get(dispatcher, `http://${HOST}:${origin.port}/`)).resolves.toEqual({ status: 200, body: "origin" });
	});

	it("fails without reaching the destination when the proxy is down", async () => {
		const origin = await startOrigin();
		const dispatcher = dispatcherFor(planFor(`http://127.0.0.1:${await deadPort()}`));

		const error = await failure(get(dispatcher, `http://${HOST}:${origin.port}/`));

		expect(dump(error)).toContain("ECONNREFUSED");
		expect(origin.hits()).toBe(0);
	});

	it("does not fall back to a direct connection when the proxy refuses the tunnel", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("407");
		const dispatcher = dispatcherFor(planFor(proxy.url));

		await failure(get(dispatcher, `http://${HOST}:${origin.port}/`));

		expect(proxy.seen).toHaveLength(1);
		expect(origin.hits()).toBe(0);
	});

	it("keeps a failing error handler from crashing the process", async () => {
		// undici re-emits an error thrown by a request's error callback as an "error" event on its client, which kills
		// the process unless every client has a listener.
		const direct = dispatcherFor(planFor(undefined));
		const proxied = dispatcherFor(planFor(`http://127.0.0.1:${await deadPort()}`));
		const failing = (called: string[], label: string): undici.Dispatcher.DispatchHandler => ({
			onRequestStart() {},
			onResponseStart() {},
			onResponseData() {},
			onResponseEnd() {},
			onResponseError() {
				called.push(label);
				throw new Error("handler failed");
			},
		});
		const called: string[] = [];
		const dead = await deadPort();

		direct.dispatch({ origin: `http://127.0.0.1:${dead}`, path: "/", method: "GET" }, failing(called, "direct"));
		proxied.dispatch({ origin: `http://${HOST}`, path: "/", method: "GET" }, failing(called, "proxied"));
		await until(() => called.length === 2);
		await new Promise((resolve) => setTimeout(resolve, 100));

		expect(called.sort()).toEqual(["direct", "proxied"]);
	});

	it("rejects requests after it is closed", async () => {
		const origin = await startOrigin();
		const dispatcher = dispatcherFor(planFor(undefined));
		await get(dispatcher, `http://${HOST}:${origin.port}/`);

		await dispatcher.close();

		expect(dump(await failure(get(dispatcher, `http://${HOST}:${origin.port}/`)))).toContain("closed");
	});
});

describe("RoutingDispatcher plan updates", () => {
	it("uses the new plan for later requests while a running request finishes on the old one", async () => {
		const origin = await startOrigin({ hold: true });
		const first = await startProxy("tunnel", origin.port);
		const second = await startProxy("tunnel", origin.port);
		const dispatcher = dispatcherFor(planFor(first.url));
		const target = `http://${HOST}:${origin.port}/`;

		const running = get(dispatcher, target);
		await until(() => origin.hits() === 1);
		dispatcher.update(planFor(second.url));
		const later = get(dispatcher, target);
		await until(() => origin.hits() === 2);
		origin.release();

		await expect(running).resolves.toEqual({ status: 200, body: "origin" });
		await expect(later).resolves.toEqual({ status: 200, body: "origin" });
		expect(first.seen).toHaveLength(1);
		expect(second.seen).toHaveLength(1);
	});

	it("switches from a proxy to direct and back", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		const dispatcher = dispatcherFor(planFor(proxy.url));
		const target = `http://${HOST}:${origin.port}/`;

		await get(dispatcher, target);
		dispatcher.update(planFor(undefined));
		await get(dispatcher, target);
		expect(proxy.seen).toHaveLength(1);

		dispatcher.update(planFor(proxy.url));
		await get(dispatcher, target);
		expect(proxy.seen).toHaveLength(2);
		expect(dispatcher.plan.https?.url).toBe(proxy.url);
	});

	it("closes cleanly after agents of earlier plans were retired", async () => {
		const dispatcher = new RoutingDispatcher(planFor("http://127.0.0.1:1"));

		dispatcher.update(planFor("http://127.0.0.1:2"));
		dispatcher.update(planFor(undefined));

		await expect(dispatcher.close()).resolves.toBeUndefined();
	});

	it("follows a new bypass list without changing the proxy", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		const dispatcher = dispatcherFor(planFor(proxy.url));
		const target = `http://${HOST}:${origin.port}/`;

		await get(dispatcher, target);
		dispatcher.update(planFor(proxy.url, { bypass: [HOST] }));
		await get(dispatcher, target);

		expect(proxy.seen).toHaveLength(1);
		expect(origin.hits()).toBe(2);
	});
});

describe("RoutingDispatcher proxy problems", () => {
	it("records a refused proxy connection with the proxy host and a time", async () => {
		const port = await deadPort();
		const dispatcher = dispatcherFor(planFor(`http://127.0.0.1:${port}`));
		const before = Date.now();

		await failure(get(dispatcher, `http://${HOST}/`));

		const problem = dispatcher.lastProblem();
		expect(problem).toMatchObject({ code: "connection-refused", host: `127.0.0.1:${port}` });
		expect(problem?.at).toBeGreaterThanOrEqual(before);
	});

	it("recognizes a 407 from the proxy as an authentication failure", async () => {
		const proxy = await startProxy("407");
		const dispatcher = dispatcherFor(planFor(proxy.url, { auth: { username: "alice", password: "s3cret-pw" } }));

		const error = await failure(get(dispatcher, `https://${HOST}/`));

		expect(dispatcher.lastProblem()).toMatchObject({ code: "proxy-auth", host: `127.0.0.1:${proxy.port}` });
		expect(dump(error)).toContain("407");
	});

	it("records a proxy that drops the connection as unreachable", async () => {
		const server = net.createServer((client) => {
			client.on("error", () => {});
			client.once("data", () => client.destroy());
		});
		const port = await listen(server);
		const dispatcher = dispatcherFor(planFor(`http://127.0.0.1:${port}`));

		await failure(get(dispatcher, `https://${HOST}/`));

		expect(dispatcher.lastProblem()?.code).toBe("proxy-unreachable");
	});

	it("does not record failures of a direct connection", async () => {
		const dispatcher = dispatcherFor(planFor(undefined));

		await failure(get(dispatcher, `http://127.0.0.1:${await deadPort()}/`));

		expect(dispatcher.lastProblem()).toBeNull();
	});

	it("clears the problem when a proxied request gets a response", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("407", origin.port);
		const dispatcher = dispatcherFor(planFor(proxy.url), 10);
		const seen: Array<NetworkProxyProblem | null> = [];
		dispatcher.onProblem((problem) => seen.push(problem));
		await failure(get(dispatcher, `http://${HOST}:${origin.port}/`));
		expect(dispatcher.lastProblem()?.code).toBe("proxy-auth");

		proxy.behave("tunnel");
		await expect(get(dispatcher, `http://${HOST}:${origin.port}/`)).resolves.toMatchObject({ status: 200 });

		expect(dispatcher.lastProblem()).toBeNull();
		await until(() => seen.at(-1) === null);
	});

	it("clears the problem when the plan changes", async () => {
		const dispatcher = dispatcherFor(planFor(`http://127.0.0.1:${await deadPort()}`));
		await failure(get(dispatcher, `http://${HOST}/`));
		expect(dispatcher.lastProblem()).not.toBeNull();

		dispatcher.update(planFor(undefined));

		expect(dispatcher.lastProblem()).toBeNull();
	});

	it("ignores late failures from a request started under an earlier plan", async () => {
		let releaseConnect!: () => void;
		const seen = new Promise<void>((resolve) => {
			const server = net.createServer((client) => {
				client.on("error", () => {});
				client.once("data", () => {
					resolve();
					releaseConnect = () => {
						client.end(
							'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="x"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
						);
					};
				});
			});
			void listen(server).then((port) => {
				serverPort = port;
			});
		});
		let serverPort = 0;
		await until(() => serverPort > 0);
		const dispatcher = dispatcherFor(planFor(`http://127.0.0.1:${serverPort}`), 10);

		const inFlight = failure(get(dispatcher, `https://${HOST}/`));
		await seen;
		dispatcher.update(planFor(undefined));
		releaseConnect();
		await inFlight;

		expect(dispatcher.lastProblem()).toBeNull();
	});

	it("notifies at most once per interval and delivers the latest problem", async () => {
		const dispatcher = dispatcherFor(planFor(`http://127.0.0.1:${await deadPort()}`), 150);
		const seen: Array<NetworkProxyProblem | null> = [];
		dispatcher.onProblem((problem) => seen.push(problem));

		await Promise.all(Array.from({ length: 12 }, () => failure(get(dispatcher, `http://${HOST}/`))));
		await until(() => seen.length >= 2, 1500);
		await new Promise((resolve) => setTimeout(resolve, 200));

		expect(seen.length).toBeLessThanOrEqual(2);
		expect(seen.at(-1)).toMatchObject({ code: "connection-refused" });
	});

	it("stops notifying after unsubscribe", async () => {
		const dispatcher = dispatcherFor(planFor(`http://127.0.0.1:${await deadPort()}`), 10);
		const seen: unknown[] = [];
		const off = dispatcher.onProblem((problem) => seen.push(problem));
		off();

		await failure(get(dispatcher, `http://${HOST}/`));

		expect(seen).toEqual([]);
	});

	it("keeps credentials out of the recorded problem and the error", async () => {
		const secret = "s3cret-pw";
		const refused = dispatcherFor(
			planFor(`http://127.0.0.1:${await deadPort()}`, { auth: { username: "alice", password: secret } }),
		);
		const proxy = await startProxy("407");
		const rejected = dispatcherFor(planFor(proxy.url, { auth: { username: "alice", password: secret } }));

		const errors = [await failure(get(refused, `http://${HOST}/`)), await failure(get(rejected, `https://${HOST}/`))];

		for (const text of [
			...errors.map((error) => dump(error)),
			JSON.stringify(refused.lastProblem()),
			JSON.stringify(rejected.lastProblem()),
			JSON.stringify(refused.plan.https?.url),
		]) {
			expect(text).not.toContain(secret);
			expect(text).not.toContain("alice");
		}
	});
});

describe("process-wide installation", () => {
	const GLOBALS = [
		"fetch",
		"Headers",
		"Response",
		"Request",
		"FormData",
		"WebSocket",
		"CloseEvent",
		"ErrorEvent",
		"MessageEvent",
		"EventSource",
	] as const;
	const target = globalThis as unknown as Record<string, unknown>;
	let saved: Record<string, unknown>;
	let savedDispatcher: undici.Dispatcher;

	beforeEach(() => {
		saved = Object.fromEntries(GLOBALS.map((name) => [name, target[name]]));
		savedDispatcher = undici.getGlobalDispatcher();
	});
	afterEach(() => {
		for (const name of GLOBALS) target[name] = saved[name];
		undici.setGlobalDispatcher(savedDispatcher);
		vi.resetModules();
	});

	/** A fresh copy of the module, so each test starts without an installed dispatcher. */
	async function freshModule() {
		vi.resetModules();
		return import("../src/network-dispatcher.ts");
	}

	it("sends the global fetch through the proxy once installed", async () => {
		const { installNetworkDispatcher, uninstallNetworkDispatcher } = await freshModule();
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		installNetworkDispatcher(planFor(proxy.url));
		closers.push(() => uninstallNetworkDispatcher());

		const response = await fetch(`http://${HOST}:${origin.port}/`);

		expect(await response.text()).toBe("origin");
		expect(proxy.seen[0]?.line).toBe(`CONNECT ${HOST}:${origin.port} HTTP/1.1`);
	});

	it("routes public catalog checks through the proxy without direct fallback", async () => {
		const { installNetworkDispatcher, uninstallNetworkDispatcher } = await freshModule();
		const proxy = await startProxy("407");
		installNetworkDispatcher(planFor(proxy.url));
		closers.push(() => uninstallNetworkDispatcher());
		await expect(requestCatalog("kimi-coding", new AbortController().signal)).rejects.toThrow();
		expect(proxy.seen.map((request) => request.line)).toEqual(["CONNECT pi.dev:443 HTTP/1.1"]);
	});

	it("sends quota reads through the installed proxy and never falls back to a direct connection", async () => {
		const { installNetworkDispatcher, uninstallNetworkDispatcher } = await freshModule();
		const proxy = await startProxy("407");
		installNetworkDispatcher(planFor(proxy.url));
		closers.push(() => uninstallNetworkDispatcher());

		const read = createQuotaReader({ openrouter: () => undefined });
		const result = await read(
			{ id: "openrouter", access: "fixture", accountId: undefined, isCurrent: async () => true },
			new AbortController().signal,
		);

		expect(result).toEqual({ status: "unavailable", reason: "proxy" });
		expect(proxy.seen.map((request) => request.line)).toEqual(["CONNECT openrouter.ai:443 HTTP/1.1"]);
	});

	it("keeps one dispatcher when installed again and only replaces its plan", async () => {
		const { installNetworkDispatcher, installedNetworkDispatcher, uninstallNetworkDispatcher } = await freshModule();
		const first = planFor("http://127.0.0.1:1");
		const second = planFor("http://127.0.0.1:2");
		closers.push(() => uninstallNetworkDispatcher());

		const dispatcher = installNetworkDispatcher(first);
		const fetchAfterFirst = globalThis.fetch;
		const again = installNetworkDispatcher(second);

		expect(again).toBe(dispatcher);
		expect(installedNetworkDispatcher()).toBe(dispatcher);
		expect(dispatcher.plan).toBe(second);
		expect(undici.getGlobalDispatcher()).toBe(dispatcher);
		expect(globalThis.fetch).toBe(fetchAfterFirst);
	});

	it("leaves a fetch that the host replaced on purpose alone", async () => {
		const { installNetworkDispatcher, uninstallNetworkDispatcher } = await freshModule();
		const replaced = (async () => new Response("mine")) as typeof fetch;
		globalThis.fetch = replaced;
		closers.push(() => uninstallNetworkDispatcher());

		const dispatcher = installNetworkDispatcher(planFor(undefined));

		expect(globalThis.fetch).toBe(replaced);
		expect(undici.getGlobalDispatcher()).toBe(dispatcher);
	});

	it("puts the previous dispatcher back on uninstall", async () => {
		const { installNetworkDispatcher, installedNetworkDispatcher, uninstallNetworkDispatcher } = await freshModule();
		const before = undici.getGlobalDispatcher();

		installNetworkDispatcher(planFor(undefined));
		await uninstallNetworkDispatcher();

		expect(undici.getGlobalDispatcher()).toBe(before);
		expect(installedNetworkDispatcher()).toBeUndefined();
	});

	it("builds the follow-the-system plan from the given environment", async () => {
		const { followSystemPlan } = await freshModule();

		const plan = await followSystemPlan({ HTTPS_PROXY: "http://env.proxy:3128", NO_PROXY: "internal.test" });

		expect(plan.source).toBe("environment");
		expect(plan.https?.url).toBe("http://env.proxy:3128");
		expect(plan.bypass.map((item) => item.entry)).toContain("internal.test");
	});
});
