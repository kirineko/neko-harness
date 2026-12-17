import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";
import { afterEach, describe, expect, it } from "vitest";
import { spawnProcess } from "../../../test/process.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import {
	ComputerUseBoundaryError,
	ComputerUseRuntimeError,
	ComputerUseRuntimeManager,
} from "../src/computer-use/driver-runtime.ts";
import { buildControlCapabilityManifest } from "../src/computer-use/manifest.ts";
import { DEFAULT_COMPUTER_USE_CAPABILITIES } from "../src/computer-use/types.ts";
import { createFakeCuaDriverBinary, readCuaCalls } from "./fixtures/fake-cua-driver.ts";

const dirs: string[] = [];

function makeTempDir(prefix = "neko-cua-rt-"): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of dirs.splice(0)) removeDirSync(dir);
});

describe.skipIf(process.platform === "win32")("ComputerUseRuntimeManager and Capability Manifest v3", () => {
	it("passes boundary self-check, executes authorized calls, and restarts when authorized apps change", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const callLog = join(dir, "calls.jsonl");
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			env: { ...process.env, FAKE_CUA_CALL_LOG: callLog },
		});

		try {
			// Catalog runtime lists apps and tears down immediately
			const catalogRes = await manager.runCatalogListApps({ executablePath: exe, platform: "darwin" });
			expect(catalogRes.isError).toBeUndefined();
			const apps = (catalogRes.structuredContent as { apps: Array<{ bundle_id: string }> }).apps;
			expect(apps.some((a) => a.bundle_id === "com.apple.calculator")).toBe(true);

			// Control runtime starts with Calculator authorized
			const h1 = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: ["com.apple.calculator"],
			});
			expect(h1.generation).toBeGreaterThan(0);
			expect(h1.tools.length).toBe(63);

			const calcLaunch = await h1.callTool("launch_app", { bundle_id: "com.apple.calculator" });
			expect(calcLaunch.isError).toBeUndefined();

			// TextEdit is outside manifest -> rejected by bounded daemon
			const textEditDenied = await h1.callTool("launch_app", { bundle_id: "com.apple.TextEdit" });
			expect(textEditDenied.isError).toBe(true);

			// Same config reuses generation
			const h1Same = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: ["com.apple.calculator"],
			});
			expect(h1Same.generation).toBe(h1.generation);

			// Adding TextEdit restarts daemon with new generation
			const h2 = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: ["com.apple.calculator", "com.apple.TextEdit"],
			});
			expect(h2.generation).toBeGreaterThan(h1.generation);
			const textEditAllowed = await h2.callTool("launch_app", { bundle_id: "com.apple.TextEdit" });
			expect(textEditAllowed.isError).toBeUndefined();
		} finally {
			await manager.close();
		}
	});

	it("fails closed with boundary_check_failed when bounded mode does not reject out-of-manifest requests", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		let observedReason: string | null = null;
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			env: { ...process.env, FAKE_CUA_BYPASS_BOUNDARY: "1" },
			onBoundaryFailure: (r) => {
				observedReason = r;
			},
		});

		try {
			await expect(
				manager.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: ["com.apple.calculator"],
				}),
			).rejects.toThrowError(ComputerUseBoundaryError);
			expect(manager.isControlRunning).toBe(false);
			expect(manager.boundaryFailureReason).toContain("CUA_BOUNDARY_FAILED:");
			expect(observedReason).toBe(manager.boundaryFailureReason);
		} finally {
			await manager.close();
		}
	});
});

