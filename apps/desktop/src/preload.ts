import type { DesktopUpdateState } from "@neko-harness/core/application-version";
import { contextBridge, ipcRenderer } from "electron";
import { DESKTOP_IPC } from "./ipc-channels.ts";
import type { DesktopWindowState } from "./window-chrome.ts";

/**
 * 受限 preload 桥接（contextIsolation: true, sandbox: true）：
 * 仅向渲染进程暴露结构化克隆安全的桌面更新与窗口外观方法，不泄漏任何 Node 或 Electron 原始对象。
 */

export type NekoDesktopPreloadApi = {
	readonly platform: NodeJS.Platform;
	getUpdateState(): Promise<DesktopUpdateState>;
	subscribeUpdateState(cb: (state: DesktopUpdateState) => void): () => void;
	checkForUpdates(): Promise<DesktopUpdateState>;
	startUpdate(): Promise<void>;
	getWindowState(): Promise<DesktopWindowState>;
	subscribeWindowState(cb: (state: DesktopWindowState) => void): () => void;
	setWindowTheme(theme: string): void;
};

const bridge: NekoDesktopPreloadApi = {
	platform: process.platform,
	getUpdateState: () => ipcRenderer.invoke(DESKTOP_IPC.getUpdateState) as Promise<DesktopUpdateState>,
	subscribeUpdateState(cb) {
		const listener = (_event: unknown, snapshot: DesktopUpdateState): void => {
			cb(snapshot);
		};
		ipcRenderer.on(DESKTOP_IPC.updateStateChanged, listener);
		return () => {
			ipcRenderer.removeListener(DESKTOP_IPC.updateStateChanged, listener);
		};
	},
	checkForUpdates: () => ipcRenderer.invoke(DESKTOP_IPC.checkForUpdates) as Promise<DesktopUpdateState>,
	startUpdate: () => ipcRenderer.invoke(DESKTOP_IPC.startUpdate) as Promise<void>,
	getWindowState: () => ipcRenderer.invoke(DESKTOP_IPC.getWindowState) as Promise<DesktopWindowState>,
	subscribeWindowState(cb) {
		const listener = (_event: unknown, state: DesktopWindowState): void => {
			cb(state);
		};
		ipcRenderer.on(DESKTOP_IPC.windowStateChanged, listener);
		return () => {
			ipcRenderer.removeListener(DESKTOP_IPC.windowStateChanged, listener);
		};
	},
	setWindowTheme(theme) {
		ipcRenderer.send(DESKTOP_IPC.setWindowTheme, theme);
	},
};

contextBridge.exposeInMainWorld("nekoDesktop", bridge);
