import { describe, expect, it } from "vitest";
import {
	type CommandExecResult,
	ComputerUseDriverError,
	configureComputerUsePermissions,
	type DriverHost,
	detectComputerUseDriver,
} from "../src/computer-use/driver.ts";

function fakeHost(options: {
	platform: NodeJS.Platform;
	files?: readonly string[];
	env?: NodeJS.ProcessEnv;
	onExec?: (cmd: string, args: readonly string[]) => CommandExecResult;
	interactiveDesktop?: boolean;
	elevated?: boolean;
}) {
	const files = new Set(options.files ?? []);
	const spawned: Array<{ cmd: string; args: readonly string[] }> = [];
	const host: DriverHost = {
		platform: options.platform,
		env: options.env ?? {},
		home: options.platform === "win32" ? "C:\\Users\\neko" : "/Users/neko",
		now: () => 1_700_000_000_000,
		exists: (p) => files.has(p),
		exec: async (cmd, args) =>
			options.onExec?.(cmd, args) ?? {
				exitCode: 0,
				stdout: "cua-driver 0.73.7\n",
				stderr: "",
			},
		spawnDetached: async (cmd, args) => {
			spawned.push({ cmd, args });
		},
		isWindowsInteractiveDesktop: async () => options.interactiveDesktop ?? true,
		isWindowsElevated: async () => options.elevated ?? false,
	};
	return { host, spawned };
}

