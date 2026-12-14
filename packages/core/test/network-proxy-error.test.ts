import { expect, it } from "vitest";
import { classifyNetworkError } from "../src/network-proxy-error.ts";

const coded = (code: string, name = "Error", message = "x"): Error => Object.assign(new Error(message), { name, code });

const wrapped = (cause: unknown): Error => {
	const error = new TypeError("fetch failed");
	error.cause = cause;
	return error;
};

it("reads the cause chain of a failed fetch", () => {
	expect(classifyNetworkError(wrapped(coded("ECONNREFUSED")), true)).toEqual({
		code: "connection-refused",
		proxy: true,
	});
	expect(classifyNetworkError(wrapped(coded("ECONNREFUSED")), false)).toEqual({
		code: "connection-refused",
		proxy: false,
	});
});

it("tells a refused tunnel apart from a proxy that wants credentials", () => {
	const tunnel = (status: number) =>
		coded("UND_ERR_ABORTED", "AbortError", `Proxy response (${status}) !== 200 when HTTP Tunneling`);
	expect(classifyNetworkError(wrapped(wrapped(tunnel(407))), true)).toEqual({ code: "proxy-auth", proxy: true });
	expect(classifyNetworkError(wrapped(tunnel(502)), true)).toEqual({ code: "proxy-unreachable", proxy: true });
	expect(classifyNetworkError(tunnel(403), true)).toEqual({ code: "proxy-unreachable", proxy: true });
});

it("maps name resolution, connect timeouts and a dropped proxy connection", () => {
	expect(classifyNetworkError(coded("ENOTFOUND"), true)).toEqual({ code: "dns", proxy: true });
	expect(classifyNetworkError(coded("EAI_AGAIN"), false)).toEqual({ code: "dns", proxy: false });
	expect(classifyNetworkError(coded("UND_ERR_CONNECT_TIMEOUT"), true)).toEqual({ code: "timeout", proxy: true });
	expect(classifyNetworkError(coded("UND_ERR_PRX_CONN", "ProxyConnectionError"), true)).toEqual({
		code: "proxy-unreachable",
		proxy: true,
	});
});

it("does not blame the proxy for slow responses, resets or a client-side timeout", () => {
	expect(classifyNetworkError(coded("UND_ERR_HEADERS_TIMEOUT"), true)).toEqual({ code: "timeout", proxy: false });
	expect(classifyNetworkError(coded("UND_ERR_BODY_TIMEOUT"), true)).toEqual({ code: "timeout", proxy: false });
	expect(classifyNetworkError(coded("ECONNRESET"), true)).toEqual({ code: "proxy-unreachable", proxy: false });
	expect(classifyNetworkError(coded("ECONNRESET"), false)).toEqual({ code: "unknown", proxy: false });
	expect(classifyNetworkError(new DOMException("timed out", "TimeoutError"), true)).toEqual({
		code: "timeout",
		proxy: false,
	});
});

it("separates certificate problems from proxy problems", () => {
	for (const code of [
		"CERT_HAS_EXPIRED",
		"DEPTH_ZERO_SELF_SIGNED_CERT",
		"ERR_TLS_CERT_ALTNAME_INVALID",
		"ERR_SSL_WRONG_VERSION_NUMBER",
	]) {
		expect(classifyNetworkError(wrapped(coded(code)), true)).toEqual({ code: "tls", proxy: false });
	}
	expect(classifyNetworkError(coded("UND_ERR_PRX_TLS", "SecureProxyConnectionError"), true)).toEqual({
		code: "tls",
		proxy: true,
	});
});

it("looks inside an AggregateError from a dual-stack connect", () => {
	const aggregate = new AggregateError([coded("ECONNREFUSED"), coded("ECONNREFUSED")], "all addresses failed");
	expect(classifyNetworkError(wrapped(aggregate), true)).toEqual({ code: "connection-refused", proxy: true });

	const dualStackDirect = new AggregateError([coded("ENETUNREACH"), coded("ECONNREFUSED")], "all addresses failed");
	expect(classifyNetworkError(wrapped(dualStackDirect), false)).toEqual({ code: "connection-refused", proxy: false });
});

it("answers unknown for anything else, without echoing the message", () => {
	const result = classifyNetworkError(new Error("boom http://user:secret@proxy:8080"), true);
	expect(result).toEqual({ code: "unknown", proxy: false });
	expect(JSON.stringify(result)).not.toContain("secret");
	expect(classifyNetworkError("text", true)).toEqual({ code: "unknown", proxy: false });
	expect(classifyNetworkError(undefined, true)).toEqual({ code: "unknown", proxy: false });
});

it("stops at a cyclic cause chain", () => {
	const a = new Error("a");
	const b = new Error("b");
	a.cause = b;
	b.cause = a;
	expect(classifyNetworkError(a, true)).toEqual({ code: "unknown", proxy: false });
});
