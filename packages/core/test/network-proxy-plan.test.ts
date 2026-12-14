import { expect, it } from "vitest";
import {
	describePlan,
	type ProxyPlan,
	type ResolveProxyInput,
	resolveProxyPlan,
	routeFor,
	type SystemProxyInfo,
	samePlan,
} from "../src/network-proxy-plan.ts";

const resolve = (patch: Partial<ResolveProxyInput> = {}): ProxyPlan =>
	resolveProxyPlan({ mode: "system", env: {}, system: null, ...patch });

const route = (plan: ProxyPlan, target: string) => routeFor(target, plan);
const systemInfo = (patch: Partial<SystemProxyInfo> = {}): SystemProxyInfo => ({ bypass: [], ...patch });

it("prefers the environment over the system proxy, and the system proxy over nothing", () => {
	const system = systemInfo({ http: "http://127.0.0.1:1082", https: "http://127.0.0.1:1082", bypass: ["*.local"] });
	const env = resolve({ env: { HTTPS_PROXY: "http://env.proxy:3128" }, system });
	expect(env.source).toBe("environment");
	expect(env.https?.url).toBe("http://env.proxy:3128");

	const sys = resolve({ system });
	expect(sys.source).toBe("system");
	expect(sys.https?.url).toBe("http://127.0.0.1:1082");
	expect(sys.bypass.map((b) => b.entry)).toContain("*.local");

	for (const none of [resolve(), resolve({ system: systemInfo() })]) {
		expect(none.source).toBe("none");
		expect(none.http).toBeUndefined();
		expect(none.https).toBeUndefined();
	}
});

it("falls back from HTTPS_PROXY to HTTP_PROXY but not the other way round", () => {
	const onlyHttp = resolve({ env: { HTTP_PROXY: "http://p:1" } });
	expect(onlyHttp.http?.url).toBe("http://p:1");
	expect(onlyHttp.https?.url).toBe("http://p:1");

	const onlyHttps = resolve({ env: { HTTPS_PROXY: "http://p:2" } });
	expect(onlyHttps.https?.url).toBe("http://p:2");
	expect(onlyHttps.http).toBeUndefined();
	expect(route(onlyHttps, "http://upstream.test/").route).toBe("direct");
	expect(route(onlyHttps, "https://upstream.test/").route).toBe("proxy");

	const both = resolve({ env: { http_proxy: "http://a:1", https_proxy: "http://b:2" } });
	expect(both.http?.url).toBe("http://a:1");
	expect(both.https?.url).toBe("http://b:2");
	expect(describePlan(both)).toMatchObject({ proxyUrl: "http://b:2", httpProxyUrl: "http://a:1" });
});

it("reads a lower-case variable first and ignores empty values", () => {
	expect(resolve({ env: { https_proxy: "http://low:1", HTTPS_PROXY: "http://up:2" } }).https?.url).toBe("http://low:1");
	expect(resolve({ env: { HTTPS_PROXY: "  ", HTTP_PROXY: "" } }).source).toBe("none");
});

it("accepts an address without a scheme, as curl does", () => {
	expect(resolve({ env: { HTTPS_PROXY: "127.0.0.1:7890" } }).https?.url).toBe("http://127.0.0.1:7890");
});

it("ignores the environment and the system in direct mode", () => {
	const plan = resolve({
		mode: "direct",
		env: { HTTPS_PROXY: "http://env:1" },
		system: systemInfo({ https: "http://sys:2" }),
	});
	expect(plan).toMatchObject({ source: "saved" });
	expect(plan.https).toBeUndefined();
	expect(route(plan, "https://upstream.test/")).toEqual({ route: "direct", reason: "no-proxy" });
});

it("uses the saved address, credentials and bypass list in custom mode", () => {
	const plan = resolve({
		mode: "custom",
		env: { HTTPS_PROXY: "http://env:1" },
		custom: {
			url: "http://127.0.0.1:7890",
			auth: { username: "me", password: "pw" },
			bypass: ["*.corp.example", "10.0.0.0/8"],
		},
	});
	expect(plan.source).toBe("saved");
	expect(plan.https).toEqual({ url: "http://127.0.0.1:7890", auth: { username: "me", password: "pw" } });
	expect(route(plan, "https://api.openai.example/v1").route).toBe("proxy");
	expect(route(plan, "https://api.corp.example/v1")).toEqual({ route: "direct", reason: "bypass" });
	expect(route(plan, "http://10.2.3.4/")).toEqual({ route: "direct", reason: "bypass" });
});

