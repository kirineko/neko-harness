import { type ComputerUseAppAuthStatus, isWindowsAumid } from "./types.ts";

export type AppSecurityClass = "normal" | "sensitive" | "forbidden";

const FORBIDDEN_MAC_BUNDLES = new Set([
	"com.kirineko.neko-harness",
	"com.neko-harness.desktop",
	"com.trycua.driver",
	"com.trycua.driver.local",
]);

const FORBIDDEN_WIN_EXES = new Set([
	"neko-harness.exe",
	"neko harness.exe",
	"cua-driver.exe",
	"applicationframehost.exe",
]);

const SENSITIVE_MAC_EXACT = new Set([
	// Terminals
	"com.apple.terminal",
	"com.googlecode.iterm2",
	"dev.warp.warp-stable",
	"net.kovidgoyal.kitty",
	"com.mitchellh.ghostty",
	"io.alacritty",
	"com.github.wez.wezterm",
	"co.zeit.hyper",
	// IDEs
	"com.microsoft.vscode",
	"com.microsoft.vscodeinsiders",
	"com.todesktop.230313mzl4w4u92",
	"com.apple.dt.xcode",
	"dev.zed.zed",
	// File Manager
	"com.apple.finder",
	// Password Managers & Keychain
	"com.bitwarden.desktop",
	"com.apple.passwords",
	"com.apple.keychainaccess",
	"org.keepassxc.keepassxc",
	// Browsers
	"com.apple.safari",
	"com.apple.safaritechnologypreview",
	"company.thebrowser.browser",
	"com.vivaldi.vivaldi",
	// System Settings
	"com.apple.systempreferences",
	"com.apple.settings",
	"com.apple.activitymonitor",
]);

const SENSITIVE_MAC_PREFIXES = [
	"com.jetbrains.",
	"com.sublimetext.",
	"com.1password.",
	"com.agilebits.",
	"com.lastpass.",
	"com.dashlane.",
	"com.google.chrome",
	"com.microsoft.edgemac",
	"org.mozilla.firefox",
	"com.brave.browser",
	"com.operasoftware.opera",
];

export const WINDOWS_WEB_BROWSERS = [
	"chrome.exe",
	"msedge.exe",
	"firefox.exe",
	"brave.exe",
	"arc.exe",
	"opera.exe",
	"vivaldi.exe",
	"chromium.exe",
	"thorium.exe",
	"iridium.exe",
] as const;

const SENSITIVE_WIN_BASENAMES = new Set([
	// Terminals
	"cmd.exe",
	"powershell.exe",
	"pwsh.exe",
	"windowsterminal.exe",
	"wt.exe",
	"mintty.exe",
	"conhost.exe",
	"alacritty.exe",
	"wezterm-gui.exe",
	// IDEs
	"code.exe",
	"code - insiders.exe",
	"cursor.exe",
	"devenv.exe",
	"idea64.exe",
	"pycharm64.exe",
	"webstorm64.exe",
	"goland64.exe",
	"clion64.exe",
	"rider64.exe",
	"zed.exe",
	"sublime_text.exe",
	// File Managers
	"explorer.exe",
	"totalcmd64.exe",
	// Password Managers
	"1password.exe",
	"bitwarden.exe",
	"keepassxc.exe",
	"keepass.exe",
	"dashlane.exe",
	...WINDOWS_WEB_BROWSERS,
	// System Settings & Admin
	"systemsettings.exe",
	"control.exe",
	"regedit.exe",
	"mmc.exe",
	"taskmgr.exe",
]);

export function normalizeAppId(rawId: string, platform: "darwin" | "win32"): string {
	const trimmed = rawId.trim();
	if (!trimmed) return "";
	if (platform === "darwin") {
		return trimmed.toLowerCase();
	}
	return trimmed.replace(/\//g, "\\").replace(/\\+/g, "\\").toLowerCase();
}

export function windowsExeBasename(normalizedWinId: string): string {
	const idx = normalizedWinId.lastIndexOf("\\");
	return idx === -1 ? normalizedWinId : normalizedWinId.slice(idx + 1);
}

export function classifyComputerUseApp(input: {
	readonly id: string;
	readonly name?: string;
	readonly platform: "darwin" | "win32";
	readonly hostExecutablePath?: string | null;
	readonly driverExecutablePath?: string | null;
}): AppSecurityClass {
	const norm = normalizeAppId(input.id, input.platform);
	if (!norm) return "forbidden";

	if (input.platform === "darwin") {
		if (FORBIDDEN_MAC_BUNDLES.has(norm) || norm.includes("neko-harness") || norm.includes("trycua.driver")) {
			return "forbidden";
		}
		if (SENSITIVE_MAC_EXACT.has(norm) || SENSITIVE_MAC_PREFIXES.some((prefix) => norm.startsWith(prefix))) {
			return "sensitive";
		}
		return "normal";
	}

	// Package names alone cannot reliably distinguish browsers, terminals and other sensitive apps.
	if (isWindowsAumid(norm)) return "sensitive";
	const base = windowsExeBasename(norm);
	const baseWithExe = base.endsWith(".exe") ? base : `${base}.exe`;
	if (FORBIDDEN_WIN_EXES.has(base) || FORBIDDEN_WIN_EXES.has(baseWithExe)) return "forbidden";
	if (input.hostExecutablePath && normalizeAppId(input.hostExecutablePath, "win32") === norm) {
		return "forbidden";
	}
	if (input.driverExecutablePath && normalizeAppId(input.driverExecutablePath, "win32") === norm) {
		return "forbidden";
	}
	if (SENSITIVE_WIN_BASENAMES.has(base) || SENSITIVE_WIN_BASENAMES.has(baseWithExe)) {
		return "sensitive";
	}
	return "normal";
}

export function resolveAppAuthStatus(input: {
	readonly securityClass: AppSecurityClass;
	readonly isAuthorized: boolean;
}): ComputerUseAppAuthStatus {
	if (input.securityClass === "forbidden") return "forbidden";
	if (input.isAuthorized) return "authorized";
	if (input.securityClass === "sensitive") return "sensitive";
	return "requires_approval";
}
