import { createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_STORAGE_PATH, normalizeWorkspace } from "@neko-harness/core/workspace";
import { ensureNekoGateway, type GatewayEnsureOptions, type GatewayHandle } from "./gateway-spawn.ts";
import { fromIncomingMessage, handleLocalApiRequest, writeLocalApiResponse } from "./local-api.ts";
import { createMobileAdminContext, type MobileAdminProxyContext } from "./mobile-admin.ts";
import { createOpenService, type OpenService } from "./open-target.ts";
import { resolveStaticFile } from "./static-files.ts";

/**
 * neko web 服务器（静态托管形态）：确保 gateway 在运行（不在则 spawn 子进程），
 * 浏览器经 /api/info 拿到 gateway WebSocket 地址后直连 pi 协议（design D3），
 * 本进程只提供静态资源与网关发现信息。
 */

export type NekoWebOptions = {
	/** 静态 HTTP 监听端口；默认 8322。传 0 随机分配（以返回值为准）。 */
	readonly port?: number;
	readonly host?: string;
	/** 静态资源目录；默认 <packages/web>/dist/client（Vite 产物）。 */
	readonly staticDir?: string;
	/** 网关选项（默认 ~/.neko/neko.sqlite 数据目录）。 */
	readonly versionOptions?: { runningVersion?: string; manifest?: string };
	readonly gateway?: Omit<GatewayEnsureOptions, "storagePath" | "signal"> & { readonly storagePath?: string };
	/** 启动阶段被中断（如 Ctrl+C）时终止已拉起的 gateway 并放弃启动。 */
	readonly signal?: AbortSignal;
	/** 打开工作区的本机启动能力；默认探测系统，测试可注入。 */
	readonly openService?: OpenService;
};

export type NekoWebServer = {
	readonly url: string;
	readonly port: number;
	readonly gateway: GatewayHandle;
	close(): Promise<void>;
};

const DEFAULT_PORT = 8322;
const DEFAULT_HOST = "127.0.0.1";

/** src/ 与 dist/ 下都解析到 packages/web/dist/client。 */
const DEFAULT_STATIC_DIR = fileURLToPath(
	new URL(process.env.NEKO_RELEASE_BUILD === "1" ? "./client" : "../dist/client", import.meta.url),
);

export async function startWebServer(options: NekoWebOptions = {}): Promise<NekoWebServer> {
	const staticDir = resolve(options.staticDir ?? DEFAULT_STATIC_DIR);
	const workspaceRoot = normalizeWorkspace(options.gateway?.cwd ?? process.cwd());
	const storagePath = options.gateway?.storagePath ?? DEFAULT_STORAGE_PATH;
	const gateway = await ensureNekoGateway({
		...(options.gateway ?? {}),
		storagePath,
		...(options.signal !== undefined ? { signal: options.signal } : {}),
	});

	const openService = options.openService ?? createOpenService();
	let mobileAdmin: MobileAdminProxyContext | undefined;
	let closing: Promise<void> | undefined;
	const server: Server = createServer((request, response) => {
		const context = mobileAdmin;
		if (context === undefined) {
			response.writeHead(503, { "cache-control": "no-store" });
			response.end("web server starting");
			return;
		}
		void handleHttp(request, response, {
			staticDir,
			gateway,
			workspaceRoot,
			storagePath,
			versionOptions: options.versionOptions,
			mobileAdmin: context,
			openService,
		}).catch((error: unknown) => {
			if (!response.headersSent) response.writeHead(500);
			response.end(error instanceof Error ? error.message : String(error));
		});
	});
	const sockets = new Set<Socket>();
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});
	const port = options.port ?? DEFAULT_PORT;
	const host = options.host ?? DEFAULT_HOST;
	try {
		await new Promise<void>((resolveListen, rejectListen) => {
			server.once("error", rejectListen);
			server.listen(port, host, resolveListen);
		});
	} catch (error) {
		// 端口被占用等启动失败时不得遗留自己拉起的 gateway。
		await gateway.close().catch(() => undefined);
		throw error;
	}
	const address = server.address();
	const actualPort = typeof address === "object" && address !== null ? address.port : port;
	mobileAdmin = createMobileAdminContext({
		gateway,
		nekoDir: dirname(storagePath),
		webHost: host,
		webPort: actualPort,
	});

	return {
		url: `http://${host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "[::1]" : host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${actualPort}`,
		port: actualPort,
		gateway,
		close() {
			closing ??= (async () => {
				mobileAdmin?.caller.abortAll?.();
				const closed = new Promise<void>((resolveClose) => server.close(() => resolveClose()));
				// 空闲 keep-alive 与进行中的请求都不应拖住退出。
				for (const socket of sockets) socket.destroy();
				await closed;
				await gateway.close();
			})();
			return closing;
		},
	};
}

async function handleHttp(
	request: IncomingMessage,
	response: ServerResponse,
	info: {
		staticDir: string;
		gateway: GatewayHandle;
		workspaceRoot: string;
		storagePath: string;
		versionOptions?: { runningVersion?: string; manifest?: string };
		mobileAdmin: MobileAdminProxyContext;
		openService: OpenService;
	},
): Promise<void> {
	const localReq = fromIncomingMessage(request);
	const apiResult = await handleLocalApiRequest(localReq, {
		csrf: info.mobileAdmin.csrf,
		allowedHosts: info.mobileAdmin.allowedHosts,
		gateway: info.gateway,
		workspaceRoot: info.workspaceRoot,
		storagePath: info.storagePath,
		...(info.versionOptions !== undefined ? { versionOptions: info.versionOptions } : {}),
		mobileCaller: info.mobileAdmin.caller,
		openService: info.openService,
	});
	if (apiResult !== null) {
		writeLocalApiResponse(response, apiResult);
		return;
	}
	if (request.method !== "GET" && request.method !== "HEAD") {
		response.writeHead(405);
		response.end();
		return;
	}
	await serveStatic(localReq.pathname, request.method, response, info.staticDir);
}

/** SPA 静态托管：复用共享的 resolveStaticFile。 */
async function serveStatic(
	pathname: string,
	method: string | undefined,
	response: ServerResponse,
	staticDir: string,
): Promise<void> {
	const resolved = await resolveStaticFile(staticDir, pathname);
	if (resolved.kind === "forbidden") {
		response.writeHead(403);
		response.end();
		return;
	}
	if (resolved.kind === "not_found") {
		response.writeHead(404);
		response.end("not found");
		return;
	}
	response.writeHead(200, {
		"content-type": resolved.contentType,
		"content-length": resolved.size,
		...(resolved.cacheControl !== undefined ? { "cache-control": resolved.cacheControl } : {}),
	});
	if (method === "HEAD") {
		response.end();
		return;
	}
	await new Promise<void>((resolvePipe, rejectPipe) => {
		createReadStream(resolved.filePath).on("error", rejectPipe).on("end", resolvePipe).pipe(response);
	});
}
