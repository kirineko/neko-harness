import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RoutingDispatcher } from "../network-dispatcher.ts";
import type { ProxyEndpoint, ProxyPlan } from "../network-proxy-plan.ts";
import { type DriverHost, discoverCuaDriver, resolveComputerUsePlatform, systemDriverHost } from "./driver.ts";
import {
	COMPUTER_USE_LIMITS,
	type ComputerUseDriverInfo,
	type ComputerUseInstallState,
	INITIAL_COMPUTER_USE_INSTALL_STATE,
} from "./types.ts";

export const MACOS_INSTALL_SCRIPT_URL = "https://cua.ai/driver/install.sh";

export const WINDOWS_INSTALL_SCRIPT_URL = "https://cua.ai/driver/install.ps1";

const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;
const SCRIPT_FETCH_TIMEOUT_MS = 30_000;

export class ComputerUseInstallerError extends Error {
	readonly code: "unsupported_platform" | "busy" | "network_failed" | "install_failed";

	constructor(code: "unsupported_platform" | "busy" | "network_failed" | "install_failed", message: string) {
		super(message);
		this.name = "ComputerUseInstallerError";
		this.code = code;
	}
}

export type StreamingRunResult = {
	readonly exitCode: number;
	readonly output: string;
};

export type InstallerRunner = (
	command: string,
	args: readonly string[],
	options: {
		readonly env: NodeJS.ProcessEnv;
		readonly timeoutMs: number;
		readonly onChunk: (chunk: string) => void;
	},
) => Promise<StreamingRunResult>;

export type InstallerScriptFetcher = (
	url: string,
	options: { readonly proxyPlan?: ProxyPlan; readonly timeoutMs: number },
) => Promise<string>;

function formatEndpointWithAuth(endpoint: ProxyEndpoint): string {
	if (!endpoint.auth) return endpoint.url;
	const parsed = new URL(endpoint.url);
	parsed.username = endpoint.auth.username;
	parsed.password = endpoint.auth.password;
	return parsed.toString();
}

export function proxyEnvFromPlan(plan: ProxyPlan | undefined): NodeJS.ProcessEnv {
	if (!plan) return {};
	if (plan.source === "saved" && !plan.http && !plan.https) {
		return {
			HTTP_PROXY: "",
			HTTPS_PROXY: "",
			ALL_PROXY: "",
			http_proxy: "",
			https_proxy: "",
			all_proxy: "",
		};
	}
	const out: NodeJS.ProcessEnv = {};
	if (plan.http) {
		const val = formatEndpointWithAuth(plan.http);
		out.HTTP_PROXY = val;
		out.http_proxy = val;
	}
	if (plan.https) {
		const val = formatEndpointWithAuth(plan.https);
		out.HTTPS_PROXY = val;
		out.https_proxy = val;
	}
	if (plan.bypass.length > 0) {
		const noProxy = plan.bypass.map((b) => b.entry).join(",");
		out.NO_PROXY = noProxy;
		out.no_proxy = noProxy;
	}
	return out;
}

export function redactProxySecrets(text: string, plan: ProxyPlan | undefined): string {
	if (!text || !plan) return text;
	let out = text;
	for (const endpoint of [plan.http, plan.https]) {
		if (!endpoint?.auth?.password) continue;
		const rawPass = endpoint.auth.password;
		const encPass = encodeURIComponent(rawPass);
		if (rawPass) out = out.split(rawPass).join("***");
		if (encPass && encPass !== rawPass) out = out.split(encPass).join("***");
	}
	return out;
}

function clipLogTail(text: string): string {
	if (text.length <= COMPUTER_USE_LIMITS.maxInstallLogChars) return text;
	return text.slice(text.length - COMPUTER_USE_LIMITS.maxInstallLogChars);
}

const defaultRunner: InstallerRunner = (command, args, options) =>
	new Promise((resolve) => {
		const child = spawn(command, [...args], {
			env: options.env,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});
		let output = "";
		let settled = false;
		const finish = (exitCode: number) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve({ exitCode, output });
		};
		const timer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {
				// ignore
			}
			const msg = "\n[timed out waiting for driver installer]\n";
			output += msg;
			options.onChunk(msg);
			finish(124);
		}, options.timeoutMs);
		const push = (chunk: Buffer) => {
			const text = chunk.toString("utf8");
			output += text;
			options.onChunk(text);
		};
		child.stdout.on("data", push);
		child.stderr.on("data", push);
		child.once("error", (err) => {
			const msg = `${err.message}\n`;
			output += msg;
			options.onChunk(msg);
			finish(127);
		});
		child.once("close", (code) => finish(code ?? 1));
	});

