import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from "electron";

/**
 * 桌面端一体化无白条窗口配置与三套主题色映射（纯模块，无 Electron 运行时副作用）：
 * - macOS：titleBarStyle: "hidden" + 居中 trafficLightPosition，交通灯自然嵌入 44px 顶部拖拽区
 * - Windows：titleBarStyle: "hidden" + 透明 titleBarOverlay + 隐藏默认菜单栏，符号色随主题实时同步
 * - 其他平台：保留原生框架，隐藏菜单栏并同步底色
 */

export const DESKTOP_TITLEBAR_HEIGHT = 44;

export const DESKTOP_THEMES = ["light", "sakura", "dark"] as const;

export type DesktopThemeId = (typeof DESKTOP_THEMES)[number];

export const DEFAULT_DESKTOP_THEME: DesktopThemeId = "light";

export type DesktopWindowChromePalette = {
	readonly backgroundColor: string;
	readonly overlayColor: string;
	readonly symbolColor: string;
	readonly nativeThemeSource: "light" | "dark";
};

export type DesktopWindowState = {
	readonly platform: NodeJS.Platform;
	readonly fullScreen: boolean;
};

/** 与 packages/web/src/client/styles.css 三套主题（樱花 / 纸白 / 夜墨）的底色与正文墨色严格对齐。 */
export const DESKTOP_THEME_PALETTES: Readonly<Record<DesktopThemeId, DesktopWindowChromePalette>> = {
	sakura: {
		backgroundColor: "#fefcfe",
		overlayColor: "#00000000",
		symbolColor: "#322b34",
		nativeThemeSource: "light",
	},
	light: {
		backgroundColor: "#f7f8fa",
		overlayColor: "#00000000",
		symbolColor: "#222731",
		nativeThemeSource: "light",
	},
	dark: {
		backgroundColor: "#0e1116",
		overlayColor: "#00000000",
		symbolColor: "#e6e9ee",
		nativeThemeSource: "dark",
	},
};

export function parseDesktopTheme(raw: unknown): DesktopThemeId {
	if (typeof raw === "string" && (DESKTOP_THEMES as readonly string[]).includes(raw)) {
		return raw as DesktopThemeId;
	}
	return DEFAULT_DESKTOP_THEME;
}

export function desktopTitleBarOverlay(theme: DesktopThemeId): TitleBarOverlayOptions {
	const palette = DESKTOP_THEME_PALETTES[theme];
	return {
		color: palette.overlayColor,
		symbolColor: palette.symbolColor,
		height: DESKTOP_TITLEBAR_HEIGHT,
	};
}

export function buildWindowChromeOptions(
	platform: NodeJS.Platform,
	theme: DesktopThemeId = DEFAULT_DESKTOP_THEME,
): Pick<
	BrowserWindowConstructorOptions,
	"backgroundColor" | "titleBarStyle" | "trafficLightPosition" | "titleBarOverlay" | "autoHideMenuBar"
> {
	const palette = DESKTOP_THEME_PALETTES[theme];
	if (platform === "darwin") {
		return {
			backgroundColor: palette.backgroundColor,
			titleBarStyle: "hidden",
			// macOS 交通灯高度 12px，在 44px 顶部条中 y=16 实现精确垂直居中。
			trafficLightPosition: { x: 16, y: 16 },
		};
	}
	if (platform === "win32") {
		return {
			backgroundColor: palette.backgroundColor,
			titleBarStyle: "hidden",
			autoHideMenuBar: true,
			titleBarOverlay: desktopTitleBarOverlay(theme),
		};
	}
	return {
		backgroundColor: palette.backgroundColor,
		autoHideMenuBar: true,
	};
}
