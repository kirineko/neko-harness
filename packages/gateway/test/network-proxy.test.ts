import { chmod, mkdir, mkdtemp } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installedNetworkDispatcher } from "@neko-harness/core/network-dispatcher";
import { afterEach, expect, it } from "vitest";
import { rm } from "../../../test/temp-dir.ts";
import { type NekoGatewayOptions, startGateway, subscribeState } from "../src/index.ts";
import { connectTestClient, connectTestWsClient, IS_WINDOWS, testSocketPath, waitFor as wait } from "./helpers.ts";

const LEGACY_DISPATCHER = Symbol.for("undici.globalDispatcher.1");
const CURRENT_DISPATCHER = Symbol.for("undici.globalDispatcher.2");
const SECRET = "gateway-pa55-secret";

const waitFor = (predicate: () => boolean) => wait(predicate, "network proxy synchronization");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function start(extra: Partial<NekoGatewayOptions> = {}) {
	const dir = await mkdtemp(join(tmpdir(), "neko-network-proxy-"));
	cleanups.push(() => rm(dir, { recursive: true, force: true }));
	const gateway = await startGateway({
		configDir: dir,
		storage: "memory",
		storagePath: join(dir, "neko.sqlite"),
		credentialsPath: join(dir, "credentials.json"),
		socketPath: testSocketPath(dir),
		port: 0,
		serverId: crypto.randomUUID(),
		...extra,
	});
	cleanups.push(() => gateway.close());
	return { dir, gateway };
}

async function origin(): Promise<{ url: URL; close: () => Promise<void> }> {
	const server = http.createServer((_request, response) => response.end("ok"));
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as net.AddressInfo).port;
	const close = () =>
		new Promise<void>((resolve) => {
			server.close(() => resolve());
			server.closeAllConnections();
		});
	cleanups.push(close);
	return { url: new URL(`http://127.0.0.1:${port}/`), close };
}

async function deadPort(): Promise<number> {
	const server = net.createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as net.AddressInfo).port;
	await new Promise<void>((resolve) => server.close(() => resolve()));
	return port;
}

const custom = (overrides: Record<string, unknown> = {}) => ({
	url: "http://proxy.example:8080",
	username: "alice",
	password: { kind: "set" as const, value: SECRET },
	bypass: ["*.corp.example"],
	...overrides,
});

it("leaves the process-wide fetch and dispatcher alone when a gateway starts inside another process", async () => {
	const globals = globalThis as unknown as Record<symbol, unknown>;
	const before = { fetch: globalThis.fetch, legacy: globals[LEGACY_DISPATCHER], current: globals[CURRENT_DISPATCHER] };
	await start();

	expect(installedNetworkDispatcher()).toBeUndefined();
	expect(globalThis.fetch).toBe(before.fetch);
	expect(globals[LEGACY_DISPATCHER]).toBe(before.legacy);
	expect(globals[CURRENT_DISPATCHER]).toBe(before.current);
});

it("synchronizes the proxy settings across clients, restores the default and never carries the password", async () => {
	const { gateway } = await start();
	const unix = await connectTestClient(gateway);
	const web = await connectTestWsClient(gateway);
	cleanups.push(
		() => unix.close(),
		() => web.close(),
	);
	await waitFor(() => !!unix.networkProxy.snapshot.value && !!web.networkProxy.snapshot.value);
	const initial = web.networkProxy.snapshot.value!;
	expect(initial).toMatchObject({ mode: "system", modeSource: "default", custom: null, lastProxyError: null });
	expect(initial.test).toEqual({ state: "idle", results: [] });

	await unix.networkProxy.set({ mode: "custom", custom: custom() });
	await waitFor(() => web.networkProxy.snapshot.value?.mode === "custom");
	const saved = web.networkProxy.snapshot.value!;
	expect(unix.networkProxy.snapshot.value).toEqual(saved);
	expect(saved).toMatchObject({
		modeSource: "saved",
		custom: { url: "http://proxy.example:8080", username: "alice", hasPassword: true, bypass: ["*.corp.example"] },
		effective: { route: "proxy", source: "saved", proxyUrl: "http://proxy.example:8080" },
	});
	expect(saved.revision).toBeGreaterThan(initial.revision);
	expect(JSON.stringify(saved)).not.toContain(SECRET);

	await web.networkProxy.set({ mode: "direct" });
	await waitFor(() => unix.networkProxy.snapshot.value?.mode === "direct");
	expect(unix.networkProxy.snapshot.value).toMatchObject({
		effective: { route: "direct" },
		custom: { hasPassword: true },
	});

	await web.networkProxy.reset({});
	await waitFor(() => unix.networkProxy.snapshot.value?.modeSource === "default");
	expect(unix.networkProxy.snapshot.value).toMatchObject({ mode: "system", custom: null });
	expect(unix.networkProxy.snapshot.value).toEqual(web.networkProxy.snapshot.value);
});

it("gives a client that connects later the latest state", async () => {
	const { gateway } = await start();
	const first = await connectTestClient(gateway);
	cleanups.push(() => first.close());
	await waitFor(() => !!first.networkProxy.snapshot.value);
	await first.networkProxy.set({ mode: "custom", custom: custom() });

	const late = await connectTestWsClient(gateway);
	cleanups.push(() => late.close());
	await waitFor(() => late.networkProxy.snapshot.value?.mode === "custom");

	expect(late.networkProxy.snapshot.value).toEqual(first.networkProxy.snapshot.value);
});

