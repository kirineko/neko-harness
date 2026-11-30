import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ApplicationProtocolError } from "@neko-harness/core/application-version";
import { gatewayCommand, readGatewayPortFile } from "@neko-harness/gateway/host-client";
import { ensureNekoGateway, type GatewayEnsureOptions, type GatewayHandle } from "@neko-harness/web";

/**
 * 桌面端网关启动与生命周期托管：
 * - 复用已有兼容本机网关（退出时不关停）
 * - 无活跃网关时经 ELECTRON_RUN_AS_NODE=1 启动内置 runtime/gateway.js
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

export type StartDesktopGatewayOptions = {
	readonly storagePath: string;
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	/** 打包态内置 gateway.js 路径；未传时（开发态）走 gatewayCommand。 */
	readonly bundledGatewayEntry?: string;
	readonly electronBinary?: string;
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
	electronBinary: string,
	bundledGatewayEntry: string,
): (args: readonly string[]) => { readonly binary: string; readonly args: readonly string[] } {
	return (args) => ({
		binary: electronBinary,
		args: [bundledGatewayEntry, ...args],
	});
}

export async function startDesktopGateway(options: StartDesktopGatewayOptions): Promise<DesktopGatewayState> {
	const host = options.host ?? "127.0.0.1";
	const port = options.port ?? 8321;
	const ensure = options.ensureGateway ?? ensureNekoGateway;
	const childEnv: NodeJS.ProcessEnv = {
		...options.env,
		...(options.bundledGatewayEntry !== undefined ? { ELECTRON_RUN_AS_NODE: "1", NEKO_RELEASE_BUILD: "1" } : {}),
	};
	const command =
		options.bundledGatewayEntry !== undefined
			? buildDesktopGatewayCommand(options.electronBinary ?? process.execPath, options.bundledGatewayEntry)
			: gatewayCommand;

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
	#quitting = false;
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
		if (this.#quitting) return;
		this.#quitting = true;
		void this.cleanupAndQuit();
	}

	/** 供更新器在执行原地替换前显式调用：先优雅停止自管网关，再触发退出。 */
	async prepareForUpdateQuit(): Promise<void> {
		if (!this.#cleanedUp) {
			this.#quitting = true;
			try {
				await this.#hooks.stopResources();
			} finally {
				this.#cleanedUp = true;
			}
		}
		this.#hooks.quit();
	}

	async cleanupAndQuit(): Promise<void> {
		try {
			await this.#hooks.stopResources();
		} finally {
			this.#cleanedUp = true;
			this.#hooks.quit();
		}
	}
}