describe("computer-use driver detection and permission actions", () => {
	it("returns unsupported_platform on Linux and rejects permission actions", async () => {
		const { host } = fakeHost({ platform: "linux", files: ["/usr/local/bin/cua-driver"] });
		const info = await detectComputerUseDriver({ host });
		expect(info.status).toBe("unsupported_platform");
		expect(info.platform).toBe("unsupported");

		await expect(configureComputerUsePermissions("grant_guide", { host })).rejects.toThrowError(ComputerUseDriverError);
	});

	it("reports not_installed on macOS when binary or CuaDriver.app is missing", async () => {
		const { host: h1 } = fakeHost({ platform: "darwin", files: [] });
		expect((await detectComputerUseDriver({ host: h1 })).status).toBe("not_installed");

		// Bare CLI without /Applications/CuaDriver.app is still not_installed on macOS default discovery
		const { host: h2 } = fakeHost({ platform: "darwin", files: ["/Users/neko/.local/bin/cua-driver"] });
		const info2 = await detectComputerUseDriver({ host: h2 });
		expect(info2.status).toBe("not_installed");
		expect(info2.reason).toContain("CuaDriver.app");
	});

	it("checks version bounds, unverified series, and macOS permissions", async () => {
		const files = ["/Applications/CuaDriver.app", "/Applications/CuaDriver.app/Contents/MacOS/cua-driver"];

		// Too old
		const { host: oldHost } = fakeHost({
			platform: "darwin",
			files,
			onExec: (_cmd, args) => {
				if (args[0] === "--version") return { exitCode: 0, stdout: "cua-driver 0.72.9\n", stderr: "" };
				return { exitCode: 0, stdout: "{}", stderr: "" };
			},
		});
		const oldInfo = await detectComputerUseDriver({ host: oldHost });
		expect(oldInfo.status).toBe("unsupported_version");
		expect(oldInfo.version).toBe("0.72.9");

		// Permissions missing
		const { host: missingPermHost } = fakeHost({
			platform: "darwin",
			files,
			onExec: (_cmd, args) => {
				if (args[0] === "--version") return { exitCode: 0, stdout: "cua-driver 0.73.7\n", stderr: "" };
				if (args[0] === "permissions") {
					return {
						exitCode: 0,
						stdout: JSON.stringify({ accessibility: true, screen_recording: false }),
						stderr: "",
					};
				}
				return { exitCode: 0, stdout: "{}", stderr: "" };
			},
		});
		const missingInfo = await detectComputerUseDriver({ host: missingPermHost });
		expect(missingInfo.status).toBe("permissions_missing");
		expect(missingInfo.macPermissions).toEqual({ accessibility: true, screenRecording: false });
		expect(missingInfo.reason).toContain("Screen Recording");

		// Ready + higher unverified version + update check
		const { host: futureHost, spawned } = fakeHost({
			platform: "darwin",
			files,
			onExec: (_cmd, args) => {
				if (args[0] === "--version") return { exitCode: 0, stdout: "cua-driver 0.74.1\n", stderr: "" };
				if (args[0] === "check-update") {
					return {
						exitCode: 0,
						stdout: JSON.stringify({ latest_version: "0.74.2", update_available: true }),
						stderr: "",
					};
				}
				return {
					exitCode: 0,
					stdout: JSON.stringify({ accessibility: true, screen_recording: true }),
					stderr: "",
				};
			},
		});
		const readyInfo = await detectComputerUseDriver({ host: futureHost, checkUpdates: true });
		expect(readyInfo.status).toBe("ready");
		expect(readyInfo.unverifiedVersion).toBe(true);
		expect(readyInfo.updateAvailable).toBe(true);
		expect(readyInfo.latestVersion).toBe("0.74.2");

		// macOS permission configuration actions
		await configureComputerUsePermissions("open_accessibility", { host: futureHost });
		await configureComputerUsePermissions("open_screen_recording", { host: futureHost });
		await configureComputerUsePermissions("reveal_driver", { host: futureHost });
		await configureComputerUsePermissions("grant_guide", { host: futureHost });
		expect(spawned).toEqual([
			{ cmd: "open", args: ["x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"] },
			{ cmd: "open", args: ["x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"] },
			{ cmd: "open", args: ["-R", "/Applications/CuaDriver.app"] },
			{ cmd: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver", args: ["permissions", "grant"] },
		]);
	});

	it("discovers Windows canonical binary, checks interactive desktop and elevation, and runs Windows actions", async () => {
		const winExe = "C:\\Users\\neko\\AppData\\Local\\Programs\\Cua\\cua-driver\\bin\\cua-driver.exe";
		const { host: winReadyHost, spawned } = fakeHost({
			platform: "win32",
			files: [winExe],
			env: { LOCALAPPDATA: "C:\\Users\\neko\\AppData\\Local" },
			interactiveDesktop: true,
			elevated: false,
			onExec: (_cmd, args) => {
				if (args[0] === "--version") return { exitCode: 0, stdout: "cua-driver 0.73.7\r\n", stderr: "" };
				if (args[0] === "doctor") return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
				if (args[0] === "test") return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
				return { exitCode: 0, stdout: "", stderr: "" };
			},
		});
		const info = await detectComputerUseDriver({ host: winReadyHost });
		expect(info.status).toBe("ready");
		expect(info.executablePath).toBe(winExe);
		expect(info.winPermissions).toEqual({
			interactiveDesktop: true,
			elevated: false,
			doctorOk: true,
		});

		await configureComputerUsePermissions("reveal_driver", { host: winReadyHost });
		expect(spawned).toEqual([{ cmd: "explorer.exe", args: [`/select,${winExe}`] }]);
		const testRes = await configureComputerUsePermissions("run_self_test", { host: winReadyHost });
		expect(testRes.ok).toBe(true);

		// Session 0 non-interactive failure
		const { host: session0Host } = fakeHost({
			platform: "win32",
			files: [winExe],
			interactiveDesktop: false,
			onExec: (_cmd, args) => {
				if (args[0] === "--version") return { exitCode: 0, stdout: "cua-driver 0.73.7", stderr: "" };
				return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
			},
		});
		const s0Info = await detectComputerUseDriver({ host: session0Host });
		expect(s0Info.status).toBe("permissions_missing");
		expect(s0Info.reason).toContain("Session 0");
	});
});
