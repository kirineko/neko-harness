import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_STORAGE_PATH, normalizeWorkspace } from "@neko-harness/core/workspace";
import {
	createDesktopLocalApiContext,
	createOpenService,
	DESKTOP_APP_ORIGIN,
	type LocalApiContext,
} from "@neko-harness/web";
import { app, BrowserWindow, ipcMain, protocol, screen, shell } from "electron";
import {
	type DesktopGatewayLaunch,
	type DesktopGatewayState,
	DesktopLifecycleController,
	startDesktopGateway,
} from "./gateway-host.ts";
import { DESKTOP_IPC } from "./ipc-channels.ts";
import { installNavigationGuard } from "./navigation-guard.ts";
import { createNekoAppRequestHandler } from "./protocol-handler.ts";
import { loadLoginShellEnv } from "./shell-env.ts";
import { DesktopUpdater } from "./updater.ts";
import { WINDOWS_UPDATE_ENV } from "./updater-apply.ts";
import { cleanupStaleUpdateTempFiles } from "./updater-cleanup.ts";
import {
	DEFAULT_WINDOW_DIMENSIONS,
	readWindowState,
	resolveWindowBounds,
	windowStatePath,
	writeWindowState,
} from "./window-state.ts";

const APP_NAME = "neko harness";
const APP_URL = `${DESKTOP_APP_ORIGIN}/`;
const HERE = dirname(fileURLToPath(import.meta.url));

protocol.registerSchemesAsPrivileged([
	{
		scheme: "neko-app",
		privileges: {
			standard: true,
			secure: true,
			supportFetchAPI: true,
			corsEnabled: true,
		},
	},
]);

function resolveRuntimePaths(): {
	staticDir: string;
	gatewayLaunch: DesktopGatewayLaunch;
	preloadPath: string;
	iconPath?: string;
} {
	if (app.isPackaged) {
		const runtimeDir = join(process.resourcesPath, "runtime");
		const iconCandidate = join(process.resourcesPath, "icons", "icon.png");
		return {
			staticDir: join(runtimeDir, "client"),
			gatewayLaunch: { kind: "bundled", entry: join(runtimeDir, "gateway.js") },
			preloadPath: join(HERE, "preload.cjs"),
			...(existsSync(iconCandidate) ? { iconPath: iconCandidate } : {}),
		};
	}
	const repoRoot = resolve(HERE, "../../..");
	const iconCandidate = join(repoRoot, "apps/desktop/build/icons/icon.png");
	const preloadCjs = join(HERE, "preload.cjs");
	return {
		staticDir: join(repoRoot, "packages/web/dist/client"),
		gatewayLaunch: { kind: "source", entry: join(repoRoot, "packages/gateway/src/main.ts") },
		preloadPath: preloadCjs,
		...(existsSync(iconCandidate) ? { iconPath: iconCandidate } : {}),
	};
}

let mainWindow: BrowserWindow | null = null;