it("never proxies loopback targets, in any mode", () => {
	const custom = { url: "http://127.0.0.1:7890", bypass: [] };
	const plans = [
		resolve({ mode: "custom", custom }),
		resolve({ env: { HTTPS_PROXY: "http://p:1", HTTP_PROXY: "http://p:1" } }),
		resolve({ system: systemInfo({ http: "http://p:1", https: "http://p:1" }) }),
	];
	for (const plan of plans) {
		for (const target of [
			"http://localhost:11434/",
			"http://127.0.0.1:8000/",
			"https://[::1]:8443/",
			"http://api.localhost/",
		]) {
			expect(route(plan, target), target).toEqual({ route: "direct", reason: "bypass" });
		}
		expect(route(plan, "https://upstream.test/").route).toBe("proxy");
	}
});

it("keeps loopback bypass even if a list says otherwise or is empty", () => {
	const plan = resolve({ mode: "custom", custom: { url: "http://p:1", bypass: [] } });
	expect(plan.bypass.filter((b) => b.origin === "builtin").map((b) => b.entry)).toEqual([
		"localhost",
		"*.localhost",
		"127.0.0.0/8",
		"::1",
	]);
});

it("treats a trailing dot and the default port like the plain host", () => {
	const plan = resolve({
		mode: "custom",
		custom: { url: "http://p:1", bypass: ["corp.example", "internal.example:8443"] },
	});
	expect(route(plan, "https://corp.example./x").route).toBe("direct");
	expect(route(plan, "https://internal.example:8443/").route).toBe("direct");
	expect(route(plan, "https://internal.example/").route).toBe("proxy");
	expect(route(plan, "https://internal.example:443/").route).toBe("proxy");
});

it("uses the environment's NO_PROXY with the environment proxy, not the system exceptions", () => {
	const plan = resolve({
		env: { HTTPS_PROXY: "http://p:1", NO_PROXY: "skip.test, 192.168.0.0/16" },
		system: systemInfo({ https: "http://sys:1", bypass: ["from-system.test"] }),
	});
	expect(route(plan, "https://api.skip.test/").route).toBe("direct");
	expect(route(plan, "https://192.168.4.4/").route).toBe("direct");
	expect(route(plan, "https://from-system.test/").route).toBe("proxy");
});

it("reads the system exception list leniently", () => {
	const plan = resolve({
		system: systemInfo({
			http: "http://sys:1",
			https: "http://sys:1",
			bypass: ["*.local", "169.254/16", "192.168.0.0/16", "<local>", "bad/entry", ""],
		}),
	});
	expect(plan.bypass.map((b) => b.entry)).toEqual(
		expect.arrayContaining(["*.local", "169.254/16", "192.168.0.0/16", "<local>"]),
	);
	expect(plan.bypass.map((b) => b.entry)).not.toContain("bad/entry");
	expect(route(plan, "https://printer.local/").route).toBe("direct");
	expect(route(plan, "http://169.254.1.1/").route).toBe("direct");
	expect(route(plan, "http://intranet/").route).toBe("direct");
	expect(route(plan, "https://example.com/").route).toBe("proxy");
});

it("strips credentials from addresses before they reach the status", () => {
	const plan = resolve({ env: { HTTPS_PROXY: "http://user:p%40ss@proxy.example:8080" } });
	expect(plan.https).toEqual({ url: "http://proxy.example:8080", auth: { username: "user", password: "p@ss" } });
	const shown = JSON.stringify(describePlan(plan));
	expect(shown).toContain("http://proxy.example:8080");
	expect(shown).not.toContain("user");
	expect(shown).not.toContain("p@ss");
	expect(shown).not.toContain("p%40ss");

	const passwordOnly = resolve({ env: { HTTPS_PROXY: "http://:token123@proxy.example:8080" } });
	expect(passwordOnly.https).toEqual({
		url: "http://proxy.example:8080",
		auth: { username: "", password: "token123" },
	});
	expect(JSON.stringify(describePlan(passwordOnly))).not.toContain("token123");
});

