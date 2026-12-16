import { type ChildProcess, type SpawnOptions, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import {
	type ComputerUseDriverInfo,
	type ComputerUseMacPermissions,
	type ComputerUsePermissionAction,
	type ComputerUsePlatform,
	type ComputerUseWinPermissions,
	MIN_CUA_DRIVER_VERSION,
	VERIFIED_CUA_DRIVER_SERIES,
} from "./types.ts";

export class ComputerUseDriverError extends Error {
	readonly code: "unsupported_platform" | "not_installed" | "invalid_action" | "action_failed";

	constructor(code: "unsupported_platform" | "not_installed" | "invalid_action" | "action_failed", message: string) {
		super(message);
		this.name = "ComputerUseDriverError";
		this.code = code;
	}
}

export type CommandExecResult = {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
};

export type DriverHost = {
	readonly platform: NodeJS.Platform;
	readonly env: NodeJS.ProcessEnv;
	readonly home: string;
	readonly now?: () => number;
	exists(path: string): boolean;
	exec(
		command: string,
		args: readonly string[],
		options?: { timeoutMs?: number; env?: NodeJS.ProcessEnv },
	): Promise<CommandExecResult>;
	spawnDetached(command: string, args: readonly string[], options?: { env?: NodeJS.ProcessEnv }): Promise<void>;
	isWindowsInteractiveDesktop?(): Promise<boolean>;
	isWindowsElevated?(): Promise<boolean>;
};

const EXEC_TIMEOUT_MS = 10_000;
const DETACHED_SPAWN_TIMEOUT_MS = 8_000;

export function resolveComputerUsePlatform(platform: NodeJS.Platform): ComputerUsePlatform {
	if (platform === "darwin") return "darwin";
	if (platform === "win32") return "win32";
	return "unsupported";
}

export function parseDriverSemver(output: string): { major: number; minor: number; patch: number; raw: string } | null {
	const match = /(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?/.exec(output);
	if (!match) return null;
	const major = Number(match[1]);
	const minor = Number(match[2]);
	const patch = Number(match[3]);
	if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
	return { major, minor, patch, raw: `${major}.${minor}.${patch}` };
}

export function compareSemver(
	a: { major: number; minor: number; patch: number },
	b: { major: number; minor: number; patch: number },
): number {
	if (a.major !== b.major) return a.major - b.major;
	if (a.minor !== b.minor) return a.minor - b.minor;
	return a.patch - b.patch;
}

export function isUnverifiedDriverVersion(parsed: { major: number; minor: number; patch: number }): boolean {
	const [majStr, minStr] = VERIFIED_CUA_DRIVER_SERIES.split(".");
	const verMajor = Number(majStr);
	const verMinor = Number(minStr);
	return parsed.major > verMajor || (parsed.major === verMajor && parsed.minor > verMinor);
}

export function needsWindowsCmdShell(executablePath: string): boolean {
	return process.platform === "win32" && /\.(cmd|bat)$/i.test(executablePath);
}

function quoteWindowsCmdArg(arg: string): string {
	const escaped = arg.replace(/"/g, '""');
	return `"${escaped}"`;
}

/**
 * Spawns a driver binary safely across macOS and Windows.
 * For Windows `.cmd`/`.bat` shims, invokes `cmd.exe /d /s /c` with explicit quoting so paths containing spaces
 * (e.g. `C:\Users\John Smith\...`) do not fail under Node's `shell: true`.
 */
export function spawnDriverProcess(
	executablePath: string,
	args: readonly string[],
	options: Omit<SpawnOptions, "shell" | "windowsVerbatimArguments"> = {},
): ChildProcess {
	if (needsWindowsCmdShell(executablePath)) {
		const comspec = process.env.ComSpec || "cmd.exe";
		const cmdLine = `"${[quoteWindowsCmdArg(executablePath), ...args.map(quoteWindowsCmdArg)].join(" ")}"`;
		return spawn(comspec, ["/d", "/s", "/c", cmdLine], {
			...options,
			windowsHide: true,
			windowsVerbatimArguments: true,
		});
	}
	return spawn(executablePath, [...args], {
		...options,
		windowsHide: true,
	});
}

/** Terminates a spawned driver process; on Windows `.cmd`/`.bat` shims, kills the entire process tree via `taskkill`. */
export function terminateDriverProcess(
	child: ChildProcess,
	executablePath: string,
	signal: "SIGTERM" | "SIGKILL",
): void {
	if (needsWindowsCmdShell(executablePath) && child.pid !== undefined && child.pid > 0) {
		try {
			spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
				timeout: 1_500,
			});
			return;
		} catch {
			// Fall back to Node child.kill below
		}
	}
	try {
		child.kill(signal);
	} catch {
		// Already exited
	}
}

function defaultExec(
	command: string,
	args: readonly string[],
	options?: { timeoutMs?: number; env?: NodeJS.ProcessEnv },
): Promise<CommandExecResult> {
	return new Promise((resolve) => {
		const child = spawnDriverProcess(command, args, {
			env: options?.env ?? process.env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		let settled = false;
		const finish = (exitCode: number) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve({ exitCode, stdout, stderr });
		};
		const timer = setTimeout(() => {
			terminateDriverProcess(child, command, "SIGKILL");
			finish(124);
		}, options?.timeoutMs ?? EXEC_TIMEOUT_MS);
		child.stdout?.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
		});
		child.once("error", (err) => {
			stderr += err.message;
			finish(127);
		});
		child.once("close", (code) => {
			finish(code ?? 1);
		});
	});
}

