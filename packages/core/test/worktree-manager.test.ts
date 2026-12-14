import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { ExecutionError, err, ok } from "@earendil-works/pi-durable/env";
import { afterEach, describe, expect, it } from "vitest";
import { spawnProcess } from "../../../test/process.ts";
import { type GitEnvProvider, GitRunner } from "../src/git-ops.ts";
import { WorkspaceGitService } from "../src/workspace-git.ts";
import { WorktreeError, WorktreeManager, WorktreesDoc } from "../src/worktree-manager.ts";

const tempDirs: string[] = [];
const harnesses: Harness[] = [];

afterEach(async () => {
	while (harnesses.length > 0) {
		await harnesses
			.pop()!
			.close(BACKGROUND_CONTEXT)
			.catch(() => {});
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		await chmod(dir, 0o700).catch(() => {});
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
});

async function readText(path: string): Promise<string> {
	return (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
}

async function runGit(
	cwd: string,
	args: readonly string[],
	env?: Record<string, string>,
): Promise<{ stdout: string; stderr: string }> {
	const proc = spawnProcess(["git", ...args], { cwd, env: env ? { ...process.env, ...env } : undefined });
	const [exitCode, stdout, stderr] = await Promise.all([proc.exited, proc.stdout, proc.stderr]);
	if (exitCode !== 0) throw new Error(`git ${args.join(" ")} failed (${exitCode}): ${stderr}`);
	return { stdout, stderr };
}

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
		} catch (cause) {
			return err(new ExecutionError("unknown", cause instanceof Error ? cause.message : String(cause)));
		} finally {
			if (timer) clearTimeout(timer);
			ctx.abortSignal?.removeEventListener("abort", onAbort);
		}
	},
});

async function createRepo(options?: { commit?: boolean }): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "neko-wt-repo-"));
	tempDirs.push(dir);
	await runGit(dir, ["init", "-b", "main"]);
	await runGit(dir, ["config", "user.name", "Test User"]);
	await runGit(dir, ["config", "user.email", "test@example.com"]);
	await runGit(dir, ["config", "commit.gpgsign", "false"]);
	if (options?.commit !== false) {
		await mkdir(join(dir, "packages", "app"), { recursive: true });
		await writeFile(join(dir, "packages", "app", "index.ts"), "export const v = 1;\n");
		await writeFile(join(dir, "README.md"), "# repo\n");
		await runGit(dir, ["add", "-A"]);
		await runGit(dir, ["commit", "-m", "initial"]);
	}
	return dir;
}

async function createManager(options?: {
	branchTtlMs?: number;
	onParentMutated?: (cwd: string) => void;
}): Promise<{ manager: WorktreeManager; harness: Harness; dataDir: string; workspaceGit: WorkspaceGitService }> {
	const dataDir = await mkdtemp(join(tmpdir(), "neko-wt-data-"));
	tempDirs.push(dataDir);
	const registry = createRegistry();
	const harness = await Harness.open(
		new MemoryStorage(),
		{
			models: createModels({}),
			registry,
		},
		BACKGROUND_CONTEXT,
	);
	harnesses.push(harness);
	const git = new GitRunner(realGitEnv);
	const workspaceGit = new WorkspaceGitService(git);
	const manager = new WorktreeManager({
		dataDir,
		git,
		workspaceGit,
		harness: () => harness,
		context: BACKGROUND_CONTEXT,
		...(options?.branchTtlMs !== undefined ? { branchTtlMs: options.branchTtlMs } : {}),
		...(options?.onParentMutated ? { onParentMutated: options.onParentMutated } : {}),
	});
	return { manager, harness, dataDir, workspaceGit };
}

