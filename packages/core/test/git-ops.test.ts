import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionError, err, ok } from "@earendil-works/pi-durable/env";
import { afterEach, describe, expect, it } from "vitest";
import {
	type GitEnvProvider,
	GitExecError,
	GitRunner,
	resolveCommonGitDirSync,
	resolveGitBinary,
} from "../src/git-ops.ts";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => {});
	}
});

describe("GitRunner", () => {
	it("passes argument arrays directly with isolated environment variables", async () => {
		let seenCommand: string | readonly string[] | undefined;
		let seenEnv: Record<string, string> | undefined;
		let seenInherit: boolean | undefined;

		const envFor: GitEnvProvider = () => ({
			exec: async (command, options, ctx) => {
				seenCommand = command;
				seenEnv = options?.env;
				seenInherit = options?.inheritEnv;
				options?.onOutput?.("ok\n", ctx, { stream: "stdout" });
				return ok({ exitCode: 0 });
			},
		});

		const runner = new GitRunner(envFor);
		const weirdPath = "a; $(rm -rf /) `echo hi` 'q' \"dq\".txt";
		const res = await runner.exec(["status", "--", weirdPath], {
			cwd: "/tmp/repo",
			readOnly: true,
			timeoutSeconds: 5,
		});

		const expectedGit = resolveGitBinary({ cwd: "/tmp/repo" });
		expect(res.exitCode).toBe(0);
		expect(res.stdout).toBe("ok\n");
		expect(Array.isArray(seenCommand)).toBe(true);
		expect(seenCommand).toEqual([
			expectedGit,
			"-C",
			"/tmp/repo",
			"-c",
			"core.quotepath=false",
			"status",
			"--",
			weirdPath,
		]);
		expect(seenInherit).toBe(true);
		expect(seenEnv).toMatchObject({
			GIT_TERMINAL_PROMPT: "0",
			LC_ALL: "C",
			GIT_OPTIONAL_LOCKS: "0",
		});
	});

	it("omits GIT_OPTIONAL_LOCKS for mutating commands", async () => {
		let seenEnv: Record<string, string> | undefined;
		const runner = new GitRunner(() => ({
			exec: async (_command, options) => {
				seenEnv = options?.env;
				return ok({ exitCode: 0 });
			},
		}));

		await runner.exec(["add", "--", "a.ts"], { cwd: "/tmp/repo", readOnly: false });
		expect(seenEnv?.GIT_OPTIONAL_LOCKS).toBeUndefined();
		expect(seenEnv?.GIT_TERMINAL_PROMPT).toBe("0");
		expect(seenEnv?.LC_ALL).toBe("C");
	});

	it("forwards literal pathspec flags and env when literalPathspecs is enabled", async () => {
		let seenCommand: string | readonly string[] | undefined;
		let seenEnv: Record<string, string> | undefined;
		const runner = new GitRunner(() => ({
			exec: async (command, options) => {
				seenCommand = command;
				seenEnv = options?.env;
				return ok({ exitCode: 0 });
			},
		}));

		const expectedGit = resolveGitBinary({ cwd: "/tmp/repo" });
		await runner.exec(["diff", "--", "*.ts"], { cwd: "/tmp/repo", readOnly: true, literalPathspecs: true });
		expect(seenCommand).toEqual([
			expectedGit,
			"-C",
			"/tmp/repo",
			"-c",
			"core.quotepath=false",
			"--literal-pathspecs",
			"diff",
			"--",
			"*.ts",
		]);
		expect(seenEnv?.GIT_LITERAL_PATHSPECS).toBe("1");
	});

	it("resolves an absolute trusted Git binary on Windows while skipping relative and workspace directories", () => {
		const files = new Set(["C:\\workspace\\git.exe", "C:\\Program Files\\Git\\cmd\\git.exe"]);
		const resolved = resolveGitBinary({
			platform: "win32",
			cwd: "C:\\workspace",
			pathEnv: ".;relative\\bin;C:\\workspace;C:\\Program Files\\Git\\cmd",
			isFile: (p) => files.has(p),
		});
		expect(resolved).toBe("C:\\Program Files\\Git\\cmd\\git.exe");

		// Falls back to ProgramFiles when PATH has no trusted git binary
		const fallback = resolveGitBinary({
			platform: "win32",
			cwd: "C:\\workspace",
			pathEnv: "C:\\workspace",
			programFiles: ["C:\\Program Files"],
			isFile: (p) => files.has(p),
		});
		expect(fallback).toBe("C:\\Program Files\\Git\\cmd\\git.exe");

		// Rejects cleanly when only workspace-local git.exe exists
		expect(() =>
			resolveGitBinary({
				platform: "win32",
				cwd: "C:\\workspace",
				pathEnv: "C:\\workspace",
				programFiles: [],
				isFile: (p) => p === "C:\\workspace\\git.exe",
			}),
		).toThrow("GIT_UNAVAILABLE");
	});

	it("truncates stdout when output exceeds maxStdoutBytes", async () => {
		const runner = new GitRunner(() => ({
			exec: async (_command, options, ctx) => {
				options?.onOutput?.("1234567890", ctx, { stream: "stdout" });
				options?.onOutput?.("abcdefghij", ctx, { stream: "stdout" });
				return ok({ exitCode: 0 });
			},
		}));

		const res = await runner.exec(["diff"], { cwd: "/tmp/repo", maxStdoutBytes: 12 });
		expect(res.stdoutTruncated).toBe(true);
		expect(Buffer.byteLength(res.stdout, "utf8")).toBeLessThanOrEqual(12);
		expect(res.stdout).toBe("1234567890ab");
	});

	it("maps abort, timeout and missing binary errors to typed GitExecError codes", async () => {
		const controller = new AbortController();
		controller.abort();
		const runner = new GitRunner(() => ({
			exec: async () => ok({ exitCode: 0 }),
		}));
		await expect(runner.exec(["status"], { cwd: "/tmp/repo", signal: controller.signal })).rejects.toMatchObject({
			name: "GitExecError",
			code: "GIT_CANCELLED",
		});

		const timeoutRunner = new GitRunner(() => ({
			exec: async () => err(new ExecutionError("timeout", "timed out")),
		}));
		await expect(timeoutRunner.exec(["status"], { cwd: "/tmp/repo" })).rejects.toMatchObject({
			code: "GIT_TIMEOUT",
		});

		const missingRunner = new GitRunner(() => ({
			exec: async () => err(new ExecutionError("unknown", "spawn git ENOENT")),
		}));
		await expect(missingRunner.exec(["status"], { cwd: "/tmp/repo" })).rejects.toBeInstanceOf(GitExecError);
		await expect(missingRunner.exec(["status"], { cwd: "/tmp/repo" })).rejects.toMatchObject({
			code: "GIT_UNAVAILABLE",
		});
	});

	it("serializes concurrent write locks for the same repo and releases on error", async () => {
		const dirA = await mkdtemp(join(tmpdir(), "neko-git-lock-a-"));
		const dirB = await mkdtemp(join(tmpdir(), "neko-git-lock-b-"));
		tempDirs.push(dirA, dirB);

		const runner = new GitRunner(() => ({ exec: async () => ok({ exitCode: 0 }) }));
		const events: string[] = [];

		const gate1 = Promise.withResolvers<void>();
		const p1 = runner.withRepoWriteLock(dirA, async () => {
			events.push("a1:start");
			await gate1.promise;
			events.push("a1:end");
			throw new Error("boom");
		});
		const p2 = runner.withRepoWriteLock(dirA, async () => {
			events.push("a2:start");
			events.push("a2:end");
			return "ok";
		});
		const pB = runner.withRepoWriteLock(dirB, async () => {
			events.push("b1:run");
			return "b";
		});

		await expect(pB).resolves.toBe("b");
		expect(events).toEqual(["a1:start", "b1:run"]);
		gate1.resolve();
		await expect(p1).rejects.toThrow("boom");
		await expect(p2).resolves.toBe("ok");
		expect(events).toEqual(["a1:start", "b1:run", "a1:end", "a2:start", "a2:end"]);
	});

	it("preserves strict FIFO submission order across concurrent write lock acquisitions", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-git-fifo-"));
		tempDirs.push(dir);
		const runner = new GitRunner(() => ({ exec: async () => ok({ exitCode: 0 }) }));

		for (let round = 0; round < 60; round++) {
			const order: number[] = [];
			const p1 = runner.withRepoWriteLock(dir, async () => {
				await Promise.resolve();
				order.push(1);
			});
			const p2 = runner.withRepoWriteLock(dir, async () => {
				order.push(2);
			});
			const p3 = runner.withRepoWriteLock(dir, async () => {
				order.push(3);
			});
			await Promise.all([p1, p2, p3]);
			expect(order).toEqual([1, 2, 3]);
		}
	});

	it("shares one FIFO write lock across main repo, subdirectories, and linked worktrees via git-common-dir", async () => {
		const root = await mkdtemp(join(tmpdir(), "neko-git-common-lock-"));
		tempDirs.push(root);
		const mainRepo = join(root, "main");
		const mainGit = join(mainRepo, ".git");
		const mainSub = join(mainRepo, "packages", "core");
		const wtGitDir = join(mainGit, "worktrees", "agent-1");
		const wtDir = join(root, "wt-agent-1");
		const wtSub = join(wtDir, "packages", "core");
		const submodGitDir = join(mainGit, "modules", "vendor");
		const submodDir = join(mainRepo, "vendor");

		await mkdir(mainSub, { recursive: true });
		await mkdir(join(mainGit, "objects"), { recursive: true });
		await writeFile(join(mainGit, "HEAD"), "ref: refs/heads/main\n");
		await mkdir(wtGitDir, { recursive: true });
		await writeFile(join(wtGitDir, "commondir"), "../..\n");
		await mkdir(wtSub, { recursive: true });
		await writeFile(join(wtDir, ".git"), `gitdir: ${wtGitDir}\n`);
		await mkdir(join(submodGitDir, "objects"), { recursive: true });
		await writeFile(join(submodGitDir, "HEAD"), "ref: refs/heads/main\n");
		await mkdir(submodDir, { recursive: true });
		await writeFile(join(submodDir, ".git"), `gitdir: ${submodGitDir}\n`);

		const expectedCommon = await realpath(mainGit);
		expect(resolveCommonGitDirSync(mainRepo)).toBe(expectedCommon);
		expect(resolveCommonGitDirSync(mainSub)).toBe(expectedCommon);
		expect(resolveCommonGitDirSync(wtDir)).toBe(expectedCommon);
		expect(resolveCommonGitDirSync(wtSub)).toBe(expectedCommon);
		expect(resolveCommonGitDirSync(mainGit)).toBe(expectedCommon);
		expect(resolveCommonGitDirSync(submodDir)).toBe(await realpath(submodGitDir));
		expect(resolveCommonGitDirSync(wtDir, { env: { GIT_DIR: wtGitDir } })).toBe(expectedCommon);

		const runner = new GitRunner(() => ({ exec: async () => ok({ exitCode: 0 }) }));
		const events: string[] = [];
		const gate = Promise.withResolvers<void>();
		const pMain = runner.withRepoWriteLock(mainSub, async () => {
			events.push("main:start");
			await gate.promise;
			events.push("main:end");
		});
		const pWt = runner.withRepoWriteLock(wtSub, async () => {
			events.push("wt:start");
			events.push("wt:end");
		});
		const pSubmod = runner.withRepoWriteLock(submodDir, async () => {
			events.push("submod:run");
		});

		await pSubmod;
		expect(events).toEqual(["main:start", "submod:run"]);
		gate.resolve();
		await Promise.all([pMain, pWt]);
		expect(events).toEqual(["main:start", "submod:run", "main:end", "wt:start", "wt:end"]);
	});

	it("caches git rev-parse --git-common-dir for exotic layouts like core.worktree", async () => {
		const root = await mkdtemp(join(tmpdir(), "neko-git-common-cache-"));
		tempDirs.push(root);
		const customWorktree = join(root, "detached-tree");
		const externalGitDir = join(root, "external.git");
		await mkdir(customWorktree, { recursive: true });
		await mkdir(join(externalGitDir, "objects"), { recursive: true });
		await writeFile(join(externalGitDir, "HEAD"), "ref: refs/heads/main\n");

		const runner = new GitRunner(() => ({
			exec: async (_command, options, ctx) => {
				options?.onOutput?.(`${externalGitDir}\n`, ctx, { stream: "stdout" });
				return ok({ exitCode: 0 });
			},
		}));

		const resolved = await runner.resolveCommonGitDir(customWorktree);
		expect(resolved).toBe(await realpath(externalGitDir));

		const order: string[] = [];
		const gate = Promise.withResolvers<void>();
		const p1 = runner.withRepoWriteLock(customWorktree, async () => {
			order.push("tree:start");
			await gate.promise;
			order.push("tree:end");
		});
		const p2 = runner.withRepoWriteLock(externalGitDir, async () => {
			order.push("gitdir:run");
		});
		await Promise.resolve();
		expect(order).toEqual(["tree:start"]);
		gate.resolve();
		await Promise.all([p1, p2]);
		expect(order).toEqual(["tree:start", "tree:end", "gitdir:run"]);
	});
});
