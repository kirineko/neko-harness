import dns from "node:dns";
import http from "node:http";
import net from "node:net";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoutingDispatcher } from "../src/network-dispatcher.ts";
import { NetworkProxyService, type NetworkProxyStore, type SavedNetworkProxy } from "../src/network-proxy.ts";
import { resolveProxyPlan } from "../src/network-proxy-plan.ts";

/** A name no resolver knows and the built-in loopback rule does not cover; `stubDns` points it at 127.0.0.1. */
const HOST = "upstream.test";
const SECRET = "t0p-s3cret";

const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	vi.restoreAllMocks();
	for (const close of closers.splice(0).reverse()) await close();
});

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

beforeEach(() => stubDns());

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

type OriginOptions = { hold?: boolean; redirectTo?: string };

async function startOrigin(options: OriginOptions = {}) {
	const requests: http.IncomingHttpHeaders[] = [];
	const waiting: Array<() => void> = [];
	const server = http.createServer((request, response) => {
		requests.push(request.headers);
		const finish = () => {
			if (options.redirectTo) response.writeHead(302, { location: options.redirectTo }).end();
			else response.end("ok");
		};
		if (options.hold) waiting.push(finish);
		else finish();
	});
	const port = await listen(server);
	return {
		port,
		url: new URL(`http://${HOST}:${port}/`),
		requests,
		release: () => {
			for (const finish of waiting.splice(0)) finish();
		},
	};
}

async function startProxy(behavior: "tunnel" | "407", originPort?: number) {
	const seen: string[] = [];
	const server = net.createServer((client) => {
		client.on("error", () => {});
		let head = "";
		client.on("data", function onData(chunk: Buffer) {
			head += chunk.toString("latin1");
			if (!head.includes("\r\n\r\n")) return;
			client.off("data", onData);
			seen.push(head.split("\r\n")[0] ?? "");
			if (behavior === "407" || originPort === undefined) {
				client.end(
					"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
				);
				return;
			}
			const upstream = net.connect(originPort, "127.0.0.1", () => {
				client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
				client.pipe(upstream).pipe(client);
			});
			upstream.on("error", () => client.destroy());
			client.on("error", () => upstream.destroy());
		});
	});
	const port = await listen(server);
	return { url: `http://127.0.0.1:${port}`, seen };
}

async function deadPort(): Promise<number> {
	const server = net.createServer();
	const port = await new Promise<number>((resolve) => {
		server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port));
	});
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

class MemoryStore implements NetworkProxyStore {
	saved: SavedNetworkProxy = { mode: null, custom: null };

	async load(): Promise<SavedNetworkProxy> {
		return structuredClone(this.saved);
	}

	async save(next: SavedNetworkProxy): Promise<void> {
		this.saved = structuredClone(next);
	}
}

async function open(targets: readonly URL[], testTimeoutMs?: number): Promise<NetworkProxyService> {
	const dispatcher = new RoutingDispatcher(resolveProxyPlan({ mode: "direct", env: {}, system: null }));
	closers.push(() => dispatcher.destroy());
	const service = await NetworkProxyService.open({
		store: new MemoryStore(),
		credentials: new InMemoryCredentialStore(),
		dispatcher,
		env: {},
		readSystem: async () => null,
		pollIntervalMs: 3_600_000,
		testTargets: async () => targets,
		...(testTimeoutMs === undefined ? {} : { testTimeoutMs }),
	});
	closers.push(() => service.close());
	return service;
}

const customProxy = (url: string, bypass: string[] = []) => ({
	mode: "custom" as const,
	custom: { url, username: "alice", password: { kind: "set" as const, value: SECRET }, bypass },
});

