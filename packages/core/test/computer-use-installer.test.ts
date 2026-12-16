import { describe, expect, it } from "vitest";
import type { DriverHost } from "../src/computer-use/driver.ts";
import {
	ComputerUseInstaller,
	ComputerUseInstallerError,
	MACOS_INSTALL_SCRIPT_URL,
	WINDOWS_INSTALL_SCRIPT_URL,
} from "../src/computer-use/installer.ts";
import type { ComputerUseDriverInfo, ComputerUseInstallState } from "../src/computer-use/types.ts";
import type { ProxyPlan } from "../src/network-proxy-plan.ts";

function makeReadyInfo(platform: "darwin" | "win32"): ComputerUseDriverInfo {
	return {
		platform,
		status: "ready",
		executablePath:
			platform === "darwin"
				? "/Applications/CuaDriver.app/Contents/MacOS/cua-driver"
				: "C:\\Users\\neko\\AppData\\Local\\Programs\\Cua\\cua-driver\\bin\\cua-driver.exe",
		appBundlePath: platform === "darwin" ? "/Applications/CuaDriver.app" : null,
		version: "0.73.7",
		minVersion: "0.73.7",
		latestVersion: "0.73.7",
		updateAvailable: false,
		unverifiedVersion: false,
		macPermissions: platform === "darwin" ? { accessibility: true, screenRecording: true } : null,
		winPermissions: platform === "win32" ? { interactiveDesktop: true, elevated: false, doctorOk: true } : null,
		reason: null,
		checkedAt: 1000,
	};
}

function makeHost(platform: NodeJS.Platform, existingFiles: readonly string[] = []): DriverHost {
	const set = new Set(existingFiles);
	return {
		platform,
		env: {},
		home: platform === "win32" ? "C:\\Users\\neko" : "/Users/neko",
		now: () => 2000,
		exists: (p) => set.has(p),
		exec: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
		spawnDetached: async () => {},
	};
}

