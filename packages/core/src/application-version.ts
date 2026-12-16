/** Release builds replace these literals; workspace execution never trusts environment values. */
declare const NEKO_BUILD_VERSION: string;
export const RUNNING_VERSION = typeof NEKO_BUILD_VERSION === "undefined" ? "development" : NEKO_BUILD_VERSION;
export const APPLICATION_PROTOCOL = 23;

export function upgradeCommand(platform: string): string {
	return platform === "win32" ? "npm install -g neko-harness@latest" : "neko update";
}

export type UpdateState = {
	runningVersion: string;
	installedVersion: string | null;
	protocolVersion: number;
	latestVersion: string | null;
	checkedAt: number | null;
	checkState: "unknown" | "checking" | "ok" | "failed" | "development";
};

export function stableVersion(value: unknown): value is string {
	return (
		typeof value === "string" &&
		/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) &&
		value.split(".").every((n) => Number.isSafeInteger(Number(n)))
	);
}

export function newer(left: string | null | undefined, right: string | null | undefined): boolean {
	if (!stableVersion(left) || !stableVersion(right)) return false;
	const a = left.split(".").map(Number),
		b = right.split(".").map(Number);
	for (let i = 0; i < 3; i++) {
		if (a[i] !== b[i]) return a[i]! > b[i]!;
	}
	return false;
}

export type UpdateAction = "none" | "install" | "restart-service" | "restart-tui" | "refresh-page" | "incompatible";

export type DesktopUpdateCheckState = "idle" | "checking" | "available" | "up-to-date" | "error";
export type DesktopUpdatePhase = "idle" | "downloading" | "extracting" | "installing" | "error";

export const DESKTOP_UPDATE_ERROR_CODES = [
	"no-update",
	"manifest-unavailable",
	"mac-readonly",
	"mac-app-path",
	"download-failed",
	"archive-invalid",
	"signature-invalid",
	"install-failed",
] as const;

export type DesktopUpdateErrorCode = (typeof DESKTOP_UPDATE_ERROR_CODES)[number];

export type DesktopUpdateState = {
	readonly checkState: DesktopUpdateCheckState;
	readonly currentVersion: string;
	readonly latestVersion: string | null;
	readonly notes: string | null;
	readonly phase: DesktopUpdatePhase;
	readonly downloadedBytes: number;
	readonly totalBytes: number | null;
	/** 应用内解压准备进度（0–100）；未处于解压阶段或未知总大小时为 null/undefined。 */
	readonly extractPercent?: number | null;
	/** 英文技术细节；用户可见文案由前端按 errorCode 翻译。 */
	readonly error: string | null;
	readonly errorCode: DesktopUpdateErrorCode | null;
};

export type DesktopHostUpdateAction = "none" | "desktop-install" | "restart-service" | "incompatible";

/**
 * 桌面宿主环境下的下一步更新动作判定：
 * 1. 协议不兼容优先报 "incompatible"
 * 2. 连接外部旧版 CLI 网关（gatewaySpawned === false 且网关运行版本低于桌面前端）优先报 "restart-service"
 * 3. 其余情况屏蔽 CLI 的 install / refresh-page / restart-tui，仅在桌面更新器发现更高版本时返回 "desktop-install"
 */
export function desktopUpdateAction(input: {
	readonly gateway: UpdateState | null;
	readonly gatewayIncompatible?: boolean;
	readonly gatewaySpawned?: boolean;
	readonly frontend: string;
	readonly desktop: DesktopUpdateState | null;
}): DesktopHostUpdateAction {
	if (input.gatewayIncompatible === true) return "incompatible";
	if (input.gateway && input.gateway.protocolVersion !== APPLICATION_PROTOCOL) return "incompatible";
	if (input.gateway && input.gatewaySpawned === false && newer(input.frontend, input.gateway.runningVersion)) {
		return "restart-service";
	}
	if (
		input.desktop &&
		input.desktop.checkState === "available" &&
		newer(input.desktop.latestVersion, input.desktop.currentVersion || input.frontend)
	) {
		return "desktop-install";
	}
	return "none";
}

export function updateAction(input: {
	gateway: UpdateState | null;
	frontend: string;
	installed: string | null;
	web?: { runningVersion: string; installedVersion: string | null };
}): UpdateAction {
	const { gateway, frontend, installed, web } = input;
	if (gateway && gateway.protocolVersion !== APPLICATION_PROTOCOL) return "incompatible";
	if (
		gateway &&
		(newer(gateway.installedVersion, gateway.runningVersion) ||
			newer(installed, gateway.runningVersion) ||
			newer(frontend, gateway.runningVersion))
	)
		return "restart-service";
	if (
		web &&
		(newer(web.installedVersion, web.runningVersion) ||
			newer(gateway?.runningVersion, web.runningVersion) ||
			newer(frontend, web.runningVersion))
	)
		return "restart-service";
	if (web) {
		if (newer(web.runningVersion, frontend)) return "refresh-page";
	} else if (newer(installed, frontend) || newer(gateway?.runningVersion, frontend)) return "restart-tui";
	if (gateway?.checkState === "ok" && newer(gateway.latestVersion, installed)) return "install";
	return "none";
}

export class ApplicationProtocolError extends Error {
	constructor() {
		super("Application protocol incompatible. Update neko, then restart its TUI/Web or serve.");
		this.name = "ApplicationProtocolError";
	}
}
