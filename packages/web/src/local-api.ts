import { randomBytes, timingSafeEqual } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, isAbsolute } from "node:path";
import { isChordError } from "@earendil-works/chord";
import { installedVersion } from "@neko-harness/core/application-updates";
import { ApplicationProtocolError, RUNNING_VERSION } from "@neko-harness/core/application-version";
import { connectNekoGateway, readGatewayPortFile } from "@neko-harness/gateway/host-client";
import type { GatewayHandle } from "./gateway-spawn.ts";
import {
	createMobileAdminCaller,
	GatewayUnsupportedError,
	MobileAdminAbortedError,
	type MobileAdminCaller,
	MobileAdminTimeoutError,
} from "./mobile-admin.ts";
import { isOpenTargetId, OpenError, type OpenService } from "./open-target.ts";

/**
 * 与传输层无关的本机管理接口路由器：同时服务回环 HTTP（neko web）与桌面主进程内存调用（neko-app://app）。
 * 覆盖 /api/info、/api/local/session、/api/open 与 /api/mobile/*，在副作用前完成同源与 CSRF 守卫。
 */

export const DESKTOP_APP_ORIGIN = "neko-app://app";

const LOCAL_BODY_LIMIT_BYTES = 4096;
const MAX_PATH_LENGTH = 4096;

// biome-ignore lint/suspicious/noControlCharactersInRegex: 拒绝路径中的控制字符。
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isLoopback(address: string): boolean {
	return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

const MOBILE_WRITE_ROUTES: Readonly<Record<string, string>> = {
	"/api/mobile/enable": "enable",
	"/api/mobile/disable": "disable",
	"/api/mobile/pairing": "createPairing",
	"/api/mobile/pairing/cancel": "cancelPairing",
	"/api/mobile/revoke": "revoke",
	"/api/mobile/certificate/regenerate": "regenerateCertificate",
};

const MOBILE_READ_ROUTES: Readonly<Record<string, string>> = {
	"/api/mobile/state": "status",
};

export type LocalApiRequest = {
	readonly method: string;
	readonly pathname: string;
	readonly headers: Readonly<Record<string, string | undefined>>;
	readonly remoteAddress?: string;
	/** 当由桌面主进程特权协议处理器直接转发时传入受信任源（如 neko-app://app）。 */
	readonly trustedDesktopOrigin?: string;
	readBody(limit: number): Promise<{ readonly body: string; readonly oversize: boolean }>;
};

export type LocalApiResponse = {
	readonly status: number;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
};

export type LocalOriginPolicy = {
	readonly allowedHosts: readonly string[];
	readonly trustedDesktopOrigin?: string;
};

export type LocalApiContext = {
	readonly csrf: string;
	readonly allowedHosts: readonly string[];
	/** 桌面特权源（启用时仅接受来自该受信任特权源的进程内调用，替代回环 socket/Host 校验）。 */
	readonly trustedDesktopOrigin?: string;
	readonly gateway: GatewayHandle | null;
	/** 桌面端外部网关协议不兼容导致未取得句柄时为 true。 */
	readonly gatewayIncompatible?: boolean;
	/** 桌面端网关启动失败且非协议不兼容时的可读错误摘要。 */
	readonly gatewayError?: string;
	/** 无法连接或未取得网关句柄时的已知外部地址/身份。 */
	readonly fallbackWsUrl?: string;
	readonly fallbackServerId?: string;
	readonly workspaceRoot: string;
	readonly storagePath: string;
	readonly versionOptions?: { readonly runningVersion?: string; readonly manifest?: string };
	readonly mobileCaller: MobileAdminCaller | null;
	readonly openService: OpenService;
	/** 测试可注入的探活实现；缺省直连 connectNekoGateway。 */
	readonly probeProtocol?: (wsUrl: string, serverId: string) => Promise<boolean>;
};

function jsonResponse(status: number, body: unknown): LocalApiResponse {
	return {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
		},
		body: JSON.stringify(body),
	};
}

function textResponse(status: number, body: string): LocalApiResponse {
	return {
		status,
		headers: {
			"content-type": "text/plain; charset=utf-8",
			"cache-control": "no-store",
		},
		body,
	};
}

function headerValue(headers: Readonly<Record<string, string | undefined>>, name: string): string | undefined {
	const direct = headers[name];
	if (direct !== undefined) return direct;
	const lower = name.toLowerCase();
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === lower) return value;
	}
	return undefined;
}

