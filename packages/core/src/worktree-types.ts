/**
 * Browser-safe Git Worktree (isolated copy) types, statuses, limits, and error codes.
 * Exported as `@neko-harness/core/worktree-types` for shared use across core, gateway, and Web.
 */

export const SUBAGENT_ISOLATIONS = ["shared", "worktree"] as const;
export type SubagentIsolation = (typeof SUBAGENT_ISOLATIONS)[number];

export const WORKTREE_STATUSES = ["active", "directory_cleaned", "discarded", "missing"] as const;
export type WorktreeStatus = (typeof WORKTREE_STATUSES)[number];

export const WORKTREE_OUTCOMES = [
	"active",
	"auto_merged",
	"no_changes_cleaned",
	"awaiting_review",
	"conflict",
	"branch_changed",
	"discarded",
	"fallback_shared",
] as const;
export type WorktreeOutcome = (typeof WORKTREE_OUTCOMES)[number];

export const WORKTREE_FALLBACK_REASONS = ["not_repo", "unborn_repo", "git_unavailable"] as const;
export type WorktreeFallbackReason = (typeof WORKTREE_FALLBACK_REASONS)[number];

export const WORKTREE_LIMITS = {
	/** Retained safety-net branch TTL after directory cleanup (7 days). */
	branchTtlMs: 7 * 24 * 60 * 60 * 1000,
	/** Maximum patch size generated for `git apply` (16 MiB). */
	maxPatchBytes: 16 * 1024 * 1024,
	/** Maximum conflict file paths reported per preflight/apply result. */
	maxConflictFiles: 50,
} as const;

export const WORKTREE_ERROR_CODES = [
	"WORKTREE_UNAVAILABLE",
	"WORKTREE_UNBORN_REPO",
	"WORKTREE_NOT_FOUND",
	"WORKTREE_DISCARDED",
	"WORKTREE_BUSY",
	"WORKTREE_UNMANAGED",
	"WORKTREE_CONFIRM_REQUIRED",
	"WORKTREE_BRANCH_CHANGED",
	"WORKTREE_CONFLICT",
	"WORKTREE_PLAN_BLOCKED",
	"WORKTREE_FAILED",
] as const;
export type WorktreeErrorCode = (typeof WORKTREE_ERROR_CODES)[number];

export type WorktreeChangeSummary = {
	readonly files: number;
	readonly added: number;
	readonly removed: number;
	readonly hasChanges: boolean;
	readonly truncated?: boolean;
};

export type WorktreeMergeIntent = {
	readonly roundId: number;
	readonly fromCommit: string;
	readonly toCommit: string;
	readonly patchHash: string;
	readonly parentHead: string;
	readonly state: "pending" | "applied" | "conflict" | "branch_changed";
};

export type WorktreeRecord = {
	/** Deterministic record key (`wt-<taskId>` for subagent worktrees, fixed before child conversation creation). */
	id: string;
	parentSessionId: number;
	childId: number;
	/** Subagent display/routing identifier (`agent-<childId>`), bound via `bindChild` once the child conversation commits. */
	agentId: string;
	parentWorkspaceRoot: string;
	repoRoot: string;
	commonGitDir: string;
	subpath: string;
	worktreeRoot: string;
	effectiveCwd: string;
	branch: string;
	baseBranch: string | null;
	baseCommit: string;
	lastCheckpointCommit: string;
	status: WorktreeStatus;
	outcome: WorktreeOutcome;
	conflictFiles?: string[];
	currentParentBranch?: string | null;
	lastSummary?: WorktreeChangeSummary;
	mergeIntent?: WorktreeMergeIntent;
	/** Safety-net branch expiration timestamp; only set and honored while `status === "directory_cleaned"`. */
	branchExpiresAt?: number;
	createdAt: number;
	updatedAt: number;
};

/** Compact worktree metadata projected onto SubagentSummary, Delegation, and SubagentReport. */
export type SubagentWorktreeView = {
	readonly isolation: "worktree";
	readonly worktreeId?: string;
	readonly branch?: string;
	readonly baseBranch?: string | null;
	readonly baseCommit?: string;
	readonly status?: WorktreeStatus;
	readonly outcome: WorktreeOutcome;
	readonly fallbackReason?: WorktreeFallbackReason;
	readonly files?: number;
	readonly added?: number;
	readonly removed?: number;
	readonly conflictFiles?: string[];
	readonly currentParentBranch?: string | null;
};

export type WorktreePreflightResult = {
	readonly ok: boolean;
	readonly reason?: "conflict" | "branch_changed" | "no_changes" | "missing";
	readonly conflictFiles: string[];
	readonly currentBranch: string | null;
	readonly baseBranch: string | null;
	readonly files: number;
	readonly added: number;
	readonly removed: number;
};

export type WorktreeApplyResult = {
	readonly applied: boolean;
	readonly alreadyApplied?: boolean;
	readonly outcome: WorktreeOutcome;
	readonly conflictFiles: string[];
	readonly files: number;
	readonly added: number;
	readonly removed: number;
	readonly currentBranch?: string | null;
	readonly baseBranch?: string | null;
};

export function isSubagentIsolation(value: unknown): value is SubagentIsolation {
	return value === "shared" || value === "worktree";
}
