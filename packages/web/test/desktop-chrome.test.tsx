import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppearanceStore } from "../src/client/lib/appearance.ts";
import type { DesktopWindowState, NekoDesktopBridge } from "../src/client/lib/desktop-bridge.ts";
import {
	DESKTOP_FULLSCREEN_ATTR,
	DESKTOP_PLATFORM_ATTR,
	startDesktopChrome,
} from "../src/client/lib/desktop-chrome.ts";

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

let isMobileViewport = false;

Object.defineProperty(window, "matchMedia", {
	writable: true,
	configurable: true,
	value: vi.fn((query: string) => ({
		matches: query.includes("max-width") ? isMobileViewport : false,
		media: query,
		onchange: null,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		addListener: vi.fn(),
		removeListener: vi.fn(),
		dispatchEvent: vi.fn(),
	})),
});

vi.doMock("@tanstack/react-router", () => ({
	Link: ({
		to,
		children,
		className,
		activeOptions: _activeOptions,
		...rest
	}: {
		to: string;
		children: React.ReactNode;
		className?: string;
		activeOptions?: unknown;
		[key: string]: unknown;
	}) => React.createElement("a", { href: to, className, ...rest }, children),
}));

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { TopBar } = await import("../src/client/components/top-bar.tsx");
const { SessionList } = await import("../src/client/components/session-list.tsx");
const { SettingsShell } = await import("../src/client/components/settings-shell.tsx");
const { SkillsPage } = await import("../src/client/pages/skills-page.tsx");
const { WorkspacePanel } = await import("../src/client/components/workspace-panel.tsx");
const { JobPanel } = await import("../src/client/components/job-panel.tsx");
const { SubagentPanel } = await import("../src/client/components/subagent-panel.tsx");

function makeMemoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear: () => map.clear(),
		getItem: (key) => map.get(key) ?? null,
		key: (index) => [...map.keys()][index] ?? null,
		removeItem: (key) => {
			map.delete(key);
		},
		setItem: (key, value) => {
			map.set(key, value);
		},
	};
}

function makeBridge(
	platform: string,
	initialFullScreen = false,
): {
	bridge: NekoDesktopBridge;
	emitWindowState: (state: DesktopWindowState) => void;
	setWindowTheme: ReturnType<typeof vi.fn<(theme: string) => void>>;
} {
	let listener: ((state: DesktopWindowState) => void) | null = null;
	const setWindowTheme = vi.fn<(theme: string) => void>();
	const noopUpdate = async () => ({
		checkState: "up-to-date" as const,
		currentVersion: "0.6.0",
		latestVersion: "0.6.0",
		notes: null,
		phase: "idle" as const,
		downloadedBytes: 0,
		totalBytes: null,
		error: null,
		errorCode: null,
	});
	return {
		bridge: {
			platform,
			getUpdateState: noopUpdate,
			subscribeUpdateState: () => () => {},
			checkForUpdates: noopUpdate,
			startUpdate: async () => {},
			getWindowState: async () => ({ platform, fullScreen: initialFullScreen }),
			subscribeWindowState: (cb) => {
				listener = cb;
				return () => {
					listener = null;
				};
			},
			setWindowTheme,
		},
		emitWindowState: (state) => listener?.(state),
		setWindowTheme,
	};
}

async function mount(element: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	return {
		host,
		unmount: async () => {
			await act(async () => root.unmount());
			host.remove();
		},
	};
}

