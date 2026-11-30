import { stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

/**
 * HTTP 静态托管与桌面端特权协议（neko-app://app）共用的 SPA 静态文件解析与 MIME 表。
 */

export const STATIC_MIME: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".woff": "font/woff",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".wasm": "application/wasm",
	".txt": "text/plain; charset=utf-8",
	".map": "application/json; charset=utf-8",
};

export type StaticFileResult =
	| {
			readonly kind: "ok";
			readonly filePath: string;
			readonly size: number;
			readonly contentType: string;
			readonly cacheControl?: string;
	  }
	| { readonly kind: "forbidden" }
	| { readonly kind: "not_found" };

export function mimeTypeForPath(filePath: string): string {
	return STATIC_MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

/** SPA 静态文件解析：优先精确文件，目录回退 index.html，无扩展名路径回退根 index.html。 */
export async function resolveStaticFile(staticDir: string, pathname: string): Promise<StaticFileResult> {
	const root = resolve(staticDir);
	let cleanPath: string;
	try {
		cleanPath = decodeURIComponent(pathname);
	} catch {
		return { kind: "not_found" };
	}
	if (cleanPath.includes("\0")) return { kind: "forbidden" };
	const normalizedPath = cleanPath.startsWith("/") ? cleanPath : `/${cleanPath}`;
	const candidate = resolve(root, `.${normalizedPath}`);
	if (candidate !== root && !candidate.startsWith(root + sep)) {
		return { kind: "forbidden" };
	}
	let file = candidate;
	let stats = await stat(file).catch(() => undefined);
	if (stats?.isDirectory()) {
		file = resolve(file, "index.html");
		stats = await stat(file).catch(() => undefined);
	}
	if (stats === undefined && extname(candidate) === "") {
		// SPA 路由回退
		file = resolve(root, "index.html");
		stats = await stat(file).catch(() => undefined);
	}
	if (stats === undefined || !stats.isFile()) {
		return { kind: "not_found" };
	}
	const ext = extname(file).toLowerCase();
	return {
		kind: "ok",
		filePath: file,
		size: stats.size,
		contentType: mimeTypeForPath(file),
		...(ext === ".html" ? { cacheControl: "no-store" } : {}),
	};
}
