import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ExecutionError, err, ok } from "@earendil-works/pi-durable/env";
import { afterEach, describe, expect, it } from "vitest";
import { spawnProcess } from "../../../test/process.ts";
import { type GitEnvProvider, GitRunner } from "../src/git-ops.ts";
import { GIT_LIMITS, parseNumstatZ, parsePorcelainV2Z, WorkspaceGitService } from "../src/workspace-git.ts";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		await chmod(dir, 0o700).catch(() => {});
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
});

async function runGit(cwd: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }> {
	const proc = spawnProcess(["git", ...args], { cwd });
	const [exitCode, stdout, stderr] = await Promise.all([proc.exited, proc.stdout, proc.stderr]);
	if (exitCode !== 0) throw new Error(`git ${args.join(" ")} failed (${exitCode}): ${stderr}`);
	return { stdout, stderr };
}

/** `spawnProcess`-backed env provider for fast real-Git tests using the repository subprocess helper. */
const realGitEnv: GitEnvProvider = () => ({
	exec: async (command, options, ctx) => {
		if (!Array.isArray(command) || command.length === 0) {
			return err(new ExecutionError("unknown", "expected argv array"));
		}
		const env = options?.inheritEnv ? { ...process.env, ...options.env } : options?.env;
		const proc = spawnProcess(command, { cwd: options?.cwd, env });
		let timedOut = false;
		const timer = options?.timeout
			? setTimeout(() => {
					timedOut = true;
					proc.kill("SIGTERM");
				}, options.timeout * 1000)
			: undefined;
		const onAbort = () => proc.kill("SIGTERM");
		ctx.abortSignal?.addEventListener("abort", onAbort, { once: true });
		try {
			const [exitCode, stdout, stderr] = await Promise.all([proc.exited, proc.stdout, proc.stderr]);
			if (stdout) options?.onOutput?.(stdout, ctx, { stream: "stdout" });
			if (stderr) options?.onOutput?.(stderr, ctx, { stream: "stderr" });
			if (ctx.abortSignal?.aborted) return err(new ExecutionError("aborted", "aborted"));
			if (timedOut) return err(new ExecutionError("timeout", "timed out"));
			return ok({ exitCode });
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT") return err(new ExecutionError("unknown", `spawn ${command[0]} ENOENT`));
			return err(new ExecutionError("unknown", error instanceof Error ? error.message : String(error)));
		} finally {
			if (timer) clearTimeout(timer);
			ctx.abortSignal?.removeEventListener("abort", onAbort);
		}
	},
});

async function writeFiles(root: string, files: Record<string, string | Buffer>): Promise<void> {
	for (const [rel, content] of Object.entries(files)) {
		const full = join(root, rel);
		await mkdir(dirname(full), { recursive: true });
		await writeFile(full, content);
	}
}

async function initRepo(initialFiles?: Record<string, string | Buffer> | null): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "neko-git-repo-"));
	tempDirs.push(dir);
	await runGit(dir, ["init", "-b", "main"]);
	await runGit(dir, ["config", "user.name", "Neko Test"]);
	await runGit(dir, ["config", "user.email", "neko@example.com"]);
	await runGit(dir, ["config", "commit.gpgsign", "false"]);
	if (initialFiles !== null) {
		await writeFiles(dir, initialFiles ?? { "README.md": "hello\nworld\n" });
		await runGit(dir, ["add", "."]);
		await runGit(dir, ["commit", "-m", "initial commit"]);
	}
	return dir;
}

describe("porcelain and numstat parsers", () => {
	it("parses porcelain v2 -z with branch, ahead/behind, renames, conflicts, and subdir prefix", () => {
		const raw = [
			"# branch.oid abcdef123456",
			"# branch.head feature/git",
			"# branch.ab +2 -1",
			"1 MM N... 100644 100644 100644 h1 h2 sub/dir/file with space.ts",
			"2 R. N... 100644 100644 100644 h1 h2 R100 sub/new name.ts",
			"sub/old name.ts",
			"u UU N... 100644 100644 100644 100644 h1 h2 h3 sub/conflict.ts",
			"? sub/中文 文件.md",
			"? other/ignored-by-prefix.ts",
			"",
		].join("\0");

		const parsed = parsePorcelainV2Z(raw, "sub/");
		expect(parsed).toMatchObject({ branch: "feature/git", ahead: 2, behind: 1, detached: false, unborn: false });
		expect(parsed.staged).toEqual([
			{ path: "dir/file with space.ts", status: "M" },
			{ path: "new name.ts", origPath: "old name.ts", origRepoPath: "sub/old name.ts", status: "R" },
		]);
		expect(parsed.unstaged).toEqual([{ path: "dir/file with space.ts", status: "M" }]);
		expect(parsed.conflicts).toEqual([{ path: "conflict.ts" }]);
		expect(parsed.untracked).toEqual([{ path: "中文 文件.md" }]);
	});

	it("parses numstat -z including renames and binary markers", () => {
		const raw = ["5\t2\tsub/a.ts", "-\t-\tsub/logo.png", "3\t1\t", "sub/old.ts", "sub/new.ts", ""].join("\0");
		const map = parseNumstatZ(raw, "sub/");
		expect(map.get("a.ts")).toEqual({ added: 5, removed: 2, binary: false });
		expect(map.get("logo.png")).toEqual({ added: null, removed: null, binary: true });
		expect(map.get("new.ts")).toEqual({ added: 3, removed: 1, binary: false });
	});
});