const defaultFetcher: InstallerScriptFetcher = async (url, options) => {
	const dispatcher = options.proxyPlan ? new RoutingDispatcher(options.proxyPlan) : null;
	try {
		const res = await fetch(url, {
			signal: AbortSignal.timeout(options.timeoutMs),
			...(dispatcher ? ({ dispatcher } as unknown as RequestInit) : {}),
		});
		if (!res.ok) {
			throw new ComputerUseInstallerError(
				"network_failed",
				`CUA_INSTALL_DOWNLOAD_FAILED: Failed to download installer script from ${url} (HTTP ${res.status}).`,
			);
		}
		const body = await res.text();
		if (!body.trim()) {
			throw new ComputerUseInstallerError(
				"network_failed",
				`CUA_INSTALL_DOWNLOAD_FAILED: Downloaded installer script from ${url} was empty.`,
			);
		}
		return body;
	} catch (error) {
		if (error instanceof ComputerUseInstallerError) throw error;
		throw new ComputerUseInstallerError(
			"network_failed",
			`CUA_INSTALL_DOWNLOAD_FAILED: Failed to download installer script from ${url}: ${error instanceof Error ? error.message : String(error)}`,
		);
	} finally {
		await dispatcher?.destroy().catch(() => {});
	}
};

export type ComputerUseInstallerOptions = {
	readonly host?: DriverHost;
	readonly getDriverPath?: () => string | undefined;
	readonly getProxyPlan?: () => ProxyPlan | undefined;
	readonly stopRuntimes?: () => Promise<void>;
	readonly recheck: () => Promise<ComputerUseDriverInfo>;
	readonly onStateChange?: (state: ComputerUseInstallState) => void;
	readonly runner?: InstallerRunner;
	readonly fetchScript?: InstallerScriptFetcher;
	readonly timeoutMs?: number;
};

export class ComputerUseInstaller {
	readonly #host: DriverHost;
	readonly #getDriverPath: () => string | undefined;
	readonly #getProxyPlan: () => ProxyPlan | undefined;
	readonly #stopRuntimes: (() => Promise<void>) | undefined;
	readonly #recheck: () => Promise<ComputerUseDriverInfo>;
	readonly #onStateChange: ((state: ComputerUseInstallState) => void) | undefined;
	readonly #runner: InstallerRunner;
	readonly #fetchScript: InstallerScriptFetcher;
	readonly #timeoutMs: number;
	#state: ComputerUseInstallState = INITIAL_COMPUTER_USE_INSTALL_STATE;
	#running = false;

	constructor(options: ComputerUseInstallerOptions) {
		this.#host = options.host ?? systemDriverHost();
		this.#getDriverPath = options.getDriverPath ?? (() => undefined);
		this.#getProxyPlan = options.getProxyPlan ?? (() => undefined);
		this.#stopRuntimes = options.stopRuntimes;
		this.#recheck = options.recheck;
		this.#onStateChange = options.onStateChange;
		this.#runner = options.runner ?? defaultRunner;
		this.#fetchScript = options.fetchScript ?? defaultFetcher;
		this.#timeoutMs = options.timeoutMs ?? INSTALL_TIMEOUT_MS;
	}

	get state(): ComputerUseInstallState {
		return this.#state;
	}

