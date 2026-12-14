import { expect, it } from "vitest";
import {
	BUILTIN_BYPASS,
	type BypassRule,
	builtinBypass,
	bypassMatches,
	isNetworkProxyMode,
	maskProxyUrl,
	NETWORK_PROXY_LIMITS,
	NETWORK_PROXY_MODES,
	networkProxyProblemMessage,
	parseBypassEntry,
	parseBypassList,
	parseProxyUrl,
	validateCustomInput,
} from "../src/network-proxy-mode.ts";

const rule = (entry: string, options?: { allowLocal?: boolean }): BypassRule => {
	const parsed = parseBypassEntry(entry, options);
	if (!parsed) throw new Error(`not parsed: ${entry}`);
	return parsed;
};

const hit = (entry: string, host: string, port = 443) => bypassMatches(rule(entry), host, port);

it("has exactly the three modes", () => {
	expect(NETWORK_PROXY_MODES).toEqual(["system", "direct", "custom"]);
	for (const mode of NETWORK_PROXY_MODES) expect(isNetworkProxyMode(mode)).toBe(true);
	for (const bad of ["auto", "SYSTEM", "", null, undefined, 1]) expect(isNetworkProxyMode(bad)).toBe(false);
});

it("accepts only http(s) proxy addresses without credentials or paths", () => {
	expect(parseProxyUrl("http://127.0.0.1:7890")).toEqual({
		ok: true,
		value: { url: "http://127.0.0.1:7890", protocol: "http:", hostname: "127.0.0.1", port: 7890 },
	});
	expect(parseProxyUrl(" https://Proxy.Example ")).toMatchObject({
		ok: true,
		value: { url: "https://proxy.example", port: 443 },
	});
	expect(parseProxyUrl("http://proxy.example/")).toMatchObject({ ok: true });
	expect(parseProxyUrl("http://[::1]:8080")).toMatchObject({ ok: true, value: { hostname: "[::1]", port: 8080 } });
	expect(parseProxyUrl("")).toEqual({ ok: false, problem: "empty" });
	expect(parseProxyUrl("   ")).toEqual({ ok: false, problem: "empty" });
	expect(parseProxyUrl("socks5://127.0.0.1:1080")).toEqual({ ok: false, problem: "protocol" });
	expect(parseProxyUrl("ftp://host")).toEqual({ ok: false, problem: "protocol" });
	expect(parseProxyUrl("localhost:7890")).toEqual({ ok: false, problem: "protocol" });
	expect(parseProxyUrl("127.0.0.1:7890")).toEqual({ ok: false, problem: "invalid" });
	expect(parseProxyUrl("http://user:pass@host:8080")).toEqual({ ok: false, problem: "credentials" });
	expect(parseProxyUrl("http://user@host:8080")).toEqual({ ok: false, problem: "credentials" });
	expect(parseProxyUrl("http://host:8080/path")).toEqual({ ok: false, problem: "path" });
	expect(parseProxyUrl("http://host:8080?x=1")).toEqual({ ok: false, problem: "path" });
	expect(parseProxyUrl("http://127.0.0.1:0")).toEqual({ ok: false, problem: "invalid" });
});

it("masks credentials, path and query", () => {
	expect(maskProxyUrl("http://user:pass@proxy.example:8080/x?y=1")).toBe("http://proxy.example:8080");
	expect(maskProxyUrl("https://proxy.example")).toBe("https://proxy.example");
	expect(maskProxyUrl("not a url")).toBeUndefined();
});

it("matches a domain and its subdomains, or only subdomains with a wildcard", () => {
	for (const entry of ["corp.example", ".corp.example"]) {
		expect(hit(entry, "corp.example")).toBe(true);
		expect(hit(entry, "api.corp.example")).toBe(true);
		expect(hit(entry, "notcorp.example")).toBe(false);
		expect(hit(entry, "corp.example.evil.test")).toBe(false);
	}
	expect(hit("*.corp.example", "api.corp.example")).toBe(true);
	expect(hit("*.corp.example", "a.b.corp.example")).toBe(true);
	expect(hit("*.corp.example", "corp.example")).toBe(false);
});

it("matches everything with a star, optionally on one port", () => {
	expect(hit("*", "anything.test")).toBe(true);
	expect(hit("*:8443", "anything.test", 8443)).toBe(true);
	expect(hit("*:8443", "anything.test", 443)).toBe(false);
});

it("matches IP literals and IPv4 CIDR ranges", () => {
	expect(hit("203.0.113.7", "203.0.113.7")).toBe(true);
	expect(hit("203.0.113.7", "203.0.113.8")).toBe(false);
	expect(hit("10.0.0.0/8", "10.2.3.4", 80)).toBe(true);
	expect(hit("10.0.0.0/8", "11.0.0.1", 80)).toBe(false);
	expect(hit("192.168.1.0/24", "192.168.1.200")).toBe(true);
	expect(hit("192.168.1.0/24", "192.168.2.1")).toBe(false);
	expect(hit("0.0.0.0/0", "8.8.8.8")).toBe(true);
	expect(hit("10.0.0.1/32", "10.0.0.1")).toBe(true);
	expect(hit("10.0.0.1/32", "10.0.0.2")).toBe(false);
	// A CIDR never matches a domain name.
	expect(hit("10.0.0.0/8", "ten.example")).toBe(false);
	expect(hit("::1", "[::1]")).toBe(true);
	expect(hit("[::1]:8080", "[::1]", 8080)).toBe(true);
	expect(hit("[::1]:8080", "[::1]", 80)).toBe(false);
	expect(hit("2001:db8::1", "[2001:db8::1]")).toBe(true);
});