/** 校验回环 HTTP 或桌面受信任特权源；不通过时返回 403 响应。 */
export function checkLocalRequestOrigin(
	request: LocalApiRequest,
	policy: LocalOriginPolicy,
	deniedPeerMessage: string,
): LocalApiResponse | null {
	if (policy.trustedDesktopOrigin !== undefined) {
		if (request.trustedDesktopOrigin !== policy.trustedDesktopOrigin) {
			return jsonResponse(403, { code: "forbidden", message: deniedPeerMessage });
		}
		const origin = headerValue(request.headers, "origin");
		if (origin !== undefined && origin !== "" && origin !== policy.trustedDesktopOrigin) {
			return jsonResponse(403, { code: "forbidden", message: "origin is not allowed" });
		}
		const fetchSite = headerValue(request.headers, "sec-fetch-site");
		if (fetchSite !== undefined && fetchSite !== "" && fetchSite !== "same-origin") {
			return jsonResponse(403, { code: "forbidden", message: "cross-site requests are not allowed" });
		}
		return null;
	}

	if (!isLoopback(request.remoteAddress ?? "")) {
		return jsonResponse(403, { code: "forbidden", message: deniedPeerMessage });
	}
	const host = (headerValue(request.headers, "host") ?? "").toLowerCase();
	if (!policy.allowedHosts.includes(host)) {
		return jsonResponse(403, { code: "forbidden", message: "host is not allowed" });
	}
	const origin = headerValue(request.headers, "origin");
	if (origin !== undefined) {
		let sameOrigin = false;
		try {
			const parsed = new URL(origin);
			sameOrigin = parsed.protocol === "http:" && policy.allowedHosts.includes(parsed.host.toLowerCase());
		} catch {
			sameOrigin = false;
		}
		if (!sameOrigin) {
			return jsonResponse(403, { code: "forbidden", message: "origin is not allowed" });
		}
	}
	const fetchSite = headerValue(request.headers, "sec-fetch-site");
	if (fetchSite !== undefined && fetchSite !== "same-origin") {
		return jsonResponse(403, { code: "forbidden", message: "cross-site requests are not allowed" });
	}
	return null;
}

export async function readGuardedRequestJson(
	request: LocalApiRequest,
	csrf: string,
): Promise<
	{ readonly ok: true; readonly params: unknown } | { readonly ok: false; readonly response: LocalApiResponse }
> {
	const header = headerValue(request.headers, "x-neko-csrf");
	const expected = Buffer.from(csrf, "utf8");
	const provided = typeof header === "string" ? Buffer.from(header, "utf8") : Buffer.alloc(0);
	if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
		return { ok: false, response: jsonResponse(403, { code: "forbidden", message: "missing or invalid csrf token" }) };
	}
	const contentType = headerValue(request.headers, "content-type") ?? "";
	if (!contentType.toLowerCase().startsWith("application/json")) {
		return {
			ok: false,
			response: jsonResponse(415, {
				code: "unsupported_media_type",
				message: "request body must be application/json",
			}),
		};
	}
	const { body, oversize } = await request.readBody(LOCAL_BODY_LIMIT_BYTES);
	if (oversize) {
		return {
			ok: false,
			response: jsonResponse(413, { code: "payload_too_large", message: "request body exceeds the 4 KiB limit" }),
		};
	}
	let params: unknown = null;
	if (body.trim() !== "") {
		try {
			params = JSON.parse(body);
		} catch {
			return { ok: false, response: jsonResponse(400, { code: "invalid", message: "request body is not valid JSON" }) };
		}
	}
	return { ok: true, params };
}

async function validateDirectory(value: unknown): Promise<string | undefined> {
	if (typeof value !== "string" || value === "" || value.length > MAX_PATH_LENGTH) return undefined;
	if (CONTROL_CHARS.test(value) || !isAbsolute(value)) return undefined;
	try {
		const resolved = await realpath(value);
		return (await stat(resolved)).isDirectory() ? resolved : undefined;
	} catch {
		return undefined;
	}
}

async function mapMobileCaller(result: Promise<unknown>): Promise<LocalApiResponse> {
	try {
		return jsonResponse(200, (await result) ?? null);
	} catch (error) {
		if (error instanceof GatewayUnsupportedError) {
			return jsonResponse(501, { code: "gateway_unsupported", message: "gateway is too old for mobile admin" });
		}
		if (isChordError(error)) {
			return jsonResponse(502, { code: error.code, message: error.message });
		}
		if (error instanceof MobileAdminTimeoutError) {
			return jsonResponse(504, { code: "gateway_timeout", message: error.message });
		}
		if (error instanceof MobileAdminAbortedError) {
			return jsonResponse(503, { code: "shutting_down", message: error.message });
		}
		throw error;
	}
}

