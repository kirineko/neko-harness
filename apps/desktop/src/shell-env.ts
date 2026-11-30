import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

/**
 * macOS / Linux 从 GUI 启动时的登录 Shell 环境变量有界探测：
 * 只依赖用户 Shell 与系统 env -0（不依赖 Node），用唯一首尾标记截取，超时或失败静默回退原环境。
 */

export const SHELL_ENV_TIMEOUT_MS = 3_000;

export type ShellEnvProbeOptions = {
	readonly platform?: NodeJS.Platform;
	readonly shell?: string;
	readonly baseEnv?: Readonly<Record<string, string | undefined>>;
	readonly timeoutMs?: number;
	readonly force?: boolean;
};

/** 从带首尾标记的 env -0 输出中解析环境变量字典。 */
export function parseDelimitedEnvOutput(
	stdout: Buffer,
	startMarker: string,
	endMarker: string,
): Record<string, string> | null {
	const startBuf = Buffer.from(startMarker, "utf8");
	const endBuf = Buffer.from(endMarker, "utf8");
	const startIndex = stdout.indexOf(startBuf);
	if (startIndex < 0) return null;
	const payloadStart = startIndex + startBuf.length;
	const endIndex = stdout.indexOf(endBuf, payloadStart);
	if (endIndex < 0) return null;

	const payload = stdout.subarray(payloadStart, endIndex).toString("utf8");
	const parsed: Record<string, string> = {};
	for (const entry of payload.split("\0")) {
		if (entry === "") continue;
		const eq = entry.indexOf("=");
		if (eq <= 0) continue;
		const key = entry.slice(0, eq);
		const value = entry.slice(eq + 1);
		if (key === "ELECTRON_RUN_AS_NODE") continue;
		parsed[key] = value;
	}
	return parsed;
}

export function mergeShellEnv(
	baseEnv: Readonly<Record<string, string | undefined>>,
	probed: Readonly<Record<string, string>> | null,
): Record<string, string | undefined> {
	const merged: Record<string, string | undefined> = { ...baseEnv };
	if (probed !== null) {
		for (const [key, value] of Object.entries(probed)) {
			if (key === "ELECTRON_RUN_AS_NODE") continue;
			merged[key] = value;
		}
	}
	delete merged.ELECTRON_RUN_AS_NODE;
	return merged;
}

export async function loadLoginShellEnv(
	options: ShellEnvProbeOptions = {},
): Promise<Record<string, string | undefined>> {
	const platform = options.platform ?? process.platform;
	const baseEnv = options.baseEnv ?? process.env;
	if (platform === "win32") {
		return mergeShellEnv(baseEnv, null);
	}
	// 从终端交互启动时环境已完整，除非显式 force 探测。
	if (!options.force && process.stdout.isTTY) {
		return mergeShellEnv(baseEnv, null);
	}

	const shell = options.shell ?? baseEnv.SHELL ?? "/bin/sh";
	const timeoutMs = options.timeoutMs ?? SHELL_ENV_TIMEOUT_MS;
	const nonce = randomBytes(12).toString("hex");
	const startMarker = `__NEKO_ENV_START_${nonce}__`;
	const endMarker = `__NEKO_ENV_END_${nonce}__`;
	const command = `printf '%s' '${startMarker}'; env -0; printf '%s' '${endMarker}'`;

	const probed = await new Promise<Record<string, string> | null>((resolve) => {
		const childEnv: Record<string, string | undefined> = { ...baseEnv };
		delete childEnv.ELECTRON_RUN_AS_NODE;
		let settled = false;
		const chunks: Buffer[] = [];
		let totalBytes = 0;
		const maxBytes = 1024 * 1024;

		let child: ReturnType<typeof spawn>;
		try {
			child = spawn(shell, ["-ilc", command], {
				env: childEnv,
				stdio: ["ignore", "pipe", "ignore"],
				detached: true,
			});
		} catch {
			resolve(null);
			return;
		}

		const finish = (result: Record<string, string> | null): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};

		const killTree = (): void => {
			try {
				if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
			} catch {
				try {
					child.kill("SIGKILL");
				} catch {
					// ignore
				}
			}
		};

		const timer = setTimeout(() => {
			killTree();
			finish(null);
		}, timeoutMs);

		child.stdout?.on("data", (chunk: Buffer) => {
			if (totalBytes >= maxBytes) return;
			const remaining = maxBytes - totalBytes;
			chunks.push(chunk.length <= remaining ? chunk : chunk.subarray(0, remaining));
			totalBytes += Math.min(chunk.length, remaining);
		});

		child.once("error", () => finish(null));
		child.once("exit", (code) => {
			if (code !== 0) {
				finish(null);
				return;
			}
			finish(parseDelimitedEnvOutput(Buffer.concat(chunks), startMarker, endMarker));
		});
	});

	return mergeShellEnv(baseEnv, probed);
}