describe("Windows bounded launch contract", () => {
	it("passes the boundary self-check against the Windows launch_app contract, which reads `path` only", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const callLog = join(dir, "calls.jsonl");
		const calcPath = "C:\\Windows\\System32\\calc.exe";
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			env: { ...process.env, FAKE_CUA_PLATFORM: "win32", FAKE_CUA_CALL_LOG: callLog },
		});

		try {
			const handle = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "win32",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: [calcPath],
			});
			expect(manager.isControlRunning).toBe(true);
			expect(manager.boundaryFailureReason).toBeNull();

			const launched = await handle.callTool("launch_app", { path: calcPath });
			expect(launched.isError).toBeUndefined();
			const legacyField = await handle.callTool("launch_app", { executable: calcPath });
			expect(legacyField.isError).toBe(true);

			const calls = readCuaCalls(callLog);
			expect(calls.filter((call) => call.tool === "launch_app").map((call) => call.args)).toEqual([{ path: calcPath }]);
		} finally {
			await manager.close();
		}
	});

	it("keeps the driver's answer in the boundary failure when the launch probe is not a manifest rejection", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		// Fake driver follows the macOS contract (`bundle_id`) while the runtime probes as Windows (`path`): the driver
		// answers with an argument error that is not a manifest rejection, the exact shape behind the original report.
		const manager = new ComputerUseRuntimeManager({ stateDir: join(dir, "state"), socketDir: dir });

		try {
			const error = await manager
				.ensureControlRuntime({
					executablePath: exe,
					platform: "win32",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: ["C:\\Windows\\System32\\calc.exe"],
				})
				.then(
					() => null,
					(e: unknown) => e,
				);
			expect(error).toBeInstanceOf(ComputerUseBoundaryError);
			expect(manager.isControlRunning).toBe(false);
			expect(manager.boundaryFailureReason).toContain("Unlisted application launch was not rejected");
			expect(manager.boundaryFailureReason).toContain(
				"Driver response: Permission denied: bounded launch requires a bundle_id or an absolute application path",
			);
		} finally {
			await manager.close();
		}
	});
});