function defaultSpawnDetached(
	command: string,
	args: readonly string[],
	options?: { env?: NodeJS.ProcessEnv },
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, [...args], {
			env: options?.env ?? process.env,
			detached: true,
			stdio: "ignore",
		});
		const timer = setTimeout(
			() => reject(new ComputerUseDriverError("action_failed", "Timed out launching system helper.")),
			DETACHED_SPAWN_TIMEOUT_MS,
		);
		child.once("error", (err) => {
			clearTimeout(timer);
			reject(new ComputerUseDriverError("action_failed", `Failed to launch "${command}": ${err.message}`));
		});
		child.once("spawn", () => {
			clearTimeout(timer);
			child.unref();
			resolve();
		});
	});
}

function defaultWindowsElevated(): boolean {
	try {
		const res = spawnSync("net", ["session"], { stdio: "ignore", windowsHide: true, timeout: 3_000 });
		return res.status === 0;
	} catch {
		return false;
	}
}

export function systemDriverHost(env: NodeJS.ProcessEnv = process.env): DriverHost {
	return {
		platform: process.platform,
		env,
		home: homedir(),
		now: Date.now,
		exists: existsSync,
		exec: defaultExec,
		spawnDetached: defaultSpawnDetached,
		isWindowsInteractiveDesktop: async () => {
			const sessionName = env.SESSIONNAME ?? "";
			return sessionName.toLowerCase() !== "services";
		},
		isWindowsElevated: async () => defaultWindowsElevated(),
	};
}

function findOnPath(host: DriverHost, names: readonly string[]): string | null {
	const windows = host.platform === "win32";
	const pathApi = windows ? win32 : posix;
	const raw = host.env[windows ? "Path" : "PATH"] ?? host.env.PATH ?? host.env.Path ?? "";
	for (const entry of raw.split(windows ? ";" : ":")) {
		const trimmed = entry.trim();
		if (!trimmed) continue;
		for (const name of names) {
			const candidate = pathApi.join(trimmed, name);
			if (host.exists(candidate)) return candidate;
		}
	}
	return null;
}

function enclosingMacAppBundle(executablePath: string): string | null {
	const marker = ".app/Contents/MacOS/";
	const idx = executablePath.indexOf(marker);
	if (idx === -1) return null;
	return executablePath.slice(0, idx + 4);
}