describe("WorktreeManager", { timeout: 30_000 }, () => {
	it("creates subdir-mapped external worktrees, skips post-checkout hooks, rejects non-Git/unborn, and compensates failures", async () => {
		const { manager } = await createManager();

		const nonGit = await mkdtemp(join(tmpdir(), "neko-wt-nongit-"));
		tempDirs.push(nonGit);
		await expect(
			manager.createSubagentWorktree({
				agentId: "agent-1",
				parentSessionId: 1,
				childId: 2,
				parentWorkspaceRoot: nonGit,
			}),
		).rejects.toMatchObject({ code: "WORKTREE_UNAVAILABLE", fallbackReason: "not_repo" });

		const unborn = await createRepo({ commit: false });
		await expect(
			manager.createSubagentWorktree({
				agentId: "agent-2",
				parentSessionId: 1,
				childId: 3,
				parentWorkspaceRoot: unborn,
			}),
		).rejects.toMatchObject({ code: "WORKTREE_UNBORN_REPO", fallbackReason: "unborn_repo" });

		const repo = await createRepo();
		// Install a post-checkout hook that would leave a marker file if executed.
		const marker = join(repo, ".hook-ran");
		const hookPath = join(repo, ".git", "hooks", "post-checkout");
		await writeFile(hookPath, `#!/bin/sh\necho ran > "${marker}"\n`);
		await chmod(hookPath, 0o755);

		const subWorkspace = join(repo, "packages", "app");
		const created = await manager.createSubagentWorktree({
			agentId: "agent-10",
			parentSessionId: 1,
			childId: 10,
			parentWorkspaceRoot: subWorkspace,
		});
		expect(existsSync(marker)).toBe(false);
		expect(created.branch).toBe("neko/wt/agent-10");
		expect(created.baseBranch).toBe("main");
		expect(created.subpath).toBe("packages/app");
		expect(created.effectiveCwd).toBe(join(created.worktreeRoot, "packages", "app"));
		expect(existsSync(join(created.effectiveCwd, "index.ts"))).toBe(true);

		// Idempotent re-create returns existing active worktree
		const again = await manager.createSubagentWorktree({
			agentId: "agent-10",
			parentSessionId: 1,
			childId: 10,
			parentWorkspaceRoot: subWorkspace,
		});
		expect(again.worktreeRoot).toBe(created.worktreeRoot);

		// Compensating cleanup removes directory, branch, and persisted record
		await manager.compensateFailedCreate("agent-10");
		expect(existsSync(created.worktreeRoot)).toBe(false);
		expect(await manager.get("agent-10")).toBeUndefined();
		const branches = (await runGit(repo, ["branch", "--list", "neko/wt/agent-10"])).stdout.trim();
		expect(branches).toBe("");
	});

	it("checkpoints without git user/gpg, applies idempotently on crash replay, retains TTL branch, and reconstructs same-path on continue", async () => {
		const mutated: string[] = [];
		const { manager, harness } = await createManager({
			branchTtlMs: 10_000,
			onParentMutated: (cwd) => mutated.push(cwd),
		});
		const repo = await createRepo();
		// Remove local identity and enable gpgsign to verify checkpoint fallback works cleanly.
		await runGit(repo, ["config", "--unset", "user.name"]);
		await runGit(repo, ["config", "--unset", "user.email"]);
		await runGit(repo, ["config", "commit.gpgsign", "true"]);

		const rec = await manager.createSubagentWorktree({
			agentId: "agent-20",
			parentSessionId: 1,
			childId: 20,
			parentWorkspaceRoot: repo,
		});

		// Round 1 edit inside isolated copy (parent remains untouched during execution)
		await writeFile(join(rec.effectiveCwd, "packages", "app", "index.ts"), "export const v = 2;\n");
		await writeFile(join(rec.effectiveCwd, "packages", "app", "r1.ts"), "export const r1 = true;\n");
		expect(await readText(join(repo, "packages", "app", "index.ts"))).toBe("export const v = 1;\n");

		const preflight = await manager.preflightApply("agent-20");
		expect(preflight).toMatchObject({ ok: true, files: 2, currentBranch: "main", baseBranch: "main" });

		// Settle Round 1 -> checkpoint commit + apply to parent + delete directory + retain safety branch
		const applied1 = await manager.settleOrApply("agent-20", { mode: "apply", roundId: 101 });
		expect(applied1).toMatchObject({ applied: true, outcome: "auto_merged", files: 2 });
		expect(existsSync(rec.worktreeRoot)).toBe(false);
		expect(mutated.length).toBe(1);
		expect(await readText(join(repo, "packages", "app", "index.ts"))).toBe("export const v = 2;\n");
		expect(await readText(join(repo, "packages", "app", "r1.ts"))).toBe("export const r1 = true;\n");
		// Retained safety-net branch still exists in Git
		expect((await runGit(repo, ["branch", "--list", "neko/wt/agent-20"])).stdout.trim()).toContain("neko/wt/agent-20");

		// Simulate crash replay where `mergeIntent.state` was still "pending" AFTER `git apply` already wrote parent
		await harness.commit(async (tx) => {
			const doc = await tx.doc(WorktreesDoc);
			const item = doc.items.find((x) => x.id === "agent-20")!;
			item.mergeIntent = { ...item.mergeIntent!, state: "pending" };
			item.status = "active";
		}, BACKGROUND_CONTEXT);
		const replayed = await manager.settleOrApply("agent-20", { mode: "apply", roundId: 101 });
		expect(replayed).toMatchObject({ applied: true, alreadyApplied: true, outcome: "auto_merged" });

		// Round 2 continue: reconstructs at the EXACT SAME path, sees Round 1 files, and applies ONLY Round 2 delta!
		const cont = await manager.ensureForContinue("agent-20");
		expect(cont.reconstructed).toBe(true);
		expect(cont.record.worktreeRoot).toBe(rec.worktreeRoot);
		expect(await readText(join(cont.record.effectiveCwd, "packages", "app", "r1.ts"))).toBe(
			"export const r1 = true;\n",
		);
		await writeFile(join(cont.record.effectiveCwd, "packages", "app", "r2.ts"), "export const r2 = 99;\n");

		const applied2 = await manager.settleOrApply("agent-20", { mode: "apply", roundId: 102 });
		expect(applied2).toMatchObject({ applied: true, outcome: "auto_merged", files: 1 });
		expect(await readText(join(repo, "packages", "app", "r2.ts"))).toBe("export const r2 = 99;\n");

		// TTL expiration prunes the retained safety-net branch
		const pruned = await manager.pruneExpiredBranches(Date.now() + 20_000);
		expect(pruned).toBe(1);
		expect((await runGit(repo, ["branch", "--list", "neko/wt/agent-20"])).stdout.trim()).toBe("");
		await expect(manager.ensureForContinue("agent-20")).rejects.toMatchObject({ code: "WORKTREE_DISCARDED" });
	});

	it("detects patch conflicts and parent branch switches without mutating parent, enforces discard confirmation, and guards unmanaged paths", async () => {
		const { manager, harness } = await createManager();
		const repo = await createRepo();

		// Guard refuses discarding a tampered record pointing at the main worktree or an external unmanaged directory
		await harness.commit(async (tx) => {
			(await tx.doc(WorktreesDoc)).items.push({
				id: "tampered",
				parentSessionId: 1,
				childId: 99,
				agentId: "agent-99",
				parentWorkspaceRoot: repo,
				repoRoot: repo,
				commonGitDir: join(repo, ".git"),
				subpath: "",
				worktreeRoot: repo,
				effectiveCwd: repo,
				branch: "main",
				baseBranch: "main",
				baseCommit: "0000000",
				lastCheckpointCommit: "0000000",
				status: "active",
				outcome: "active",
				createdAt: Date.now(),
				updatedAt: Date.now(),
			});
		}, BACKGROUND_CONTEXT);
		await expect(manager.discard("tampered", { force: true })).rejects.toBeInstanceOf(WorktreeError);
		await expect(manager.discard("tampered", { force: true })).rejects.toMatchObject({ code: "WORKTREE_UNMANAGED" });

		const rec = await manager.createSubagentWorktree({
			agentId: "agent-30",
			parentSessionId: 1,
			childId: 30,
			parentWorkspaceRoot: repo,
		});

		// Create overlapping edit in BOTH parent and isolated copy -> conflict preflight protects parent
		await writeFile(join(repo, "packages", "app", "index.ts"), "export const v = 999;\n");
		await writeFile(join(rec.effectiveCwd, "packages", "app", "index.ts"), "export const v = 42;\n");

		const conflictPre = await manager.preflightApply("agent-30");
		expect(conflictPre.ok).toBe(false);
		expect(conflictPre.reason).toBe("conflict");
		expect(conflictPre.conflictFiles).toContain("packages/app/index.ts");

		const conflictApply = await manager.settleOrApply("agent-30", { mode: "apply", roundId: 201 });
		expect(conflictApply).toMatchObject({ applied: false, outcome: "conflict" });
		// Parent kept its original edit intact without conflict markers
		expect(await readText(join(repo, "packages", "app", "index.ts"))).toBe("export const v = 999;\n");
		expect(existsSync(rec.worktreeRoot)).toBe(true);

		// Continuing an active conflicted worktree surfaces the conflicting file list for prompt guidance
		const conflictCont = await manager.ensureForContinue("agent-30");
		expect(conflictCont.reconstructed).toBe(false);
		expect(conflictCont.existingConflicts).toContain("packages/app/index.ts");

		// Restore parent and switch parent branch -> `branch_changed` blocks silent apply to wrong branch
		await runGit(repo, ["checkout", "--", "packages/app/index.ts"]);
		await runGit(repo, ["checkout", "-b", "other-branch"]);
		const branchApply = await manager.settleOrApply("agent-30", { mode: "apply", roundId: 202 });
		expect(branchApply).toMatchObject({
			applied: false,
			outcome: "branch_changed",
			currentBranch: "other-branch",
			baseBranch: "main",
		});

		// Discard requires explicit force confirmation when unmerged changes exist
		await expect(manager.discard("agent-30")).rejects.toMatchObject({ code: "WORKTREE_CONFIRM_REQUIRED" });
		const discarded = await manager.discard("agent-30", { force: true });
		expect(discarded.status).toBe("discarded");
		expect(existsSync(rec.worktreeRoot)).toBe(false);
		expect((await runGit(repo, ["branch", "--list", "neko/wt/agent-30"])).stdout.trim()).toBe("");
		await expect(manager.ensureForContinue("agent-30")).rejects.toMatchObject({ code: "WORKTREE_DISCARDED" });
	});

	it("reconciles missing worktree directories and cleanly syncs advancing baseBranch on continue", async () => {
		const { manager } = await createManager();
		const repo = await createRepo();

		const rec = await manager.createSubagentWorktree({
			agentId: "agent-40",
			parentSessionId: 1,
			childId: 40,
			parentWorkspaceRoot: repo,
		});
		await writeFile(join(rec.effectiveCwd, "packages", "app", "a.ts"), "export const a = 1;\n");
		const r1 = await manager.settleOrApply("agent-40", { mode: "apply", roundId: 301 });
		expect(r1.applied).toBe(true);

		// Commit a new unrelated change on main (`baseBranch`) before Round 2 continue
		await runGit(repo, ["add", "-A"]);
		await runGit(repo, ["commit", "-m", "main commit including r1"]);
		await writeFile(join(repo, "README.md"), "# updated on main\n");
		await runGit(repo, ["add", "README.md"]);
		await runGit(repo, ["commit", "-m", "main advances"]);

		const cont = await manager.ensureForContinue("agent-40");
		expect(cont.reconstructed).toBe(true);
		expect(cont.syncedBase).toBe(true);
		expect(cont.baseSyncConflicts).toEqual([]);
		expect(await readText(join(cont.record.effectiveCwd, "README.md"))).toBe("# updated on main\n");

		// Simulate manual external deletion of the worktree directory -> reconcileAll marks `missing`
		await rm(cont.record.worktreeRoot, { recursive: true, force: true });
		const reconciled = await manager.reconcileAll();
		expect(reconciled.find((r) => r.id === "agent-40")?.status).toBe("missing");
	});

	it("allows continue after a no-changes round and never reuses stale orphaned branches of the same name", async () => {
		const { manager } = await createManager();
		const repo = await createRepo();

		// 1) Regression: Round 1 makes no file edits -> cleaned to `directory_cleaned`, Round 2 continue succeeds!
		const rec = await manager.createSubagentWorktree({
			agentId: "agent-nochange",
			parentSessionId: 1,
			childId: 50,
			parentWorkspaceRoot: repo,
		});
		const r1 = await manager.settleOrApply("agent-nochange", { mode: "apply", roundId: 401 });
		expect(r1).toMatchObject({ applied: false, outcome: "no_changes_cleaned", files: 0 });
		expect(existsSync(rec.worktreeRoot)).toBe(false);
		const afterR1 = await manager.get("agent-nochange");
		expect(afterR1?.status).toBe("directory_cleaned");
		expect(afterR1?.branchExpiresAt).toBeDefined();

		const cont = await manager.ensureForContinue("agent-nochange");
		expect(cont.reconstructed).toBe(true);
		expect(cont.record.worktreeRoot).toBe(rec.worktreeRoot);
		await writeFile(join(cont.record.effectiveCwd, "packages", "app", "later.ts"), "export const ok = true;\n");
		const r2 = await manager.settleOrApply("agent-nochange", { mode: "apply", roundId: 402 });
		expect(r2).toMatchObject({ applied: true, outcome: "auto_merged", files: 1 });
		expect(await readText(join(repo, "packages", "app", "later.ts"))).toBe("export const ok = true;\n");

		// 2) Regression: Pre-existing stale branch `neko/wt/agent-stale` must NOT pollute a brand-new worktree.
		await runGit(repo, ["checkout", "-b", "neko/wt/agent-stale"]);
		await writeFile(join(repo, "stale.ts"), "export const stale = true;\n");
		await writeFile(join(repo, "README.md"), "# stale edit\n");
		await runGit(repo, ["add", "-A"]);
		await runGit(repo, ["commit", "-m", "stale orphan commit"]);
		await runGit(repo, ["checkout", "main"]);

		const fresh = await manager.createSubagentWorktree({
			agentId: "agent-stale",
			parentSessionId: 1,
			childId: 51,
			parentWorkspaceRoot: repo,
		});
		expect(fresh.branch).not.toBe("neko/wt/agent-stale");
		expect(fresh.branch.startsWith("neko/wt/agent-stale-")).toBe(true);
		expect(existsSync(join(fresh.effectiveCwd, "stale.ts"))).toBe(false);
		const freshStatus = await manager.status("agent-stale");
		expect(freshStatus.fileCount).toBe(0);
	});

	it("supports apply_non_sensitive, idempotent already-present apply, conflictExcerpt credential masking, and markResolved", async () => {
		const { manager } = await createManager();
		const repo = await createRepo();

		// 1) apply_non_sensitive auto-applies ordinary files, but retains awaiting_review when protected `.env` changes
		const recSensitive = await manager.createSubagentWorktree({
			agentId: "agent-sens",
			parentSessionId: 1,
			childId: 60,
			parentWorkspaceRoot: repo,
		});
		await writeFile(join(recSensitive.effectiveCwd, ".env"), "SECRET=top-secret\n");
		const sensRes = await manager.settleOrApply("agent-sens", { mode: "apply_non_sensitive", roundId: 501 });
		expect(sensRes).toMatchObject({ applied: false, outcome: "awaiting_review" });
		expect(existsSync(join(repo, ".env"))).toBe(false);

		// conflictExcerpt omits protected `.env` contents
		const sensExcerpt = await manager.conflictExcerpt("agent-sens", [".env"]);
		expect(sensExcerpt).toContain("protected credential file");
		expect(sensExcerpt).not.toContain("top-secret");

		// 2) apply_non_sensitive auto-applies ordinary files cleanly
		const recPlain = await manager.createSubagentWorktree({
			agentId: "agent-plain",
			parentSessionId: 1,
			childId: 61,
			parentWorkspaceRoot: repo,
		});
		await writeFile(join(recPlain.effectiveCwd, "plain.ts"), "export const plain = 1;\n");
		const plainRes = await manager.settleOrApply("agent-plain", { mode: "apply_non_sensitive", roundId: 502 });
		expect(plainRes).toMatchObject({ applied: true, outcome: "auto_merged", files: 1 });
		expect(await readText(join(repo, "plain.ts"))).toBe("export const plain = 1;\n");

		// 3) Idempotent already-present apply: if main already has the exact same file, apply succeeds & cleans up instead of false conflict
		const recDup = await manager.createSubagentWorktree({
			agentId: "agent-dup",
			parentSessionId: 1,
			childId: 62,
			parentWorkspaceRoot: repo,
		});
		await writeFile(join(recDup.effectiveCwd, "dup.ts"), "export const dup = 42;\n");
		await writeFile(join(repo, "dup.ts"), "export const dup = 42;\n");
		const dupRes = await manager.settleOrApply("agent-dup", { mode: "apply", roundId: 503 });
		expect(dupRes).toMatchObject({ applied: true, alreadyApplied: true, outcome: "auto_merged" });
		expect(existsSync(recDup.worktreeRoot)).toBe(false);

		// 4) markResolved strictly rejects non-conflict states (e.g. awaiting_review), and succeeds ONLY on conflicted copies
		await expect(manager.markResolved("agent-sens")).rejects.toMatchObject({ code: "WORKTREE_FAILED" });
		expect(existsSync(recSensitive.worktreeRoot)).toBe(true);

		const recConflict = await manager.createSubagentWorktree({
			agentId: "agent-conflict",
			parentSessionId: 1,
			childId: 63,
			parentWorkspaceRoot: repo,
		});
		await writeFile(join(repo, "packages", "app", "index.ts"), "export const v = 500;\n");
		await writeFile(join(recConflict.effectiveCwd, "packages", "app", "index.ts"), "export const v = 600;\n");
		const conflictRes = await manager.settleOrApply("agent-conflict", { mode: "apply", roundId: 504 });
		expect(conflictRes).toMatchObject({ applied: false, outcome: "conflict" });

		const resolved = await manager.markResolved("agent-conflict", { requireNonSensitive: true });
		expect(resolved.status).toBe("directory_cleaned");
		expect(resolved.outcome).toBe("auto_merged");
		expect(existsSync(recConflict.worktreeRoot)).toBe(false);
		expect((await runGit(repo, ["branch", "--list", resolved.branch])).stdout.trim()).toContain(resolved.branch);
	});
});
