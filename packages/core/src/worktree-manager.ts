import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { defineDoc, type Harness } from "@earendil-works/pi-durable";
import { GitExecError, type GitRunner } from "./git-ops.ts";
import type { GitBaseDiffResult, GitBaseStatus, WorkspaceGitService } from "./workspace-git.ts";
import {
	type SubagentWorktreeView,
	WORKTREE_LIMITS,
	type WorktreeApplyResult,
	type WorktreeChangeSummary,
	type WorktreeErrorCode,
	type WorktreeFallbackReason,
	type WorktreeMergeIntent,
	type WorktreeOutcome,
	type WorktreePreflightResult,
	type WorktreeRecord,
} from "./worktree-types.ts";

/**
 * Storage-wide (`scope: "session"`) durable document tracking all neko-managed Git Worktrees (isolated copies),
 * their persistent branches, TTL expiration, and crash-safe `merging` intents.
 */
export const WorktreesDoc = defineDoc<{ items: WorktreeRecord[] }>({
	kind: "app.neko.worktrees",
	checkpointWhen: () => false,
	version: 1,
	scope: "session",
	initial: () => ({ items: [] }),
});

export class WorktreeError extends Error {
	readonly code: WorktreeErrorCode;
	readonly fallbackReason?: WorktreeFallbackReason;

	constructor(
		code: WorktreeErrorCode,
		message: string,
		options?: { fallbackReason?: WorktreeFallbackReason; cause?: unknown },
	) {
		super(`${code}: ${message}`, options?.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = "WorktreeError";
		this.code = code;
		if (options?.fallbackReason) this.fallbackReason = options.fallbackReason;
	}
}

export type WorktreeManagerOptions = {
	readonly dataDir: string;
	readonly git: GitRunner;
	readonly workspaceGit: WorkspaceGitService;
	readonly harness: () => Harness;
	readonly context: Context;
	readonly branchTtlMs?: number;
	/** Called right before removing a worktree directory so watchers/handles can be released cleanly (especially on Windows). */
	readonly beforeRemoveDirectory?: (effectiveCwd: string) => Promise<void> | void;
	/** Called after mutating the parent workspace (e.g. `apply`) so `WorkspaceGitService.bumpRevision()` fires. */
	readonly onParentMutated?: (parentWorkspaceRoot: string) => void;
};

type RepoWorktreeProbe = {
	readonly workspaceReal: string;
	readonly repoRoot: string;
	readonly commonGitDir: string;
	readonly subpath: string;
	readonly baseCommit: string;
	readonly baseBranch: string | null;
};

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

function sanitizeSegment(raw: string): string {
	const cleaned = raw
		.replace(/[^a-zA-Z0-9._-]/g, "-")
		.replace(/^\.+/, "")
		.slice(0, 64);
	if (!cleaned || !SAFE_SEGMENT_RE.test(cleaned)) {
		throw new WorktreeError("WORKTREE_FAILED", `Invalid worktree identifier: ${raw}`);
	}
	return cleaned;
}

function repoHashFor(commonGitDir: string): string {
	return createHash("sha256").update(commonGitDir).digest("hex").slice(0, 16);
}

function normalizeForContainment(p: string): string {
	const resolved = resolve(p);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isStrictlyInside(root: string, target: string): boolean {
	const rootNorm = normalizeForContainment(root);
	const targetNorm = normalizeForContainment(target);
	if (targetNorm === rootNorm) return false;
	const prefix = rootNorm.endsWith(sep) ? rootNorm : `${rootNorm}${sep}`;
	return targetNorm.startsWith(prefix);
}

function parseApplyConflictFiles(stderr: string, subpath: string): string[] {
	const found = new Set<string>();
	const subPrefix = subpath ? `${subpath.replace(/\\/g, "/")}/` : "";
	const normalizeRel = (raw: string): string => {
		const clean = raw
			.trim()
			.replace(/^"(.*)"$/, "$1")
			.replace(/\\/g, "/");
		if (subPrefix && clean.startsWith(subPrefix)) return clean.slice(subPrefix.length);
		return clean;
	};
	for (const line of stderr.split(/\r?\n/)) {
		const failed = /^error:\s+patch failed:\s+(.+?):\d+/.exec(line);
		if (failed?.[1]) {
			found.add(normalizeRel(failed[1]));
			continue;
		}
		const generic =
			/^error:\s+(.+?):\s+(?:patch does not apply|already exists in working directory|does not exist in working directory|No such file or directory|cannot read the current contents)/i.exec(
				line,
			);
		if (generic?.[1]) {
			found.add(normalizeRel(generic[1]));
		}
	}
	return [...found].slice(0, WORKTREE_LIMITS.maxConflictFiles);
}

function parsePorcelainWorktreePaths(stdout: string): Set<string> {
	const paths = new Set<string>();
	for (const line of stdout.split(/\r?\n/)) {
		if (line.startsWith("worktree ")) {
			const raw = line.slice("worktree ".length).trim();
			if (raw) paths.add(normalizeForContainment(raw));
		}
	}
	return paths;
}

async function rmWithRetry(target: string): Promise<void> {
	const delays = [0, 100, 300];
	let lastError: unknown;
	for (const delay of delays) {
		if (delay > 0) await new Promise((r) => setTimeout(r, delay));
		try {
			await rm(target, { recursive: true, force: true });
			return;
		} catch (error) {
			lastError = error;
		}
	}
	throw lastError;
}

export function toSubagentWorktreeView(record: WorktreeRecord): SubagentWorktreeView {
	return {
		isolation: "worktree",
		worktreeId: record.id,
		branch: record.branch,
		baseBranch: record.baseBranch,
		baseCommit: record.baseCommit,
		status: record.status,
		outcome: record.outcome,
		...(record.lastSummary
			? {
					files: record.lastSummary.files,
					added: record.lastSummary.added,
					removed: record.lastSummary.removed,
				}
			: {}),
		...(record.conflictFiles?.length ? { conflictFiles: [...record.conflictFiles] } : {}),
		...(record.currentParentBranch !== undefined ? { currentParentBranch: record.currentParentBranch } : {}),
	};
}

/**
 * Manages neko-owned Git Worktrees (isolated copies) under `<dataDir>/worktrees/<repoHash>/<id>/`
 * with persistent safety-net branches (`neko/wt/<id>`), TTL pruning, idempotent patch-level `apply`,
 * and same-path reconstruction for multi-round subagent `continue`.
 */
export class WorktreeManager {
	readonly managedRoot: string;
	readonly #emptyHooksDir: string;
	readonly #git: GitRunner;
	readonly #workspaceGit: WorkspaceGitService;
	readonly #harness: () => Harness;
	readonly #context: Context;
	readonly #branchTtlMs: number;
	readonly #beforeRemoveDirectory?: (effectiveCwd: string) => Promise<void> | void;
	readonly #onParentMutated?: (parentWorkspaceRoot: string) => void;

	constructor(options: WorktreeManagerOptions) {
		this.managedRoot = resolve(options.dataDir, "worktrees");
		this.#emptyHooksDir = join(this.managedRoot, ".empty-hooks");
		this.#git = options.git;
		this.#workspaceGit = options.workspaceGit;
		this.#harness = options.harness;
		this.#context = options.context;
		this.#branchTtlMs = options.branchTtlMs ?? WORKTREE_LIMITS.branchTtlMs;
		this.#beforeRemoveDirectory = options.beforeRemoveDirectory;
		this.#onParentMutated = options.onParentMutated;
	}

	async #ensureManagedDirs(): Promise<string> {
		await mkdir(this.#emptyHooksDir, { recursive: true });
		return await realpath(this.managedRoot).catch(() => this.managedRoot);
	}

	async #assertManagedWorktreePath(targetPath: string): Promise<void> {
		const rootReal = await this.#ensureManagedDirs();
		const targetResolved = resolve(targetPath);
		const targetReal = existsSync(targetResolved)
			? await realpath(targetResolved).catch(() => targetResolved)
			: targetResolved;
		if (
			!isStrictlyInside(rootReal, targetReal) ||
			normalizeForContainment(targetReal) === normalizeForContainment(this.#emptyHooksDir)
		) {
			throw new WorktreeError(
				"WORKTREE_UNMANAGED",
				"Refusing to operate on a path outside the managed isolated-copy directory.",
			);
		}
	}

	async #probeParentRepo(parentWorkspaceRoot: string, signal?: AbortSignal): Promise<RepoWorktreeProbe> {
		const workspaceReal = await realpath(parentWorkspaceRoot).catch(() => null);
		if (!workspaceReal) {
			throw new WorktreeError("WORKTREE_UNAVAILABLE", "Workspace directory is not accessible.", {
				fallbackReason: "not_repo",
			});
		}

		let topRes: Awaited<ReturnType<GitRunner["exec"]>>;
		try {
			topRes = await this.#git.exec(["rev-parse", "--show-toplevel", "--is-inside-work-tree", "--show-prefix"], {
				cwd: workspaceReal,
				readOnly: true,
				timeoutSeconds: 5,
				signal,
			});
		} catch (error) {
			if (error instanceof GitExecError && error.code === "GIT_UNAVAILABLE") {
				throw new WorktreeError("WORKTREE_UNAVAILABLE", "git executable is not available.", {
					fallbackReason: "git_unavailable",
					cause: error,
				});
			}
			throw new WorktreeError("WORKTREE_UNAVAILABLE", "Failed to probe Git repository.", {
				fallbackReason: "not_repo",
				cause: error,
			});
		}
		if (topRes.exitCode !== 0) {
			throw new WorktreeError("WORKTREE_UNAVAILABLE", "Workspace is not inside a Git repository.", {
				fallbackReason: "not_repo",
			});
		}