export function resolveMacAppBundle(host: DriverHost, executablePath?: string | null): string | null {
	if (executablePath) {
		const enclosing = enclosingMacAppBundle(executablePath);
		if (enclosing && host.exists(enclosing)) return enclosing;
	}
	for (const candidate of ["/Applications/CuaDriver.app", posix.join(host.home, "Applications", "CuaDriver.app")]) {
		if (host.exists(candidate)) return candidate;
	}
	return null;
}

export function discoverCuaDriver(
	host: DriverHost,
	options?: { readonly driverPath?: string },
): {
	readonly executablePath: string | null;
	readonly appBundlePath: string | null;
	readonly missingReason: string | null;
} {
	if (host.platform === "darwin") {
		if (options?.driverPath) {
			if (!host.exists(options.driverPath)) {
				return {
					executablePath: null,
					appBundlePath: null,
					missingReason: `CUA_DRIVER_PATH_MISSING: Configured computerUse.driverPath does not exist: ${options.driverPath}`,
				};
			}
			const bundle = resolveMacAppBundle(host, options.driverPath);
			return { executablePath: options.driverPath, appBundlePath: bundle, missingReason: null };
		}
		const bundle = resolveMacAppBundle(host, null);
		const bundleBin = bundle ? posix.join(bundle, "Contents", "MacOS", "cua-driver") : null;
		const fromPath = findOnPath(host, ["cua-driver"]);
		const standardCandidates = [
			...(bundleBin ? [bundleBin] : []),
			posix.join(host.home, ".local", "bin", "cua-driver"),
			"/opt/homebrew/bin/cua-driver",
			"/usr/local/bin/cua-driver",
		];
		const exe = fromPath ?? standardCandidates.find((p) => host.exists(p)) ?? null;
		if (!exe) {
			return {
				executablePath: null,
				appBundlePath: bundle,
				missingReason: "CUA_DRIVER_NOT_INSTALLED: Cua Driver is not installed.",
			};
		}
		if (!bundle) {
			return {
				executablePath: null,
				appBundlePath: null,
				missingReason:
					"CUA_MAC_APP_BUNDLE_MISSING: CuaDriver.app is missing from /Applications (required for macOS TCC permissions).",
			};
		}
		// Prefer the app bundle's binary when available so direct spawn uses the signed bundle executable.
		const preferredExe = bundleBin && host.exists(bundleBin) ? bundleBin : exe;
		return { executablePath: preferredExe, appBundlePath: bundle, missingReason: null };
	}

	if (host.platform === "win32") {
		if (options?.driverPath) {
			if (!host.exists(options.driverPath)) {
				return {
					executablePath: null,
					appBundlePath: null,
					missingReason: `CUA_DRIVER_PATH_MISSING: Configured computerUse.driverPath does not exist: ${options.driverPath}`,
				};
			}
			return { executablePath: options.driverPath, appBundlePath: null, missingReason: null };
		}
		const fromPath = findOnPath(host, ["cua-driver.exe", "cua-driver.cmd", "cua-driver"]);
		if (fromPath) {
			return { executablePath: fromPath, appBundlePath: null, missingReason: null };
		}
		const localAppData = host.env.LOCALAPPDATA || win32.join(host.home, "AppData", "Local");
		const userProfile = host.env.USERPROFILE || host.home;
		const candidates = [
			win32.join(localAppData, "Programs", "Cua", "cua-driver", "bin", "cua-driver.exe"),
			win32.join(userProfile, ".cua-driver", "packages", "current", "cua-driver.exe"),
		];
		const found = candidates.find((p) => host.exists(p)) ?? null;
		return {
			executablePath: found,
			appBundlePath: null,
			missingReason: found ? null : "CUA_DRIVER_NOT_INSTALLED: Cua Driver is not installed.",
		};
	}

	return {
		executablePath: null,
		appBundlePath: null,
		missingReason: `CUA_UNSUPPORTED_PLATFORM: Computer Use is only supported on macOS and Windows (current platform: ${host.platform}).`,
	};
}