describe("WorkspaceGitService", { timeout: 30_000 }, () => {
	const service = new WorkspaceGitService(new GitRunner(realGitEnv));

	it("handles non-Git dirs, lightweight summary() contract, and isolates unreadable untracked files", async () => {
		const nonGit = await mkdtemp(join(tmpdir(), "neko-non-git-"));
		tempDirs.push(nonGit);
		expect(await service.status(nonGit)).toMatchObject({ available: false, reason: "not_repo", files: 0 });

		const dir = await initRepo();
		await writeFiles(dir, { "ok.txt": "line1\nline2\n" });

		const invoked: string[][] = [];
		const countingService = new WorkspaceGitService(
			new GitRunner((cwd) => ({
				exec: (command, options, ctx) => {
					if (Array.isArray(command)) invoked.push([...command]);
					return realGitEnv(cwd).exec(command, options, ctx);
				},
			})),
		);
		const sum = await countingService.summary(dir);
		expect(sum).toMatchObject({ available: true, untracked: 1, files: 1, added: null, removed: null });
		expect(invoked).toHaveLength(2);
		expect(invoked.some((argv) => argv.includes("--numstat"))).toBe(false);

		const full = await countingService.status(dir);
		expect(full.added).toBe(2);
		expect(full.removed).toBe(0);

		if (process.platform !== "win32" && process.getuid?.() !== 0) {
			const locked = join(dir, "unreadable.txt");
			await writeFile(locked, "hidden\n");
			await chmod(locked, 0o000);
			try {
				const st = await service.status(dir);
				expect(st.available).toBe(true);
				expect(st.untrackedFiles.find((f) => f.path === "ok.txt")?.added).toBe(2);
				expect(st.untrackedFiles.find((f) => f.path === "unreadable.txt")).toMatchObject({
					path: "unreadable.txt",
					added: null,
					removed: null,
				});
			} finally {
				await chmod(locked, 0o600).catch(() => {});
			}
		}
	});

	it("supports unborn HEAD status, diff, staging, and unstaging even after worktree edits", async () => {
		const dir = await initRepo(null);
		await writeFile(join(dir, "first.ts"), "export const x = 1;\n");

		const s1 = await service.status(dir);
		expect(s1).toMatchObject({ available: true, unborn: true, branch: "main" });
		expect(s1.untrackedFiles.map((f) => f.path)).toEqual(["first.ts"]);

		const s2 = await service.stage(dir, { paths: ["first.ts"] });
		expect(s2).toMatchObject({ staged: 1, untracked: 0 });
		expect((await service.diff(dir, "first.ts", "staged")).diff).toContain("+export const x = 1;");

		// Edit after staging in unborn repo, then unstage (single & bulk) while preserving worktree edits.
		await writeFile(join(dir, "first.ts"), "export const x = 2;\n");
		expect((await service.unstage(dir, { paths: ["first.ts"] })).staged).toBe(0);
		expect(await readFile(join(dir, "first.ts"), "utf8")).toBe("export const x = 2;\n");

		await service.stage(dir, { all: true });
		await writeFile(join(dir, "first.ts"), "export const x = 3;\n");
		expect((await service.unstage(dir, { all: true })).staged).toBe(0);
		expect(await readFile(join(dir, "first.ts"), "utf8")).toBe("export const x = 3;\n");
	});

	it("handles subdir workspaces, CJK/spaces, detached HEAD, and user diff prefix configs", async () => {
		const dir = await initRepo({ "packages/demo/中文 file.ts": "line 1\nline 2\n" });
		const sub = join(dir, "packages", "demo");

		await writeFile(join(sub, "中文 file.ts"), "line 1\nline 2 staged\n");
		await runGit(dir, ["add", "packages/demo/中文 file.ts"]);
		await writeFile(join(sub, "中文 file.ts"), "line 1\nline 2 staged\nline 3 unstaged\n");
		await writeFiles(dir, { "packages/demo/notes.txt": "brand new\nsecond line\n", "root-only.txt": "outside\n" });

		const st = await service.status(sub);
		expect(st).toMatchObject({ available: true, branch: "main", files: 2 });
		expect(st.stagedFiles.map((f) => f.path)).toEqual(["中文 file.ts"]);
		expect(st.unstagedFiles.map((f) => f.path)).toEqual(["中文 file.ts"]);
		expect(st.untrackedFiles.map((f) => f.path)).toEqual(["notes.txt"]);

		// Verify diff and subdir numstat succeed even with `diff.noprefix=true`, `diff.mnemonicPrefix=true`, or `diff.relative=true`
		for (const cfg of [
			["diff.noprefix", "true"],
			["diff.noprefix", "false"],
			["diff.mnemonicPrefix", "true"],
			["diff.relative", "true"],
		] as const) {
			await runGit(dir, ["config", cfg[0], cfg[1]]);
			const stagedDiff = await service.diff(sub, "中文 file.ts", "staged");
			expect(stagedDiff.kind).toBe("diff");
			expect(stagedDiff.diff).toContain("+line 2 staged");
			expect(stagedDiff.diff).not.toContain("+line 3 unstaged");
			const unstagedDiff = await service.diff(sub, "中文 file.ts", "unstaged");
			expect(unstagedDiff.kind).toBe("diff");
			expect(unstagedDiff.diff).toContain("+line 3 unstaged");
		}
		const relStatus = await service.status(sub);
		expect(relStatus.stagedFiles[0]).toMatchObject({ path: "中文 file.ts", added: 1, removed: 1 });
		expect(relStatus.unstagedFiles[0]).toMatchObject({ path: "中文 file.ts", added: 1, removed: 0 });
		expect(await service.diff(sub, "notes.txt", "untracked")).toMatchObject({ kind: "diff", added: 2 });

		const { stdout: headSha } = await runGit(dir, ["rev-parse", "HEAD"]);
		await runGit(dir, ["checkout", "--detach", headSha.trim()]);
		const detached = await service.status(sub);
		expect(detached).toMatchObject({ detached: true, branch: null });
		expect(detached.headOid).toBeTruthy();
	});

	it("handles literal pathspecs, special filenames, file-type changes, and diff line bounds", async () => {
		const dir = await initRepo({
			"a.txt": "tracked a\n",
			"[a].txt": "tracked bracket\n",
			"entry.txt": "regular file\n",
		});

		// Literal pathspec: `[a].txt` never selects `a.txt`
		await writeFiles(dir, { "a.txt": "mod a\n", "[a].txt": "mod bracket\n" });
		const bracketDiff = await service.diff(dir, "[a].txt", "unstaged");
		expect(bracketDiff.diff).toContain("mod bracket");
		expect(bracketDiff.diff).not.toContain("mod a");
		expect((await service.stage(dir, { paths: ["[a].txt"] })).stagedFiles.map((f) => f.path)).toEqual(["[a].txt"]);
		expect((await service.unstage(dir, { paths: ["[a].txt"] })).staged).toBe(0);
		expect(
			(await service.discard(dir, { path: "[a].txt", scope: "unstaged" })).unstagedFiles.map((f) => f.path),
		).toEqual(["a.txt"]);

		// Double-quoted POSIX filename
		if (process.platform !== "win32") {
			const quoted = 'say"hi.txt';
			await writeFile(join(dir, quoted), "hello quote\n");
			expect((await service.diff(dir, quoted, "untracked")).diff).toContain("+hello quote");
			expect((await service.stage(dir, { paths: [quoted] })).stagedFiles.map((f) => f.path)).toContain(quoted);
			expect((await service.diff(dir, quoted, "staged")).diff).toContain("+hello quote");
			expect((await service.unstage(dir, { paths: [quoted] })).untrackedFiles.map((f) => f.path)).toContain(quoted);
			await service.discard(dir, { path: quoted, scope: "untracked", confirmUntracked: true });
			await expect(lstat(join(dir, quoted))).rejects.toThrow();
		}

		// File-type change (regular file -> symlink) produces valid diff
		await rm(join(dir, "entry.txt"));
		await symlink("a.txt", join(dir, "entry.txt"));
		expect((await service.diff(dir, "entry.txt", "unstaged")).diff).toContain("new file mode 120000");
		await service.stage(dir, { paths: ["entry.txt"] });
		expect((await service.diff(dir, "entry.txt", "staged")).diff).toContain("new file mode 120000");

		// Line-count truncation for both untracked and tracked diffs
		await writeFile(join(dir, "blanks.txt"), "\n".repeat(GIT_LIMITS.diffMaxLines + 400));
		const uBlanks = await service.diff(dir, "blanks.txt", "untracked");
		expect(uBlanks).toMatchObject({ kind: "diff", truncated: true, added: GIT_LIMITS.diffMaxLines });
		await runGit(dir, ["add", "blanks.txt"]);
		const sBlanks = await service.diff(dir, "blanks.txt", "staged");
		expect(sBlanks).toMatchObject({ kind: "diff", truncated: true });
		expect(sBlanks.diff.split("\n").length).toBeLessThanOrEqual(GIT_LIMITS.diffMaxLines);
	});

	it("rejects invalid/directory paths, previews untracked symlinks via readlink, and unlinks symlinks safely", async () => {
		const dir = await initRepo({
			"sub/one.ts": "export const a = 1;\n",
			"sub/.env": "SECRET=abc\n",
			"README.md": "ok\n",
		});

		await expect(service.stage(dir, { paths: ["../escape.txt"] })).rejects.toThrow("GIT_INVALID_PATH");
		await expect(service.diff(dir, "/etc/passwd", "unstaged")).rejects.toThrow("GIT_INVALID_PATH");
		await expect(service.diff(dir, ".git/config", "unstaged")).rejects.toThrow("GIT_INVALID_PATH");

		// Existing directory, deleted directory, and `dir/.` bypass
		await writeFiles(dir, { "sub/one.ts": "export const a = 2;\n" });
		await expect(service.diff(dir, "sub", "unstaged")).rejects.toThrow("GIT_INVALID_PATH");
		await expect(service.discard(dir, { path: "sub", scope: "unstaged" })).rejects.toThrow("GIT_INVALID_PATH");
		await runGit(dir, ["rm", "-rf", "sub"]);
		await expect(service.diff(dir, "sub", "staged")).rejects.toThrow("GIT_INVALID_PATH");
		await expect(service.unstage(dir, { paths: ["sub/."] })).rejects.toThrow("GIT_INVALID_PATH");
		await expect(service.diff(dir, "sub/.", "staged")).rejects.toThrow("GIT_INVALID_PATH");

		// Untracked symlink: readlink preview never leaks ignored target body; discard unlinks only the symlink
		await writeFiles(dir, {
			".gitignore": "ignored-secret.txt\n",
			"ignored-secret.txt": "PRIVATE_IGNORED_BODY=do-not-leak\n",
		});
		await symlink("ignored-secret.txt", join(dir, "link-ignored"));
		await symlink("README.md", join(dir, "link-tracked"));

		const symDiff = await service.diff(dir, "link-ignored", "untracked");
		expect(symDiff.diff).toContain("new file mode 120000");
		expect(symDiff.diff).toContain("+ignored-secret.txt");
		expect(symDiff.diff).not.toContain("PRIVATE_IGNORED_BODY");

		await expect(service.discard(dir, { path: "link-tracked", scope: "untracked" })).rejects.toThrow(
			"GIT_CONFIRM_REQUIRED",
		);
		await service.discard(dir, { path: "link-tracked", scope: "untracked", confirmUntracked: true });
		await expect(lstat(join(dir, "link-tracked"))).rejects.toThrow();
		expect((await readFile(join(dir, "README.md"), "utf8")).replace(/\r\n/g, "\n")).toBe("ok\n");
	});

	it("protects credentials and binaries across all scopes, subdir renames, status.renames=false, and truncation", async () => {
		const dir = await initRepo({
			".env": "TOP_SECRET=alpha\nLINE2=beta\nLINE3=gamma\n",
			"sub/normal.ts": "export const a = 1;\n",
		});
		const sub = join(dir, "sub");
		await writeFiles(dir, {
			id_ed25519: "PRIVATE KEY\n",
			"img.bin": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]),
		});

		const st0 = await service.status(dir);
		expect(st0.untrackedFiles.find((f) => f.path === "id_ed25519")?.protected).toBe(true);
		expect(st0.untrackedFiles.find((f) => f.path === "img.bin")?.binary).toBe(true);
		expect((await service.diff(dir, "id_ed25519", "untracked")).kind).toBe("protected");
		expect((await service.diff(dir, "img.bin", "untracked")).kind).toBe("binary");

		// Rename `.env` -> `sub/public.txt` + second modified rename under `status.renames=false` and `diff.renameLimit=1`
		await writeFile(join(dir, "other.ts"), "one\ntwo\nthree\nfour\n");
		await runGit(dir, ["add", "other.ts"]);
		await runGit(dir, ["commit", "-m", "add other"]);
		await runGit(dir, ["config", "status.renames", "false"]);
		await runGit(dir, ["config", "diff.renameLimit", "1"]);
		await runGit(dir, ["mv", ".env", "sub/public.txt"]);
		await writeFile(join(sub, "public.txt"), "TOP_SECRET=alpha\nLINE2=beta\nLINE3=edited-staged\n");
		await runGit(dir, ["add", "sub/public.txt"]);
		await writeFile(join(sub, "public.txt"), "TOP_SECRET=alpha\nLINE2=beta\nLINE3=edited-worktree\n");
		await runGit(dir, ["mv", "other.ts", "other-renamed.ts"]);
		await writeFile(join(dir, "other-renamed.ts"), "one\ntwo\nthree\nfour-edited\n");
		await runGit(dir, ["add", "other-renamed.ts"]);

		// All three scopes (staged, unstaged, AND untracked!) must protect `public.txt` from both root and subdir
		for (const scope of ["staged", "unstaged", "untracked"] as const) {
			expect((await service.diff(dir, "sub/public.txt", scope)).kind).toBe("protected");
			expect((await service.diff(sub, "public.txt", scope)).kind).toBe("protected");
		}
		const subStatus = await service.status(sub);
		expect(subStatus.stagedFiles.find((f) => f.path === "public.txt")?.protected).toBe(true);
		expect(subStatus.unstagedFiles.find((f) => f.path === "public.txt")?.protected).toBe(true);

		// AI prompt skips renamed credential even with `status.renames=false` and `diff.renameLimit=1`
		await writeFile(join(sub, "normal.ts"), "export const a = 2;\n");
		await runGit(dir, ["add", "sub/normal.ts"]);
		let seenPrompt = "";
		await service.generateCommitMessage(sub, async (prompt) => {
			seenPrompt = prompt;
			return "chore: update normal";
		});
		expect(seenPrompt).toContain("normal.ts");
		expect(seenPrompt).not.toContain("TOP_SECRET");
		expect(seenPrompt).not.toContain("public.txt");

		// Fail closed when repo-wide rename detection is truncated OR Git warns that rename detection was skipped
		for (const mode of ["truncated", "skipped"] as const) {
			const guardedSvc = new WorkspaceGitService(
				new GitRunner((cwd) => ({
					exec: async (command, options, ctx) => {
						if (Array.isArray(command) && command.includes("--name-status")) {
							if (mode === "truncated") {
								options?.onOutput?.("M\0x\0".repeat(5000) + "a".repeat(GIT_LIMITS.commitIsolationMaxBytes + 64), ctx, {
									stream: "stdout",
								});
							} else {
								options?.onOutput?.("D\0.env\0A\0sub/public.txt\0", ctx, { stream: "stdout" });
								options?.onOutput?.("warning: inexact rename detection was skipped due to too many files.\n", ctx, {
									stream: "stderr",
								});
							}
							return ok({ exitCode: 0 });
						}
						return realGitEnv(cwd).exec(command, options, ctx);
					},
				})),
			);
			await expect(guardedSvc.diff(sub, "normal.ts", "staged")).rejects.toThrow("GIT_FAILED");
			await expect(guardedSvc.generateCommitMessage(sub, async () => "msg")).rejects.toThrow("GIT_FAILED");
		}
	});

	it.each([false, true])("counts one staged rename with rename detection disabled (edited=%s)", async (edited) => {
		const dir = await initRepo({ "sub/old.ts": "one\ntwo\nthree\nfour\n" });
		const sub = join(dir, "sub");
		await runGit(dir, ["config", "status.renames", "false"]);
		await runGit(dir, ["config", "diff.renames", "false"]);
		await runGit(dir, ["mv", "sub/old.ts", "sub/new.ts"]);
		if (edited) {
			await writeFile(join(sub, "new.ts"), "one\nTWO\nthree\nfour\n");
			await runGit(dir, ["add", "sub/new.ts"]);
		}

		const counts = { added: edited ? 1 : 0, removed: edited ? 1 : 0 };
		const status = await service.status(sub);
		expect(status).toMatchObject({ files: 1, staged: 1, ...counts });
		expect(status.stagedFiles).toMatchObject([{ path: "new.ts", origPath: "old.ts", status: "R", ...counts }]);
		expect(await service.summary(sub)).toMatchObject({ files: 1, staged: 1, added: null, removed: null });
		expect(await service.diff(sub, "new.ts", "staged")).toMatchObject(counts);
	});

	it("handles renames, copies, and cross-workspace rename boundaries safely", async () => {
		const dir = await initRepo({
			"old.ts": "line 1\nline 2\nline 3\nline 4\n",
			"src.ts": Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n") + "\n",
			"sub/moved.ts": "sub file content\n",
		});
		const sub = join(dir, "sub");

		// 1. Staged rename diff, unstage (both sides), and clean discard
		await runGit(dir, ["mv", "old.ts", "renamed.ts"]);
		await writeFile(join(dir, "renamed.ts"), "line 1\nline 2 edited\nline 3\nline 4\n");
		await runGit(dir, ["add", "renamed.ts"]);
		const rDiff = await service.diff(dir, "renamed.ts", "staged");
		expect(rDiff).toMatchObject({ kind: "diff", added: 1, removed: 1 });
		expect(rDiff.diff).toContain("rename from old.ts");

		// Block unstage & discard when `old.ts/keep` is created & staged under original path
		await mkdir(join(dir, "old.ts"));
		await writeFile(join(dir, "old.ts", "keep"), "staged v1\n");
		await runGit(dir, ["add", "old.ts/keep"]);
		await writeFile(join(dir, "old.ts", "keep"), "worktree v2\n");
		await expect(service.unstage(dir, { paths: ["renamed.ts"] })).rejects.toThrow("GIT_OVERLAPPING_CHANGES");
		await expect(service.discard(dir, { path: "renamed.ts", scope: "staged" })).rejects.toThrow(
			"GIT_OVERLAPPING_CHANGES",
		);
		expect((await service.diff(dir, "old.ts/keep", "staged")).diff).toContain("+staged v1");

		// Clean up `old.ts/keep`, then unstage & discard rename cleanly (also verify under `status.renames=false`)
		await runGit(dir, ["rm", "-f", "old.ts/keep"]);
		await rm(join(dir, "old.ts"), { recursive: true, force: true });
		await runGit(dir, ["config", "status.renames", "false"]);
		const noRenameStatus = await service.status(dir);
		expect(noRenameStatus.stagedFiles.map((f) => `${f.status}:${f.path}`)).toEqual(["R:renamed.ts"]);
		const unstaged = await service.unstage(dir, { paths: ["renamed.ts"] });
		expect(unstaged.staged).toBe(0);
		expect(unstaged.unstagedFiles.map((f) => f.path)).toContain("old.ts");

		await runGit(dir, ["add", "-A"]);
		await service.discard(dir, { path: "renamed.ts", scope: "staged" });
		expect((await readFile(join(dir, "old.ts"), "utf8")).replace(/\r\n/g, "\n")).toBe(
			"line 1\nline 2\nline 3\nline 4\n",
		);
		await expect(lstat(join(dir, "renamed.ts"))).rejects.toThrow();
		await runGit(dir, ["config", "--unset", "status.renames"]);

		// 2. Staged copy (`status.renames=copies`): diff excludes source edits and unstage leaves source staged
		await runGit(dir, ["config", "status.renames", "copies"]);
		const srcBody = await readFile(join(dir, "src.ts"), "utf8");
		await writeFile(join(dir, "src.ts"), `${srcBody}UNIQUE_SOURCE_EDIT\n`);
		await writeFile(join(sub, "copy.ts"), srcBody);
		await runGit(dir, ["add", "src.ts", "sub/copy.ts"]);

		const copyDiff = await service.diff(sub, "copy.ts", "staged");
		expect(copyDiff.kind).toBe("diff");
		expect(copyDiff.diff).not.toContain("UNIQUE_SOURCE_EDIT");
		const afterCopyUnstage = await service.unstage(sub, { paths: ["copy.ts"] });
		expect(afterCopyUnstage.staged).toBe(0);
		expect((await service.status(dir)).stagedFiles.map((f) => f.path)).toEqual(["src.ts"]);
		await runGit(dir, ["restore", "--staged", "--worktree", "src.ts"]);
		await rm(join(sub, "copy.ts"));

		// 3. Cross-workspace rename (moved OUT and moved IN): write ops reject consistently, and read/AI diff never leaks outside source lines
		await runGit(dir, ["mv", "sub/moved.ts", "moved-out.ts"]);
		await expect(service.unstage(sub, { paths: ["moved.ts"] })).rejects.toThrow("GIT_OUT_OF_SCOPE_STAGED");
		await expect(service.unstage(sub, { all: true })).rejects.toThrow("GIT_OUT_OF_SCOPE_STAGED");
		await expect(service.discard(sub, { path: "moved.ts", scope: "staged" })).rejects.toThrow(
			"GIT_OUT_OF_SCOPE_STAGED",
		);
		await runGit(dir, ["restore", "--staged", "--worktree", "sub/moved.ts"]);
		await runGit(dir, ["rm", "-f", "moved-out.ts"]);

		await writeFile(join(dir, "outside.ts"), "line 1\nOUTSIDE_ONLY_DELETED_LINE\nline 3\nline 4\n");
		await runGit(dir, ["add", "outside.ts"]);
		await runGit(dir, ["commit", "-m", "add outside"]);
		await runGit(dir, ["mv", "outside.ts", "sub/moved-in.ts"]);
		await writeFile(join(sub, "moved-in.ts"), "line 1\nINSIDE_NEW_LINE\nline 3\nline 4\n");
		await runGit(dir, ["add", "sub/moved-in.ts"]);

		const movedInDiff = await service.diff(sub, "moved-in.ts", "staged");
		expect(movedInDiff.kind).toBe("diff");
		expect(movedInDiff.diff).toContain("+INSIDE_NEW_LINE");
		expect(movedInDiff.diff).not.toContain("OUTSIDE_ONLY_DELETED_LINE");
		let movedInPrompt = "";
		await service.generateCommitMessage(sub, async (prompt) => {
			movedInPrompt = prompt;
			return "feat: add moved-in";
		});
		expect(movedInPrompt).toContain("INSIDE_NEW_LINE");
		expect(movedInPrompt).not.toContain("OUTSIDE_ONLY_DELETED_LINE");
	});

	it("protects overlapping worktree edits, gitignored replacements, stale selections, and ancestor file blockers on discard", async () => {
		const dir = await initRepo({
			"a.txt": "v1\n",
			"b.txt": "v1\n",
			"local.conf": "tracked config\n",
			"src/deep/file.ts": "original\n",
		});

		// Stale untracked deletion rejected after staging/committing
		await writeFile(join(dir, "tracked-later.txt"), "keep\n");
		await runGit(dir, ["add", "tracked-later.txt"]);
		await expect(
			service.discard(dir, { path: "tracked-later.txt", scope: "untracked", confirmUntracked: true }),
		).rejects.toThrow("GIT_STALE_STATUS");

		// Explicit `paths` bulk discard restores only confirmed paths and rejects stale lists
		await writeFiles(dir, { "a.txt": "v2\n", "b.txt": "v2\n" });
		const bulk = await service.discard(dir, { paths: ["a.txt"], scope: "unstaged" });
		expect(bulk.unstagedFiles.map((f) => f.path)).toEqual(["b.txt"]);
		await expect(service.discard(dir, { paths: ["a.txt", "b.txt"], scope: "unstaged" })).rejects.toThrow(
			"GIT_STALE_STATUS",
		);

		// Overlapping staged + unstaged edit and staged delete + gitignored replacement
		await runGit(dir, ["add", "b.txt"]);
		await writeFile(join(dir, "b.txt"), "v3\n");
		await expect(service.discard(dir, { path: "b.txt", scope: "staged" })).rejects.toThrow("GIT_OVERLAPPING_CHANGES");

		await runGit(dir, ["rm", "local.conf"]);
		await writeFiles(dir, { ".gitignore": "local.conf\n", "local.conf": "new ignored config\n" });
		await expect(service.discard(dir, { path: "local.conf", scope: "staged" })).rejects.toThrow(
			"GIT_OVERLAPPING_CHANGES",
		);
		expect(await readFile(join(dir, "local.conf"), "utf8")).toBe("new ignored config\n");

		// Staged deletion + recreated untracked file: preview & confirmed delete work while preserving staged `D`
		await writeFile(join(dir, "recreated.txt"), "old tracked\n");
		await runGit(dir, ["add", "recreated.txt"]);
		await runGit(dir, ["commit", "-m", "add recreated"]);
		await runGit(dir, ["rm", "recreated.txt"]);
		await writeFile(join(dir, "recreated.txt"), "fresh untracked body\n");
		const recreatedDiff = await service.diff(dir, "recreated.txt", "untracked");
		expect(recreatedDiff).toMatchObject({ kind: "diff", added: 1 });
		expect(recreatedDiff.diff).toContain("+fresh untracked body");
		const afterDelRecreated = await service.discard(dir, {
			path: "recreated.txt",
			scope: "untracked",
			confirmUntracked: true,
		});
		expect(afterDelRecreated.untrackedFiles.some((f) => f.path === "recreated.txt")).toBe(false);
		expect(afterDelRecreated.stagedFiles.find((f) => f.path === "recreated.txt")?.status).toBe("D");

		// Target replaced by untracked directory blocks explicit bulk `paths` discard; ancestor file blocks unstaged/bulk/staged restore
		await rm(join(dir, "a.txt"));
		await mkdir(join(dir, "a.txt"));
		await writeFile(join(dir, "a.txt", "keep"), "must survive\n");
		await expect(service.discard(dir, { paths: ["a.txt"], scope: "unstaged" })).rejects.toThrow("GIT_INVALID_PATH");
		expect(await readFile(join(dir, "a.txt", "keep"), "utf8")).toBe("must survive\n");

		await rm(join(dir, "src"), { recursive: true, force: true });
		await writeFile(join(dir, "src"), "precious new file\n");
		await expect(service.discard(dir, { path: "src/deep/file.ts", scope: "unstaged" })).rejects.toThrow(
			"GIT_OVERLAPPING_CHANGES",
		);
		await expect(service.discard(dir, { paths: ["src/deep/file.ts"], scope: "unstaged" })).rejects.toThrow(
			"GIT_OVERLAPPING_CHANGES",
		);
		await runGit(dir, ["rm", "--cached", "src/deep/file.ts"]);
		await expect(service.discard(dir, { path: "src/deep/file.ts", scope: "staged" })).rejects.toThrow(
			"GIT_OVERLAPPING_CHANGES",
		);
		expect(await readFile(join(dir, "src"), "utf8")).toBe("precious new file\n");
	});

	it("enforces subdirectory commit isolation (siblings, ignored submodules, truncation) and FIFO write order", async () => {
		const dir = await initRepo({ "pkg-a/a.ts": "v1\n", "pkg-b/b.ts": "v1\n" });
		const subA = join(dir, "pkg-a");

		// 1. Out-of-scope sibling staged change blocked
		await writeFiles(dir, { "pkg-a/a.ts": "v2\n", "pkg-b/b.ts": "v2\n" });
		await runGit(dir, ["add", "pkg-a/a.ts", "pkg-b/b.ts"]);
		await expect(service.commit(subA, "feat: only a")).rejects.toThrow("GIT_OUT_OF_SCOPE_STAGED");
		await runGit(dir, ["restore", "--staged", "pkg-b/b.ts"]);

		// 2. Out-of-scope gitlink (submodule) blocked even when `diff.ignoreSubmodules=all`
		const { stdout: headOid } = await runGit(dir, ["rev-parse", "HEAD"]);
		await runGit(dir, ["update-index", "--add", "--cacheinfo", `160000,${headOid.trim()},ext-submod`]);
		await runGit(dir, ["config", "diff.ignoreSubmodules", "all"]);
		await expect(service.commit(subA, "feat: must not include gitlink")).rejects.toThrow("GIT_OUT_OF_SCOPE_STAGED");
		await runGit(dir, ["rm", "--cached", "ext-submod"]);

		// 3. Truncated index isolation query fails closed
		const truncSvc = new WorkspaceGitService(
			new GitRunner((cwd) => ({
				exec: async (command, options, ctx) => {
					if (Array.isArray(command) && command.includes("--no-renames") && command.includes("--name-only")) {
						options?.onOutput?.(
							"pkg-a/a.ts\0".repeat(2000) + "a".repeat(GIT_LIMITS.commitIsolationMaxBytes + 64),
							ctx,
							{
								stream: "stdout",
							},
						);
						return ok({ exitCode: 0 });
					}
					return realGitEnv(cwd).exec(command, options, ctx);
				},
			})),
		);
		await expect(truncSvc.commit(subA, "feat: refuse on truncation")).rejects.toThrow("GIT_OUT_OF_SCOPE_STAGED");

		// 4. Clean subdir commit succeeds, and delayed probe still preserves FIFO stage -> commit ordering
		expect((await service.commit(subA, "feat: only a")).sha).toMatch(/^[0-9a-f]{7,}$/);

		await writeFile(join(subA, "ordered.ts"), "export const ok = true;\n");
		let delayOnce = true;
		const delayedSvc = new WorkspaceGitService(
			new GitRunner((cwd) => ({
				exec: async (command, options, ctx) => {
					if (delayOnce && Array.isArray(command) && command.includes("rev-parse")) {
						delayOnce = false;
						await new Promise((r) => setTimeout(r, 80));
					}
					return realGitEnv(cwd).exec(command, options, ctx);
				},
			})),
		);
		const [staged, committed] = await Promise.all([
			delayedSvc.stage(subA, { paths: ["ordered.ts"] }),
			delayedSvc.commit(subA, "feat: fifo ordered"),
		]);
		expect(staged.staged).toBe(1);
		expect(committed.sha).toMatch(/^[0-9a-f]{7,}$/);
	});

	it("validates commits, honors pre-commit hooks, and bounds AI commit prompt in UTF-8 bytes", async () => {
		const dir = await initRepo();
		await expect(service.commit(dir, "   ")).rejects.toThrow("GIT_EMPTY_MESSAGE");
		await expect(service.commit(dir, "nothing staged")).rejects.toThrow("GIT_NOTHING_TO_COMMIT");

		const cjkBody = Array.from({ length: 400 }, (_, i) => `第${i}行中文测试内容用于验证字节预算限制`).join("\n");
		await writeFiles(dir, { "cjk.txt": `${cjkBody}\n`, ".env": "TOP_SECRET=never\n" });
		await service.stage(dir, { paths: ["cjk.txt"] });

		let seenPrompt = "";
		const draft = await service.generateCommitMessage(dir, async (prompt) => {
			seenPrompt = prompt;
			return "```\nfeat: add cjk sample\n```";
		});
		expect(draft.message).toBe("feat: add cjk sample");
		expect(seenPrompt).not.toContain("TOP_SECRET");
		const excerpt = seenPrompt.slice(seenPrompt.indexOf("Diff excerpt:\n") + "Diff excerpt:\n".length);
		expect(Buffer.byteLength(excerpt, "utf8")).toBeLessThanOrEqual(GIT_LIMITS.commitPromptDiffBytes);
		expect(excerpt).toContain("... (truncated)");
		expect(excerpt).not.toContain("\uFFFD");

		// Pre-commit hook failure surfaces diagnostics and keeps staged files intact
		const hookPath = join(dir, ".git", "hooks", "pre-commit");
		await writeFile(hookPath, "#!/bin/sh\necho 'lint check failed' >&2\nexit 1\n");
		await chmod(hookPath, 0o755);
		await expect(service.commit(dir, draft.message)).rejects.toThrow(/GIT_COMMIT_FAILED.*lint check failed/);
		expect((await service.status(dir)).staged).toBe(1);

		await rm(hookPath);
		const committed = await service.commit(dir, draft.message);
		expect(committed.sha).toMatch(/^[0-9a-f]{7,}$/);
		expect(committed.summary).toBe("feat: add cjk sample");
		expect(committed.status.staged).toBe(0);
	});

	it("aggregates multi-commit, uncommitted, and untracked changes relative to baseCommit with credential protection", async () => {
		const dir = await initRepo();
		await mkdir(join(dir, "sub"), { recursive: true });
		await writeFile(join(dir, "sub", "app.ts"), "export const v = 1;\n");
		await writeFile(join(dir, ".env"), "SECRET_TOKEN=super-secret-value\n");
		await writeFile(join(dir, "sub", "logo.bin"), Buffer.from([0x00, 0x01, 0x02, 0xff]));
		await runGit(dir, ["add", "-A"]);
		await runGit(dir, ["commit", "-m", "base"]);
		const baseCommit = (await runGit(dir, ["rev-parse", "HEAD"])).stdout.trim();

		// Commit 1: edit sub/app.ts and rename .env -> sub/public.txt
		await writeFile(join(dir, "sub", "app.ts"), "export const v = 2;\nexport const extra = true;\n");
		await runGit(dir, ["mv", ".env", "sub/public.txt"]);
		await runGit(dir, ["add", "-A"]);
		await runGit(dir, ["commit", "-m", "commit 1"]);

		// Commit 2: switch branch & detach HEAD, modify binary and add committed file
		await runGit(dir, ["checkout", "--detach", "HEAD"]);
		await writeFile(join(dir, "sub", "logo.bin"), Buffer.from([0x00, 0x01, 0x99, 0xee]));
		await writeFile(join(dir, "sub", "committed.ts"), "export const c = 1;\n");
		await runGit(dir, ["add", "-A"]);
		await runGit(dir, ["commit", "-m", "commit 2"]);

		// Uncommitted edit + untracked file on top of detached HEAD
		await writeFile(join(dir, "sub", "app.ts"), "export const v = 3;\nexport const extra = true;\n");
		await writeFile(join(dir, "sub", "draft.ts"), "export const draft = 42;\n");

		const subDir = join(dir, "sub");
		const baseStatus = await service.statusFromBase(subDir, baseCommit);
		expect(baseStatus.baseCommit).toBe(baseCommit);
		expect(baseStatus.detached).toBe(true);
		expect(baseStatus.fileCount).toBe(5);
		expect(baseStatus.files.map((f) => `${f.status}:${f.path}`).sort()).toEqual([
			"?:draft.ts",
			"A:committed.ts",
			"M:app.ts",
			"M:logo.bin",
			"R:public.txt",
		]);
		expect(baseStatus.files.find((f) => f.path === "public.txt")?.protected).toBe(true);
		expect(baseStatus.files.find((f) => f.path === "logo.bin")?.binary).toBe(true);

		const appDiff = await service.diffFromBase(subDir, baseCommit, "app.ts");
		expect(appDiff.kind).toBe("diff");
		expect(appDiff.scope).toBe("base");
		expect(appDiff.diff).toContain("-export const v = 1;");
		expect(appDiff.diff).toContain("+export const v = 3;");

		const draftDiff = await service.diffFromBase(subDir, baseCommit, "draft.ts");
		expect(draftDiff.kind).toBe("diff");
		expect(draftDiff.diff).toContain("+export const draft = 42;");

		const secretDiff = await service.diffFromBase(subDir, baseCommit, "public.txt");
		expect(secretDiff.kind).toBe("protected");
		expect(secretDiff.diff).toBe("");

		const binDiff = await service.diffFromBase(subDir, baseCommit, "logo.bin");
		expect(binDiff.kind).toBe("binary");

		await expect(service.statusFromBase(subDir, "--all")).rejects.toThrow(/GIT_INVALID_BASE/);
		await expect(service.statusFromBase(subDir, "0000000000000000000000000000000000000000")).rejects.toThrow(
			/GIT_INVALID_BASE/,
		);
	});
});
