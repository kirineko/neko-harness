import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type CallToolResult, McpClient, McpError, StdioTransport, type Tool } from "@earendil-works/pi-mcp";
import { RUNNING_VERSION } from "../application-version.ts";
import { spawnDriverProcess, terminateDriverProcess } from "./driver.ts";
import { buildCatalogCapabilityManifest, buildControlCapabilityManifest } from "./manifest.ts";
import { COMPUTER_USE_LIMITS, type ComputerUseCapabilities, driverLaunchAppTarget } from "./types.ts";

export class ComputerUseBoundaryError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ComputerUseBoundaryError";
	}
}

export class ComputerUseRuntimeError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ComputerUseRuntimeError";
	}
}

type PersistedDaemonMeta = {
	readonly ownerPid?: number;
	readonly pid: number;
	readonly endpoint: string;
	readonly executablePath: string;
	readonly manifestPath: string;
	readonly pidFilePath: string;
};

type ActiveBoundedGeneration = {
	readonly generation: number;
	readonly configHash: string;
	readonly endpoint: string;
	readonly executablePath: string;
	readonly manifestPath: string;
	readonly pidFilePath: string;
	readonly metaPath: string | null;
	readonly daemon: ChildProcess;
	readonly client: McpClient;
	tools: readonly Tool[];
	inFlight: number;
	readonly drainWaiters: Array<() => void>;
};

export type ControlRuntimeInput = {
	readonly executablePath: string;
	readonly platform: "darwin" | "win32";
	readonly capabilities: ComputerUseCapabilities;
	readonly allowedAppIds: readonly string[];
	readonly recordingRootDir?: string;
};

export type ActiveControlHandle = {
	readonly generation: number;
	readonly tools: readonly Tool[];
	callTool(name: string, args: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<CallToolResult>;
};

export type ComputerUseRuntimeManagerOptions = {
	readonly stateDir: string;
	readonly socketDir?: string;
	readonly env?: NodeJS.ProcessEnv;
	readonly idleTimeoutMs?: number;
	readonly socketReadyTimeoutMs?: number;
	readonly requestTimeoutMs?: number;
	readonly onBoundaryFailure?: (reason: string) => void;
};

function makeEndpoint(socketDir: string): string {
	const token = randomBytes(6).toString("hex");
	if (process.platform === "win32") {
		return `\\\\.\\pipe\\neko-cua-${token}`;
	}
	return join(socketDir, `neko-cua-${token}.sock`);
}

function isPidAlive(pid: number): boolean {
	if (!Number.isSafeInteger(pid) || pid <= 1) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException | undefined)?.code === "EPERM";
	}
}

function readProcessCommandLine(pid: number): Promise<string | null> {
	return new Promise((resolve) => {
		const isWin = process.platform === "win32";
		const cmd = isWin ? "powershell.exe" : "ps";
		const args = isWin
			? [
					"-NoProfile",
					"-NonInteractive",
					"-Command",
					`(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`,
				]
			: ["-p", String(pid), "-o", "command="];
		const child = spawn(cmd, args, {
			stdio: ["ignore", "pipe", "ignore"],
			windowsHide: true,
		});
		let out = "";
		let settled = false;
		const finish = (val: string | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(val);
		};
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {
				// ignore
			}
			finish(null);
		}, 1_000);
		child.stdout.on("data", (chunk: Buffer) => {
			if (out.length < 4096) out += chunk.toString("utf8");
		});
		child.once("error", () => finish(null));
		child.once("close", (code) => finish(code === 0 ? out.trim() || null : null));
	});
}

async function isCuaDriverProcess(pid: number, executablePath?: string, endpoint?: string): Promise<boolean> {
	if (!isPidAlive(pid)) return false;
	const cmdline = await readProcessCommandLine(pid);
	if (!cmdline) return false;
	const lower = cmdline.toLowerCase();
	if (endpoint && cmdline.includes(endpoint)) return true;
	const hasServe = /\bserve\b/.test(lower);
	if (!hasServe) return false;
	if (lower.includes("cua-driver") || lower.includes("fake-cua-driver")) return true;
	if (executablePath) {
		const base = basename(executablePath).toLowerCase();
		if (base && lower.includes(base)) return true;
	}
	return false;
}

