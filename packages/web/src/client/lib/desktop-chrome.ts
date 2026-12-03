import { type AppearanceStore, appearanceStore } from "./appearance.ts";
import {
	type DesktopWindowState,
	getDesktopBridge,
	type NekoDesktopBridge,
	parseIntegratedDesktopPlatform,
} from "./desktop-bridge.ts";

/**
 * 桌面宿主一体化窗口同步：
 * - 在首帧挂载前同步设置 <html data-desktop-platform="darwin|win32">（浏览器 neko web 不设置）
 * - 订阅 Electron 全屏状态以维护 data-desktop-fullscreen（macOS 全屏隐藏交通灯时自动收起左留白）
 * - 订阅 appearanceStore() 实时同步主题到主进程（窗口底色、nativeTheme 与 Windows titleBarOverlay）
 */

export const DESKTOP_PLATFORM_ATTR = "data-desktop-platform";
export const DESKTOP_FULLSCREEN_ATTR = "data-desktop-fullscreen";

export function startDesktopChrome(
	options: {
		readonly bridge?: NekoDesktopBridge | null;
		readonly doc?: Document;
		readonly appearance?: AppearanceStore;
	} = {},
): () => void {
	const bridge = options.bridge === undefined ? getDesktopBridge() : options.bridge;
	const doc = options.doc ?? (typeof document !== "undefined" ? document : undefined);
	if (bridge === null || doc === undefined) {
		return () => {};
	}

	const root = doc.documentElement;
	const applyPlatform = (rawPlatform: string | undefined): void => {
		const platform = parseIntegratedDesktopPlatform(rawPlatform);
		if (platform !== null) {
			root.setAttribute(DESKTOP_PLATFORM_ATTR, platform);
		} else {
			root.removeAttribute(DESKTOP_PLATFORM_ATTR);
		}
	};

	const applyWindowState = (state: DesktopWindowState): void => {
		applyPlatform(state.platform);
		if (state.fullScreen) {
			root.setAttribute(DESKTOP_FULLSCREEN_ATTR, "true");
		} else {
			root.removeAttribute(DESKTOP_FULLSCREEN_ATTR);
		}
	};

	applyPlatform(bridge.platform);

	let disposed = false;
	const unsubWindow = bridge.subscribeWindowState?.((state) => {
		if (!disposed) applyWindowState(state);
	});
	void bridge
		.getWindowState?.()
		.then((state) => {
			if (!disposed) applyWindowState(state);
		})
		.catch(() => {});

	const appearance = options.appearance ?? appearanceStore();
	let lastTheme = appearance.get().theme;
	bridge.setWindowTheme?.(lastTheme);
	const unsubAppearance = appearance.subscribe(() => {
		const nextTheme = appearance.get().theme;
		if (nextTheme === lastTheme) return;
		lastTheme = nextTheme;
		bridge.setWindowTheme?.(nextTheme);
	});

	return () => {
		disposed = true;
		unsubWindow?.();
		unsubAppearance();
		root.removeAttribute(DESKTOP_PLATFORM_ATTR);
		root.removeAttribute(DESKTOP_FULLSCREEN_ATTR);
	};
}