async function defaultProbeProtocol(wsUrl: string, serverId: string): Promise<boolean> {
	try {
		const probe = await connectNekoGateway({ transport: "ws", url: wsUrl, serverId }, AbortSignal.timeout(5000));
		await probe.close();
		return true;
	} catch (error) {
		if (error instanceof ApplicationProtocolError) return false;
		throw error;
	}
}

/** 统一分发 /api/info、/api/local/session、/api/open、/api/mobile/*；非 API 路径返回 null。 */
export async function handleLocalApiRequest(
	request: LocalApiRequest,
	context: LocalApiContext,
): Promise<LocalApiResponse | null> {
	const { pathname, method } = request;
	const policy: LocalOriginPolicy = {
		allowedHosts: context.allowedHosts,
		...(context.trustedDesktopOrigin !== undefined ? { trustedDesktopOrigin: context.trustedDesktopOrigin } : {}),
	};

	// 1. /api/mobile/*
	const isMobileSession = pathname === "/api/mobile/session";
	const mobileRead = MOBILE_READ_ROUTES[pathname];
	const mobileWrite = MOBILE_WRITE_ROUTES[pathname];
	if (
		isMobileSession ||
		mobileRead !== undefined ||
		mobileWrite !== undefined ||
		pathname === "/api/mobile" ||
		pathname.startsWith("/api/mobile/")
	) {
		if (!isMobileSession && mobileRead === undefined && mobileWrite === undefined) {
			return jsonResponse(404, { code: "not_found", message: "unknown mobile admin route" });
		}
		const denied = checkLocalRequestOrigin(request, policy, "mobile admin is only available from this computer");
		if (denied !== null) return denied;
		if (context.mobileCaller === null) {
			return jsonResponse(503, { code: "gateway_unavailable", message: "gateway is not available" });
		}
		if (isMobileSession) {
			if (method !== "GET") return jsonResponse(404, { code: "not_found", message: "unknown mobile admin route" });
			let supported = true;
			try {
				await context.mobileCaller("status", null);
			} catch (error) {
				if (error instanceof GatewayUnsupportedError) supported = false;
				else return mapMobileCaller(Promise.reject(error));
			}
			return jsonResponse(200, { csrf: context.csrf, supported });
		}
		if (mobileRead !== undefined) {
			if (method !== "GET") return jsonResponse(404, { code: "not_found", message: "unknown mobile admin route" });
			return mapMobileCaller(context.mobileCaller(mobileRead, null));
		}
		if (method !== "POST") return jsonResponse(404, { code: "not_found", message: "unknown mobile admin route" });
		const guarded = await readGuardedRequestJson(request, context.csrf);
		if (!guarded.ok) return guarded.response;
		return mapMobileCaller(context.mobileCaller(mobileWrite!, guarded.params));
	}

	// 2. /api/local/session & /api/open
	if (pathname === "/api/local/session" || pathname === "/api/open") {
		const denied = checkLocalRequestOrigin(request, policy, "this endpoint is only available from this computer");
		if (denied !== null) return denied;
		if (pathname === "/api/local/session") {
			if (method !== "GET") return jsonResponse(404, { code: "not_found", message: "unknown route" });
			return jsonResponse(200, { csrf: context.csrf, targets: context.openService.targets() });
		}
		if (method !== "POST") return jsonResponse(404, { code: "not_found", message: "unknown route" });
		const guarded = await readGuardedRequestJson(request, context.csrf);
		if (!guarded.ok) return guarded.response;
		const params = guarded.params;
		const input = typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {};
		if (!isOpenTargetId(input.target)) {
			return jsonResponse(400, { code: "invalid", message: "unknown open target" });
		}
		const dir = await validateDirectory(input.path);
		if (dir === undefined) {
			return jsonResponse(400, { code: "invalid_path", message: "path must be an existing absolute directory" });
		}
		try {
			await context.openService.open(input.target, dir);
			return jsonResponse(200, { opened: true });
		} catch (error) {
			if (error instanceof OpenError) {
				return jsonResponse(error.code === "unavailable" ? 409 : 502, {
					code: error.code,
					message: error.message,
				});
			}
			return jsonResponse(502, {
				code: "launch_failed",
				message: error instanceof Error ? error.message : String(error),
			});
		}
	}

	// 3. /api/info
	if (pathname === "/api/info") {
		const webVersion = context.versionOptions?.runningVersion ?? RUNNING_VERSION;
		const installed = await installedVersion(context.versionOptions?.manifest);
		if (context.gateway === null) {
			if (context.gatewayIncompatible === true) {
				return jsonResponse(200, {
					gatewayWs: context.fallbackWsUrl ?? "",
					protocolCompatible: false,
					gatewayIncompatible: true,
					webVersion,
					installedVersion: installed,
					workspaceRoot: context.workspaceRoot,
					serverId: context.fallbackServerId ?? "",
					gatewaySpawned: false,
				});
			}
			if (context.gatewayError !== undefined) {
				return jsonResponse(200, {
					gatewayWs: context.fallbackWsUrl ?? "",
					protocolCompatible: true,
					gatewayError: context.gatewayError,
					webVersion,
					installedVersion: installed,
					workspaceRoot: context.workspaceRoot,
					serverId: context.fallbackServerId ?? "",
					gatewaySpawned: false,
				});
			}
			return textResponse(503, "Gateway unavailable");
		}
		const wsUrl =
			process.platform === "win32"
				? await readGatewayPortFile(dirname(context.storagePath), context.gateway.serverId)
				: context.gateway.wsUrl;
		if (!wsUrl) {
			return textResponse(503, "Gateway unavailable");
		}
		const probeProtocol = context.probeProtocol ?? defaultProbeProtocol;
		const protocolCompatible = await probeProtocol(wsUrl, context.gateway.serverId);
		return jsonResponse(200, {
			gatewayWs: wsUrl,
			protocolCompatible,
			...(protocolCompatible ? {} : { gatewayIncompatible: true }),
			webVersion,
			installedVersion: installed,
			workspaceRoot: context.workspaceRoot,
			serverId: context.gateway.serverId,
			socketPath: context.gateway.socketPath,
			gatewaySpawned: context.gateway.spawned !== null,
		});
	}

	return null;
}

