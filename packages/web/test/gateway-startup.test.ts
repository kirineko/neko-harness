import * as childProcess from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createNetServer, type Server as NetServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectNekoGateway, startGateway } from "@neko-harness/gateway";
import { describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { cleanup, IS_WINDOWS, makeGateway, testAddress, waitFor } from "../../gateway/test/helpers.ts";
import { ensureNekoGateway } from "../src/gateway-spawn.ts";

// An ES module namespace cannot be spied on in place, so swap `spawn` for a mock that defaults to the real one.
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	return { ...actual, spawn: vi.fn(actual.spawn) };
});

describe.skipIf(IS_WINDOWS)("POSIX Web gateway readiness", () => {
	it("rejects a live Unix-only gateway without disturbing its client", async () => {
		const target = await makeGateway();
		await target.gateway.close();
		const unixOnly = await startGateway({
			storage: "memory",
			storagePath: join(target.dir, "unix-only.sqlite"),
			socketPath: target.socketPath!,
			serverId: target.serverId,
			port: null,
			model: { provider: "faux", modelId: "faux-1" },
			providers: [target.faux.provider],
		});
		const client = await connectNekoGateway(testAddress(target));
		try {
			await expect(
				ensureNekoGateway({
					storagePath: join(target.dir, "unused.sqlite"),
					serverId: target.serverId,
					socketPath: target.socketPath!,
					port: Number(new URL(target.wsUrl).port),
					spawnTimeoutMs: 500,
				}),
			).rejects.toThrow("请正常退出原网关");
			expect((await client.models.list()).length).toBeGreaterThan(0);
			expect(existsSync(join(target.dir, "unused.sqlite"))).toBe(false);
		} finally {
			await client.close();
			await unixOnly.close();
			await cleanup(target);
		}
	});

	it("validates a custom WS address and rejects another gateway's identity", async () => {
		const target = await makeGateway();
		const other = await makeGateway();
		const client = await connectNekoGateway(testAddress(target));
		const options = {
			storagePath: join(target.dir, "unused.sqlite"),
			serverId: target.serverId,
			socketPath: target.socketPath!,
			host: "127.0.0.1",
			port: Number(new URL(target.wsUrl).port),
			spawnTimeoutMs: 500,
		};
		try {
			const reused = await ensureNekoGateway(options);
			expect(reused.wsUrl).toBe(target.wsUrl);
			expect(reused.spawned).toBeNull();
			await reused.close();
			await expect(ensureNekoGateway({ ...options, port: Number(new URL(other.wsUrl).port) })).rejects.toThrow(
				`WebSocket ${other.wsUrl} 不可用或身份不匹配`,
			);
			expect((await client.models.list()).length).toBeGreaterThan(0);
			expect(existsSync(options.storagePath)).toBe(false);
		} finally {
			await client.close();
			await cleanup(other);
			await cleanup(target);
		}
	});

	for (const phase of ["HTTP", "Chord"] as const) {
		it(`bounds a stalled ${phase} handshake and releases its socket`, async () => {
			const target = await makeGateway();
			const sockets = new Set<Socket>();
			let accepted = 0;
			// HTTP: a TCP peer that never replies to the upgrade; Chord: upgrade but never send hello/service state.
			// The HTTP stall uses a raw server because Bun 1.4.4 never emitted 'close' for a node:http upgrade socket.
			const httpServer = phase === "Chord" ? createServer() : undefined;
			const ws = httpServer ? new WebSocketServer({ server: httpServer }) : undefined;
			const server: NetServer = httpServer ?? createNetServer((socket) => void socket.resume());
			server.on("connection", (socket) => {
				accepted++;
				sockets.add(socket);
				socket.on("close", () => sockets.delete(socket));
			});
			await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("Missing TCP address");
			try {
				const started = Date.now();
				await expect(
					ensureNekoGateway({
						storagePath: join(target.dir, "unused.sqlite"),
						serverId: target.serverId,
						socketPath: target.socketPath!,
						port: address.port,
						spawnTimeoutMs: 200,
					}),
				).rejects.toThrow("请检查 --gateway-port");
				expect(Date.now() - started).toBeLessThan(1_000);
				expect(accepted).toBe(1);
				await waitFor(() => sockets.size === 0, "probe socket released", 1_000);
				expect(existsSync(join(target.dir, "unused.sqlite"))).toBe(false);
			} finally {
				for (const socket of sockets) socket.destroy();
				await new Promise<void>((resolve) => (ws ? ws.close(() => resolve()) : resolve()));
				await new Promise<void>((resolve) => server.close(() => resolve()));
				await cleanup(target);
			}
		});
	}

	it("waits for WS after Unix is ready and cleans up its child on timeout", async () => {
		const target = await makeGateway();
		await target.gateway.close();
		const originalKey = process.env.DEEPSEEK_API_KEY;
		process.env.DEEPSEEK_API_KEY = "unused-startup-test";
		let child: childProcess.ChildProcess | undefined;
		const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
		const spawn = vi.mocked(childProcess.spawn).mockImplementation(((...args: Parameters<typeof actual.spawn>) => {
			child = actual.spawn(...args);
			return child;
		}) as never);
		let unixReady = false;
		try {
			await expect(
				ensureNekoGateway({
					storagePath: join(target.dir, "child.sqlite"),
					credentialsPath: join(target.dir, "credentials.json"),
					serverId: target.serverId,
					socketPath: target.socketPath!,
					// CLI port 0 disables WS while keeping Unix; Web must never report success.
					port: 0,
					spawnTimeoutMs: 3_000,
					onLog: (line) => {
						if (line.includes("Unix socket:")) unixReady = true;
					},
				}),
			).rejects.toThrow("WebSocket ws://127.0.0.1:0");
			expect(unixReady).toBe(true);
			expect(child).toBeDefined();
			expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true);
			expect(existsSync(target.socketPath!)).toBe(false);
		} finally {
			spawn.mockRestore();
			child?.kill();
			if (originalKey === undefined) delete process.env.DEEPSEEK_API_KEY;
			else process.env.DEEPSEEK_API_KEY = originalKey;
			await cleanup(target);
		}
	}, 15_000);
});