it("rejects invalid input and leaves the state and its revision unchanged", async () => {
	const { gateway } = await start();
	const client = await connectTestClient(gateway);
	cleanups.push(() => client.close());
	await waitFor(() => !!client.networkProxy.snapshot.value);
	const before = client.networkProxy.snapshot.value!;

	const rejected: Array<[string, Parameters<typeof client.networkProxy.set>[0]]> = [
		["socks address", { mode: "custom", custom: custom({ url: "socks5://127.0.0.1:1080" }) }],
		["address with account", { mode: "custom", custom: custom({ url: "http://user:pw@proxy.example:8080" }) }],
		["bad bypass entry", { mode: "custom", custom: custom({ bypass: ["not a host!!"] }) }],
		["password without account", { mode: "custom", custom: custom({ username: undefined }) }],
		["custom mode without address", { mode: "custom" }],
	];
	for (const [name, input] of rejected) {
		const error = await client.networkProxy.set(input).then(
			() => undefined,
			(failure: unknown) => failure as Error,
		);
		expect(error, name).toBeInstanceOf(Error);
		expect(error!.message, name).toMatch(/NETWORK_PROXY_INVALID/);
		expect(error!.message, name).not.toContain(SECRET);
	}
	await expect(client.networkProxy.set({ mode: "bogus" as never })).rejects.toThrow();
	await new Promise((resolve) => setTimeout(resolve, 50));

	expect(client.networkProxy.snapshot.value).toEqual(before);
});

it.skipIf(IS_WINDOWS || process.getuid?.() === 0)(
	"rejects a save that cannot be stored and leaves the state unchanged",
	async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-network-proxy-blocked-"));
		const locked = join(dir, "locked");
		await mkdir(locked);
		cleanups.push(() => rm(dir, { recursive: true, force: true }));
		// Reading a missing file works, but nothing can be created in the directory.
		await chmod(locked, 0o500);
		cleanups.push(() => chmod(locked, 0o700));
		const { gateway } = await start({ credentialsPath: join(locked, "credentials.json") });
		const client = await connectTestClient(gateway);
		cleanups.push(() => client.close());
		await waitFor(() => !!client.networkProxy.snapshot.value);
		const before = client.networkProxy.snapshot.value!;

		const error = await client.networkProxy.set({ mode: "custom", custom: custom() }).then(
			() => undefined,
			(failure: unknown) => failure as Error,
		);

		expect(error?.message).toMatch(/NETWORK_PROXY_STORAGE/);
		expect(error?.message).not.toContain(SECRET);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(client.networkProxy.snapshot.value).toEqual(before);
	},
);

it("shares a running connectivity test and its result with every client", async () => {
	const target = await origin();
	const { gateway } = await start({ networkProxy: { testTargets: async () => [target.url] } });
	const unix = await connectTestClient(gateway);
	const web = await connectTestWsClient(gateway);
	cleanups.push(
		() => unix.close(),
		() => web.close(),
	);
	await waitFor(() => !!unix.networkProxy.snapshot.value && !!web.networkProxy.snapshot.value);
	await unix.networkProxy.set({ mode: "direct" });
	const states: string[] = [];
	cleanups.push(subscribeState(web.networkProxy.snapshot, (value) => states.push(value.test.state)));

	await unix.networkProxy.test({});
	await waitFor(() => web.networkProxy.snapshot.value?.test.state === "done");

	for (const client of [unix, web]) {
		expect(client.networkProxy.snapshot.value?.test.results).toEqual([
			{ host: target.url.host, via: "direct", ok: true, status: 200, ms: expect.any(Number) },
		]);
	}
	expect(states).toContain("running");

	await web.networkProxy.set({ mode: "system" });
	await waitFor(() => unix.networkProxy.snapshot.value?.test.state === "idle");
	expect(unix.networkProxy.snapshot.value?.test.results).toEqual([]);
});

it("announces a proxy that fails and a system proxy that changes", async () => {
	const system: { value: { https?: string; bypass: string[] } | null } = { value: null };
	const dead = await deadPort();
	const { gateway } = await start({
		networkProxy: {
			readSystem: async () => system.value,
			pollIntervalMs: 20,
			testTargets: async () => [new URL("http://unreachable.test/")],
			testTimeoutMs: 2000,
		},
	});
	const client = await connectTestClient(gateway);
	cleanups.push(() => client.close());
	await waitFor(() => !!client.networkProxy.snapshot.value);
	expect(client.networkProxy.snapshot.value?.effective.source).toBe("none");

	system.value = { https: "http://sys.proxy:7890", bypass: [] };
	await waitFor(() => client.networkProxy.snapshot.value?.effective.source === "system");
	expect(client.networkProxy.snapshot.value?.effective.proxyUrl).toBe("http://sys.proxy:7890");

	await client.networkProxy.set({
		mode: "custom",
		custom: { url: `http://127.0.0.1:${dead}`, password: { kind: "keep" }, bypass: [] },
	});
	await client.networkProxy.test({});
	await waitFor(() => client.networkProxy.snapshot.value?.lastProxyError !== null);

	expect(client.networkProxy.snapshot.value?.lastProxyError).toMatchObject({
		code: "connection-refused",
		host: `127.0.0.1:${dead}`,
	});
	expect(client.networkProxy.snapshot.value?.test.results[0]).toMatchObject({ via: "proxy", ok: false });
});
