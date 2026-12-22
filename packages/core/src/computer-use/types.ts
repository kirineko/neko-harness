/**
 * Browser-safe types, limits, tool whitelist and config validators for experimental Computer Use.
 * Exported as `@neko-harness/core/computer-use` for shared use across core, gateway and Web/Desktop.
 */

import type { NekoWithdrawnInput } from "../queued.ts";

export const COMPUTER_USE_EXTENSION_NAME = "neko-computer-use";

export const COMPUTER_USE_NAMESPACE = "cua";

export const COMPUTER_USE_TOOL_PREFIX = "cua__";

export const MIN_CUA_DRIVER_VERSION = "0.73.7";

export const VERIFIED_CUA_DRIVER_SERIES = "0.73";

export const COMPUTER_USE_PLATFORMS = ["darwin", "win32", "unsupported"] as const;

export type ComputerUsePlatform = (typeof COMPUTER_USE_PLATFORMS)[number];

export const COMPUTER_USE_DRIVER_STATUSES = [
	"unsupported_platform",
	"not_installed",
	"unsupported_version",
	"permissions_missing",
	"boundary_check_failed",
	"ready",
] as const;

export type ComputerUseDriverStatus = (typeof COMPUTER_USE_DRIVER_STATUSES)[number];

export const COMPUTER_USE_INSTALL_STATUSES = ["idle", "installing", "updating", "failed"] as const;

export type ComputerUseInstallStatus = (typeof COMPUTER_USE_INSTALL_STATUSES)[number];

export const COMPUTER_USE_PERMISSION_ACTIONS = [
	"grant_guide",
	"open_accessibility",
	"open_screen_recording",
	"reveal_driver",
	"run_self_test",
] as const;

export type ComputerUsePermissionAction = (typeof COMPUTER_USE_PERMISSION_ACTIONS)[number];

export const COMPUTER_USE_APP_AUTH_STATUSES = ["authorized", "requires_approval", "sensitive", "forbidden"] as const;

export type ComputerUseAppAuthStatus = (typeof COMPUTER_USE_APP_AUTH_STATUSES)[number];

export const COMPUTER_USE_BASE_TOOLS = [
	"list_apps",
	"launch_app",
	"list_windows",
	"get_guide",
	"get_window_state",
	"zoom",
	"verify_state",
	"click",
	"double_click",
	"right_click",
	"move_cursor",
	"drag",
	"scroll",
	"type_text",
	"set_value",
	"press_key",
	"hotkey",
	"invoke_menu",
	"set_window_frame",
	"run_steps",
	"run_script",
] as const;

export const COMPUTER_USE_FOREGROUND_TOOLS = ["bring_to_front"] as const;

export const COMPUTER_USE_CLIPBOARD_TOOLS = ["clipboard_read", "clipboard_write"] as const;

export const COMPUTER_USE_RECORDING_TOOLS = ["start_recording", "stop_recording", "get_recording_state"] as const;

export const COMPUTER_USE_ALL_TOOLS = [
	...COMPUTER_USE_BASE_TOOLS,
	...COMPUTER_USE_FOREGROUND_TOOLS,
	...COMPUTER_USE_CLIPBOARD_TOOLS,
	...COMPUTER_USE_RECORDING_TOOLS,
] as const;

export type ComputerUseDriverToolName = (typeof COMPUTER_USE_ALL_TOOLS)[number];

export const COMPUTER_USE_LIMITS = {
	maxAllowedApps: 200,
	maxAppIdChars: 512,
	maxAppNameChars: 200,
	maxCatalogApps: 200,
	maxBatchSteps: 64,
	maxContextScreenshots: 6,
	keepRecentScreenshots: 3,
	maxScreenshotDimension: 1024,
	screenshotQuality: 85,
	maxInstallLogChars: 8_192,
	catalogCacheTtlMs: 30_000,
	controlIdleTimeoutMs: 10 * 60 * 1000,
} as const;

export type ComputerUseCapabilities = {
	readonly allowForeground: boolean;
	readonly allowClipboard: boolean;
	readonly allowRecording: boolean;
};

export const DEFAULT_COMPUTER_USE_CAPABILITIES: ComputerUseCapabilities = {
	allowForeground: true,
	allowClipboard: false,
	allowRecording: false,
};

export type ComputerUseAllowedApp = {
	readonly id: string;
	readonly displayId?: string;
	readonly name: string;
	readonly addedAt: number;
};

export type ComputerUseMacPermissions = {
	readonly accessibility: boolean;
	readonly screenRecording: boolean;
};

export type ComputerUseWinPermissions = {
	readonly interactiveDesktop: boolean;
	readonly elevated: boolean;
	readonly doctorOk: boolean;
};

export type ComputerUseDriverInfo = {
	readonly platform: ComputerUsePlatform;
	readonly status: ComputerUseDriverStatus;
	readonly executablePath: string | null;
	readonly appBundlePath: string | null;
	readonly version: string | null;
	readonly minVersion: string;
	readonly latestVersion: string | null;
	readonly updateAvailable: boolean;
	readonly unverifiedVersion: boolean;
	readonly macPermissions: ComputerUseMacPermissions | null;
	readonly winPermissions: ComputerUseWinPermissions | null;
	readonly reason: string | null;
	readonly checkedAt: number;
};

export type ComputerUseInstallState = {
	readonly status: ComputerUseInstallStatus;
	readonly logTail: string;
	readonly error: string | null;
	readonly updatedAt: number | null;
};