async function bootstrap(): Promise<void> {
	// 由 Windows 更新脚本重启时会继承这些变量；不清掉就会一路传给网关和 agent 的子进程。
	for (const name of Object.values(WINDOWS_UPDATE_ENV)) delete process.env[name];
	app.setName(APP_NAME);
	const runtimePaths = resolveRuntimePaths();
	const storagePath = process.env.NEKO_STORAGE_PATH ?? DEFAULT_STORAGE_PATH;
	const nekoDir = dirname(storagePath);
	const workspaceRoot = normalizeWorkspace(process.env.NEKO_DESKTOP_CWD ?? homedir());
	const mergedEnv = await loadLoginShellEnv();

	const gatewayState: DesktopGatewayState = await startDesktopGateway({
		storagePath,
		cwd: workspaceRoot,
		env: mergedEnv,
		launch: runtimePaths.gatewayLaunch,
		onLog: (line) => console.log(`[gateway] ${line}`),
	});

	const openService = createOpenService({ env: mergedEnv });
	const localApiContext: LocalApiContext = createDesktopLocalApiContext({
		gateway: gatewayState.gateway,
		...(gatewayState.status === "incompatible"
			? {
					gatewayIncompatible: true,
					fallbackWsUrl: gatewayState.fallbackWsUrl,
					fallbackServerId: gatewayState.fallbackServerId,
				}
			: gatewayState.status === "error"
				? {
						gatewayError: gatewayState.error,
						fallbackWsUrl: gatewayState.fallbackWsUrl,
						fallbackServerId: gatewayState.fallbackServerId,
					}
				: {}),
		workspaceRoot,
		storagePath,
		openService,
		...(app.isPackaged ? { versionOptions: { runningVersion: app.getVersion() } } : {}),
	});

	const lifecycle = new DesktopLifecycleController({
		platform: process.platform,
		async stopResources() {
			updater.stopPolling();
			localApiContext.mobileCaller?.abortAll?.();
			if (gatewayState.gateway !== null && gatewayState.gateway.spawned !== null) {
				await gatewayState.gateway.close();
			}
		},
		quit: () => app.quit(),
	});

	const updater = new DesktopUpdater({
		currentVersion: app.isPackaged ? app.getVersion() : "development",
		enabled: app.isPackaged,
		stopOwnedGateway: () => lifecycle.cleanup(),
		quitApp: () => app.quit(),
	});

	updater.subscribe((snapshot) => {
		if (mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.webContents.send(DESKTOP_IPC.updateStateChanged, snapshot);
		}
	});
	ipcMain.handle(DESKTOP_IPC.getUpdateState, () => updater.getState());
	ipcMain.handle(DESKTOP_IPC.checkForUpdates, () => updater.checkForUpdates());
	ipcMain.handle(DESKTOP_IPC.startUpdate, () => updater.startUpdate());
	updater.startPolling();
	void cleanupStaleUpdateTempFiles();

	protocol.handle(
		"neko-app",
		createNekoAppRequestHandler({
			staticDir: runtimePaths.staticDir,
			getLocalApiContext: () => localApiContext,
		}),
	);

	const stateFile = windowStatePath(nekoDir);
	const createMainWindow = async (): Promise<BrowserWindow> => {
		const saved = await readWindowState(stateFile);
		const workAreas = screen.getAllDisplays().map((display) => display.workArea);
		const bounds = resolveWindowBounds(saved, workAreas, DEFAULT_WINDOW_DIMENSIONS);
		const win = new BrowserWindow({
			title: APP_NAME,
			width: bounds.width,
			height: bounds.height,
			...(bounds.x !== undefined && bounds.y !== undefined ? { x: bounds.x, y: bounds.y } : {}),
			minWidth: DEFAULT_WINDOW_DIMENSIONS.minWidth,
			minHeight: DEFAULT_WINDOW_DIMENSIONS.minHeight,
			show: false,
			...(runtimePaths.iconPath !== undefined ? { icon: runtimePaths.iconPath } : {}),
			webPreferences: {
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
				...(existsSync(runtimePaths.preloadPath) ? { preload: runtimePaths.preloadPath } : {}),
			},
		});

		installNavigationGuard(win.webContents, (url) => shell.openExternal(url));

		let persistTimer: ReturnType<typeof setTimeout> | undefined;
		const scheduleSave = (): void => {
			if (persistTimer !== undefined) clearTimeout(persistTimer);
			persistTimer = setTimeout(() => {
				if (win.isDestroyed()) return;
				const normal = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
				void writeWindowState(stateFile, {
					x: normal.x,
					y: normal.y,
					width: normal.width,
					height: normal.height,
					maximized: win.isMaximized(),
				}).catch(() => {});
			}, 250);
		};
		win.on("resize", scheduleSave);
		win.on("move", scheduleSave);
		win.on("close", () => {
			if (persistTimer !== undefined) clearTimeout(persistTimer);
			if (!win.isDestroyed()) {
				const normal = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
				void writeWindowState(stateFile, {
					x: normal.x,
					y: normal.y,
					width: normal.width,
					height: normal.height,
					maximized: win.isMaximized(),
				}).catch(() => {});
			}
		});
		win.on("focus", () => {
			updater.onWindowFocus();
		});
		win.on("closed", () => {
			if (mainWindow === win) mainWindow = null;
		});
		win.once("ready-to-show", () => {
			if (bounds.maximized) win.maximize();
			win.show();
		});

		await win.loadURL(APP_URL);
		mainWindow = win;
		return win;
	};

	app.on("window-all-closed", () => lifecycle.onWindowAllClosed());
	app.on("activate", () => {
		lifecycle.onActivate(mainWindow !== null && !mainWindow.isDestroyed(), () => {
			void createMainWindow();
		});
	});
	app.on("before-quit", (event) => lifecycle.onBeforeQuit(event));

	await createMainWindow();
}

void app.whenReady().then(bootstrap);