export async function detectComputerUseDriver(
	options: {
		readonly host?: DriverHost;
		readonly driverPath?: string;
		readonly checkUpdates?: boolean;
		readonly proxyEnv?: NodeJS.ProcessEnv;
		readonly boundaryCheckFailedReason?: string | null;
	} = {},
): Promise<ComputerUseDriverInfo> {
	const host = options.host ?? systemDriverHost();
	const checkedAt = (host.now ?? Date.now)();
	const platform = resolveComputerUsePlatform(host.platform);

	if (platform === "unsupported") {
		return {
			platform: "unsupported",
			status: "unsupported_platform",
			executablePath: null,
			appBundlePath: null,
			version: null,
			minVersion: MIN_CUA_DRIVER_VERSION,
			latestVersion: null,
			updateAvailable: false,
			unverifiedVersion: false,
			macPermissions: null,
			winPermissions: null,
			reason: "CUA_UNSUPPORTED_PLATFORM: Computer Use is currently available on macOS and Windows only.",
			checkedAt,
		};
	}

	const discovered = discoverCuaDriver(host, {
		...(options.driverPath !== undefined ? { driverPath: options.driverPath } : {}),
	});
	if (!discovered.executablePath) {
		return {
			platform,
			status: "not_installed",
			executablePath: null,
			appBundlePath: discovered.appBundlePath,
			version: null,
			minVersion: MIN_CUA_DRIVER_VERSION,
			latestVersion: null,
			updateAvailable: false,
			unverifiedVersion: false,
			macPermissions: null,
			winPermissions: null,
			reason: discovered.missingReason,
			checkedAt,
		};
	}

	const exe = discovered.executablePath;
	const versionRes = await host.exec(exe, ["--version"]);
	const parsedVersion =
		versionRes.exitCode === 0 ? parseDriverSemver(`${versionRes.stdout}\n${versionRes.stderr}`) : null;
	if (!parsedVersion) {
		return {
			platform,
			status: "unsupported_version",
			executablePath: exe,
			appBundlePath: discovered.appBundlePath,
			version: null,
			minVersion: MIN_CUA_DRIVER_VERSION,
			latestVersion: null,
			updateAvailable: false,
			unverifiedVersion: false,
			macPermissions: null,
			winPermissions: null,
			reason: `CUA_DRIVER_VERSION_UNKNOWN: Unable to determine cua-driver version (${versionRes.stderr.trim() || `exit ${versionRes.exitCode}`}).`,
			checkedAt,
		};
	}

	const minParsed = parseDriverSemver(MIN_CUA_DRIVER_VERSION)!;
	const unverifiedVersion = isUnverifiedDriverVersion(parsedVersion);
	let latestVersion: string | null = null;
	let updateAvailable = false;

	if (options.checkUpdates) {
		const updRes = await host.exec(exe, ["check-update", "--json"], {
			timeoutMs: 12_000,
			env: options.proxyEnv ? { ...host.env, ...options.proxyEnv } : host.env,
		});
		if (updRes.exitCode === 0) {
			try {
				const payload = JSON.parse(updRes.stdout) as Record<string, unknown>;
				if (typeof payload.latest_version === "string" && payload.latest_version.trim()) {
					latestVersion = payload.latest_version.trim();
				}
				if (typeof payload.update_available === "boolean") {
					updateAvailable = payload.update_available;
				}
			} catch {
				// Best-effort update check; ignore malformed output.
			}
		}
	}

	if (compareSemver(parsedVersion, minParsed) < 0) {
		return {
			platform,
			status: "unsupported_version",
			executablePath: exe,
			appBundlePath: discovered.appBundlePath,
			version: parsedVersion.raw,
			minVersion: MIN_CUA_DRIVER_VERSION,
			latestVersion,
			updateAvailable: true,
			unverifiedVersion: false,
			macPermissions: null,
			winPermissions: null,
			reason: `CUA_DRIVER_OUTDATED: Detected cua-driver ${parsedVersion.raw}; minimum required version is ${MIN_CUA_DRIVER_VERSION}.`,
			checkedAt,
		};
	}

	if (platform === "darwin") {
		const permRes = await host.exec(exe, ["permissions", "status", "--json"]);
		let macPermissions: ComputerUseMacPermissions | null = null;
		if (permRes.exitCode === 0) {
			try {
				const payload = JSON.parse(permRes.stdout) as Record<string, unknown>;
				if (typeof payload.accessibility === "boolean" && typeof payload.screen_recording === "boolean") {
					macPermissions = {
						accessibility: payload.accessibility,
						screenRecording: payload.screen_recording,
					};
				}
			} catch {
				macPermissions = null;
			}
		}
		if (!macPermissions || !macPermissions.accessibility || !macPermissions.screenRecording) {
			const missing: string[] = [];
			if (!macPermissions || !macPermissions.accessibility) missing.push("Accessibility");
			if (!macPermissions || !macPermissions.screenRecording) missing.push("Screen Recording");
			return {
				platform,
				status: "permissions_missing",
				executablePath: exe,
				appBundlePath: discovered.appBundlePath,
				version: parsedVersion.raw,
				minVersion: MIN_CUA_DRIVER_VERSION,
				latestVersion,
				updateAvailable,
				unverifiedVersion,
				macPermissions: macPermissions ?? { accessibility: false, screenRecording: false },
				winPermissions: null,
				reason: `CUA_MAC_PERMISSIONS_MISSING: Missing macOS system permissions for CuaDriver.app: ${missing.join(", ")}.`,
				checkedAt,
			};
		}

		if (options.boundaryCheckFailedReason) {
			return {
				platform,
				status: "boundary_check_failed",
				executablePath: exe,
				appBundlePath: discovered.appBundlePath,
				version: parsedVersion.raw,
				minVersion: MIN_CUA_DRIVER_VERSION,
				latestVersion,
				updateAvailable,
				unverifiedVersion,
				macPermissions,
				winPermissions: null,
				reason: options.boundaryCheckFailedReason,
				checkedAt,
			};
		}

		return {
			platform,
			status: "ready",
			executablePath: exe,
			appBundlePath: discovered.appBundlePath,
			version: parsedVersion.raw,
			minVersion: MIN_CUA_DRIVER_VERSION,
			latestVersion,
			updateAvailable,
			unverifiedVersion,
			macPermissions,
			winPermissions: null,
			reason: null,
			checkedAt,
		};
	}

	// Windows detection: interactive desktop check + elevation check + `cua-driver doctor --json`
	const interactiveDesktop = (await host.isWindowsInteractiveDesktop?.()) ?? true;
	const elevated = (await host.isWindowsElevated?.()) ?? false;
	const docRes = await host.exec(exe, ["doctor", "--json"]);
	let doctorOk = docRes.exitCode === 0;
	let doctorError: string | null = null;
	if (docRes.stdout.trim()) {
		try {
			const payload = JSON.parse(docRes.stdout) as Record<string, unknown>;
			if (typeof payload.ok === "boolean") doctorOk = payload.ok;
		} catch {
			// Keep exit-code decision
		}
	}
	if (!doctorOk) {
		doctorError = docRes.stderr.trim() || "cua-driver doctor reported an unhealthy environment.";
	}
	const winPermissions: ComputerUseWinPermissions = {
		interactiveDesktop,
		elevated,
		doctorOk,
	};
	if (!interactiveDesktop || !doctorOk) {
		return {
			platform,
			status: "permissions_missing",
			executablePath: exe,
			appBundlePath: null,
			version: parsedVersion.raw,
			minVersion: MIN_CUA_DRIVER_VERSION,
			latestVersion,
			updateAvailable,
			unverifiedVersion,
			macPermissions: null,
			winPermissions,
			reason: !interactiveDesktop
				? "CUA_WIN_DESKTOP_UNAVAILABLE: Cua Driver must run inside an interactive Windows user desktop session (not Session 0)."
				: `CUA_WIN_DOCTOR_FAILED: ${doctorError}`,
			checkedAt,
		};
	}

	if (options.boundaryCheckFailedReason) {
		return {
			platform,
			status: "boundary_check_failed",
			executablePath: exe,
			appBundlePath: null,
			version: parsedVersion.raw,
			minVersion: MIN_CUA_DRIVER_VERSION,
			latestVersion,
			updateAvailable,
			unverifiedVersion,
			macPermissions: null,
			winPermissions,
			reason: options.boundaryCheckFailedReason,
			checkedAt,
		};
	}

	return {
		platform,
		status: "ready",
		executablePath: exe,
		appBundlePath: null,
		version: parsedVersion.raw,
		minVersion: MIN_CUA_DRIVER_VERSION,
		latestVersion,
		updateAvailable,
		unverifiedVersion,
		macPermissions: null,
		winPermissions,
		reason: null,
		checkedAt,
	};
}