export function createDesktopLocalApiContext(options: {
	readonly gateway: GatewayHandle | null;
	readonly gatewayIncompatible?: boolean;
	readonly gatewayError?: string;
	readonly fallbackWsUrl?: string;
	readonly fallbackServerId?: string;
	readonly workspaceRoot: string;
	readonly storagePath: string;
	readonly openService: OpenService;
	readonly trustedDesktopOrigin?: string;
	readonly versionOptions?: { readonly runningVersion?: string; readonly manifest?: string };
	readonly probeProtocol?: (wsUrl: string, serverId: string) => Promise<boolean>;
}): LocalApiContext {
	const nekoDir = dirname(options.storagePath);
	return {
		csrf: randomBytes(32).toString("base64url"),
		allowedHosts: [],
		trustedDesktopOrigin: options.trustedDesktopOrigin ?? DESKTOP_APP_ORIGIN,
		gateway: options.gateway,
		...(options.gatewayIncompatible !== undefined ? { gatewayIncompatible: options.gatewayIncompatible } : {}),
		...(options.gatewayError !== undefined ? { gatewayError: options.gatewayError } : {}),
		...(options.fallbackWsUrl !== undefined ? { fallbackWsUrl: options.fallbackWsUrl } : {}),
		...(options.fallbackServerId !== undefined ? { fallbackServerId: options.fallbackServerId } : {}),
		workspaceRoot: options.workspaceRoot,
		storagePath: options.storagePath,
		...(options.versionOptions !== undefined ? { versionOptions: options.versionOptions } : {}),
		mobileCaller: options.gateway !== null ? createMobileAdminCaller(options.gateway, nekoDir) : null,
		openService: options.openService,
		...(options.probeProtocol !== undefined ? { probeProtocol: options.probeProtocol } : {}),
	};
}

export function fromIncomingMessage(request: IncomingMessage): LocalApiRequest {
	const url = new URL(request.url ?? "/", "http://localhost");
	const headers: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(request.headers)) {
		headers[key] = Array.isArray(value) ? value.join(", ") : value;
	}
	return {
		method: request.method ?? "GET",
		pathname: url.pathname,
		headers,
		remoteAddress: request.socket.remoteAddress ?? "",
		readBody(limit) {
			return new Promise((resolve, reject) => {
				const chunks: Buffer[] = [];
				let size = 0;
				let oversize = false;
				request.on("data", (chunk: Buffer) => {
					size += chunk.length;
					if (!oversize && size <= limit) chunks.push(chunk);
					if (size > limit) oversize = true;
				});
				request.on("end", () => resolve({ body: Buffer.concat(chunks).toString("utf8"), oversize }));
				request.on("error", reject);
			});
		},
	};
}

export function writeLocalApiResponse(response: ServerResponse, result: LocalApiResponse): void {
	response.writeHead(result.status, result.headers);
	response.end(result.body);
}
