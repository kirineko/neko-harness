import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_STORAGE_PATH } from "@neko-harness/core/workspace";
import {
	createDesktopLocalApiContext,
	createOpenService,
	DESKTOP_APP_ORIGIN,
	type LocalApiContext,
} from "@neko-harness/web";
import { app, BrowserWindow, ipcMain, Menu, nativeTheme, protocol, screen, shell } from "electron";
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
import { LEGACY_WINDOWS_UPDATE_ENV, WINDOWS_SWAP_ENV } from "./updater-apply.ts";
import { cleanupCompletedWindowsUpdate, cleanupStaleUpdateTempFiles } from "./updater-cleanup.ts";
import {
	buildWindowChromeOptions,
	DEFAULT_DESKTOP_THEME,
	DESKTOP_THEME_PALETTES,
	type DesktopThemeId,
	type DesktopWindowState,
	desktopTitleBarOverlay,
	parseDesktopTheme,
} from "./window-chrome.ts";
import {
	DEFAULT_WINDOW_DIMENSIONS,
	readWindowState,
	resolveWindowBounds,
	windowStatePath,
	writeWindowState,
} from "./window-state.ts";
import { resolveDesktopWorkspaceRoot } from "./workspace-root.ts";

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
	// 由 Windows 更新替换器（或旧版脚本）重启时会继承这些变量；不清掉就会一路传给网关和 agent 的子进程。
	for (const name of [...Object.values(WINDOWS_SWAP_ENV), ...LEGACY_WINDOWS_UPDATE_ENV]) {
		delete process.env[name];
	}
	app.setName(APP_NAME);
	// 非 macOS 移除默认应用菜单栏（macOS 需保留默认应用菜单以维持 Cmd+C/V/A/Q/W 等快捷键）。
	if (process.platform !== "darwin") {
		Menu.setApplicationMenu(null);
	}
	const runtimePaths = resolveRuntimePaths();
	const storagePath = process.env.NEKO_STORAGE_PATH ?? DEFAULT_STORAGE_PATH;
	const nekoDir = dirname(storagePath);
	const workspaceRoot = resolveDesktopWorkspaceRoot();
	// 防止从外部启动器或更新器继承 %TEMP% 等临时工作目录污染后续子进程与配置解析。
	try {
		process.chdir(workspaceRoot);
	} catch {
		// 目录切换失败时仍由显式 cwd 传参兜底
	}
	const mergedEnv = await loadLoginShellEnv();

	const startGateway = (): Promise<DesktopGatewayState> =>
		startDesktopGateway({
			storagePath,
			cwd: workspaceRoot,
			env: mergedEnv,
			launch: runtimePaths.gatewayLaunch,
			onLog: (line) => console.log(`[gateway] ${line}`),
		});
	let gatewayState: DesktopGatewayState = await startGateway();

	const openService = createOpenService({ env: mergedEnv });
	const buildLocalApiContext = (state: DesktopGatewayState): LocalApiContext =>
		createDesktopLocalApiContext({
			gateway: state.gateway,
			...(state.status === "incompatible"
				? {
						gatewayIncompatible: true,
						fallbackWsUrl: state.fallbackWsUrl,
						fallbackServerId: state.fallbackServerId,
					}
				: state.status === "error"
					? {
							gatewayError: state.error,
							fallbackWsUrl: state.fallbackWsUrl,
							fallbackServerId: state.fallbackServerId,
						}
					: {}),
			workspaceRoot,
			storagePath,
			openService,
			...(app.isPackaged ? { versionOptions: { runningVersion: app.getVersion() } } : {}),
		});
	let localApiContext: LocalApiContext = buildLocalApiContext(gatewayState);

	let ownsGateway = gatewayState.gateway !== null && gatewayState.gateway.spawned !== null;
	const closeOwnedGateway = async (): Promise<void> => {
		localApiContext.mobileCaller?.abortAll?.();
		const gw = gatewayState.gateway;
		if (gw !== null && gw.spawned !== null) {
			await gw.close();
			gatewayState = {
				status: "error",
				gateway: null,
				fallbackWsUrl: gw.wsUrl,
				fallbackServerId: gw.serverId,
				error: "Gateway stopped for update",
			};
		}
	};
	const restartOwnedGateway = async (): Promise<void> => {
		if (!ownsGateway) return;
		gatewayState = await startGateway();
		ownsGateway = gatewayState.gateway !== null && gatewayState.gateway.spawned !== null;
		localApiContext = buildLocalApiContext(gatewayState);
	};

	const lifecycle = new DesktopLifecycleController({
		platform: process.platform,
		async stopResources() {
			updater.stopPolling();
			await closeOwnedGateway();
		},
		quit: () => app.quit(),
	});

	const updater = new DesktopUpdater({
		currentVersion: app.isPackaged ? app.getVersion() : "development",
		enabled: app.isPackaged,
		stopOwnedGateway: () => closeOwnedGateway(),
		restartOwnedGateway: () => restartOwnedGateway(),
		quitApp: () => {
			updater.stopPolling();
			if (process.platform === "win32") {
				// Windows 上先落盘最后一次窗口状态再确定性退出，避免残余句柄拖慢替换器的 WaitForSingleObject。
				if (mainWindow !== null && !mainWindow.isDestroyed()) {
					persistWindow(mainWindow);
				}
				app.exit(0);
				return;
			}
			app.quit();
		},
	});

	updater.subscribe((snapshot) => {
		if (mainWindow && !mainWindow.isDestroyed()) {
			mainWindow.webContents.send(DESKTOP_IPC.updateStateChanged, snapshot);
		}
	});
	ipcMain.handle(DESKTOP_IPC.getUpdateState, () => updater.getState());
	ipcMain.handle(DESKTOP_IPC.checkForUpdates, () => updater.checkForUpdates());
	ipcMain.handle(DESKTOP_IPC.startUpdate, () => updater.startUpdate());

	const stateFile = windowStatePath(nekoDir);
	const initialWindowState = await readWindowState(stateFile);
	let currentTheme: DesktopThemeId = initialWindowState?.theme ?? DEFAULT_DESKTOP_THEME;
	nativeTheme.themeSource = DESKTOP_THEME_PALETTES[currentTheme].nativeThemeSource;

	const persistWindow = (win: BrowserWindow): void => {
		if (win.isDestroyed()) return;
		const normal = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
		void writeWindowState(stateFile, {
			x: normal.x,
			y: normal.y,
			width: normal.width,
			height: normal.height,
			maximized: win.isMaximized(),
			theme: currentTheme,
		}).catch(() => {});
	};

	const currentWindowState = (): DesktopWindowState => ({
		platform: process.platform,
		fullScreen: mainWindow !== null && !mainWindow.isDestroyed() ? mainWindow.isFullScreen() : false,
	});
	ipcMain.handle(DESKTOP_IPC.getWindowState, () => currentWindowState());
	ipcMain.on(DESKTOP_IPC.setWindowTheme, (_event, rawTheme: unknown) => {
		const theme = parseDesktopTheme(rawTheme);
		const changed = theme !== currentTheme;
		currentTheme = theme;
		const palette = DESKTOP_THEME_PALETTES[theme];
		nativeTheme.themeSource = palette.nativeThemeSource;
		if (mainWindow !== null && !mainWindow.isDestroyed()) {
			mainWindow.setBackgroundColor(palette.backgroundColor);
			if (process.platform === "win32") {
				mainWindow.setTitleBarOverlay(desktopTitleBarOverlay(theme));
			}
			if (changed) persistWindow(mainWindow);
		}
	});
	updater.startPolling();
	void cleanupStaleUpdateTempFiles();
	if (process.platform === "win32" && app.isPackaged) {
		void cleanupCompletedWindowsUpdate({ installDir: dirname(process.execPath) });
	}

	protocol.handle(
		"neko-app",
		createNekoAppRequestHandler({
			staticDir: runtimePaths.staticDir,
			getLocalApiContext: () => localApiContext,
		}),
	);

	let pendingInitialState = initialWindowState;
	const createMainWindow = async (): Promise<BrowserWindow> => {
		const saved = pendingInitialState ?? (await readWindowState(stateFile));
		pendingInitialState = null;
		const workAreas = screen.getAllDisplays().map((display) => display.workArea);
		const bounds = resolveWindowBounds(saved, workAreas, DEFAULT_WINDOW_DIMENSIONS);
		const win = new BrowserWindow({
			title: APP_NAME,
			...buildWindowChromeOptions(process.platform, currentTheme),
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
		if (process.platform !== "darwin") {
			win.removeMenu();
		}

		installNavigationGuard(win.webContents, (url) => shell.openExternal(url));

		let persistTimer: ReturnType<typeof setTimeout> | undefined;
		const scheduleSave = (): void => {
			if (persistTimer !== undefined) clearTimeout(persistTimer);
			persistTimer = setTimeout(() => {
				persistWindow(win);
			}, 250);
		};
		win.on("resize", scheduleSave);
		win.on("move", scheduleSave);
		win.on("close", () => {
			if (persistTimer !== undefined) clearTimeout(persistTimer);
			persistWindow(win);
		});
		win.on("focus", () => {
			updater.onWindowFocus();
		});
		const emitWindowState = (): void => {
			if (!win.isDestroyed()) {
				const state: DesktopWindowState = { platform: process.platform, fullScreen: win.isFullScreen() };
				win.webContents.send(DESKTOP_IPC.windowStateChanged, state);
			}
		};
		win.on("enter-full-screen", emitWindowState);
		win.on("leave-full-screen", emitWindowState);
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