it("restricts an entry to its port", () => {
	expect(hit("internal.example:8443", "internal.example", 8443)).toBe(true);
	expect(hit("internal.example:8443", "internal.example", 443)).toBe(false);
	expect(hit("internal.example:8443", "api.internal.example", 8443)).toBe(true);
});

it("ignores case and a trailing dot in an entry", () => {
	expect(hit("Corp.Example.", "corp.example")).toBe(true);
	expect(parseBypassList("Corp.Example").entries[0]?.entry).toBe("corp.example");
});

it("rejects entries it cannot understand", () => {
	for (const bad of [
		"10.0.0.0/99",
		"10.0.0.0/-1",
		"999.1.1.1",
		"exa mple.com",
		"a/b",
		"http://x.test",
		"host:0",
		"host:99999",
		"*.",
		"::1/64",
		"*.10.0.0.1",
		".127.0.0.1",
		".::1",
		"u@host",
		"<local>",
	]) {
		expect(parseBypassEntry(bad), bad).toBeUndefined();
	}
});

it("accepts the abbreviations operating systems write", () => {
	// macOS writes 169.254/16.
	expect(hit("169.254/16", "169.254.10.20")).toBe(true);
	expect(hit("169.254/16", "169.253.0.1")).toBe(false);
	expect(hit("192.168/16", "192.168.5.5")).toBe(true);
	// Windows <local> is the names without a dot, and only for system-provided lists.
	expect(parseBypassEntry("<local>")).toBeUndefined();
	const local = rule("<local>", { allowLocal: true });
	expect(bypassMatches(local, "intranet", 80)).toBe(true);
	expect(bypassMatches(local, "corp.example", 80)).toBe(false);
	expect(bypassMatches(local, "[::1]", 80)).toBe(false);
});

it("splits a list on commas, spaces and newlines, deduplicates and reports invalid entries", () => {
	const parsed = parseBypassList("a.test, b.test\n  10.0.0.0/8\tA.TEST ,,bad/entry");
	expect(parsed.entries.map((item) => item.entry)).toEqual(["a.test", "b.test", "10.0.0.0/8"]);
	expect(parsed.invalid).toEqual(["bad/entry"]);
	expect(parseBypassList(["a.test,b.test", "c.test"]).entries.map((item) => item.entry)).toEqual([
		"a.test",
		"b.test",
		"c.test",
	]);
	expect(parseBypassList("")).toEqual({ entries: [], invalid: [] });
});

it("always bypasses loopback targets", () => {
	expect(builtinBypass().map((item) => item.entry)).toEqual([...BUILTIN_BYPASS]);
	const matches = (host: string) => builtinBypass().some((item) => bypassMatches(item.rule, host, 80));
	for (const host of ["localhost", "api.localhost", "127.0.0.1", "127.9.9.9", "[::1]"])
		expect(matches(host), host).toBe(true);
	for (const host of ["example.com", "128.0.0.1", "localhost.example"]) expect(matches(host), host).toBe(false);
});

const custom = (patch: Partial<Parameters<typeof validateCustomInput>[0]> = {}) =>
	validateCustomInput({ url: "http://127.0.0.1:7890", password: { kind: "keep" }, bypass: [], ...patch });

it("validates the custom form input", () => {
	const ok = custom({
		username: " me ",
		bypass: ["*.corp.example", "10.0.0.0/8"],
		password: { kind: "set", value: "pw" },
	});
	expect(ok).toMatchObject({ ok: true, value: { username: "me", bypass: ["*.corp.example", "10.0.0.0/8"] } });
	expect(custom({ username: "" })).toMatchObject({ ok: true, value: { username: undefined } });

	expect(custom({ url: "socks5://127.0.0.1:1080" })).toEqual({
		ok: false,
		problem: { code: "url", detail: "protocol" },
	});
	expect(custom({ url: "" })).toEqual({ ok: false, problem: { code: "url", detail: "empty" } });
	expect(custom({ url: "http://user:pass@host:8080" })).toEqual({
		ok: false,
		problem: { code: "url", detail: "credentials" },
	});
	expect(custom({ username: "a:b" })).toEqual({ ok: false, problem: { code: "username" } });
	expect(custom({ password: { kind: "set", value: "pw" } })).toEqual({ ok: false, problem: { code: "username" } });
	expect(custom({ username: "me", password: { kind: "set", value: "" } })).toEqual({
		ok: false,
		problem: { code: "password" },
	});
	expect(custom({ bypass: ["10.0.0.0/99"] })).toEqual({
		ok: false,
		problem: { code: "bypass", detail: "10.0.0.0/99" },
	});
	expect(
		custom({ bypass: Array.from({ length: NETWORK_PROXY_LIMITS.bypassEntries + 1 }, (_, i) => `h${i}.test`) }),
	).toEqual({
		ok: false,
		problem: { code: "bypass-count" },
	});
});

it("never puts a password into an error message", () => {
	const secret = "s3cret-pw";
	const result = custom({
		url: `http://me:${secret}@host:8080`,
		username: "me",
		password: { kind: "set", value: secret },
	});
	expect(result.ok).toBe(false);
	if (!result.ok) expect(networkProxyProblemMessage(result.problem)).not.toContain(secret);
	expect(networkProxyProblemMessage({ code: "url", detail: "protocol" })).toMatch(/http:\/\/ or https:\/\//);
});