describe("desktop integrated chrome bridge and DOM sync", () => {
	beforeEach(() => {
		isMobileViewport = false;
		document.body.innerHTML = "";
		document.documentElement.removeAttribute(DESKTOP_PLATFORM_ATTR);
		document.documentElement.removeAttribute(DESKTOP_FULLSCREEN_ATTR);
		delete window.nekoDesktop;
	});

	afterEach(() => {
		document.body.innerHTML = "";
		document.documentElement.removeAttribute(DESKTOP_PLATFORM_ATTR);
		document.documentElement.removeAttribute(DESKTOP_FULLSCREEN_ATTR);
		delete window.nekoDesktop;
	});

	it("leaves browser neko web completely untouched when desktop bridge is absent", () => {
		const appearance = createAppearanceStore({ storage: makeMemoryStorage(), doc: document });
		appearance.start();
		const stop = startDesktopChrome({ bridge: null, doc: document, appearance });

		expect(document.documentElement.hasAttribute(DESKTOP_PLATFORM_ATTR)).toBe(false);
		expect(document.documentElement.hasAttribute(DESKTOP_FULLSCREEN_ATTR)).toBe(false);
		appearance.set({ theme: "dark" });
		expect(document.documentElement.hasAttribute(DESKTOP_PLATFORM_ATTR)).toBe(false);
		stop();
		appearance.stop();
	});

	it("sets darwin platform synchronously, tracks fullscreen state, and syncs theme changes", async () => {
		const storage = makeMemoryStorage();
		const appearance = createAppearanceStore({ storage, doc: document });
		appearance.start();
		const { bridge, emitWindowState, setWindowTheme } = makeBridge("darwin", false);

		const stop = startDesktopChrome({ bridge, doc: document, appearance });
		expect(document.documentElement.getAttribute(DESKTOP_PLATFORM_ATTR)).toBe("darwin");
		expect(document.documentElement.hasAttribute(DESKTOP_FULLSCREEN_ATTR)).toBe(false);
		expect(setWindowTheme).toHaveBeenCalledTimes(1);
		expect(setWindowTheme).toHaveBeenLastCalledWith("light");

		emitWindowState({ platform: "darwin", fullScreen: true });
		expect(document.documentElement.getAttribute(DESKTOP_FULLSCREEN_ATTR)).toBe("true");

		emitWindowState({ platform: "darwin", fullScreen: false });
		expect(document.documentElement.hasAttribute(DESKTOP_FULLSCREEN_ATTR)).toBe(false);

		// Non-theme appearance change does not trigger redundant theme IPC
		appearance.set({ size: "16" });
		expect(setWindowTheme).toHaveBeenCalledTimes(1);

		appearance.set({ theme: "dark" });
		expect(setWindowTheme).toHaveBeenCalledTimes(2);
		expect(setWindowTheme).toHaveBeenLastCalledWith("dark");

		appearance.set({ theme: "sakura" });
		expect(setWindowTheme).toHaveBeenCalledTimes(3);
		expect(setWindowTheme).toHaveBeenLastCalledWith("sakura");

		stop();
		expect(document.documentElement.hasAttribute(DESKTOP_PLATFORM_ATTR)).toBe(false);
		expect(document.documentElement.hasAttribute(DESKTOP_FULLSCREEN_ATTR)).toBe(false);
		appearance.stop();
	});

	it("sets win32 platform attribute and ignores non-integrated platforms like linux", async () => {
		const appearance = createAppearanceStore({ storage: makeMemoryStorage(), doc: document });
		appearance.start();

		const win = makeBridge("win32");
		const stopWin = startDesktopChrome({ bridge: win.bridge, doc: document, appearance });
		expect(document.documentElement.getAttribute(DESKTOP_PLATFORM_ATTR)).toBe("win32");
		expect(win.setWindowTheme).toHaveBeenCalledWith("light");
		stopWin();

		const linux = makeBridge("linux");
		const stopLinux = startDesktopChrome({ bridge: linux.bridge, doc: document, appearance });
		expect(document.documentElement.hasAttribute(DESKTOP_PLATFORM_ATTR)).toBe(false);
		expect(linux.setWindowTheme).toHaveBeenCalledWith("light");
		stopLinux();
		appearance.stop();
	});

	it("deduplicates sidebar toggle in TopBar only in desktop host while keeping browser neko web unchanged", async () => {
		// 0. Browser neko web (no desktop bridge) -> keeps TopBar toggle button even when sidebar is open
		const browserOpenBar = await mount(
			React.createElement(TopBar, { conn: "ready", sidebarOpen: true, onToggleSessions: () => {} }),
		);
		expect(browserOpenBar.host.querySelector('button[aria-label="切换侧栏"]')).not.toBeNull();
		await browserOpenBar.unmount();

		// 1. Desktop host + sidebar open -> TopBar hides duplicate toggle button and sets data-sidebar-open="true"
		window.nekoDesktop = makeBridge("darwin").bridge;
		const openBar = await mount(
			React.createElement(TopBar, { conn: "ready", sidebarOpen: true, onToggleSessions: () => {} }),
		);
		expect(openBar.host.querySelector("header.topbar")?.getAttribute("data-sidebar-open")).toBe("true");
		expect(openBar.host.querySelector('button[aria-label="切换侧栏"]')).toBeNull();
		await openBar.unmount();

		// 2. Desktop host + sidebar collapsed -> TopBar shows expand button and sets data-sidebar-open="false"
		const closedBar = await mount(
			React.createElement(TopBar, { conn: "ready", sidebarOpen: false, onToggleSessions: () => {} }),
		);
		expect(closedBar.host.querySelector("header.topbar")?.getAttribute("data-sidebar-open")).toBe("false");
		expect(closedBar.host.querySelector('button[aria-label="切换侧栏"]')).not.toBeNull();
		await closedBar.unmount();

		// 3. Mobile viewport -> TopBar always shows toggle button even when sidebarOpen=true
		isMobileViewport = true;
		const mobileBar = await mount(
			React.createElement(TopBar, { conn: "ready", sidebarOpen: true, onToggleSessions: () => {} }),
		);
		expect(mobileBar.host.querySelector("header.topbar")?.getAttribute("data-sidebar-open")).toBe("false");
		expect(mobileBar.host.querySelector('button[aria-label="切换侧栏"]')).not.toBeNull();
		await mobileBar.unmount();
		isMobileViewport = false;

		// 4. macOS SessionList places the single collapse button inside [data-sidebar-chrome-bar]
		window.nekoDesktop = makeBridge("darwin").bridge;
		const macSidebar = await mount(React.createElement(SessionList, { open: true, onClose: () => {} }));
		const chromeBar = macSidebar.host.querySelector("[data-sidebar-chrome-bar]");
		expect(chromeBar).not.toBeNull();
		expect(chromeBar?.querySelector('button[aria-label="收起侧栏"]')).not.toBeNull();
		expect(macSidebar.host.querySelectorAll('button[aria-label="收起侧栏"]')).toHaveLength(1);
		// The heading below the chrome bar holds only the search box: no gradient button, no second collapse button.
		const macHeading = macSidebar.host.querySelector(".sidebar-heading");
		expect(macHeading?.querySelector("input")).not.toBeNull();
		expect(macHeading?.querySelector('button[aria-label="收起侧栏"]')).toBeNull();
		expect(macSidebar.host.querySelector(".sidebar-new-btn")).toBeNull();
		await macSidebar.unmount();

		// 5. Windows SessionList keeps single collapse button inline in sidebar-heading without mac chrome bar
		window.nekoDesktop = makeBridge("win32").bridge;
		const winSidebar = await mount(React.createElement(SessionList, { open: true, onClose: () => {} }));
		expect(winSidebar.host.querySelector("[data-sidebar-chrome-bar]")).toBeNull();
		const heading = winSidebar.host.querySelector(".sidebar-heading");
		expect(heading).not.toBeNull();
		expect(heading?.querySelector('button[aria-label="收起侧栏"]')).not.toBeNull();
		expect(winSidebar.host.querySelectorAll('button[aria-label="收起侧栏"]')).toHaveLength(1);
		// The search box shares the drag bar with the collapse button, so it must opt out of dragging as a whole.
		expect(heading?.querySelector(".search-box input")).not.toBeNull();
		expect(winSidebar.host.querySelector(".sidebar-new-btn")).toBeNull();
		const css = readFileSync(new URL("../src/client/styles.css", import.meta.url), "utf8");
		expect(css).toMatch(
			/\[data-desktop-platform="win32"\] \.sidebar \.sidebar-heading :is\([^)]*\.search-box[^)]*\)\s*\{[^}]*no-drag/,
		);
		await winSidebar.unmount();
	});

	it("renders unified subpage header and back-to-chat navigation on SettingsShell and SkillsPage", async () => {
		const settings = await mount(
			<SettingsShell active="appearance">
				<div>body</div>
			</SettingsShell>,
		);
		const settingsHeader = settings.host.querySelector("header.subpage-header.settings-header[data-settings-drag-bar]");
		expect(settingsHeader).not.toBeNull();
		const settingsBack = settingsHeader?.querySelector('a[data-back-to-chat][href="/"]');
		expect(settingsBack).not.toBeNull();
		const settingsNav = settings.host.querySelector("nav.settings-nav");
		expect(settingsNav).not.toBeNull();
		expect(settingsNav?.querySelector('[data-back-to-chat], a[href="/"]')).toBeNull();
		await settings.unmount();

		const skills = await mount(React.createElement(SkillsPage));
		const skillsHeader = skills.host.querySelector("header.subpage-header.skills-header");
		expect(skillsHeader).not.toBeNull();
		const skillsBack = skillsHeader?.querySelector('a[data-back-to-chat][href="/"]');
		expect(skillsBack).not.toBeNull();
		expect(skillsBack?.className).toBe(settingsBack?.className);
		await skills.unmount();

		const css = readFileSync(new URL("../src/client/styles.css", import.meta.url), "utf8");
		expect(css).toContain("[data-desktop-platform] .subpage-header");
		expect(css).not.toContain(".settings-desktop-drag-bar");
	});

	it("marks right panel headers and topbar right-panel state for Windows/macOS window-button avoidance", async () => {
		const topbarClosed = await mount(
			React.createElement(TopBar, { conn: "ready", rightPanelOpen: false, onToggleSessions: () => {} }),
		);
		expect(topbarClosed.host.querySelector("header.topbar")?.getAttribute("data-right-panel-open")).toBe("false");
		await topbarClosed.unmount();

		const topbarOpen = await mount(
			React.createElement(TopBar, { conn: "ready", rightPanelOpen: true, onToggleSessions: () => {} }),
		);
		expect(topbarOpen.host.querySelector("header.topbar")?.getAttribute("data-right-panel-open")).toBe("true");
		await topbarOpen.unmount();

		const workspace = await mount(
			React.createElement(WorkspacePanel, {
				sessionId: "s1",
				open: true,
				onClose: () => {},
				changes: undefined,
			}),
		);
		const wsHeader = workspace.host.querySelector(".right-panel-header[data-right-panel-header]");
		expect(wsHeader).not.toBeNull();
		expect(wsHeader?.querySelector("button")).not.toBeNull();
		await workspace.unmount();

		const jobs = await mount(
			React.createElement(JobPanel, {
				sessionId: "s1",
				jobs: [],
				open: true,
				onClose: () => {},
			}),
		);
		const jobsHeader = jobs.host.querySelector(".right-panel-header[data-right-panel-header]");
		expect(jobsHeader).not.toBeNull();
		expect(jobsHeader?.querySelector("button")).not.toBeNull();
		await jobs.unmount();

		const subagents = await mount(
			React.createElement(SubagentPanel, {
				entries: [],
				selected: null,
				open: true,
				onSelect: () => {},
				onClose: () => {},
			}),
		);
		const subHeader = subagents.host.querySelector(".right-panel-header[data-right-panel-header]");
		expect(subHeader).not.toBeNull();
		expect(subHeader?.querySelector("button")).not.toBeNull();
		await subagents.unmount();

		const css = readFileSync(new URL("../src/client/styles.css", import.meta.url), "utf8");
		expect(css).toContain('[data-desktop-platform="win32"] .right-panel-header');
		expect(css).toContain("padding-right: calc(16px + var(--desktop-inset-right));");
		expect(css).toContain('[data-desktop-platform="win32"] .topbar[data-right-panel-open="true"]');
		expect(css).toContain('[data-desktop-platform="darwin"] .right-panel-header');
	});
});