describe.skipIf(process.platform === "win32")("ComputerUseRuntimeManager lifecycle", () => {
	it("latches boundary_check_failed when the driver answers an unlisted probe with an unrelated JSON-RPC error", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			env: { ...process.env, FAKE_CUA_BOUNDARY_RPC_ERROR: "1" },
		});

		try {
			await expect(
				manager.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: ["com.apple.calculator"],
				}),
			).rejects.toThrowError(ComputerUseBoundaryError);
			expect(manager.isControlRunning).toBe(false);
			expect(manager.boundaryFailureReason).toContain("CUA_BOUNDARY_FAILED:");
			expect(manager.boundaryFailureReason).toContain("Driver response:");
			expect(manager.boundaryFailureReason).toContain("unsupported request shape");
		} finally {
			await manager.close();
		}
	});

	it("does not latch boundary_check_failed when the driver connection drops during the self-check", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			env: { ...process.env, FAKE_CUA_CRASH_ON_TOOL: "get_desktop_state" },
		});

		try {
			const error = await manager
				.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: ["com.apple.calculator"],
				})
				.then(
					() => null,
					(e: unknown) => e,
				);
			expect(error).toBeInstanceOf(ComputerUseRuntimeError);
			expect(error).not.toBeInstanceOf(ComputerUseBoundaryError);
			expect((error as Error).message).toContain("Boundary self-check interrupted");
			expect(manager.isControlRunning).toBe(false);
			expect(manager.boundaryFailureReason).toBeNull();
		} finally {
			await manager.close();
		}
	});

	it("fails cleanly without auto-spawning any daemon when private socket is not ready", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));

		// 1) `mcp --embedded --socket <nonexistent>` fails immediately without starting a daemon
		const missingSock = join(dir, "missing.sock");
		const transport = new StdioTransport({
			command: exe,
			args: ["mcp", "--embedded", "--socket", missingSock],
			cwd: dir,
			env: Object.fromEntries(
				Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
			),
			onStderr: () => {},
		});
		const client = new McpClient({ name: "probe", version: "0.0.0", requestTimeoutMs: 2_000 });
		await expect(client.connect(transport)).rejects.toThrow();
		await client.close().catch(() => {});
		expect(existsSync(missingSock)).toBe(false);

		// 2) Daemon fails to bind socket within timeout -> throws ComputerUseRuntimeError and cleans up
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			socketReadyTimeoutMs: 300,
			env: { ...process.env, FAKE_CUA_NO_SOCKET: "1" },
		});
		try {
			await expect(
				manager.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: [],
				}),
			).rejects.toThrowError(ComputerUseRuntimeError);
			expect(manager.isControlRunning).toBe(false);
		} finally {
			await manager.close();
		}
	});

	it("cuts off in-flight batch calls immediately on stopControlRuntime so no further steps execute", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const callLog = join(dir, "calls.jsonl");
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			env: { ...process.env, FAKE_CUA_CALL_LOG: callLog, FAKE_CUA_STEP_DELAY_MS: "120" },
		});

		try {
			const h = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: ["com.apple.calculator"],
			});
			const batchOutcome = h
				.callTool("run_steps", {
					pid: 4100,
					window_id: 41001,
					steps: Array.from({ length: 10 }, (_, idx) => ({
						tool: "click",
						args: { pid: 4100, window_id: 41001, x: idx * 10, y: 10 },
					})),
				})
				.then(
					() => null,
					(err: unknown) => err,
				);

			await new Promise((r) => setTimeout(r, 200));
			await manager.stopControlRuntime();
			const settledErr = await batchOutcome;
			expect(settledErr).toBeInstanceOf(Error);

			const countAfterStop = existsSync(callLog)
				? readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).length
				: 0;
			expect(countAfterStop).toBeLessThan(10);

			// Wait 300ms and confirm ZERO additional calls landed after stopControlRuntime
			await new Promise((r) => setTimeout(r, 300));
			const countLater = existsSync(callLog)
				? readFileSync(callLog, "utf8").trim().split("\n").filter(Boolean).length
				: 0;
			expect(countLater).toBe(countAfterStop);
		} finally {
			await manager.close();
		}
	});

	it("cleans up orphaned daemon processes left behind by a previous crashed gateway", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const stateDir = join(dir, "state");
		const orphanSock = join(dir, "orphan.sock");
		const orphanPidFile = join(stateDir, "orphan.pid");
		const orphanManifest = join(stateDir, "orphan.manifest.yaml");

		const manager = new ComputerUseRuntimeManager({ stateDir, socketDir: dir });
		mkdirSync(stateDir, { recursive: true });
		writeFileSync(
			orphanManifest,
			buildControlCapabilityManifest({
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: [],
			}),
			"utf8",
		);

		const orphan = spawnProcess([
			exe,
			"serve",
			"--socket",
			orphanSock,
			"--pid-file",
			orphanPidFile,
			"--permission-mode",
			"bounded",
			"--capability-manifest",
			orphanManifest,
			"--approve-capability-manifest",
		]);

		try {
			for (let i = 0; i < 40 && !existsSync(orphanSock); i++) {
				await new Promise((r) => setTimeout(r, 40));
			}
			expect(existsSync(orphanSock)).toBe(true);

			writeFileSync(
				join(stateDir, "control-1.meta.json"),
				JSON.stringify({
					pid: orphan.pid,
					endpoint: orphanSock,
					executablePath: exe,
					manifestPath: orphanManifest,
					pidFilePath: orphanPidFile,
				}),
				"utf8",
			);

			await manager.cleanupStaleRuntimes();
			const exitCode = await orphan.exited;
			expect(exitCode).toBe(0);
			expect(existsSync(orphanSock)).toBe(false);
			expect(existsSync(join(stateDir, "control-1.meta.json"))).toBe(false);
		} finally {
			orphan.kill("SIGKILL");
			await manager.close();
		}
	});

	it("clears #control and auto-recovers on a fresh generation after an unexpected daemon crash", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const crashMarker = join(dir, "crashed-once");
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			env: {
				...process.env,
				FAKE_CUA_CRASH_ON_TOOL: "get_guide",
				FAKE_CUA_CRASH_ONCE_FILE: crashMarker,
			},
		});

		try {
			const h1 = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: ["com.apple.calculator"],
			});
			expect(manager.isControlRunning).toBe(true);

			// Trigger mid-session daemon crash
			await expect(h1.callTool("get_guide", {})).rejects.toThrow();

			// Wait briefly for daemon exit event to clear #control
			for (let i = 0; i < 40 && manager.isControlRunning; i++) {
				await new Promise((r) => setTimeout(r, 30));
			}
			expect(manager.isControlRunning).toBe(false);

			// Next ensureControlRuntime with the SAME hash starts a fresh healthy generation
			const h2 = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: ["com.apple.calculator"],
			});
			expect(h2.generation).toBeGreaterThan(h1.generation);
			const ok = await h2.callTool("get_guide", {});
			expect(ok.isError).not.toBe(true);
		} finally {
			await manager.close();
		}
	});

	it("serializes concurrent config-change ensureControlRuntime calls without leaking daemons", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const stateDir = join(dir, "state");
		const manager = new ComputerUseRuntimeManager({ stateDir, socketDir: dir });

		try {
			const h0 = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: ["com.apple.calculator"],
			});
			expect(h0.generation).toBe(1);

			// Launch two concurrent calls with different authorized app sets
			const [ha, hb] = await Promise.all([
				manager.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: ["com.apple.calculator", "com.apple.TextEdit"],
				}),
				manager.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: ["com.apple.TextEdit"],
				}),
			]);
			expect(hb.generation).toBeGreaterThan(ha.generation);

			// Only the latest generation's meta file should remain; the intermediate one was cleanly stopped
			await manager.stopControlRuntime();
			expect(manager.isControlRunning).toBe(false);
		} finally {
			await manager.close();
		}
	});

	it("skips metadata owned by another live gateway process during cleanupStaleRuntimes", async () => {
		const dir = makeTempDir();
		const stateDir = join(dir, "state");
		mkdirSync(stateDir, { recursive: true });
		const manager = new ComputerUseRuntimeManager({ stateDir, socketDir: dir });

		// Spawn a benign live process to represent another live gateway ownerPid
		const otherGateway = spawnProcess([process.execPath, "-e", "setTimeout(() => {}, 30000)"]);
		try {
			const metaPath = join(stateDir, "control-99.meta.json");
			writeFileSync(
				metaPath,
				JSON.stringify({
					ownerPid: otherGateway.pid,
					pid: otherGateway.pid,
					endpoint: join(dir, "other.sock"),
					executablePath: "/nonexistent/cua-driver",
					manifestPath: join(stateDir, "other.yaml"),
					pidFilePath: join(stateDir, "other.pid"),
				}),
				"utf8",
			);

			await manager.cleanupStaleRuntimes();
			// Meta file preserved and live process untouched
			expect(existsSync(metaPath)).toBe(true);
			expect(() => process.kill(otherGateway.pid!, 0)).not.toThrow();
		} finally {
			otherGateway.kill("SIGKILL");
			await manager.close();
		}
	});

	it("interrupts an in-flight config-change drain immediately on stopControlRuntime without waiting 3s", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			env: { ...process.env, FAKE_CUA_HANG_CALL: "1" },
		});

		try {
			const h1 = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: ["com.apple.calculator"],
			});
			// Start a hung tool call so a config-change ensureControlRuntime enters the 3s drain wait
			const hungCall = h1.callTool("get_guide", {}).catch((e: unknown) => e);
			await new Promise((r) => setTimeout(r, 60));

			const restarting = manager
				.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: ["com.apple.calculator", "com.apple.TextEdit"],
				})
				.then(
					() => null,
					(e: unknown) => e,
				);
			await new Promise((r) => setTimeout(r, 60));

			const stopStart = Date.now();
			await manager.stopControlRuntime();
			const elapsed = Date.now() - stopStart;

			expect(elapsed).toBeLessThan(1_800);
			expect(manager.isControlRunning).toBe(false);
			expect(await hungCall).toBeInstanceOf(Error);
			expect(await restarting).toBeInstanceOf(ComputerUseRuntimeError);
		} finally {
			await manager.close();
		}
	});

	it("cancels queued ensureControlRuntime calls when stopControlRuntime fires mid-startup", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const probeReadyFile = join(dir, "probe-ready");
		const manager = new ComputerUseRuntimeManager({
			stateDir: join(dir, "state"),
			socketDir: dir,
			env: {
				...process.env,
				FAKE_CUA_HANG_BOUNDARY_PROBE: "1",
				FAKE_CUA_PROBE_READY_FILE: probeReadyFile,
			},
		});

		try {
			const callA = manager
				.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: ["com.apple.calculator"],
				})
				.then(
					() => null,
					(e: unknown) => e,
				);
			const callB = manager
				.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
					allowedAppIds: ["com.apple.calculator"],
				})
				.then(
					() => null,
					(e: unknown) => e,
				);

			// Wait until callA reaches the boundary self-check probe while callB is queued on #controlLock
			for (let i = 0; i < 80 && !existsSync(probeReadyFile); i++) {
				await new Promise((r) => setTimeout(r, 25));
			}
			expect(existsSync(probeReadyFile)).toBe(true);

			await manager.stopControlRuntime();

			const [errA, errB] = await Promise.all([callA, callB]);
			expect(errA).toBeInstanceOf(ComputerUseRuntimeError);
			expect(errB).toBeInstanceOf(ComputerUseRuntimeError);
			expect(manager.isControlRunning).toBe(false);
			// Interrupting startup during boundary self-check MUST NOT permanently latch boundaryFailureReason
			expect(manager.boundaryFailureReason).toBeNull();

			// Subsequent startup recovers cleanly without manual recheck (marker file prevents second hang)
			const h = await manager.ensureControlRuntime({
				executablePath: exe,
				platform: "darwin",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: ["com.apple.calculator"],
			});
			expect(manager.isControlRunning).toBe(true);
			const ok = await h.callTool("get_guide", {});
			expect(ok.isError).not.toBe(true);
		} finally {
			await manager.close();
		}
	});
});
