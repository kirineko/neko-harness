import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ApplicationProtocolError } from "@neko-harness/core/application-version";
import { readGatewayPortFile } from "@neko-harness/gateway/host-client";
import { ensureNekoGateway, type GatewayEnsureOptions, type GatewayHandle } from "@neko-harness/web";

/**
 * 桌面端网关启动与生命周期托管：
 * - 复用已有兼容本机网关（退出时不关停）
 * - 无活跃网关时：打包态经 ELECTRON_RUN_AS_NODE=1 启动内置 runtime/gateway.js，开发态用 PATH 上的 node 运行网关源码
 * - 遇到外部网关协议不兼容（ApplicationProtocolError）或其他启动错误时不崩溃，返回降级状态交窗口提示
 */

export type DesktopGatewayState =
	| { readonly status: "ready"; readonly gateway: GatewayHandle }
	| {
			readonly status: "incompatible";
			readonly gateway: null;
			readonly fallbackWsUrl: string;
			readonly fallbackServerId: string;
			readonly error: string;
	  }
	| {
			readonly status: "error";
			readonly gateway: null;
			readonly fallbackWsUrl: string;
			readonly fallbackServerId: string;
			readonly error: string;
	  };

/**
 * 网关拉起方式。开发态不能用 gateway 包的 gatewayCommand：它在桌面主进程 bundle 里会解析到主进程自身，
 * 且 process.execPath 是 Electron，结果是递归启动桌面应用。
 */
export type DesktopGatewayLaunch =
	| { readonly kind: "bundled"; readonly entry: string; readonly electronBinary?: string }
	| { readonly kind: "source"; readonly entry: string; readonly nodeBinary?: string };

export type StartDesktopGatewayOptions = {
	readonly storagePath: string;
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	readonly launch: DesktopGatewayLaunch;
	readonly host?: string;
	readonly port?: number;
	readonly onLog?: (line: string) => void;
	readonly ensureGateway?: (options: GatewayEnsureOptions) => Promise<GatewayHandle>;
};

const MAX_ERROR_CHARS = 500;

function truncateError(error: unknown): string {
	const raw = error instanceof Error ? error.message : String(error);
	return raw.length > MAX_ERROR_CHARS ? `${raw.slice(0, MAX_ERROR_CHARS)}…` : raw;
}

async function discoverFallbackInfo(
	storagePath: string,
	host: string,
	port: number,
): Promise<{ wsUrl: string; serverId: string }> {
	const nekoDir = dirname(storagePath);
	let serverId = "";
	try {
		serverId = (await readFile(join(nekoDir, "gateway-server-id"), "utf8")).trim();
	} catch {
		serverId = "";
	}
	if (process.platform === "win32" && serverId !== "") {
		const portFileUrl = await readGatewayPortFile(nekoDir, serverId);
		if (portFileUrl) return { wsUrl: portFileUrl, serverId };
	}
	const formattedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
	return { wsUrl: `ws://${formattedHost}:${port}`, serverId };
}

export function buildDesktopGatewayCommand(
	launch: DesktopGatewayLaunch,
): (args: readonly string[]) => { readonly binary: string; readonly args: readonly string[] } {
	if (launch.kind === "bundled") {
		const binary = launch.electronBinary ?? process.execPath;
		return (args) => ({ binary, args: [launch.entry, ...args] });
	}
	const binary = launch.nodeBinary ?? "node";
	return (args) => ({ binary, args: ["--conditions=neko-source", launch.entry, ...args] });
}

export async function startDesktopGateway(options: StartDesktopGatewayOptions): Promise<DesktopGatewayState> {
	const host = options.host ?? "127.0.0.1";
	const port = options.port ?? 8321;
	const ensure = options.ensureGateway ?? ensureNekoGateway;
	// 打包的 gateway.js 已在构建时内联 NEKO_RELEASE_BUILD，这里只需让 Electron 以 Node 模式运行；
	// ELECTRON_RUN_AS_NODE 由网关入口启动后立即删除，其他变量会一路传给 bash / job / MCP，不要在这里追加。
	const childEnv: NodeJS.ProcessEnv =
		options.launch.kind === "bundled" ? { ...options.env, ELECTRON_RUN_AS_NODE: "1" } : { ...options.env };
	const command = buildDesktopGatewayCommand(options.launch);

	try {
		const gateway = await ensure({
			storagePath: options.storagePath,
			cwd: options.cwd,
			host,
			port,
			command,
			env: childEnv,
			...(options.onLog !== undefined ? { onLog: options.onLog } : {}),
		});
		return { status: "ready", gateway };
	} catch (error) {
		const fallback = await discoverFallbackInfo(options.storagePath, host, port);
		if (error instanceof ApplicationProtocolError) {
			return {
				status: "incompatible",
				gateway: null,
				fallbackWsUrl: fallback.wsUrl,
				fallbackServerId: fallback.serverId,
				error: truncateError(error),
			};
		}
		return {
			status: "error",
			gateway: null,
			fallbackWsUrl: fallback.wsUrl,
			fallbackServerId: fallback.serverId,
			error: truncateError(error),
		};
	}
}

export type LifecycleHooks = {
	readonly platform: NodeJS.Platform;
	readonly stopResources: () => Promise<void>;
	readonly quit: () => void;
};

/**
 * 标准桌面窗口与退出生命周期控制器：
 * - Windows / Linux：关末窗退出并停自管网关
 * - macOS：关窗驻留 Dock，activate 重建窗口，Cmd+Q 异步停自管网关后再退出
 */
export class DesktopLifecycleController {
	readonly #hooks: LifecycleHooks;
	#cleanup: Promise<void> | null = null;
	#cleanedUp = false;

	constructor(hooks: LifecycleHooks) {
		this.#hooks = hooks;
	}

	onWindowAllClosed(): void {
		if (this.#hooks.platform !== "darwin") {
			this.#hooks.quit();
		}
	}

	onActivate(hasWindow: boolean, createWindow: () => void): void {
		if (!hasWindow) {
			createWindow();
		}
	}

	/** 供 before-quit 事件调用；首次触发时阻止立即退出，清理完成后再次调用 quit()。 */
	onBeforeQuit(event: { preventDefault(): void }): void {
		if (this.#cleanedUp) return;
		event.preventDefault();
		if (this.#cleanup !== null) return;
		void this.cleanupAndQuit();
	}

	/** 只执行一次资源清理（停止自管网关等）；更新器在退出前也经它停网关，before-quit 不会再停第二次。 */
	cleanup(): Promise<void> {
		this.#cleanup ??= (async () => {
			try {
				await this.#hooks.stopResources();
			} finally {
				this.#cleanedUp = true;
			}
		})();
		return this.#cleanup;
	}

	async cleanupAndQuit(): Promise<void> {
		try {
			await this.cleanup();
		} finally {
			this.#hooks.quit();
		}
	}
}