export const INITIAL_COMPUTER_USE_INSTALL_STATE: ComputerUseInstallState = {
	status: "idle",
	logTail: "",
	error: null,
	updatedAt: null,
};

export type ComputerUseControlHolder = {
	readonly sessionId: string;
	readonly appId: string | null;
	readonly appName: string | null;
	readonly recordingActive: boolean;
	readonly recordingDir: string | null;
};

export type ComputerUseState = {
	readonly enabled: boolean;
	readonly riskAcknowledged: boolean;
	readonly capabilities: ComputerUseCapabilities;
	readonly allowedApps: readonly ComputerUseAllowedApp[];
	readonly driver: ComputerUseDriverInfo;
	readonly install: ComputerUseInstallState;
	readonly activeControl: ComputerUseControlHolder | null;
};

/** The result of stopping control; `withdrawn` goes only to the caller and is never part of the published state. */
export type ComputerUseStopResult = ComputerUseState & {
	readonly withdrawn?: { readonly conversationId: string; readonly items: readonly NekoWithdrawnInput[] };
};

export type SessionComputerUseView = {
	readonly available: boolean;
	readonly holdingControl: boolean;
	readonly appName: string | null;
	readonly recordingActive: boolean;
	readonly recordingDir: string | null;
};

export type NekoComputerUseConfig = {
	readonly driverPath?: string;
};

export function cuaRegisteredToolName(driverTool: string): string {
	return `${COMPUTER_USE_TOOL_PREFIX}${driverTool}`;
}

export function isComputerUseToolName(toolName: string): boolean {
	return toolName.startsWith(COMPUTER_USE_TOOL_PREFIX);
}

export function cuaDriverToolName(registeredName: string): string | null {
	if (!isComputerUseToolName(registeredName)) return null;
	const sub = registeredName.slice(COMPUTER_USE_TOOL_PREFIX.length);
	return sub.length > 0 ? sub : null;
}

export function isWindowsAumid(value: string): boolean {
	return /^[a-z0-9.-]+_[a-z0-9]{13}![a-z0-9.-]+$/i.test(value);
}

export function isWindowsExecutable(value: string): boolean {
	return /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\)[^"\r\n]+\.exe$/i.test(value);
}

export function extractLaunchAppRawId(platform: "darwin" | "win32", args: Record<string, unknown>): string {
	if (platform === "darwin") return typeof args.bundle_id === "string" ? args.bundle_id.trim() : "";
	if (args.aumid !== undefined) {
		const id = typeof args.aumid === "string" ? args.aumid.trim() : "";
		return args.executable === undefined && isWindowsAumid(id) ? id : "";
	}
	const path = typeof args.executable === "string" ? args.executable.trim() : "";
	return isWindowsExecutable(path) ? path : "";
}

/**
 * Identifier argument of the driver's own `launch_app`. It differs from the model-facing `cua__launch_app` schema on
 * Windows: Cua Driver takes the absolute executable path as `path` and does not read `executable`.
 */
export function driverLaunchAppTarget(platform: "darwin" | "win32", id: string): Record<string, string> {
	if (platform === "darwin") return { bundle_id: id };
	return isWindowsAumid(id) ? { aumid: id } : { path: id };
}

/**
 * Exact-case application identifier written into the driver capability manifest. Unlike the normalized id, Windows
 * normalization collapses repeated separators, so the raw form can be longer and must be bounded on its own.
 */
export function sanitizeAppDisplayId(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 && trimmed.length <= COMPUTER_USE_LIMITS.maxAppIdChars ? trimmed : undefined;
}

/**
 * Active driver tools for the given capability toggles.
 * `run_script` executes arbitrary JS inside the driver where Neko cannot intercept per-call `delivery_mode` or
 * `scope: "desktop"` arguments; therefore it is only exposed when foreground delivery is allowed AND screen recording
 * (which enables `resources.desktop.display: true` in the manifest) is off.
 */
export function isRunScriptAllowed(capabilities: ComputerUseCapabilities): boolean {
	return capabilities.allowForeground && !capabilities.allowRecording;
}

export function activeComputerUseDriverTools(
	capabilities: ComputerUseCapabilities,
	platform: NodeJS.Platform = process.platform,
): ComputerUseDriverToolName[] {
	const base = COMPUTER_USE_BASE_TOOLS.filter((tool) => {
		// Windows moves a screen-space overlay only. It cannot hover at window screenshot coordinates.
		if (platform === "win32" && tool === "move_cursor") return false;
		if (tool === "run_script") return isRunScriptAllowed(capabilities);
		if (platform === "win32" && tool === "invoke_menu") return capabilities.allowForeground;
		return true;
	});
	return [
		...base,
		...(capabilities.allowForeground ? COMPUTER_USE_FOREGROUND_TOOLS : []),
		...(capabilities.allowClipboard ? COMPUTER_USE_CLIPBOARD_TOOLS : []),
		...(capabilities.allowRecording ? COMPUTER_USE_RECORDING_TOOLS : []),
	];
}

export function parseComputerUseConfig(raw: unknown): NekoComputerUseConfig {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error('"computerUse" must be an object.');
	}
	const record = raw as Record<string, unknown>;
	for (const key of Object.keys(record)) {
		if (key !== "driverPath") {
			throw new Error(`"computerUse" has unknown key "${key}".`);
		}
	}
	const driverPath = record.driverPath;
	if (driverPath === undefined) return {};
	if (typeof driverPath !== "string" || driverPath.trim() === "") {
		throw new Error('"computerUse.driverPath" must be a non-empty string.');
	}
	return { driverPath: driverPath.trim() };
}
