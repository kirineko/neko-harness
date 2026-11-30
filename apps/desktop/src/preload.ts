import type { DesktopUpdateState } from "@neko-harness/core/application-version";
import { contextBridge, ipcRenderer } from "electron";
import { DESKTOP_IPC } from "./ipc-channels.ts";

/**
 * 受限 preload 桥接（contextIsolation: true, sandbox: true）：
 * 仅向渲染进程暴露 4 个结构化克隆安全的桌面更新方法，不泄漏任何 Node 或 Electron 原始对象。
 */

export type NekoDesktopPreloadApi = {
	getUpdateState(): Promise<DesktopUpdateState>;
	subscribeUpdateState(cb: (state: DesktopUpdateState) => void): () => void;
	checkForUpdates(): Promise<DesktopUpdateState>;
	startUpdate(): Promise<void>;
};

const bridge: NekoDesktopPreloadApi = {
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
};

contextBridge.exposeInMainWorld("nekoDesktop", bridge);