	#setState(next: ComputerUseInstallState): void {
		this.#state = next;
		this.#onStateChange?.(next);
	}

	async installOrUpdate(): Promise<ComputerUseDriverInfo> {
		const platform = resolveComputerUsePlatform(this.#host.platform);
		if (platform === "unsupported") {
			throw new ComputerUseInstallerError(
				"unsupported_platform",
				"Computer Use driver installation is only supported on macOS and Windows.",
			);
		}
		if (this.#running) {
			throw new ComputerUseInstallerError("busy", "A Cua Driver installation or update is already in progress.");
		}

		this.#running = true;
		const now = () => (this.#host.now ?? Date.now)();
		const plan = this.#getProxyPlan();
		const proxyEnv = proxyEnvFromPlan(plan);
		const driverPath = this.#getDriverPath();
		const discovered = discoverCuaDriver(this.#host, {
			...(driverPath !== undefined ? { driverPath } : {}),
		});
		const isUpdate = discovered.executablePath !== null;
		let logBuffer = "";

		const appendLog = (chunk: string) => {
			logBuffer = clipLogTail(logBuffer + redactProxySecrets(chunk, plan));
			this.#setState({
				status: isUpdate ? "updating" : "installing",
				logTail: logBuffer,
				error: null,
				updatedAt: now(),
			});
		};

		this.#setState({
			status: isUpdate ? "updating" : "installing",
			logTail: "",
			error: null,
			updatedAt: now(),
		});

		try {
			await this.#stopRuntimes?.();

			const childEnv: NodeJS.ProcessEnv = {
				...this.#host.env,
				...proxyEnv,
				CUA_DRIVER_NO_CONNECT: "1",
				CUA_DRIVER_NO_TEST: "1",
				CUA_DRIVER_NO_MODIFY_PATH: "1",
			};

			let completedViaSelfUpdate = false;
			if (discovered.executablePath) {
				const updRes = await this.#runner(discovered.executablePath, ["update", "--apply"], {
					env: childEnv,
					timeoutMs: this.#timeoutMs,
					onChunk: appendLog,
				});
				if (updRes.exitCode === 0) {
					completedViaSelfUpdate = true;
				} else if (!/unknown subcommand|unrecognized subcommand/i.test(updRes.output)) {
					const summary = redactProxySecrets(
						updRes.output.trim().split(/\r?\n/).slice(-3).join(" ") ||
							`cua-driver update exited with code ${updRes.exitCode}.`,
						plan,
					);
					throw new ComputerUseInstallerError("install_failed", `CUA_INSTALL_FAILED: ${summary}`);
				}
			}

			if (!completedViaSelfUpdate) {
				await this.#runFreshScriptInstall(platform, plan, childEnv, appendLog);
			}

			const info = await this.#recheck();
			this.#setState({
				status: "idle",
				logTail: logBuffer,
				error: null,
				updatedAt: now(),
			});
			return info;
		} catch (error) {
			const rawMsg = redactProxySecrets(error instanceof Error ? error.message : String(error), plan);
			const message = /^[A-Z][A-Z_]+: /.test(rawMsg) ? rawMsg : `CUA_INSTALL_FAILED: ${rawMsg}`;
			this.#setState({
				status: "failed",
				logTail: logBuffer,
				error: message,
				updatedAt: now(),
			});
			if (error instanceof ComputerUseInstallerError) throw error;
			throw new ComputerUseInstallerError("install_failed", message);
		} finally {
			this.#running = false;
		}
	}

	async #runFreshScriptInstall(
		platform: "darwin" | "win32",
		plan: ProxyPlan | undefined,
		childEnv: NodeJS.ProcessEnv,
		appendLog: (chunk: string) => void,
	): Promise<void> {
		const url = platform === "darwin" ? MACOS_INSTALL_SCRIPT_URL : WINDOWS_INSTALL_SCRIPT_URL;
		const scriptBody = await this.#fetchScript(url, {
			...(plan ? { proxyPlan: plan } : {}),
			timeoutMs: SCRIPT_FETCH_TIMEOUT_MS,
		});
		const tempDir = await mkdtemp(join(tmpdir(), "neko-cua-install-"));
		try {
			if (platform === "darwin") {
				const scriptPath = join(tempDir, "install.sh");
				await writeFile(scriptPath, scriptBody, { encoding: "utf8", mode: 0o700 });
				const res = await this.#runner("/bin/bash", [scriptPath, "--no-connect", "--no-test", "--no-modify-path"], {
					env: childEnv,
					timeoutMs: this.#timeoutMs,
					onChunk: appendLog,
				});
				if (res.exitCode !== 0) {
					const summary =
						res.output.trim().split(/\r?\n/).slice(-3).join(" ") || `Installer exited with code ${res.exitCode}.`;
					throw new ComputerUseInstallerError("install_failed", `CUA_INSTALL_FAILED: ${summary}`);
				}
				return;
			}

			const scriptPath = join(tempDir, "install.ps1");
			await writeFile(scriptPath, scriptBody, { encoding: "utf8" });
			const res = await this.#runner(
				"powershell.exe",
				[
					"-NoProfile",
					"-NonInteractive",
					"-ExecutionPolicy",
					"Bypass",
					"-File",
					scriptPath,
					"-NoConnect",
					"-NoTest",
					"-NoAutoStart",
					"-NoPathUpdate",
				],
				{
					env: childEnv,
					timeoutMs: this.#timeoutMs,
					onChunk: appendLog,
				},
			);
			if (res.exitCode !== 0) {
				const summary =
					res.output.trim().split(/\r?\n/).slice(-3).join(" ") || `Windows installer exited with code ${res.exitCode}.`;
				throw new ComputerUseInstallerError("install_failed", `CUA_INSTALL_FAILED: ${summary}`);
			}
		} finally {
			await rm(tempDir, { recursive: true, force: true });
		}
	}
}