export async function configureComputerUsePermissions(
	action: ComputerUsePermissionAction,
	options: {
		readonly host?: DriverHost;
		readonly driverPath?: string;
	} = {},
): Promise<{ readonly ok: true; readonly detail?: string }> {
	const host = options.host ?? systemDriverHost();
	const platform = resolveComputerUsePlatform(host.platform);
	if (platform === "unsupported") {
		throw new ComputerUseDriverError("unsupported_platform", "Computer Use is only supported on macOS and Windows.");
	}
	const discovered = discoverCuaDriver(host, {
		...(options.driverPath !== undefined ? { driverPath: options.driverPath } : {}),
	});

	if (platform === "darwin") {
		switch (action) {
			case "open_accessibility":
				await host.spawnDetached("open", [
					"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
				]);
				return { ok: true };
			case "open_screen_recording":
				await host.spawnDetached("open", [
					"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
				]);
				return { ok: true };
			case "reveal_driver": {
				const target = discovered.appBundlePath ?? discovered.executablePath;
				if (!target) {
					throw new ComputerUseDriverError("not_installed", "Cua Driver is not installed.");
				}
				await host.spawnDetached("open", ["-R", target]);
				return { ok: true };
			}
			case "grant_guide": {
				if (!discovered.executablePath) {
					throw new ComputerUseDriverError("not_installed", "Cua Driver is not installed.");
				}
				await host.spawnDetached(discovered.executablePath, ["permissions", "grant"]);
				return { ok: true };
			}
			default:
				throw new ComputerUseDriverError("invalid_action", `Permission action "${action}" is not supported on macOS.`);
		}
	}

	// Windows permission / environment actions
	switch (action) {
		case "reveal_driver": {
			if (!discovered.executablePath) {
				throw new ComputerUseDriverError("not_installed", "Cua Driver is not installed.");
			}
			await host.spawnDetached("explorer.exe", [`/select,${discovered.executablePath}`]);
			return { ok: true };
		}
		case "run_self_test": {
			if (!discovered.executablePath) {
				throw new ComputerUseDriverError("not_installed", "Cua Driver is not installed.");
			}
			const res = await host.exec(discovered.executablePath, ["test", "--json"], { timeoutMs: 15_000 });
			if (res.exitCode !== 0) {
				throw new ComputerUseDriverError(
					"action_failed",
					res.stderr.trim() || res.stdout.trim() || `cua-driver test exited with code ${res.exitCode}.`,
				);
			}
			return { ok: true, detail: res.stdout.trim() };
		}
		default:
			throw new ComputerUseDriverError("invalid_action", `Permission action "${action}" is not supported on Windows.`);
	}
}
