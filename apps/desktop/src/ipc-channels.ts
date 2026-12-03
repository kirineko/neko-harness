export const DESKTOP_IPC = {
	getUpdateState: "neko-desktop:get-update-state",
	checkForUpdates: "neko-desktop:check-for-updates",
	startUpdate: "neko-desktop:start-update",
	updateStateChanged: "neko-desktop:update-state-changed",
	getWindowState: "neko-desktop:get-window-state",
	windowStateChanged: "neko-desktop:window-state-changed",
	setWindowTheme: "neko-desktop:set-window-theme",
} as const;