const BOUNDARY_MANIFEST_REJECTION_RE = /outside the capability manifest|bounded_resource_outside_manifest/i;

const BOUNDARY_PROBE_APP_ID = {
	darwin: "com.neko-harness.invalid-boundary-probe",
	win32: "C:\\__neko_boundary_probe__\\unlisted.exe",
} as const;

const BOUNDARY_RESPONSE_DETAIL_MAX_CHARS = 300;

function describeProbeResponse(response: string): string {
	const text = response.replace(/\s+/g, " ").trim();
	if (!text) return "empty response";
	return text.length > BOUNDARY_RESPONSE_DETAIL_MAX_CHARS
		? `${text.slice(0, BOUNDARY_RESPONSE_DETAIL_MAX_CHARS)}…`
		: text;
}

function probeEndpointAccepting(endpoint: string): Promise<boolean> {
	return new Promise((resolve) => {
		const socket = createConnection(endpoint);
		const timer = setTimeout(() => {
			socket.destroy();
			resolve(false);
		}, 250);
		socket.once("connect", () => {
			clearTimeout(timer);
			socket.end();
			resolve(true);
		});
		socket.once("error", () => {
			clearTimeout(timer);
			socket.destroy();
			resolve(false);
		});
	});
}

async function readPidFile(pidFilePath: string): Promise<number | null> {
	try {
		const raw = (await readFile(pidFilePath, "utf8")).trim();
		const pid = Number(raw);
		return Number.isInteger(pid) && pid > 1 ? pid : null;
	} catch {
		return null;
	}
}

async function waitPidDead(pid: number, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			process.kill(pid, 0);
		} catch {
			return true;
		}
		await new Promise((r) => setTimeout(r, 30));
	}
	try {
		process.kill(pid, 0);
		return false;
	} catch {
		return true;
	}
}

function extractCallText(result: CallToolResult): string {
	return (result.content ?? [])
		.map((item) => (item.type === "text" && typeof item.text === "string" ? item.text : ""))
		.join("\n");
}

function runStopCommand(executablePath: string, endpoint: string, env: NodeJS.ProcessEnv): Promise<void> {
	return new Promise((resolve) => {
		if (!existsSync(executablePath) && !executablePath.includes("\\")) {
			resolve();
			return;
		}
		const child = spawnDriverProcess(executablePath, ["stop", "--socket", endpoint], {
			env,
			stdio: "ignore",
		});
		const timer = setTimeout(() => {
			terminateDriverProcess(child, executablePath, "SIGKILL");
			resolve();
		}, 1_500);
		child.once("error", () => {
			clearTimeout(timer);
			resolve();
		});
		child.once("close", () => {
			clearTimeout(timer);
			resolve();
		});
	});
}

async function waitChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
	if (child.exitCode !== null || child.signalCode !== null) return true;
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(false), timeoutMs);
		child.once("exit", () => {
			clearTimeout(timer);
			resolve(true);
		});
	});
}

export class ComputerUseRuntimeManager {
	readonly #stateDir: string;
	readonly #socketDir: string;
	readonly #env: NodeJS.ProcessEnv;
	readonly #idleTimeoutMs: number;
	readonly #socketReadyTimeoutMs: number;
	readonly #requestTimeoutMs: number;
	readonly #onBoundaryFailure: ((reason: string) => void) | undefined;

	#control: ActiveBoundedGeneration | null = null;
	#controlLock: Promise<void> = Promise.resolve();
	#transitioning = false;
	#stopEpoch = 0;
	#activeDrainAbort: (() => void) | null = null;
	#startingAbort: (() => void) | null = null;
	#idleTimer: ReturnType<typeof setTimeout> | null = null;
	#nextGeneration = 0;
	#boundaryFailureReason: string | null = null;
	#closed = false;