		const lines = topRes.stdout.replace(/\r\n/g, "\n").split("\n");
		const toplevel = lines[0]?.trim() ?? "";
		const inside = lines[1]?.trim() ?? "";
		const rawPrefix = (lines[2] ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
		if (!toplevel || inside !== "true") {
			throw new WorktreeError("WORKTREE_UNAVAILABLE", "Workspace is not inside a Git work tree.", {
				fallbackReason: "not_repo",
			});
		}

		const repoRoot = await realpath(toplevel).catch(() => resolve(toplevel));
		const commonGitDir = await this.#git.resolveCommonGitDir(workspaceReal, { signal });
		if (!commonGitDir) {
			throw new WorktreeError("WORKTREE_UNAVAILABLE", "Failed to resolve Git common directory.", {
				fallbackReason: "not_repo",
			});
		}

		const headRes = await this.#git.exec(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
			cwd: repoRoot,
			readOnly: true,
			timeoutSeconds: 5,
			signal,
		});
		if (headRes.exitCode !== 0 || !headRes.stdout.trim()) {
			throw new WorktreeError(
				"WORKTREE_UNBORN_REPO",
				"Repository has no commits yet; make an initial commit before using isolated copies.",
				{ fallbackReason: "unborn_repo" },
			);
		}
		const baseCommit = headRes.stdout.trim();
		const baseBranch = await this.#readCurrentBranch(repoRoot, signal);

		return {
			workspaceReal,
			repoRoot,
			commonGitDir,
			subpath: rawPrefix,
			baseCommit,
			baseBranch,
		};
	}

	async #readCurrentBranch(repoRoot: string, signal?: AbortSignal): Promise<string | null> {
		const res = await this.#git.exec(["symbolic-ref", "--short", "-q", "HEAD"], {
			cwd: repoRoot,
			readOnly: true,
			timeoutSeconds: 5,
			signal,
		});
		if (res.exitCode !== 0) return null;
		const branch = res.stdout.trim();
		return branch || null;
	}

	async #readHeadCommit(cwd: string, signal?: AbortSignal): Promise<string> {
		const res = await this.#git.exec(["rev-parse", "--verify", "HEAD^{commit}"], {
			cwd,
			readOnly: true,
			timeoutSeconds: 5,
			signal,
		});
		if (res.exitCode !== 0 || !res.stdout.trim()) {
			throw new WorktreeError("WORKTREE_FAILED", `Failed to resolve HEAD commit: ${res.stderr.trim()}`);
		}
		return res.stdout.trim();
	}

	async #branchExists(repoRoot: string, branch: string, signal?: AbortSignal): Promise<boolean> {
		const res = await this.#git.exec(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
			cwd: repoRoot,
			readOnly: true,
			timeoutSeconds: 5,
			signal,
		});
		return res.exitCode === 0;
	}

	async #fallbackIdentityArgs(cwd: string, signal?: AbortSignal): Promise<string[]> {
		const [nameRes, emailRes] = await Promise.all([
			this.#git.exec(["config", "--get", "user.name"], { cwd, readOnly: true, timeoutSeconds: 5, signal }),
			this.#git.exec(["config", "--get", "user.email"], { cwd, readOnly: true, timeoutSeconds: 5, signal }),
		]);
		const args: string[] = [];
		if (nameRes.exitCode !== 0 || !nameRes.stdout.trim()) {
			args.push("-c", "user.name=neko-worktree");
		}
		if (emailRes.exitCode !== 0 || !emailRes.stdout.trim()) {
			args.push("-c", "user.email=neko-worktree@local");
		}
		return args;
	}

	async get(id: string): Promise<WorktreeRecord | undefined> {
		const doc = await this.#harness().snapshot(WorktreesDoc, this.#context);
		const found = doc?.items.find((item) => item.id === id);
		return found ? structuredClone(found) : undefined;
	}

	async list(): Promise<WorktreeRecord[]> {
		const doc = await this.#harness().snapshot(WorktreesDoc, this.#context);
		return structuredClone(doc?.items ?? []);
	}

	async #saveRecord(record: WorktreeRecord): Promise<void> {
		await this.#harness().commit(async (tx) => {
			const doc = await tx.doc(WorktreesDoc);
			const idx = doc.items.findIndex((item) => item.id === record.id);
			// Strip undefined optional fields for Chord strict JSON serialization.
			const copy = JSON.parse(JSON.stringify(record)) as WorktreeRecord;
			if (idx >= 0) doc.items[idx] = copy;
			else doc.items.push(copy);
		}, this.#context);
	}

	async #deleteRecord(id: string): Promise<void> {
		await this.#harness().commit(async (tx) => {
			const doc = await tx.doc(WorktreesDoc);
			doc.items = doc.items.filter((item) => item.id !== id);
		}, this.#context);
	}

	/**
	 * Create (or idempotently return an existing active) deterministic managed Git Worktree for a subagent.
	 * Uses `-c core.hooksPath=<empty>` to avoid executing untrusted repo `post-checkout` hooks.
	 */
	async createSubagentWorktree(input: {
		readonly agentId: string;
		readonly parentSessionId: number;
		readonly childId: number;
		readonly parentWorkspaceRoot: string;
		readonly signal?: AbortSignal;
	}): Promise<WorktreeRecord> {
		const safeId = sanitizeSegment(input.agentId);
		const existing = await this.get(safeId);
		if (existing && existing.status === "active" && existsSync(existing.worktreeRoot)) {
			return existing;
		}

		const managedRootReal = await this.#ensureManagedDirs();
		return this.#git.withRepoWriteLock(input.parentWorkspaceRoot, async () => {
			const again = await this.get(safeId);
			if (again && again.status === "active" && existsSync(again.worktreeRoot)) {
				return again;
			}

			const probe = await this.#probeParentRepo(input.parentWorkspaceRoot, input.signal);
			let branch = `neko/wt/${safeId}`;
			let dirName = safeId;
			// Never reuse a pre-existing orphaned branch that does not belong to an active record in this store.
			if (await this.#branchExists(probe.repoRoot, branch, input.signal)) {
				let allocated = false;
				for (let attempt = 0; attempt < 8; attempt++) {
					const suffix = randomUUID().slice(0, 8);
					const candidate = `neko/wt/${safeId}-${suffix}`;
					if (!(await this.#branchExists(probe.repoRoot, candidate, input.signal))) {
						branch = candidate;
						dirName = `${safeId}-${suffix}`;
						allocated = true;
						break;
					}
				}
				if (!allocated) {
					throw new WorktreeError("WORKTREE_FAILED", `Branch name collision for isolated copy: ${branch}`);
				}
			}

			const checkRef = await this.#git.exec(["check-ref-format", "--branch", branch], {
				cwd: probe.repoRoot,
				readOnly: true,
				timeoutSeconds: 5,
				signal: input.signal,
			});
			if (checkRef.exitCode !== 0) {
				throw new WorktreeError("WORKTREE_FAILED", `Invalid branch name: ${branch}`);
			}

			const repoDir = join(managedRootReal, repoHashFor(probe.commonGitDir));
			await mkdir(repoDir, { recursive: true });
			const worktreeRoot = join(repoDir, dirName);
			await this.#assertManagedWorktreePath(worktreeRoot);

			// Clean up any stale registration/folder at the target path before creating fresh.
			if (existsSync(worktreeRoot)) {
				await rmWithRetry(worktreeRoot);
			}
			await this.#git.exec(["worktree", "prune"], {
				cwd: probe.repoRoot,
				timeoutSeconds: 10,
				signal: input.signal,
			});

			const addArgs = [
				"-c",
				`core.hooksPath=${this.#emptyHooksDir}`,
				"worktree",
				"add",
				"-b",
				branch,
				worktreeRoot,
				probe.baseCommit,
			];

			const addRes = await this.#git.exec(addArgs, {
				cwd: probe.repoRoot,
				timeoutSeconds: 30,
				signal: input.signal,
			});
			if (addRes.exitCode !== 0) {
				await rmWithRetry(worktreeRoot).catch(() => {});
				throw new WorktreeError("WORKTREE_FAILED", addRes.stderr.trim() || "Failed to create isolated copy worktree.");
			}

			const worktreeReal = await realpath(worktreeRoot).catch(() => worktreeRoot);
			const effectiveCwd = probe.subpath ? join(worktreeReal, probe.subpath) : worktreeReal;
			const effectiveExists = await lstat(effectiveCwd)
				.then((s) => s.isDirectory())
				.catch(() => false);
			if (!effectiveExists) {
				await this.#removeWorktreeDirUnlocked(probe.repoRoot, worktreeReal, effectiveCwd);
				await this.#git.exec(["branch", "-D", branch], { cwd: probe.repoRoot, timeoutSeconds: 10 }).catch(() => {});
				throw new WorktreeError(
					"WORKTREE_FAILED",
					`Subdirectory "${probe.subpath}" does not exist in base commit ${probe.baseCommit.slice(0, 8)}.`,
				);
			}

			const now = Date.now();
			const record: WorktreeRecord = {
				id: safeId,
				parentSessionId: input.parentSessionId,
				childId: input.childId,
				agentId: input.agentId,
				parentWorkspaceRoot: probe.workspaceReal,
				repoRoot: probe.repoRoot,
				commonGitDir: probe.commonGitDir,
				subpath: probe.subpath,
				worktreeRoot: worktreeReal,
				effectiveCwd,
				branch,
				baseBranch: probe.baseBranch,
				baseCommit: probe.baseCommit,
				lastCheckpointCommit: probe.baseCommit,
				status: "active",
				outcome: "active",
				createdAt: now,
				updatedAt: now,
			};
			await this.#saveRecord(record);
			return record;
		});
	}

	/** Update child conversation binding after the subagent creation transaction commits. */
	async bindChild(id: string, binding: { readonly childId: number; readonly agentId: string }): Promise<void> {
		const record = await this.get(id);
		if (!record) return;
		record.childId = binding.childId;
		record.agentId = binding.agentId;
		record.updatedAt = Date.now();
		await this.#saveRecord(record);
	}

	/** Compensating cleanup if subagent delegation fails after creating the worktree. */
	async compensateFailedCreate(id: string): Promise<void> {
		const record = await this.get(id);
		if (!record) return;
		await this.#git.withRepoWriteLock(record.parentWorkspaceRoot, async () => {
			await this.#assertManagedWorktreePath(record.worktreeRoot);
			await this.#removeWorktreeDirUnlocked(record.repoRoot, record.worktreeRoot, record.effectiveCwd);
			await this.#git
				.exec(["branch", "-D", record.branch], { cwd: record.repoRoot, timeoutSeconds: 10 })
				.catch(() => {});
			await this.#deleteRecord(record.id);
		});
	}

	async #removeWorktreeDirUnlocked(repoRoot: string, worktreeRoot: string, effectiveCwd: string): Promise<void> {
		await this.#assertManagedWorktreePath(worktreeRoot);
		await this.#beforeRemoveDirectory?.(effectiveCwd);
		await this.#git
			.exec(["worktree", "remove", "--force", worktreeRoot], { cwd: repoRoot, timeoutSeconds: 20 })
			.catch(() => {});
		if (existsSync(worktreeRoot)) {
			await rmWithRetry(worktreeRoot);
		}
		await this.#git.exec(["worktree", "prune"], { cwd: repoRoot, timeoutSeconds: 10 }).catch(() => {});
	}

	/**
	 * Ensure any uncommitted/untracked changes in the worktree are captured as an internal checkpoint commit on the
	 * persistent managed branch (GPG signing & hooks disabled, fallback author/committer identity if unconfigured).
	 */
	async #ensureCheckpointCommitUnlocked(
		record: WorktreeRecord,
		roundId?: number,
		signal?: AbortSignal,
	): Promise<{ readonly changed: boolean; readonly toCommit: string }> {
		const statusRes = await this.#git.exec(
			["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=none"],
			{ cwd: record.worktreeRoot, readOnly: true, timeoutSeconds: 10, signal },
		);
		if (statusRes.exitCode !== 0) {
			throw new WorktreeError("WORKTREE_FAILED", statusRes.stderr.trim() || "Failed to inspect worktree status.");
		}

		const hasDirty = statusRes.stdout.trim().length > 0;
		if (hasDirty) {
			const addRes = await this.#git.exec(["add", "-A"], {
				cwd: record.worktreeRoot,
				timeoutSeconds: 20,
				signal,
			});
			if (addRes.exitCode !== 0) {
				throw new WorktreeError("WORKTREE_FAILED", addRes.stderr.trim() || "Failed to stage worktree checkpoint.");
			}
			const idArgs = await this.#fallbackIdentityArgs(record.worktreeRoot, signal);
			const msg =
				roundId !== undefined
					? `neko: checkpoint ${record.agentId} round ${roundId}`
					: `neko: checkpoint ${record.agentId}`;
			const commitRes = await this.#git.exec(
				["-c", "commit.gpgsign=false", ...idArgs, "commit", "--no-verify", "-m", msg],
				{ cwd: record.worktreeRoot, timeoutSeconds: 20, signal },
			);
			if (commitRes.exitCode !== 0 && !/nothing to commit/i.test(commitRes.stdout + commitRes.stderr)) {
				throw new WorktreeError("WORKTREE_FAILED", commitRes.stderr.trim() || "Failed to create checkpoint commit.");
			}
		}

		const headCommit = await this.#readHeadCommit(record.worktreeRoot, signal);
		// Keep the persistent managed branch anchored to the latest checkpoint even if the subagent detached/switched HEAD.
		const curBranch = await this.#readCurrentBranch(record.worktreeRoot, signal);
		if (curBranch !== record.branch) {
			await this.#git
				.exec(["branch", "-f", record.branch, headCommit], { cwd: record.repoRoot, timeoutSeconds: 10, signal })
				.catch(() => {});
		}

		// Verify whether there is an actual tree delta from `lastCheckpointCommit` to `headCommit`.
		if (headCommit === record.lastCheckpointCommit) {
			return { changed: false, toCommit: headCommit };
		}
		const diffQuiet = await this.#git.exec(["diff", "--quiet", record.lastCheckpointCommit, headCommit], {
			cwd: record.repoRoot,
			readOnly: true,
			timeoutSeconds: 10,
			signal,
		});
		return { changed: diffQuiet.exitCode === 1, toCommit: headCommit };
	}

	async #generateCommitPatchUnlocked(
		repoRoot: string,
		fromCommit: string,
		toCommit: string,
		signal?: AbortSignal,
	): Promise<{ readonly patch: string; readonly patchHash: string }> {
		const res = await this.#git.exec(
			[
				"diff",
				"--binary",
				"--no-ext-diff",
				"--no-color",
				"--no-relative",
				"--src-prefix=a/",
				"--dst-prefix=b/",
				"--ignore-submodules=none",
				fromCommit,
				toCommit,
			],
			{
				cwd: repoRoot,
				readOnly: true,
				maxStdoutBytes: WORKTREE_LIMITS.maxPatchBytes,
				timeoutSeconds: 20,
				signal,
			},
		);
		if (res.exitCode !== 0) {
			throw new WorktreeError("WORKTREE_FAILED", res.stderr.trim() || "Failed to generate worktree patch.");
		}
		if (res.stdoutTruncated) {
			throw new WorktreeError("WORKTREE_FAILED", "Worktree patch exceeded maximum size limit (16 MiB).");
		}
		const patchHash = createHash("sha256").update(res.stdout, "utf8").digest("hex");
		return { patch: res.stdout, patchHash };
	}

	async #withTempPatchFile<T>(patch: string, fn: (patchFile: string) => Promise<T>): Promise<T> {
		const patchFile = join(tmpdir(), `neko-wt-${randomUUID()}.patch`);
		await writeFile(patchFile, patch, "utf8");
		try {
			return await fn(patchFile);
		} finally {
			await unlink(patchFile).catch(() => {});
		}
	}

	/** Relative-to-base aggregated status for an active worktree (anchored to `lastCheckpointCommit`). */
	async status(id: string, signal?: AbortSignal): Promise<GitBaseStatus> {
		const record = await this.get(id);
		if (!record) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
		if (record.status !== "active" || !existsSync(record.effectiveCwd)) {
			throw new WorktreeError("WORKTREE_NOT_FOUND", "Isolated copy directory is no longer active.");
		}
		return this.#workspaceGit.statusFromBase(record.effectiveCwd, record.lastCheckpointCommit, signal);
	}

	/** Relative-to-base single-file credential-protected diff for an active worktree. */
	async diff(id: string, rawPath: string, signal?: AbortSignal): Promise<GitBaseDiffResult> {
		const record = await this.get(id);
		if (!record) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
		if (record.status !== "active" || !existsSync(record.effectiveCwd)) {
			throw new WorktreeError("WORKTREE_NOT_FOUND", "Isolated copy directory is no longer active.");
		}
		return this.#workspaceGit.diffFromBase(record.effectiveCwd, record.lastCheckpointCommit, rawPath, signal);
	}

	/**
	 * Side-effect-free patch-level preflight (`git apply --check` + branch consistency + untracked collision check).
	 * Mutates neither the parent workspace nor the isolated copy.
	 */
	async preflightApply(id: string, signal?: AbortSignal): Promise<WorktreePreflightResult> {
		const record = await this.get(id);
		if (!record) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
		if (record.status !== "active" || !existsSync(record.worktreeRoot)) {
			return {
				ok: false,
				reason: "missing",
				conflictFiles: [],
				currentBranch: null,
				baseBranch: record.baseBranch,
				files: 0,
				added: 0,
				removed: 0,
			};
		}

		const [currentBranch, baseStatus] = await Promise.all([
			this.#readCurrentBranch(record.repoRoot, signal),
			this.#workspaceGit.statusFromBase(record.effectiveCwd, record.lastCheckpointCommit, signal),
		]);

		if (baseStatus.fileCount === 0) {
			return {
				ok: false,
				reason: "no_changes",
				conflictFiles: [],
				currentBranch,
				baseBranch: record.baseBranch,
				files: 0,
				added: 0,
				removed: 0,
			};
		}

		if (currentBranch !== record.baseBranch) {
			return {
				ok: false,
				reason: "branch_changed",
				conflictFiles: [],
				currentBranch,
				baseBranch: record.baseBranch,
				files: baseStatus.fileCount,
				added: baseStatus.added,
				removed: baseStatus.removed,
			};
		}

		// Tracked diff patch check relative to `lastCheckpointCommit`.
		const diffRes = await this.#git.exec(
			[
				"diff",
				"--binary",
				"--no-ext-diff",
				"--no-color",
				"--no-relative",
				"--src-prefix=a/",
				"--dst-prefix=b/",
				"--ignore-submodules=none",
				record.lastCheckpointCommit,
			],
			{
				cwd: record.worktreeRoot,
				readOnly: true,
				maxStdoutBytes: WORKTREE_LIMITS.maxPatchBytes,
				timeoutSeconds: 20,
				signal,
			},
		);
		if (diffRes.exitCode !== 0 || diffRes.stdoutTruncated) {
			throw new WorktreeError("WORKTREE_FAILED", diffRes.stderr.trim() || "Failed to build preflight patch.");
		}

		const conflictSet = new Set<string>();
		if (diffRes.stdout.length > 0) {
			const check = await this.#withTempPatchFile(diffRes.stdout, (patchFile) =>
				this.#git.exec(["apply", "--check", "--binary", patchFile], {
					cwd: record.repoRoot,
					readOnly: true,
					timeoutSeconds: 15,
					signal,
				}),
			);
			if (check.exitCode !== 0) {
				for (const f of parseApplyConflictFiles(check.stderr, record.subpath)) conflictSet.add(f);
				if (conflictSet.size === 0) conflictSet.add("(patch conflict)");
			}
		}

		// Untracked files in the worktree would become new files when checkpointed; check target collisions in parent.
		const untrackedRes = await this.#git.exec(["ls-files", "--others", "--exclude-standard", "-z"], {
			cwd: record.worktreeRoot,
			readOnly: true,
			timeoutSeconds: 10,
			signal,
		});
		if (untrackedRes.exitCode === 0 && untrackedRes.stdout) {
			const subPrefix = record.subpath ? `${record.subpath}/` : "";
			for (const rel of untrackedRes.stdout.split("\0")) {
				if (!rel) continue;
				const parentTarget = resolve(record.repoRoot, rel);
				const existsInParent = await lstat(parentTarget)
					.then(() => true)
					.catch(() => false);
				if (existsInParent) {
					conflictSet.add(subPrefix && rel.startsWith(subPrefix) ? rel.slice(subPrefix.length) : rel);
				}
			}
		}

		const conflictFiles = [...conflictSet].slice(0, WORKTREE_LIMITS.maxConflictFiles);
		if (conflictFiles.length > 0) {
			return {
				ok: false,
				reason: "conflict",
				conflictFiles,
				currentBranch,
				baseBranch: record.baseBranch,
				files: baseStatus.fileCount,
				added: baseStatus.added,
				removed: baseStatus.removed,
			};
		}

		return {
			ok: true,
			conflictFiles: [],
			currentBranch,
			baseBranch: record.baseBranch,
			files: baseStatus.fileCount,
			added: baseStatus.added,
			removed: baseStatus.removed,
		};
	}

	async #replayPendingMergeUnlocked(
		record: WorktreeRecord,
		roundId: number,
		signal?: AbortSignal,
	): Promise<WorktreeApplyResult | null> {
		const intent = record.mergeIntent;
		if (!intent || intent.roundId !== roundId) return null;
		if (intent.state === "applied") {
			if (existsSync(record.worktreeRoot)) {
				await this.#removeWorktreeDirUnlocked(record.repoRoot, record.worktreeRoot, record.effectiveCwd);
			}
			return {
				applied: true,
				alreadyApplied: true,
				outcome: "auto_merged",
				conflictFiles: [],
				files: record.lastSummary?.files ?? 0,
				added: record.lastSummary?.added ?? 0,
				removed: record.lastSummary?.removed ?? 0,
			};
		}
		if (intent.state !== "pending") return null;

		const { patch } = await this.#generateCommitPatchUnlocked(
			record.repoRoot,
			intent.fromCommit,
			intent.toCommit,
			signal,
		);
		const revCheck = await this.#withTempPatchFile(patch, (patchFile) =>
			this.#git.exec(["apply", "--reverse", "--check", "--binary", patchFile], {
				cwd: record.repoRoot,
				readOnly: true,
				timeoutSeconds: 15,
				signal,
			}),
		);
		if (revCheck.exitCode !== 0) return null;

		const now = Date.now();
		record.mergeIntent = { ...intent, state: "applied" };
		record.lastCheckpointCommit = intent.toCommit;
		record.status = "directory_cleaned";
		record.outcome = "auto_merged";
		record.conflictFiles = undefined;
		record.branchExpiresAt = now + this.#branchTtlMs;
		record.updatedAt = now;
		await this.#saveRecord(record);
		if (existsSync(record.worktreeRoot)) {
			await this.#removeWorktreeDirUnlocked(record.repoRoot, record.worktreeRoot, record.effectiveCwd);
		}
		this.#onParentMutated?.(record.parentWorkspaceRoot);
		return {
			applied: true,
			alreadyApplied: true,
			outcome: "auto_merged",
			conflictFiles: [],
			files: record.lastSummary?.files ?? 0,
			added: record.lastSummary?.added ?? 0,
			removed: record.lastSummary?.removed ?? 0,
		};
	}

	/** Clean up the worktree directory when a round produced no file changes, keeping the branch for future `continue` until TTL. */
	async #settleNoChangesUnlocked(record: WorktreeRecord, now: number): Promise<WorktreeApplyResult> {
		record.status = "directory_cleaned";
		record.outcome = "no_changes_cleaned";
		record.conflictFiles = undefined;
		record.branchExpiresAt = now + this.#branchTtlMs;
		record.updatedAt = now;
		await this.#saveRecord(record);
		await this.#removeWorktreeDirUnlocked(record.repoRoot, record.worktreeRoot, record.effectiveCwd);
		return {
			applied: false,
			outcome: "no_changes_cleaned",
			conflictFiles: [],
			files: 0,
			added: 0,
			removed: 0,
		};
	}

	async #settleReviewUnlocked(
		record: WorktreeRecord,
		summary: WorktreeChangeSummary,
		now: number,
	): Promise<WorktreeApplyResult> {
		record.outcome = "awaiting_review";
		record.conflictFiles = undefined;
		record.updatedAt = now;
		await this.#saveRecord(record);
		return {
			applied: false,
			outcome: "awaiting_review",
			conflictFiles: [],
			files: summary.files,
			added: summary.added,
			removed: summary.removed,
		};
	}

	async #settleApplyUnlocked(
		record: WorktreeRecord,
		summary: WorktreeChangeSummary,
		toCommit: string,
		roundId: number | undefined,
		now: number,
		signal?: AbortSignal,
	): Promise<WorktreeApplyResult> {
		const currentBranch = await this.#readCurrentBranch(record.repoRoot, signal);
		if (currentBranch !== record.baseBranch) {
			record.outcome = "branch_changed";
			record.currentParentBranch = currentBranch;
			record.conflictFiles = undefined;
			record.updatedAt = now;
			await this.#saveRecord(record);
			return {
				applied: false,
				outcome: "branch_changed",
				conflictFiles: [],
				files: summary.files,
				added: summary.added,
				removed: summary.removed,
				currentBranch,
				baseBranch: record.baseBranch,
			};
		}

		const fromCommit = record.lastCheckpointCommit;
		const [{ patch, patchHash }, parentHead] = await Promise.all([
			this.#generateCommitPatchUnlocked(record.repoRoot, fromCommit, toCommit, signal),
			this.#readHeadCommit(record.repoRoot, signal),
		]);

		const intent: WorktreeMergeIntent = {
			roundId: roundId ?? 0,
			fromCommit,
			toCommit,
			patchHash,
			parentHead,
			state: "pending",
		};
		record.mergeIntent = intent;
		record.currentParentBranch = currentBranch;
		record.updatedAt = now;
		await this.#saveRecord(record);

		const applyOutcome = await this.#withTempPatchFile(patch, async (patchFile) => {
			const check = await this.#git.exec(["apply", "--check", "--binary", patchFile], {
				cwd: record.repoRoot,
				readOnly: true,
				timeoutSeconds: 15,
				signal,
			});
			if (check.exitCode !== 0) {
				// If the exact patch is already present in the main directory (e.g. applied externally or merged already),
				// treat it as idempotently applied instead of reporting a false conflict.
				const revCheck = await this.#git.exec(["apply", "--reverse", "--check", "--binary", patchFile], {
					cwd: record.repoRoot,
					readOnly: true,
					timeoutSeconds: 15,
					signal,
				});
				if (revCheck.exitCode === 0) {
					return { ok: true as const, alreadyApplied: true as const };
				}
				const conflicts = parseApplyConflictFiles(check.stderr, record.subpath);
				return { ok: false as const, conflicts: conflicts.length > 0 ? conflicts : ["(patch conflict)"] };
			}
			const applied = await this.#git.exec(["apply", "--binary", patchFile], {
				cwd: record.repoRoot,
				timeoutSeconds: 20,
				signal,
			});
			if (applied.exitCode !== 0) {
				const conflicts = parseApplyConflictFiles(applied.stderr, record.subpath);
				return { ok: false as const, conflicts: conflicts.length > 0 ? conflicts : ["(patch conflict)"] };
			}
			return { ok: true as const, alreadyApplied: false as const };
		});

		if (!applyOutcome.ok) {
			record.mergeIntent = { ...intent, state: "conflict" };
			record.outcome = "conflict";
			record.conflictFiles = applyOutcome.conflicts;
			record.updatedAt = Date.now();
			await this.#saveRecord(record);
			return {
				applied: false,
				outcome: "conflict",
				conflictFiles: applyOutcome.conflicts,
				files: summary.files,
				added: summary.added,
				removed: summary.removed,
				currentBranch,
				baseBranch: record.baseBranch,
			};
		}

		const finishedAt = Date.now();
		record.mergeIntent = { ...intent, state: "applied" };
		record.lastCheckpointCommit = toCommit;
		record.status = "directory_cleaned";
		record.outcome = "auto_merged";
		record.conflictFiles = undefined;
		record.branchExpiresAt = finishedAt + this.#branchTtlMs;
		record.updatedAt = finishedAt;
		await this.#saveRecord(record);

		await this.#removeWorktreeDirUnlocked(record.repoRoot, record.worktreeRoot, record.effectiveCwd);
		this.#onParentMutated?.(record.parentWorkspaceRoot);

		return {
			applied: true,
			...(applyOutcome.alreadyApplied ? { alreadyApplied: true } : {}),
			outcome: "auto_merged",
			conflictFiles: [],
			files: summary.files,
			added: summary.added,
			removed: summary.removed,
			currentBranch,
			baseBranch: record.baseBranch,
		};
	}

	/**
	 * Capture checkpoint commit and either retain for review (`mode: "review"`), auto-apply only if no protected
	 * files were changed (`mode: "apply_non_sensitive"`), or idempotently `apply` (`mode: "apply"`)
	 * the incremental patch (`lastCheckpointCommit..toCommit`) to the parent workspace and remove the directory
	 * while retaining the persistent safety-net branch for TTL.
	 */
	async settleOrApply(
		id: string,
		options: {
			readonly mode: "apply" | "apply_non_sensitive" | "review";
			readonly roundId?: number;
			readonly signal?: AbortSignal;
		},
	): Promise<WorktreeApplyResult> {
		const initial = await this.get(id);
		if (!initial) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
		if (initial.status === "discarded") {
			throw new WorktreeError("WORKTREE_DISCARDED", "Isolated copy has already been discarded.");
		}

		return this.#git.withRepoWriteLock(initial.parentWorkspaceRoot, async () => {
			const record = await this.get(id);
			if (!record) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
			if (record.status === "discarded") {
				throw new WorktreeError("WORKTREE_DISCARDED", "Isolated copy has already been discarded.");
			}

			const wantsApply = options.mode === "apply" || options.mode === "apply_non_sensitive";
			if (wantsApply && options.roundId !== undefined) {
				const replayed = await this.#replayPendingMergeUnlocked(record, options.roundId, options.signal);
				if (replayed) return replayed;
			}

			if (record.status !== "active" || !existsSync(record.worktreeRoot)) {
				if (record.outcome === "auto_merged" || record.outcome === "no_changes_cleaned") {
					return {
						applied: record.outcome === "auto_merged",
						alreadyApplied: record.outcome === "auto_merged",
						outcome: record.outcome,
						conflictFiles: [],
						files: record.lastSummary?.files ?? 0,
						added: record.lastSummary?.added ?? 0,
						removed: record.lastSummary?.removed ?? 0,
					};
				}
				record.status = "missing";
				record.updatedAt = Date.now();
				await this.#saveRecord(record);
				throw new WorktreeError("WORKTREE_NOT_FOUND", "Isolated copy directory is missing on disk.");
			}

			const baseStatus = await this.#workspaceGit.statusFromBase(
				record.effectiveCwd,
				record.lastCheckpointCommit,
				options.signal,
			);
			const summary: WorktreeChangeSummary = {
				files: baseStatus.fileCount,
				added: baseStatus.added,
				removed: baseStatus.removed,
				hasChanges: baseStatus.fileCount > 0,
				...(baseStatus.truncated ? { truncated: true } : {}),
			};
			record.lastSummary = summary;

			const checkpoint = await this.#ensureCheckpointCommitUnlocked(record, options.roundId, options.signal);
			const now = Date.now();
			if (!checkpoint.changed) {
				return this.#settleNoChangesUnlocked(record, now);
			}
			const hasSensitiveOrTruncated = baseStatus.truncated || baseStatus.files.some((f) => f.protected);
			if (options.mode === "review" || (options.mode === "apply_non_sensitive" && hasSensitiveOrTruncated)) {
				return this.#settleReviewUnlocked(record, summary, now);
			}
			return this.#settleApplyUnlocked(record, summary, checkpoint.toCommit, options.roundId, now, options.signal);
		});
	}

	/**
	 * Build a credential-protected, UTF-8 byte-bounded unified diff excerpt of conflicting files for main-agent
	 * automatic conflict resolution (never exposes host worktree paths or sensitive file contents).
	 */
	async conflictExcerpt(
		id: string,
		conflictFiles: readonly string[],
		signal?: AbortSignal,
		maxBytes = 12 * 1024,
	): Promise<string> {
		const record = await this.get(id);
		if (!record || record.status !== "active" || !existsSync(record.effectiveCwd)) return "";
		const targets = conflictFiles.filter((f) => f && f !== "(patch conflict)");
		const status = await this.#workspaceGit
			.statusFromBase(record.effectiveCwd, record.lastCheckpointCommit, signal)
			.catch(() => null);
		const paths = targets.length > 0 ? targets : (status?.files.map((f) => f.path) ?? []);
		if (paths.length === 0) return "";

		const chunks: string[] = [];
		let remaining = maxBytes;
		for (const filePath of paths) {
			if (remaining <= 128) {
				chunks.push("... [remaining conflict diff truncated]");
				break;
			}
			const diffRes = await this.#workspaceGit
				.diffFromBase(record.effectiveCwd, record.lastCheckpointCommit, filePath, signal)
				.catch(() => null);
			if (!diffRes) continue;
			let section: string;
			if (diffRes.kind === "protected") {
				section = `File ${filePath}: [protected credential file; omitted — requires manual user review]`;
			} else if (diffRes.kind === "binary") {
				section = `File ${filePath}: [binary file]`;
			} else if (diffRes.kind === "empty") {
				continue;
			} else {
				const header = `File ${filePath}:\n`;
				const bodyBytes = Buffer.byteLength(diffRes.diff, "utf8");
				const headerBytes = Buffer.byteLength(header, "utf8");
				if (headerBytes + bodyBytes <= remaining) {
					section = `${header}${diffRes.diff}`;
				} else {
					const avail = Math.max(0, remaining - headerBytes - 32);
					let clipped = diffRes.diff;
					while (Buffer.byteLength(clipped, "utf8") > avail && clipped.length > 0) {
						clipped = clipped.slice(0, Math.max(0, Math.floor(clipped.length * 0.75)));
					}
					section = `${header}${clipped}\n... [truncated]`;
				}
			}
			const used = Buffer.byteLength(section, "utf8") + 2;
			chunks.push(section);
			remaining -= used;
		}
		return chunks.join("\n\n");
	}

	/**
	 * Finalize an active conflicted worktree after the main agent resolved conflicts directly in the main workspace:
	 * strictly rejects non-conflict states (such as `awaiting_review` or `branch_changed`) so models cannot bypass
	 * user review; cleans up the worktree directory while retaining the safety-net branch for TTL.
	 */
	async markResolved(
		id: string,
		options?: { readonly requireNonSensitive?: boolean; readonly signal?: AbortSignal },
	): Promise<WorktreeRecord> {
		const initial = await this.get(id);
		if (!initial) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
		if (initial.status === "discarded") {
			throw new WorktreeError("WORKTREE_DISCARDED", "Isolated copy has already been discarded.");
		}
		if (initial.status !== "directory_cleaned" && (initial.status !== "active" || initial.outcome !== "conflict")) {
			throw new WorktreeError(
				"WORKTREE_FAILED",
				`Only active conflicted isolated copies can be resolved automatically (current outcome: ${initial.outcome}).`,
			);
		}
		return this.#git.withRepoWriteLock(initial.parentWorkspaceRoot, async () => {
			const record = await this.get(id);
			if (!record) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
			if (record.status === "directory_cleaned") return record;
			if (record.status === "discarded") {
				throw new WorktreeError("WORKTREE_DISCARDED", "Isolated copy has already been discarded.");
			}
			if (record.status !== "active" || record.outcome !== "conflict") {
				throw new WorktreeError(
					"WORKTREE_FAILED",
					`Only active conflicted isolated copies can be resolved automatically (current outcome: ${record.outcome}).`,
				);
			}
			if (options?.requireNonSensitive && existsSync(record.effectiveCwd)) {
				const baseStatus = await this.#workspaceGit.statusFromBase(
					record.effectiveCwd,
					record.lastCheckpointCommit,
					options.signal,
				);
				if (baseStatus.truncated || baseStatus.files.some((f) => f.protected)) {
					throw new WorktreeError(
						"WORKTREE_FAILED",
						"Isolated copy includes protected files and requires explicit user review.",
					);
				}
			}
			if (existsSync(record.worktreeRoot)) {
				const cp = await this.#ensureCheckpointCommitUnlocked(record, undefined, options?.signal).catch(() => null);
				if (cp) record.lastCheckpointCommit = cp.toCommit;
				await this.#removeWorktreeDirUnlocked(record.repoRoot, record.worktreeRoot, record.effectiveCwd);
			}
			const now = Date.now();
			record.status = "directory_cleaned";
			record.outcome = "auto_merged";
			record.conflictFiles = undefined;
			record.branchExpiresAt = now + this.#branchTtlMs;
			record.updatedAt = now;
			await this.#saveRecord(record);
			this.#onParentMutated?.(record.parentWorkspaceRoot);
			return record;
		});
	}

	/**
	 * Prepare a worktree for a subagent `continue` round:
	 * - Active worktree -> reuse in place (returning any existing conflict / branch-mismatch context for prompt guidance).
	 * - Directory cleaned while persistent branch still exists -> recreate at the EXACT same deterministic path
	 *   and merge new `baseBranch` commits cleanly (aborting & reporting conflicts if diverged).
	 * - Discarded / expired branch -> reject with `WORKTREE_DISCARDED` (never fall back to parent workspace).
	 */
	async ensureForContinue(
		id: string,
		signal?: AbortSignal,
	): Promise<{
		readonly record: WorktreeRecord;
		readonly reconstructed: boolean;
		readonly syncedBase: boolean;
		readonly baseSyncConflicts: string[];
		readonly existingConflicts: string[];
		readonly existingBranchMismatch?: { readonly current: string | null; readonly base: string | null };
	}> {
		const initial = await this.get(id);
		if (!initial) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
		if (initial.status === "discarded") {
			throw new WorktreeError(
				"WORKTREE_DISCARDED",
				"This subagent's isolated copy was discarded. Start a new subagent instead.",
			);
		}

		return this.#git.withRepoWriteLock(initial.parentWorkspaceRoot, async () => {
			const record = await this.get(id);
			if (!record) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
			if (record.status === "discarded") {
				throw new WorktreeError(
					"WORKTREE_DISCARDED",
					"This subagent's isolated copy was discarded. Start a new subagent instead.",
				);
			}

			if (record.status === "active" && existsSync(record.worktreeRoot) && existsSync(record.effectiveCwd)) {
				const existingConflicts = record.outcome === "conflict" ? [...(record.conflictFiles ?? [])] : [];
				const existingBranchMismatch =
					record.outcome === "branch_changed"
						? { current: record.currentParentBranch ?? null, base: record.baseBranch }
						: undefined;
				return {
					record,
					reconstructed: false,
					syncedBase: false,
					baseSyncConflicts: [],
					existingConflicts,
					...(existingBranchMismatch ? { existingBranchMismatch } : {}),
				};
			}

			const hasBranch = await this.#branchExists(record.repoRoot, record.branch, signal);
			if (!hasBranch) {
				record.status = "discarded";
				record.outcome = "discarded";
				record.branchExpiresAt = undefined;
				record.updatedAt = Date.now();
				await this.#saveRecord(record);
				throw new WorktreeError(
					"WORKTREE_DISCARDED",
					"The isolated copy's retained branch no longer exists. Start a new subagent instead.",
				);
			}

			await this.#ensureManagedDirs();
			await this.#assertManagedWorktreePath(record.worktreeRoot);
			await mkdir(dirname(record.worktreeRoot), { recursive: true });
			if (existsSync(record.worktreeRoot)) {
				await rmWithRetry(record.worktreeRoot);
			}
			await this.#git.exec(["worktree", "prune"], { cwd: record.repoRoot, timeoutSeconds: 10, signal });

			const addRes = await this.#git.exec(
				["-c", `core.hooksPath=${this.#emptyHooksDir}`, "worktree", "add", record.worktreeRoot, record.branch],
				{ cwd: record.repoRoot, timeoutSeconds: 30, signal },
			);
			if (addRes.exitCode !== 0) {
				throw new WorktreeError(
					"WORKTREE_FAILED",
					addRes.stderr.trim() || "Failed to reconstruct isolated copy from retained branch.",
				);
			}

			let syncedBase = false;
			let baseSyncConflicts: string[] = [];
			if (record.baseBranch && (await this.#branchExists(record.repoRoot, record.baseBranch, signal))) {
				const behindRes = await this.#git.exec(["rev-list", "--count", `${record.branch}..${record.baseBranch}`], {
					cwd: record.repoRoot,
					readOnly: true,
					timeoutSeconds: 10,
					signal,
				});
				const behindCount = behindRes.exitCode === 0 ? Number.parseInt(behindRes.stdout.trim(), 10) || 0 : 0;
				if (behindCount > 0) {
					const idArgs = await this.#fallbackIdentityArgs(record.worktreeRoot, signal);
					const mergeRes = await this.#git.exec(
						["-c", "commit.gpgsign=false", ...idArgs, "merge", "--no-edit", "--no-verify", record.baseBranch],
						{ cwd: record.worktreeRoot, timeoutSeconds: 20, signal },
					);
					if (mergeRes.exitCode === 0) {
						syncedBase = true;
						// Advance checkpoint anchor past the merged baseBranch commits so next `apply` carries ONLY new edits.
						record.lastCheckpointCommit = await this.#readHeadCommit(record.worktreeRoot, signal);
					} else {
						const conflictRes = await this.#git.exec(["diff", "--name-only", "--diff-filter=U"], {
							cwd: record.worktreeRoot,
							readOnly: true,
							timeoutSeconds: 10,
							signal,
						});
						baseSyncConflicts = conflictRes.stdout
							.split(/\r?\n/)
							.map((s) => s.trim())
							.filter(Boolean)
							.slice(0, WORKTREE_LIMITS.maxConflictFiles);
						await this.#git
							.exec(["merge", "--abort"], { cwd: record.worktreeRoot, timeoutSeconds: 10, signal })
							.catch(() => {});
					}
				}
			}

			record.status = "active";
			record.outcome = "active";
			record.conflictFiles = undefined;
			record.branchExpiresAt = undefined;
			record.updatedAt = Date.now();
			await this.#saveRecord(record);

			return { record, reconstructed: true, syncedBase, baseSyncConflicts, existingConflicts: [] };
		});
	}

	/**
	 * Permanently discard a managed worktree directory and its persistent branch.
	 * Requires `force: true` when an active worktree has unmerged changes.
	 * Strictly refuses non-managed paths and the main worktree.
	 */
	async discard(
		id: string,
		options?: { readonly force?: boolean; readonly signal?: AbortSignal },
	): Promise<WorktreeRecord> {
		const initial = await this.get(id);
		if (!initial) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);

		return this.#git.withRepoWriteLock(initial.parentWorkspaceRoot, async () => {
			const record = await this.get(id);
			if (!record) throw new WorktreeError("WORKTREE_NOT_FOUND", `Unknown worktree: ${id}`);
			await this.#assertManagedWorktreePath(record.worktreeRoot);

			if (record.status === "active" && existsSync(record.effectiveCwd)) {
				const baseStatus = await this.#workspaceGit
					.statusFromBase(record.effectiveCwd, record.lastCheckpointCommit, options?.signal)
					.catch(() => null);
				const hasUnmerged = (baseStatus?.fileCount ?? 0) > 0;
				if (hasUnmerged && !options?.force) {
					throw new WorktreeError(
						"WORKTREE_CONFIRM_REQUIRED",
						"Isolated copy contains unmerged changes; explicit confirmation is required to discard.",
					);
				}
			}

			if (existsSync(record.worktreeRoot)) {
				await this.#removeWorktreeDirUnlocked(record.repoRoot, record.worktreeRoot, record.effectiveCwd);
			} else {
				await this.#git.exec(["worktree", "prune"], { cwd: record.repoRoot, timeoutSeconds: 10 }).catch(() => {});
			}

			await this.#git
				.exec(["branch", "-D", record.branch], { cwd: record.repoRoot, timeoutSeconds: 10 })
				.catch(() => {});

			record.status = "discarded";
			record.outcome = "discarded";
			record.conflictFiles = undefined;
			record.branchExpiresAt = undefined;
			record.updatedAt = Date.now();
			await this.#saveRecord(record);
			return record;
		});
	}

	/** Reconcile persisted managed worktrees against disk/git state and finalize crash-interrupted pending merges. */
	async reconcile(repoRoot: string, signal?: AbortSignal): Promise<WorktreeRecord[]> {
		const records = await this.list();
		const repoReal = await realpath(repoRoot).catch(() => resolve(repoRoot));
		const matching = records.filter((r) => normalizeForContainment(r.repoRoot) === normalizeForContainment(repoReal));
		if (matching.length === 0) return [];

		return this.#git.withRepoWriteLock(repoReal, async () => {
			const listRes = await this.#git.exec(["worktree", "list", "--porcelain"], {
				cwd: repoReal,
				readOnly: true,
				timeoutSeconds: 10,
				signal,
			});
			const activePaths = listRes.exitCode === 0 ? parsePorcelainWorktreePaths(listRes.stdout) : new Set<string>();
			const updated: WorktreeRecord[] = [];
			for (const stale of matching) {
				const rec = (await this.get(stale.id)) ?? stale;
				if (rec.status === "active" && rec.mergeIntent?.state === "pending") {
					await this.#replayPendingMergeUnlocked(rec, rec.mergeIntent.roundId, signal).catch(() => null);
				}
				if (rec.status === "active") {
					const onDisk = existsSync(rec.worktreeRoot);
					const registered = activePaths.has(normalizeForContainment(rec.worktreeRoot));
					if (!onDisk || !registered) {
						rec.status = "missing";
						rec.updatedAt = Date.now();
						await this.#saveRecord(rec);
					}
				}
				updated.push(rec);
			}
			return updated;
		});
	}

	/** Reconcile every repository referenced by persisted worktree records (used on runtime startup). */
	async reconcileAll(signal?: AbortSignal): Promise<WorktreeRecord[]> {
		const records = await this.list();
		const repos = [...new Set(records.filter((r) => r.status === "active").map((r) => r.repoRoot))];
		const results: WorktreeRecord[] = [];
		for (const repo of repos) {
			if (!existsSync(repo)) continue;
			const settled = await this.reconcile(repo, signal).catch(() => []);
			results.push(...settled);
		}
		return results;
	}

	/** Prune expired retained safety-net branches whose TTL has elapsed. */
	async pruneExpiredBranches(now: number = Date.now()): Promise<number> {
		const records = await this.list();
		let pruned = 0;
		for (const rec of records) {
			if (rec.status !== "directory_cleaned" || rec.branchExpiresAt === undefined || rec.branchExpiresAt > now) {
				continue;
			}
			await this.#git.withRepoWriteLock(rec.parentWorkspaceRoot, async () => {
				const latest = await this.get(rec.id);
				if (
					!latest ||
					latest.status !== "directory_cleaned" ||
					latest.branchExpiresAt === undefined ||
					latest.branchExpiresAt > now
				) {
					return;
				}
				await this.#git
					.exec(["branch", "-D", latest.branch], { cwd: latest.repoRoot, timeoutSeconds: 10 })
					.catch(() => {});
				latest.status = "discarded";
				latest.branchExpiresAt = undefined;
				latest.updatedAt = Date.now();
				await this.#saveRecord(latest);
				pruned++;
			});
		}
		return pruned;
	}
}
