import type { DesktopUpdateErrorCode, DesktopUpdateState } from "@neko-harness/core/application-version";
import type { PlainKey, Translate } from "./i18n/index.ts";

export type DesktopWindowState = {
	readonly platform: string;
	readonly fullScreen: boolean;
};

export type IntegratedDesktopPlatform = "darwin" | "win32";

export type NekoDesktopBridge = {
	readonly platform?: string;
	getUpdateState(): Promise<DesktopUpdateState>;
	subscribeUpdateState(cb: (state: DesktopUpdateState) => void): () => void;
	checkForUpdates(): Promise<DesktopUpdateState>;
	startUpdate(): Promise<void>;
	getWindowState?(): Promise<DesktopWindowState>;
	subscribeWindowState?(cb: (state: DesktopWindowState) => void): () => void;
	setWindowTheme?(theme: string): void;
};

declare global {
	interface Window {
		nekoDesktop?: NekoDesktopBridge;
	}
}

export function getDesktopBridge(): NekoDesktopBridge | null {
	if (typeof window === "undefined") return null;
	return window.nekoDesktop ?? null;
}

export function isDesktopHost(): boolean {
	return getDesktopBridge() !== null;
}

export function parseIntegratedDesktopPlatform(platform: string | undefined): IntegratedDesktopPlatform | null {
	return platform === "darwin" || platform === "win32" ? platform : null;
}

export function getDesktopPlatform(): IntegratedDesktopPlatform | null {
	return parseIntegratedDesktopPlatform(getDesktopBridge()?.platform);
}

const DESKTOP_UPDATE_ERROR_KEYS = {
	"no-update": "update.desktopError.noUpdate",
	"manifest-unavailable": "update.desktopError.manifestUnavailable",
	"mac-readonly": "update.desktopError.macReadonly",
	"mac-app-path": "update.desktopError.macAppPath",
	"download-failed": "update.desktopError.downloadFailed",
	"archive-invalid": "update.desktopError.archiveInvalid",
	"signature-invalid": "update.desktopError.signatureInvalid",
	"install-failed": "update.desktopError.installFailed",
} as const satisfies Record<DesktopUpdateErrorCode, PlainKey>;

/** 按主进程推送的错误码给出当前语言的失败原因；无错误码时退回英文技术细节。 */
export function desktopUpdateErrorText(state: DesktopUpdateState | null, t: Translate): string {
	const code = state?.errorCode;
	if (code != null && Object.hasOwn(DESKTOP_UPDATE_ERROR_KEYS, code)) return t(DESKTOP_UPDATE_ERROR_KEYS[code]);
	return state?.error ?? t(DESKTOP_UPDATE_ERROR_KEYS["install-failed"]);
}
