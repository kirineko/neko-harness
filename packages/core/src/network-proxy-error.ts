/**
 * Maps the errors undici and Node raise into the closed `ProxyErrorCode` set, and says whether a failure sits on the
 * link to the proxy. One mapping serves the dispatcher's "last proxy error" and the connectivity test. It reads codes
 * and shapes only, so the result never carries a message that could hold an address or credentials.
 */

import type { ProxyErrorCode } from "./network-proxy-mode.ts";

export type ClassifiedNetworkError = {
	readonly code: ProxyErrorCode;
	/** The failure is between us and the proxy (or in the tunnel set-up), not in the destination or a client abort. */
	readonly proxy: boolean;
};

const UNKNOWN: ClassifiedNetworkError = { code: "unknown", proxy: false };

/** Depth limit for walking `cause` / `errors`; real chains are three or four deep. */
const MAX_DEPTH = 6;

/** undici reports a refused tunnel as this message; the status code is the only place the proxy's answer survives. */
const TUNNEL_REFUSED = /^Proxy response \((\d{3})\) !== 200 when HTTP Tunneling$/;

const TLS_CODES = new Set([
	"CERT_HAS_EXPIRED",
	"CERT_NOT_YET_VALID",
	"CERT_REVOKED",
	"DEPTH_ZERO_SELF_SIGNED_CERT",
	"SELF_SIGNED_CERT_IN_CHAIN",
	"UNABLE_TO_GET_ISSUER_CERT",
	"UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
	"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
	"ERR_TLS_CERT_ALTNAME_INVALID",
	"HOSTNAME_MISMATCH",
]);

/**
 * Classifies a failed request. `viaProxy` says the request was routed through a proxy: socket errors then belong to
 * the proxy link, because the proxy makes the connection to the destination itself.
 */
export function classifyNetworkError(error: unknown, viaProxy: boolean): ClassifiedNetworkError {
	return walk(error, viaProxy, 0) ?? UNKNOWN;
}

type NodeLike = {
	readonly name?: unknown;
	readonly code?: unknown;
	readonly message?: unknown;
	readonly cause?: unknown;
	readonly errors?: unknown;
};

/** Walks `cause` and every member of an `AggregateError` (dual-stack connects), preferring a specific error code. */
function walk(node: unknown, viaProxy: boolean, depth: number): ClassifiedNetworkError | undefined {
	if (depth >= MAX_DEPTH || typeof node !== "object" || node === null) return undefined;
	const item = node as NodeLike;
	const found = classifyNode(item, viaProxy);
	if (found) return found;
	if (item.cause !== undefined) {
		const fromCause = walk(item.cause, viaProxy, depth + 1);
		if (fromCause) return fromCause;
	}
	if (Array.isArray(item.errors)) {
		let fallback: ClassifiedNetworkError | undefined;
		for (const child of item.errors) {
			const fromChild = walk(child, viaProxy, depth + 1);
			if (!fromChild) continue;
			if (fromChild.code !== "unknown") return fromChild;
			fallback ??= fromChild;
		}
		if (fallback) return fallback;
	}
	return undefined;
}

function classifyNode(node: NodeLike, viaProxy: boolean): ClassifiedNetworkError | undefined {
	const message = typeof node.message === "string" ? node.message : "";
	const refused = TUNNEL_REFUSED.exec(message);
	if (refused) return { code: refused[1] === "407" ? "proxy-auth" : "proxy-unreachable", proxy: true };

	if (node.name === "TimeoutError") return { code: "timeout", proxy: false };

	const code = typeof node.code === "string" ? node.code : "";
	if (TLS_CODES.has(code) || code.startsWith("ERR_SSL_")) return { code: "tls", proxy: false };
	switch (code) {
		case "ECONNREFUSED":
			return { code: "connection-refused", proxy: viaProxy };
		case "ENOTFOUND":
		case "EAI_AGAIN":
		case "EAI_FAIL":
			return { code: "dns", proxy: viaProxy };
		case "ETIMEDOUT":
		case "UND_ERR_CONNECT_TIMEOUT":
			return { code: "timeout", proxy: viaProxy };
		case "UND_ERR_HEADERS_TIMEOUT":
		case "UND_ERR_BODY_TIMEOUT":
			return { code: "timeout", proxy: false };
		case "UND_ERR_PRX_TLS":
			return { code: "tls", proxy: true };
		case "UND_ERR_PRX_CONN":
		case "EHOSTUNREACH":
		case "ENETUNREACH":
			return viaProxy ? { code: "proxy-unreachable", proxy: true } : UNKNOWN;
		case "ECONNRESET":
		case "EPIPE":
		case "UND_ERR_SOCKET":
			// A reset can come from either end of an established tunnel, so it is not pinned on the proxy.
			return viaProxy ? { code: "proxy-unreachable", proxy: false } : UNKNOWN;
		default:
			return undefined;
	}
}