describe("NetworkProxyService connectivity test", () => {
	it("reaches the target directly when no proxy applies", async () => {
		const origin = await startOrigin();
		const service = await open([origin.url]);
		await service.set({ mode: "direct" });

		const state = await service.test();

		expect(state.test.state).toBe("done");
		expect(state.test.at).toBeTypeOf("number");
		expect(state.test.results).toEqual([
			{ host: `${HOST}:${origin.port}`, via: "direct", ok: true, status: 200, ms: expect.any(Number) },
		]);
	});

	it("goes through the proxy and says so, without sending any credential to the target", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		const service = await open([origin.url]);
		await service.set(customProxy(proxy.url));

		const state = await service.test();

		expect(state.test.results[0]).toMatchObject({ via: "proxy", ok: true, status: 200 });
		expect(proxy.seen).toEqual([`CONNECT ${HOST}:${origin.port} HTTP/1.1`]);
		const headers = origin.requests[0] ?? {};
		for (const name of ["authorization", "cookie", "x-api-key", "proxy-authorization"]) {
			expect(headers[name]).toBeUndefined();
		}
		expect(JSON.stringify(state)).not.toContain(SECRET);
		expect(JSON.stringify(state)).not.toContain("alice:");
	});

	it("marks a target that matches the bypass list as direct and leaves the proxy alone", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		const service = await open([origin.url]);
		await service.set(customProxy(proxy.url, [HOST]));

		const state = await service.test();

		expect(state.test.results[0]).toMatchObject({ via: "direct", ok: true });
		expect(proxy.seen).toEqual([]);
	});

	it("reports a proxy that refuses connections", async () => {
		const origin = await startOrigin();
		const service = await open([origin.url]);
		await service.set(customProxy(`http://127.0.0.1:${await deadPort()}`));

		const result = (await service.test()).test.results[0];

		expect(result).toMatchObject({ via: "proxy", ok: false, error: "connection-refused" });
		expect(result).not.toHaveProperty("status");
		expect(origin.requests).toHaveLength(0);
	});

	it("reports a proxy that rejects the credentials", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("407");
		const service = await open([origin.url]);
		await service.set(customProxy(proxy.url));

		const state = await service.test();

		expect(state.test.results[0]).toMatchObject({ via: "proxy", ok: false, error: "proxy-auth" });
		expect(origin.requests).toHaveLength(0);
		expect(JSON.stringify(state)).not.toContain(SECRET);
	});

	it("reports a target that does not answer in time", async () => {
		const origin = await startOrigin({ hold: true });
		const service = await open([origin.url], 150);
		await service.set({ mode: "direct" });

		const result = (await service.test()).test.results[0];
		origin.release();

		expect(result).toMatchObject({ via: "direct", ok: false, error: "timeout" });
	});

	it("counts any HTTP answer as success and does not follow redirects", async () => {
		const elsewhere = await startOrigin();
		const origin = await startOrigin({ redirectTo: elsewhere.url.href });
		const service = await open([origin.url]);
		await service.set({ mode: "direct" });

		const result = (await service.test()).test.results[0];

		expect(result).toMatchObject({ ok: true, status: 302 });
		expect(elsewhere.requests).toHaveLength(0);
	});

	it("probes every target and reports each one on its own", async () => {
		const up = await startOrigin();
		const service = await open([up.url, new URL(`http://127.0.0.1:${await deadPort()}/`)]);
		await service.set({ mode: "direct" });

		const { results } = (await service.test()).test;

		expect(results.map((item) => item.ok)).toEqual([true, false]);
		expect(results[1]).toMatchObject({ via: "direct", error: "connection-refused" });
	});

	it("lets simultaneous calls share one run", async () => {
		const origin = await startOrigin({ hold: true });
		const service = await open([origin.url]);
		await service.set({ mode: "direct" });
		const states: string[] = [];
		service.subscribe((state) => states.push(state.test.state));

		const first = service.test();
		const second = service.test();
		await vi.waitFor(() => expect(origin.requests).toHaveLength(1));
		origin.release();
		const [a, b] = await Promise.all([first, second]);

		expect(origin.requests).toHaveLength(1);
		expect(a.test).toEqual(b.test);
		expect(states).toEqual(["running", "done"]);
	});

	it("runs again for a later call", async () => {
		const origin = await startOrigin();
		const service = await open([origin.url]);
		await service.set({ mode: "direct" });

		await service.test();
		await service.test();

		expect(origin.requests).toHaveLength(2);
	});

	it("discards the result when the settings change while it runs", async () => {
		const origin = await startOrigin({ hold: true });
		const service = await open([origin.url]);
		await service.set({ mode: "direct" });

		const running = service.test();
		await vi.waitFor(() => expect(origin.requests).toHaveLength(1));
		expect(service.state().test.state).toBe("running");
		await service.set({ mode: "system" });
		origin.release();
		const state = await running;

		expect(state.test).toEqual({ state: "idle", results: [] });
	});

	it("starts a fresh test right after a settings change cancels an earlier slow test", async () => {
		const slow = await startOrigin({ hold: true });
		const fast = await startOrigin();
		let targets: readonly URL[] = [slow.url];
		const dispatcher = new RoutingDispatcher(resolveProxyPlan({ mode: "direct", env: {}, system: null }));
		closers.push(() => dispatcher.destroy());
		const service = await NetworkProxyService.open({
			store: new MemoryStore(),
			credentials: new InMemoryCredentialStore(),
			dispatcher,
			env: {},
			readSystem: async () => null,
			pollIntervalMs: 3_600_000,
			testTargets: async () => targets,
			testTimeoutMs: 5_000,
		});
		closers.push(() => service.close());
		await service.set({ mode: "direct" });

		const stale = service.test();
		await vi.waitFor(() => expect(slow.requests).toHaveLength(1));
		targets = [fast.url];
		await service.set({ mode: "system" });

		const fresh = await service.test();
		slow.release();
		await stale;

		expect(fresh.test.state).toBe("done");
		expect(fresh.test.results).toEqual([
			{ host: fast.url.host, via: "direct", ok: true, status: 200, ms: expect.any(Number) },
		]);
	});

	it("still completes a test when its pre-test system proxy refresh detects a change", async () => {
		const origin = await startOrigin();
		const proxy = await startProxy("tunnel", origin.port);
		let sys: { https?: string; http?: string; bypass: string[] } | null = null;
		const dispatcher = new RoutingDispatcher(resolveProxyPlan({ mode: "direct", env: {}, system: null }));
		closers.push(() => dispatcher.destroy());
		const service = await NetworkProxyService.open({
			store: new MemoryStore(),
			credentials: new InMemoryCredentialStore(),
			dispatcher,
			env: {},
			readSystem: async () => sys,
			pollIntervalMs: 3_600_000,
			testTargets: async () => [origin.url],
		});
		closers.push(() => service.close());

		sys = { http: proxy.url, https: proxy.url, bypass: [] };
		const result = await service.test();

		expect(result.effective).toMatchObject({ source: "system", proxyUrl: proxy.url });
		expect(result.test.state).toBe("done");
		expect(result.test.results[0]).toMatchObject({ via: "proxy", ok: true, status: 200 });
	});

	it("clears the last result when the settings change afterwards", async () => {
		const origin = await startOrigin();
		const service = await open([origin.url]);
		await service.set({ mode: "direct" });
		expect((await service.test()).test.state).toBe("done");

		const state = await service.set({ mode: "system" });

		expect(state.test).toEqual({ state: "idle", results: [] });
	});

	it("reports no results when no target is known", async () => {
		const service = await open([]);

		expect((await service.test()).test).toMatchObject({ state: "done", results: [] });
	});
});