	constructor(options: ComputerUseRuntimeManagerOptions) {
		this.#stateDir = options.stateDir;
		this.#socketDir = options.socketDir ?? tmpdir();
		this.#env = options.env ?? process.env;
		this.#idleTimeoutMs = options.idleTimeoutMs ?? COMPUTER_USE_LIMITS.controlIdleTimeoutMs;
		this.#socketReadyTimeoutMs = options.socketReadyTimeoutMs ?? 8_000;
		this.#requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
		this.#onBoundaryFailure = options.onBoundaryFailure;
	}

	get boundaryFailureReason(): string | null {
		return this.#boundaryFailureReason;
	}

	clearBoundaryFailure(): void {
		this.#boundaryFailureReason = null;
	}

	get isControlRunning(): boolean {
		return this.#control !== null;
	}

	async cleanupStaleRuntimes(): Promise<void> {
		if (!existsSync(this.#stateDir)) return;
		let entries: string[];
		try {
			entries = await readdir(this.#stateDir);
		} catch {
			return;
		}
		for (const name of entries) {
			if (!name.endsWith(".meta.json")) continue;
			const metaPath = join(this.#stateDir, name);
			let removeMeta = true;
			try {
				const raw = await readFile(metaPath, "utf8");
				const meta = JSON.parse(raw) as PersistedDaemonMeta;
				// Never touch a private daemon owned by another still-running Neko gateway sharing nekoDir.
				if (
					meta.ownerPid !== undefined &&
					Number.isSafeInteger(meta.ownerPid) &&
					meta.ownerPid > 1 &&
					meta.ownerPid !== process.pid &&
					isPidAlive(meta.ownerPid)
				) {
					removeMeta = false;
					continue;
				}
				if (meta.executablePath && meta.endpoint) {
					await runStopCommand(meta.executablePath, meta.endpoint, this.#env);
				}
				if (
					Number.isSafeInteger(meta.pid) &&
					meta.pid > 1 &&
					meta.pid !== process.pid &&
					(await isCuaDriverProcess(meta.pid, meta.executablePath, meta.endpoint))
				) {
					try {
						process.kill(meta.pid, "SIGTERM");
					} catch {
						// Already exited
					}
				}
				if (meta.endpoint && !meta.endpoint.startsWith("\\\\.\\pipe\\")) {
					await rm(meta.endpoint, { force: true }).catch(() => {});
				}
				if (meta.pidFilePath) await rm(meta.pidFilePath, { force: true }).catch(() => {});
				if (meta.manifestPath) await rm(meta.manifestPath, { force: true }).catch(() => {});
			} catch {
				// Best-effort cleanup of corrupt metadata
			} finally {
				if (removeMeta) {
					await rm(metaPath, { force: true }).catch(() => {});
				}
			}
		}
	}

	async #withControlLock<T>(work: () => Promise<T>): Promise<T> {
		const prev = this.#controlLock;
		let release!: () => void;
		this.#controlLock = new Promise<void>((resolve) => {
			release = resolve;
		});
		await prev;
		this.#transitioning = true;
		try {
			return await work();
		} finally {
			this.#transitioning = false;
			release();
		}
	}

	async ensureControlRuntime(input: ControlRuntimeInput): Promise<ActiveControlHandle> {
		if (this.#closed) {
			throw new ComputerUseRuntimeError("Computer Use runtime manager is closed.");
		}
		if (this.#boundaryFailureReason) {
			throw new ComputerUseBoundaryError(this.#boundaryFailureReason);
		}

		const manifestYaml = buildControlCapabilityManifest(input);
		const configHash = createHash("sha256")
			.update(`${input.executablePath}\n${input.platform}\n${manifestYaml}`)
			.digest("hex");

		if (!this.#transitioning && this.#control && this.#control.configHash === configHash) {
			this.#armIdleTimer();
			return this.#wrapHandle(this.#control);
		}

		const startEpoch = this.#stopEpoch;
		return this.#withControlLock(async () => {
			if (this.#closed || this.#stopEpoch !== startEpoch) {
				throw new ComputerUseRuntimeError("Computer Use runtime was stopped.");
			}
			if (this.#boundaryFailureReason) {
				throw new ComputerUseBoundaryError(this.#boundaryFailureReason);
			}
			if (this.#control && this.#control.configHash === configHash) {
				this.#armIdleTimer();
				return this.#wrapHandle(this.#control);
			}
			if (this.#control) {
				await this.#drainAndStopGenerationUnlocked(this.#control, startEpoch);
			}
			if (this.#closed || this.#stopEpoch !== startEpoch) {
				throw new ComputerUseRuntimeError("Computer Use runtime was stopped.");
			}

			const gen = await this.#startBoundedGeneration({
				kind: "control",
				executablePath: input.executablePath,
				platform: input.platform,
				manifestYaml,
				configHash,
				runBoundarySelfCheck: true,
				stopEpoch: startEpoch,
			});
			if (this.#closed || this.#stopEpoch !== startEpoch) {
				await this.#teardownGeneration(gen);
				throw new ComputerUseRuntimeError("Computer Use runtime was stopped during startup.");
			}
			this.#control = gen;
			this.#armIdleTimer();
			return this.#wrapHandle(gen);
		});
	}