describe("ComputerUseInstaller", () => {
	it("rejects unsupported platforms (Linux)", async () => {
		const installer = new ComputerUseInstaller({
			host: makeHost("linux"),
			recheck: async () => makeReadyInfo("darwin"),
		});
		await expect(installer.installOrUpdate()).rejects.toThrowError(ComputerUseInstallerError);
		expect(installer.state.status).toBe("idle");
	});

	it("runs fresh macOS install with --no-connect, injects proxy env, and redacts proxy secrets", async () => {
		const states: ComputerUseInstallState[] = [];
		const fetchedUrls: string[] = [];
		const calls: Array<{ cmd: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = [];
		const proxyPlan: ProxyPlan = {
			source: "saved",
			https: { url: "http://127.0.0.1:7890", auth: { username: "neko", password: "super-secret-proxy-password" } },
			bypass: [
				{ entry: "localhost", origin: "builtin", rule: { kind: "host", host: "localhost", subdomainsOnly: false } },
			],
		};

		const installer = new ComputerUseInstaller({
			host: makeHost("darwin"),
			getProxyPlan: () => proxyPlan,
			onStateChange: (s) => states.push(s),
			fetchScript: async (url) => {
				fetchedUrls.push(url);
				return "#!/bin/bash\necho ok\n";
			},
			runner: async (cmd, args, opts) => {
				calls.push({ cmd, args, env: opts.env });
				opts.onChunk("using proxy super-secret-proxy-password...\ndone\n");
				return { exitCode: 0, output: "done\n" };
			},
			recheck: async () => makeReadyInfo("darwin"),
		});

		const info = await installer.installOrUpdate();
		expect(info.status).toBe("ready");
		expect(fetchedUrls).toEqual([MACOS_INSTALL_SCRIPT_URL]);
		expect(calls).toHaveLength(1);
		expect(calls[0]!.cmd).toBe("/bin/bash");
		expect(calls[0]!.args.slice(1)).toEqual(["--no-connect", "--no-test", "--no-modify-path"]);
		expect(calls[0]!.env.CUA_DRIVER_NO_CONNECT).toBe("1");
		expect(calls[0]!.env.HTTPS_PROXY).toContain("127.0.0.1:7890");
		expect(states.some((s) => s.status === "installing")).toBe(true);
		expect(installer.state.status).toBe("idle");
		expect(installer.state.logTail).not.toContain("super-secret-proxy-password");
		expect(installer.state.logTail).toContain("***");
	});

	it("runs fresh Windows PowerShell install with -NoConnect -NoTest -NoAutoStart -NoPathUpdate", async () => {
		const calls: Array<{ cmd: string; args: readonly string[] }> = [];
		const fetchedUrls: string[] = [];
		const installer = new ComputerUseInstaller({
			host: makeHost("win32"),
			fetchScript: async (url) => {
				fetchedUrls.push(url);
				return "Write-Output 'ok'\n";
			},
			runner: async (cmd, args, opts) => {
				calls.push({ cmd, args });
				opts.onChunk("installed\r\n");
				return { exitCode: 0, output: "installed\r\n" };
			},
			recheck: async () => makeReadyInfo("win32"),
		});

		const info = await installer.installOrUpdate();
		expect(info.status).toBe("ready");
		expect(fetchedUrls).toEqual([WINDOWS_INSTALL_SCRIPT_URL]);
		expect(calls[0]!.cmd).toBe("powershell.exe");
		expect(calls[0]!.args).toContain("-NoConnect");
		expect(calls[0]!.args).toContain("-NoTest");
		expect(calls[0]!.args).toContain("-NoAutoStart");
		expect(calls[0]!.args).toContain("-NoPathUpdate");
	});

	it("stops active runtimes before running cua-driver update --apply and enforces concurrency mutex", async () => {
		const events: string[] = [];
		let releaseRunner!: () => void;
		const gate = new Promise<void>((r) => {
			releaseRunner = r;
		});
		const macFiles = ["/Applications/CuaDriver.app", "/Applications/CuaDriver.app/Contents/MacOS/cua-driver"];

		const installer = new ComputerUseInstaller({
			host: makeHost("darwin", macFiles),
			stopRuntimes: async () => {
				events.push("stopRuntimes");
			},
			runner: async (cmd, args, opts) => {
				events.push(`${cmd} ${args.join(" ")}`);
				opts.onChunk("updating...\n");
				await gate;
				return { exitCode: 0, output: "updated\n" };
			},
			recheck: async () => {
				events.push("recheck");
				return makeReadyInfo("darwin");
			},
		});

		const p1 = installer.installOrUpdate();
		await expect(installer.installOrUpdate()).rejects.toThrow(/already in progress/);
		expect(installer.state.status).toBe("updating");

		releaseRunner();
		await p1;
		expect(events).toEqual([
			"stopRuntimes",
			"/Applications/CuaDriver.app/Contents/MacOS/cua-driver update --apply",
			"recheck",
		]);
		expect(installer.state.status).toBe("idle");
	});

	it("records failure state cleanly when script download or execution fails and allows subsequent retry", async () => {
		let failNow = true;
		const installer = new ComputerUseInstaller({
			host: makeHost("darwin"),
			fetchScript: async () => {
				if (failNow) throw new Error("network unreachable");
				return "#!/bin/bash\nexit 0\n";
			},
			runner: async () => ({ exitCode: 0, output: "ok" }),
			recheck: async () => makeReadyInfo("darwin"),
		});

		await expect(installer.installOrUpdate()).rejects.toThrow(/network unreachable/);
		expect(installer.state.status).toBe("failed");
		expect(installer.state.error).toContain("network unreachable");

		failNow = false;
		const recovered = await installer.installOrUpdate();
		expect(recovered.status).toBe("ready");
		expect(installer.state.status).toBe("idle");
		expect(installer.state.error).toBeNull();
	});
});
