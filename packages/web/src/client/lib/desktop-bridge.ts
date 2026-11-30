import type { DesktopUpdateState } from "@neko-harness/core/application-version";

export type NekoDesktopBridge = {
	getUpdateState(): Promise<DesktopUpdateState>;
	subscribeUpdateState(cb: (state: DesktopUpdateState) => void): () => void;
	checkForUpdates(): Promise<DesktopUpdateState>;
	startUpdate(): Promise<void>;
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