	async stopActiveRecordingBestEffort(): Promise<boolean> {
		const current = this.#control;
		if (!current) return true;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 2_500);
		try {
			const res = await current.client.callTool("stop_recording", {}, { signal: controller.signal });
			return res.isError !== true;
		} catch {
			return false;
		} finally {
			clearTimeout(timer);
		}
	}

	/**
	 * Immediately cuts off desktop control without queuing behind `#controlLock`:
	 * interrupts any in-flight drain or startup and tears down the active runtime right away.
	 */
	async stopControlRuntime(): Promise<void> {
		this.#stopEpoch += 1;
		this.#clearIdleTimer();
		this.#activeDrainAbort?.();
		this.#startingAbort?.();
		const current = this.#control;
		this.#control = null;
		if (current) {
			await this.#teardownGeneration(current);
		}
	}

	async #stopControlRuntimeUnlocked(): Promise<void> {
		this.#clearIdleTimer();
		const current = this.#control;
		this.#control = null;
		if (current) {
			await this.#teardownGeneration(current);
		}
	}

	async runCatalogListApps(input: {
		readonly executablePath: string;
		readonly platform: "darwin" | "win32";
		readonly signal?: AbortSignal;
	}): Promise<CallToolResult> {
		if (this.#closed) {
			throw new ComputerUseRuntimeError("Computer Use runtime manager is closed.");
		}
		if (this.#boundaryFailureReason) {
			throw new ComputerUseBoundaryError(this.#boundaryFailureReason);
		}
		const manifestYaml = buildCatalogCapabilityManifest();
		const gen = await this.#startBoundedGeneration({
			kind: "catalog",
			executablePath: input.executablePath,
			platform: input.platform,
			manifestYaml,
			configHash: "catalog",
			runBoundarySelfCheck: false,
		});
		try {
			return await gen.client.callTool("list_apps", {}, { ...(input.signal ? { signal: input.signal } : {}) });
		} finally {
			await this.#teardownGeneration(gen);
		}
	}

	async close(): Promise<void> {
		this.#closed = true;
		await this.stopControlRuntime();
		await this.#controlLock.catch(() => {});
		await this.stopControlRuntime();
	}

	#wrapHandle(gen: ActiveBoundedGeneration): ActiveControlHandle {
		return {
			generation: gen.generation,
			tools: gen.tools,
			callTool: async (name, args, options) => {
				if (this.#control !== gen) {
					throw new ComputerUseRuntimeError("Computer Use runtime was stopped.");
				}
				this.#armIdleTimer();
				gen.inFlight += 1;
				try {
					return await gen.client.callTool(name, args, options);
				} finally {
					gen.inFlight -= 1;
					if (gen.inFlight === 0 && gen.drainWaiters.length > 0) {
						for (const notify of gen.drainWaiters.splice(0)) notify();
					}
					if (this.#control === gen) this.#armIdleTimer();
				}
			},
		};
	}

	async #drainAndStopGenerationUnlocked(gen: ActiveBoundedGeneration, startEpoch: number): Promise<void> {
		if (gen.inFlight > 0 && this.#stopEpoch === startEpoch) {
			let timer: ReturnType<typeof setTimeout> | undefined;
			await new Promise<void>((resolve) => {
				let settled = false;
				const done = () => {
					if (settled) return;
					settled = true;
					if (timer) clearTimeout(timer);
					if (this.#activeDrainAbort === done) this.#activeDrainAbort = null;
					resolve();
				};
				this.#activeDrainAbort = done;
				gen.drainWaiters.push(done);
				timer = setTimeout(done, 3_000);
			});
		}
		if (this.#control === gen) {
			await this.#stopControlRuntimeUnlocked();
		}
	}

	#armIdleTimer(): void {
		this.#clearIdleTimer();
		this.#idleTimer = setTimeout(() => {
			void this.stopControlRuntime();
		}, this.#idleTimeoutMs);
		this.#idleTimer.unref?.();
	}

	#clearIdleTimer(): void {
		if (this.#idleTimer) {
			clearTimeout(this.#idleTimer);
			this.#idleTimer = null;
		}
	}

	async #startBoundedGeneration(options: {
		readonly kind: "control" | "catalog";
		readonly executablePath: string;
		readonly platform: "darwin" | "win32";
		readonly manifestYaml: string;
		readonly configHash: string;
		readonly runBoundarySelfCheck: boolean;
		readonly stopEpoch?: number;
	}): Promise<ActiveBoundedGeneration> {
		const isStopped = () => this.#closed || (options.stopEpoch !== undefined && this.#stopEpoch !== options.stopEpoch);
		this.#nextGeneration += 1;
		const generation = this.#nextGeneration;
		await mkdir(this.#stateDir, { recursive: true });
		const prefix = `${options.kind}-${generation}`;
		const endpoint = makeEndpoint(this.#socketDir);
		if (!endpoint.startsWith("\\\\.\\pipe\\")) {
			await mkdir(this.#socketDir, { recursive: true });
		}
		const manifestPath = join(this.#stateDir, `${prefix}.manifest.yaml`);
		const pidFilePath = join(this.#stateDir, `${prefix}.pid`);
		const metaPath = options.kind === "control" ? join(this.#stateDir, `${prefix}.meta.json`) : null;

		await writeFile(manifestPath, options.manifestYaml, { encoding: "utf8", mode: 0o600 });

		const serveArgs = [
			"serve",
			"--socket",
			endpoint,
			"--pid-file",
			pidFilePath,
			"--no-permissions-gate",
			"--permission-mode",
			"bounded",
			"--capability-manifest",
			manifestPath,
			"--approve-capability-manifest",
		];

		const daemon = spawnDriverProcess(options.executablePath, serveArgs, {
			env: this.#env,
			stdio: ["ignore", "ignore", "pipe"],
		});

		const abortStarting = () => {
			terminateDriverProcess(daemon, options.executablePath, "SIGKILL");
		};
		if (options.kind === "control") {
			this.#startingAbort = abortStarting;
		}

		let daemonStderr = "";
		daemon.stderr?.on("data", (chunk: Buffer) => {
			if (daemonStderr.length < 4096) daemonStderr += chunk.toString("utf8");
		});
		const spawnRef: { error: Error | null } = { error: null };
		daemon.once("error", (err) => {
			spawnRef.error = err;
		});

		try {
			if (metaPath && daemon.pid) {
				const meta: PersistedDaemonMeta = {
					ownerPid: process.pid,
					pid: daemon.pid,
					endpoint,
					executablePath: options.executablePath,
					manifestPath,
					pidFilePath,
				};
				await writeFile(metaPath, JSON.stringify(meta), { encoding: "utf8", mode: 0o600 });
			}

			// Step 2: Wait for socket / named pipe to accept connections
			const deadline = Date.now() + this.#socketReadyTimeoutMs;
			let ready = false;
			while (Date.now() < deadline) {
				if (isStopped()) break;
				if (spawnRef.error) break;
				if (daemon.exitCode !== null || daemon.signalCode !== null) break;
				if (await probeEndpointAccepting(endpoint)) {
					ready = true;
					break;
				}
				await new Promise((r) => setTimeout(r, 40));
			}

			if (!ready || isStopped()) {
				await this.#killDaemonAndFiles(daemon, options.executablePath, endpoint, manifestPath, pidFilePath, metaPath);
				if (isStopped()) {
					throw new ComputerUseRuntimeError("Computer Use runtime was stopped during startup.");
				}
				const detail = spawnRef.error?.message || daemonStderr.trim() || "timed out waiting for private socket";
				throw new ComputerUseRuntimeError(`Failed to start private bounded Cua Driver daemon: ${detail}`);
			}

			// On macOS, `cua-driver serve` may disclaim into a fresh PID recorded in `--pid-file`; persist that authoritative PID.
			if (metaPath) {
				const realPid = (await readPidFile(pidFilePath)) ?? daemon.pid;
				if (realPid) {
					const meta: PersistedDaemonMeta = {
						ownerPid: process.pid,
						pid: realPid,
						endpoint,
						executablePath: options.executablePath,
						manifestPath,
						pidFilePath,
					};
					await writeFile(metaPath, JSON.stringify(meta), { encoding: "utf8", mode: 0o600 }).catch(() => {});
				}
			}

			// Step 3: Connect persistent Stdio MCP proxy with `--embedded --socket` (never auto-launches standard daemon)
			const transport = new StdioTransport({
				command: options.executablePath,
				args: ["mcp", "--embedded", "--socket", endpoint],
				cwd: this.#stateDir,
				env: { ...this.#env, CUA_DRIVER_EMBEDDED: "1" },
				onStderr: () => {},
			});
			const client = new McpClient({
				name: "neko-computer-use",
				version: RUNNING_VERSION,
				requestTimeoutMs: this.#requestTimeoutMs,
			});

			const genObj: ActiveBoundedGeneration = {
				generation,
				configHash: options.configHash,
				endpoint,
				executablePath: options.executablePath,
				manifestPath,
				pidFilePath,
				metaPath,
				daemon,
				client,
				tools: [],
				inFlight: 0,
				drainWaiters: [],
			};

			try {
				await client.connect(transport);
				genObj.tools = await client.listTools();

				// Step 4: Mandatory boundary self-check before runtime becomes usable
				if (options.runBoundarySelfCheck) {
					await this.#verifyBoundedEnforcement(client, options.platform, isStopped);
				}

				if (isStopped()) {
					await this.#teardownGeneration(genObj);
					throw new ComputerUseRuntimeError("Computer Use runtime was stopped during startup.");
				}

				daemon.once("exit", () => {
					if (this.#control === genObj) {
						this.#control = null;
						this.#clearIdleTimer();
						void client.close().catch(() => {});
						if (!endpoint.startsWith("\\\\.\\pipe\\")) {
							void rm(endpoint, { force: true }).catch(() => {});
						}
						void rm(manifestPath, { force: true }).catch(() => {});
						void rm(pidFilePath, { force: true }).catch(() => {});
						if (metaPath) void rm(metaPath, { force: true }).catch(() => {});
					}
				});

				return genObj;
			} catch (error) {
				await this.#teardownGeneration(genObj);
				throw error;
			}
		} finally {
			if (this.#startingAbort === abortStarting) {
				this.#startingAbort = null;
			}
		}
	}

	async #verifyBoundedEnforcement(
		client: McpClient,
		platform: "darwin" | "win32",
		isStopped: () => boolean,
	): Promise<void> {
		const stoppedError = () => new ComputerUseRuntimeError("Computer Use runtime was stopped during startup.");
		if (isStopped()) throw stoppedError();

		const probe = async (
			tool: string,
			args: Record<string, unknown>,
		): Promise<{ rejected: boolean; response: string }> => {
			let rejected = false;
			let response = "";
			try {
				const res = await client.callTool(tool, args);
				const text = extractCallText(res);
				rejected = res.isError === true && BOUNDARY_MANIFEST_REJECTION_RE.test(text);
				response = res.isError === true ? text : "the call succeeded";
			} catch (err) {
				if (isStopped()) throw stoppedError();
				const msg = err instanceof Error ? err.message : String(err);
				if (BOUNDARY_MANIFEST_REJECTION_RE.test(msg)) {
					rejected = true;
				} else if (!(err instanceof McpError)) {
					// Only an explicit JSON-RPC reply from the driver counts as a failed rejection. Closed connections, timeouts
					// and aborts mean the daemon never answered, so fail closed without latching a boundary failure.
					throw new ComputerUseRuntimeError(`Boundary self-check interrupted before driver responded: ${msg}`);
				}
				response = msg;
			}
			if (isStopped()) throw stoppedError();
			return { rejected, response };
		};
		const fail = (summary: string, response: string): never => {
			// Keep the driver's own answer: a rejection that fails the pattern is usually a changed driver contract
			// (e.g. renamed argument), which the fixed summary alone would misreport as "driver allowed the launch".
			const reason = `CUA_BOUNDARY_FAILED: ${summary} Driver response: ${describeProbeResponse(response)}`;
			this.#recordBoundaryFailure(reason);
			throw new ComputerUseBoundaryError(reason);
		};

		// Check 1: Unlisted tool `get_desktop_state` MUST be rejected as outside the capability manifest
		const toolProbe = await probe("get_desktop_state", {});
		if (!toolProbe.rejected) {
			fail("Unlisted tool 'get_desktop_state' was not rejected by the driver capability manifest.", toolProbe.response);
		}

		// Check 2: Unlisted sentinel application MUST be rejected as outside manifest (not "app not found" or TCC)
		const launchProbe = await probe("launch_app", driverLaunchAppTarget(platform, BOUNDARY_PROBE_APP_ID[platform]));
		if (!launchProbe.rejected) {
			fail("Unlisted application launch was not rejected by the driver capability manifest.", launchProbe.response);
		}
	}

	#recordBoundaryFailure(reason: string): void {
		this.#boundaryFailureReason = reason;
		this.#onBoundaryFailure?.(reason);
	}

	async #teardownGeneration(gen: ActiveBoundedGeneration): Promise<void> {
		// Always disconnect MCP client FIRST, then stop daemon
		await gen.client.close().catch(() => {});
		await this.#killDaemonAndFiles(
			gen.daemon,
			gen.executablePath,
			gen.endpoint,
			gen.manifestPath,
			gen.pidFilePath,
			gen.metaPath,
		);
	}

	async #killDaemonAndFiles(
		daemon: ChildProcess,
		executablePath: string,
		endpoint: string,
		manifestPath: string,
		pidFilePath: string,
		metaPath: string | null,
	): Promise<void> {
		const pidFromFile = await readPidFile(pidFilePath);
		await runStopCommand(executablePath, endpoint, this.#env);

		if (daemon.exitCode === null && daemon.signalCode === null) {
			if (!(await waitChildExit(daemon, 500))) {
				terminateDriverProcess(daemon, executablePath, "SIGTERM");
				if (!(await waitChildExit(daemon, 400))) {
					terminateDriverProcess(daemon, executablePath, "SIGKILL");
					await waitChildExit(daemon, 400);
				}
			}
		}

		if (
			pidFromFile !== null &&
			pidFromFile !== daemon.pid &&
			pidFromFile !== process.pid &&
			(await isCuaDriverProcess(pidFromFile, executablePath, endpoint))
		) {
			if (!(await waitPidDead(pidFromFile, 400))) {
				try {
					process.kill(pidFromFile, "SIGTERM");
				} catch {
					// ignore
				}
				if (!(await waitPidDead(pidFromFile, 400))) {
					try {
						process.kill(pidFromFile, "SIGKILL");
					} catch {
						// ignore
					}
					await waitPidDead(pidFromFile, 400);
				}
			}
		}

		if (!endpoint.startsWith("\\\\.\\pipe\\")) {
			await rm(endpoint, { force: true }).catch(() => {});
		}
		await rm(manifestPath, { force: true }).catch(() => {});
		await rm(pidFilePath, { force: true }).catch(() => {});
		if (metaPath) {
			await rm(metaPath, { force: true }).catch(() => {});
		}
	}
}