describe("gateway early-exit diagnostics", () => {
	it("includes bounded stderr diagnostics on early exit even without onLog, and falls back when silent", async () => {
		const dir = await mkdtemp(join(IS_WINDOWS ? tmpdir() : "/tmp", "neko-gw-early-exit-"));
		try {
			// 1. Node-style stack trace on stderr -> surfaces the real error message, not just stack frames
			await expect(
				ensureNekoGateway({
					storagePath: join(dir, "neko.sqlite"),
					serverId: "diag-stack",
					socketPath: join(dir, "diag-stack.sock"),
					port: 18991,
					spawnTimeoutMs: 5_000,
					command: () => ({
						binary: process.execPath,
						args: [
							"-e",
							[
								"console.error(\"Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@earendil-works/chord'\");",
								"for (let i = 0; i < 12; i++) console.error('    at ModuleLoader.resolveSync (node:internal/modules/esm/loader:763:56)');",
								"console.error('Node.js v24.22.3');",
								"process.exit(1);",
							].join("\n"),
						],
					}),
				}),
			).rejects.toThrow(/neko gateway 子进程提前退出（code 1）：.*ERR_MODULE_NOT_FOUND.*@earendil-works\/chord/);

			// 2. Oversized stderr output is bounded
			const hugeErr = await ensureNekoGateway({
				storagePath: join(dir, "neko.sqlite"),
				serverId: "diag-huge",
				socketPath: join(dir, "diag-huge.sock"),
				port: 18992,
				spawnTimeoutMs: 5_000,
				command: () => ({
					binary: process.execPath,
					args: ["-e", "console.error('FATAL_PREFIX:' + 'x'.repeat(2000)); process.exit(2);"],
				}),
			}).catch((error: unknown) => error);
			expect(hugeErr).toBeInstanceOf(Error);
			const hugeMessage = (hugeErr as Error).message;
			expect(hugeMessage).toContain("neko gateway 子进程提前退出（code 2）：");
			expect(hugeMessage).toContain("FATAL_PREFIX:");
			expect(hugeMessage.length).toBeLessThan(460);

			// 3. Real uncaught multi-line Error (with file:line + source + caret preamble):
			//    headline survives together with the trailing lines, rather than being displaced by the file path
			const sharpLike = await ensureNekoGateway({
				storagePath: join(dir, "neko.sqlite"),
				serverId: "diag-head",
				socketPath: join(dir, "diag-head.sock"),
				port: 18994,
				spawnTimeoutMs: 5_000,
				command: () => ({
					binary: process.execPath,
					args: [
						"-e",
						`throw new Error(${JSON.stringify(
							[
								'Could not load the "sharp" module using the win32-x64 runtime',
								"Possible solutions:",
								"- Ensure optional dependencies can be installed:",
								"    npm install --include=optional sharp",
								"- Ensure your package manager supports multi-platform installation:",
								"    See https://sharp.pixelplumbing.com/install#cross-platform",
								"- Add platform-specific dependencies:",
								"    npm install --os=win32 --cpu=x64 sharp",
								"- Consult the installation documentation:",
								"    See https://sharp.pixelplumbing.com/install",
							].join("\n"),
						)});`,
					],
				}),
			}).catch((error: unknown) => error);
			const sharpMessage = (sharpLike as Error).message;
			expect(sharpMessage).toContain(
				'neko gateway 子进程提前退出（code 1）：Error: Could not load the "sharp" module using the win32-x64 runtime … ',
			);
			expect(sharpMessage).toContain("See https://sharp.pixelplumbing.com/install");
			expect(sharpMessage).not.toContain("throw new Error(");
			expect(sharpMessage.length).toBeLessThan(460);

			// 4. Oversized headline + multi-line tail avoids double ellipsis
			const longHeadErr = await ensureNekoGateway({
				storagePath: join(dir, "neko.sqlite"),
				serverId: "diag-long-head",
				socketPath: join(dir, "diag-long-head.sock"),
				port: 18996,
				spawnTimeoutMs: 5_000,
				command: () => ({
					binary: process.execPath,
					args: [
						"-e",
						[
							"console.error('HEAD_ERR:' + 'a'.repeat(220));",
							"for (let i = 0; i < 6; i++) console.error('middle-' + i + '-' + 'b'.repeat(60));",
							"console.error('TAIL_HINT');",
							"process.exit(1);",
						].join("\n"),
					],
				}),
			}).catch((error: unknown) => error);
			const longHeadMessage = (longHeadErr as Error).message;
			expect(longHeadMessage).toContain("HEAD_ERR:");
			expect(longHeadMessage).toContain("TAIL_HINT");
			expect(longHeadMessage).not.toContain("… …");
			expect(longHeadMessage.length).toBeLessThan(460);

			// 5. Uncaught Error whose preamble pushed it over budget keeps the full message once the preamble is stripped
			const preambleOnlyErr = await ensureNekoGateway({
				storagePath: join(dir, "neko.sqlite"),
				serverId: "diag-preamble-fit",
				socketPath: join(dir, "diag-preamble-fit.sock"),
				port: 18997,
				spawnTimeoutMs: 5_000,
				command: () => ({
					binary: process.execPath,
					args: ["-e", `throw new Error(${JSON.stringify(`PREAMBLE_FIT:${"x".repeat(190)}:END_MARKER`)});`],
				}),
			}).catch((error: unknown) => error);
			const preambleFitMessage = (preambleOnlyErr as Error).message;
			expect(preambleFitMessage).toContain(`Error: PREAMBLE_FIT:${"x".repeat(190)}:END_MARKER`);
			expect(preambleFitMessage).not.toContain("…");

			// 6. Short multi-line output is kept whole, without an elision marker
			const shortErr = await ensureNekoGateway({
				storagePath: join(dir, "neko.sqlite"),
				serverId: "diag-short",
				socketPath: join(dir, "diag-short.sock"),
				port: 18995,
				spawnTimeoutMs: 5_000,
				command: () => ({
					binary: process.execPath,
					args: ["-e", "console.error('first'); console.error('second'); process.exit(1);"],
				}),
			}).catch((error: unknown) => error);
			expect((shortErr as Error).message).toContain("：first | second");
			expect((shortErr as Error).message).not.toContain("…");

			// 7. Silent early exit retains the fallback hint
			await expect(
				ensureNekoGateway({
					storagePath: join(dir, "neko.sqlite"),
					serverId: "diag-silent",
					socketPath: join(dir, "diag-silent.sock"),
					port: 18993,
					spawnTimeoutMs: 5_000,
					command: () => ({
						binary: process.execPath,
						args: ["-e", "process.exit(1);"],
					}),
				}),
			).rejects.toThrow(/neko gateway 子进程提前退出（code 1），详见上方日志。/);
		} finally {
			await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	}, 30_000);

	it("sets the spawned gateway child's working directory to options.cwd", async () => {
		const dir = await mkdtemp(join(IS_WINDOWS ? tmpdir() : "/tmp", "neko-gw-cwd-"));
		const workspaceDir = join(dir, "workspace");
		await mkdir(workspaceDir, { recursive: true });
		try {
			const err = await ensureNekoGateway({
				storagePath: join(dir, "neko.sqlite"),
				serverId: "diag-cwd",
				socketPath: join(dir, "diag-cwd.sock"),
				port: 18998,
				cwd: workspaceDir,
				spawnTimeoutMs: 5_000,
				command: () => ({
					binary: process.execPath,
					args: ["-e", "console.error('CHILD_CWD=' + process.cwd()); process.exit(1);"],
				}),
			}).catch((error: unknown) => error);
			expect(err).toBeInstanceOf(Error);
			expect((err as Error).message).toContain(`CHILD_CWD=${realpathSync(workspaceDir)}`);
		} finally {
			await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});
});
