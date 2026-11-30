import { readFile } from "node:fs/promises";
import {
	DESKTOP_APP_ORIGIN,
	handleLocalApiRequest,
	type LocalApiContext,
	type LocalApiRequest,
	resolveStaticFile,
} from "@neko-harness/web";
import { urlOriginKey } from "./navigation-guard.ts";

/**
 * neko-app://app 特权协议请求处理器：
 * /api/* 在主进程内存直接路由至 packages/web 共享本机接口处理器，其余路径按 SPA 规则读取静态资源。
 */

export type NekoAppProtocolOptions = {
	readonly staticDir: string;
	readonly getLocalApiContext: () => LocalApiContext;
	readonly appOrigin?: string;
};

function requestHeadersToRecord(headers: Headers): Record<string, string | undefined> {
	const out: Record<string, string | undefined> = {};
	headers.forEach((value, key) => {
		out[key.toLowerCase()] = value;
	});
	return out;
}

async function readFetchBody(
	request: Request,
	limit: number,
): Promise<{ readonly body: string; readonly oversize: boolean }> {
	const buffer = Buffer.from(await request.arrayBuffer());
	if (buffer.byteLength > limit) {
		return { body: "", oversize: true };
	}
	return { body: buffer.toString("utf8"), oversize: false };
}

export function createNekoAppRequestHandler(options: NekoAppProtocolOptions): (request: Request) => Promise<Response> {
	const appOrigin = options.appOrigin ?? DESKTOP_APP_ORIGIN;
	return async (request: Request): Promise<Response> => {
		let parsed: URL;
		try {
			parsed = new URL(request.url);
		} catch {
			return new Response("Bad Request", { status: 400 });
		}
		if (urlOriginKey(parsed) !== appOrigin) {
			return new Response("Forbidden", { status: 403 });
		}

		if (parsed.pathname.startsWith("/api/")) {
			const localRequest: LocalApiRequest = {
				method: request.method.toUpperCase(),
				pathname: parsed.pathname,
				headers: requestHeadersToRecord(request.headers),
				trustedDesktopOrigin: appOrigin,
				readBody: (limit) => readFetchBody(request, limit),
			};
			const apiResponse = await handleLocalApiRequest(localRequest, options.getLocalApiContext());
			if (apiResponse !== null) {
				return new Response(apiResponse.body, {
					status: apiResponse.status,
					headers: apiResponse.headers,
				});
			}
			return new Response("Not Found", { status: 404 });
		}

		const method = request.method.toUpperCase();
		if (method !== "GET" && method !== "HEAD") {
			return new Response(null, { status: 405 });
		}
		const resolved = await resolveStaticFile(options.staticDir, parsed.pathname);
		if (resolved.kind === "forbidden") {
			return new Response(null, { status: 403 });
		}
		if (resolved.kind === "not_found") {
			return new Response("not found", { status: 404 });
		}
		const headers: Record<string, string> = {
			"content-type": resolved.contentType,
			"content-length": String(resolved.size),
			...(resolved.cacheControl !== undefined ? { "cache-control": resolved.cacheControl } : {}),
		};
		if (method === "HEAD") {
			return new Response(null, { status: 200, headers });
		}
		const data = await readFile(resolved.filePath);
		return new Response(data, { status: 200, headers });
	};
}