it("reports SOCKS and PAC instead of using them", () => {
	const socksEnv = resolve({ env: { HTTPS_PROXY: "socks5://127.0.0.1:1080" } });
	expect(socksEnv).toMatchObject({ source: "none", unsupported: "socks" });
	expect(route(socksEnv, "https://upstream.test/").route).toBe("direct");

	const socksEnvOverSystem = resolve({
		env: { HTTPS_PROXY: "socks5://127.0.0.1:1080" },
		system: systemInfo({ http: "http://sys:1", https: "http://sys:1" }),
	});
	expect(socksEnvOverSystem).toMatchObject({ source: "none", unsupported: "socks" });
	expect(socksEnvOverSystem.https).toBeUndefined();

	const onlySocks = resolve({ system: systemInfo({ unsupported: "socks" }) });
	expect(onlySocks).toMatchObject({ source: "none", unsupported: "socks" });
	const pac = resolve({ system: systemInfo({ unsupported: "pac" }) });
	expect(describePlan(pac)).toMatchObject({ route: "direct", source: "none", unsupported: "pac" });

	const mixed = resolve({ system: systemInfo({ http: "http://sys:1", https: "http://sys:1", unsupported: "socks" }) });
	expect(mixed.source).toBe("system");
	expect(mixed.unsupported).toBeUndefined();
});

it("never proxies anything that is not http(s)", () => {
	const plan = resolve({ env: { HTTPS_PROXY: "http://p:1" } });
	expect(route(plan, "ws://upstream.test/")).toEqual({ route: "direct", reason: "not-http" });
	expect(route(plan, "not a url")).toEqual({ route: "direct", reason: "not-http" });
});

it("describes the plan for the status view", () => {
	const plan = resolve({ mode: "custom", custom: { url: "http://127.0.0.1:7890", bypass: ["corp.example"] } });
	expect(describePlan(plan)).toEqual({
		route: "proxy",
		source: "saved",
		proxyUrl: "http://127.0.0.1:7890",
		bypass: [
			{ entry: "localhost", origin: "builtin" },
			{ entry: "*.localhost", origin: "builtin" },
			{ entry: "127.0.0.0/8", origin: "builtin" },
			{ entry: "::1", origin: "builtin" },
			{ entry: "corp.example", origin: "saved" },
		],
	});
	expect(describePlan(resolve())).toMatchObject({ route: "direct", source: "none" });
});

it("compares plans field by field", () => {
	const make = () => resolve({ env: { HTTPS_PROXY: "http://u:p@proxy:1", NO_PROXY: "a.test" } });
	expect(samePlan(make(), make())).toBe(true);
	expect(samePlan(make(), resolve({ env: { HTTPS_PROXY: "http://u:p@proxy:1", NO_PROXY: "b.test" } }))).toBe(false);
	expect(samePlan(make(), resolve({ env: { HTTPS_PROXY: "http://u:other@proxy:1", NO_PROXY: "a.test" } }))).toBe(false);
	expect(samePlan(make(), resolve())).toBe(false);
});

it("bounds the bypass entries that the environment or the system supplies", () => {
	const many = Array.from({ length: 1500 }, (_, i) => `h${i}.test`).join(",");
	const tooLong = `${"a".repeat(250)}.example`;
	const fromEnv = resolve({ env: { HTTPS_PROXY: "http://p:1", NO_PROXY: `${tooLong},${many}` } });
	const entries = fromEnv.bypass.filter((item) => item.origin === "environment");
	expect(entries).toHaveLength(1000);
	expect(entries.map((item) => item.entry)).not.toContain(tooLong);
	expect(fromEnv.bypass.some((item) => item.origin === "builtin")).toBe(true);

	const saved = resolve({
		mode: "custom",
		custom: { url: "http://p:1", bypass: Array.from({ length: 200 }, (_, i) => `s${i}.test`) },
	});
	expect(saved.bypass.filter((item) => item.origin === "saved")).toHaveLength(200);
});
