import { realpathSync } from "node:fs";
import { lstat, open, readlink, realpath, unlink } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { GitExecError, type GitRunner } from "./git-ops.ts";
import { isProtectedPath } from "./workspace-files.ts";

export const GIT_LIMITS = {
	files: 500,
	diffBytes: 256 * 1024,
	diffMaxLines: 2000,
	untrackedPreviewBytes: 128 * 1024,
	commitPromptDiffBytes: 16 * 1024,
	maxCommitMessageChars: 4096,
	commitIsolationMaxBytes: 16 * 1024 * 1024,
	renameLimit: 2048,
} as const;

const UNTRACKED_INSPECT_CONCURRENCY = 8;

// Keep lightweight badge counts and the full list consistent regardless of user rename settings.
const WORKSPACE_STATUS_ARGS = [
	"-c",
	`status.renameLimit=${GIT_LIMITS.renameLimit}`,
	"status",
	"--renames",
	"--porcelain=v2",
	"-z",
	"--branch",
	"--untracked-files=all",
	"--",
	".",
] as const;

const STAGED_NUMSTAT_ARGS = [
	"diff",
	"--numstat",
	"--no-relative",
	"-z",
	"--cached",
	"-M",
	`-l${GIT_LIMITS.renameLimit}`,
	"--",
	".",
] as const;

export type GitFileStatusCode = "M" | "A" | "D" | "R" | "C" | "?" | "U";
export type GitScope = "staged" | "unstaged" | "untracked";

export type GitFileEntry = {
	readonly path: string;
	readonly origPath?: string;
	readonly status: GitFileStatusCode;
	readonly added: number | null;
	readonly removed: number | null;
	readonly binary?: true;
	readonly protected?: true;
};

export type GitSummary = {
	readonly available: boolean;
	readonly reason?: "not_repo" | "git_unavailable" | "error";
	readonly branch: string | null;
	readonly headOid?: string | null;
	readonly detached: boolean;
	readonly unborn: boolean;
	readonly ahead: number;
	readonly behind: number;
	readonly files: number;
	readonly staged: number;
	readonly unstaged: number;
	readonly untracked: number;
	readonly conflicts: number;
	/** Total added lines; `null` in lightweight `summary()` where line counts are not computed. */
	readonly added: number | null;
	/** Total removed lines; `null` in lightweight `summary()` where line counts are not computed. */
	readonly removed: number | null;
	readonly revision: number;
};

export type GitStatus = Omit<GitSummary, "added" | "removed"> & {
	readonly added: number;
	readonly removed: number;
	readonly stagedFiles: GitFileEntry[];
	readonly unstagedFiles: GitFileEntry[];
	readonly untrackedFiles: GitFileEntry[];
	readonly conflictFiles: GitFileEntry[];
	readonly truncated: boolean;
};

export type GitDiffResult = {
	readonly path: string;
	readonly scope: GitScope;
	readonly kind: "diff" | "binary" | "protected" | "empty";
	readonly diff: string;
	readonly added: number;
	readonly removed: number;
	readonly truncated: boolean;
	readonly size?: number;
};

export type GitBaseStatus = {
	readonly baseCommit: string;
	readonly headOid: string | null;
	readonly branch: string | null;
	readonly detached: boolean;
	readonly files: GitFileEntry[];
	readonly fileCount: number;
	readonly added: number;
	readonly removed: number;
	readonly truncated: boolean;
};

export type GitBaseDiffResult = Omit<GitDiffResult, "scope"> & {
	readonly scope: "base";
};

export type GitCommitResult = {
	readonly sha: string;
	readonly summary: string;
	readonly status: GitStatus;
};

export type GitCommitPromptCompleter = (prompt: string, signal?: AbortSignal) => Promise<string>;

type RepoProbe =
	| { readonly ok: true; readonly workspaceReal: string; readonly repoRoot: string; readonly prefix: string }
	| { readonly ok: false; readonly reason: "not_repo" | "git_unavailable" | "error" };

type NumstatEntry = { readonly added: number | null; readonly removed: number | null; readonly binary: boolean };

type StagedRenamePair = {
	readonly status: "R" | "C";
	readonly origRepoPath: string;
	readonly destRepoPath: string;
};

type NameStatusEntry = {
	readonly repoPath: string;
	readonly origRepoPath?: string;
	readonly status: GitFileStatusCode;
};

type RepoStagedRenameInfo = {
	readonly truncated: boolean;
	readonly entries: NameStatusEntry[];
	readonly stagedRepoPaths: Set<string>;
	readonly renamesByDest: Map<string, StagedRenamePair>;
	readonly renamesByOrig: Map<string, StagedRenamePair>;
	readonly protectedDestRepoPaths: Set<string>;
};

function canonicalKey(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return resolve(path);
	}
}

function emptySummary(revision: number, reason: "not_repo" | "git_unavailable" | "error"): GitSummary {
	return {
		available: false,
		reason,
		branch: null,
		headOid: null,
		detached: false,
		unborn: false,
		ahead: 0,
		behind: 0,
		files: 0,
		staged: 0,
		unstaged: 0,
		untracked: 0,
		conflicts: 0,
		added: null,
		removed: null,
		revision,
	};
}

function emptyStatus(revision: number, reason: "not_repo" | "git_unavailable" | "error"): GitStatus {
	return {
		...emptySummary(revision, reason),
		added: 0,
		removed: 0,
		stagedFiles: [],
		unstagedFiles: [],
		untrackedFiles: [],
		conflictFiles: [],
		truncated: false,
	};
}

function toStatusCode(ch: string): GitFileStatusCode {
	if (ch === "A" || ch === "D" || ch === "R" || ch === "C" || ch === "U" || ch === "?") return ch;
	return "M";
}

function nthSpaceFieldRest(line: string, spacesBeforePath: number): string | null {
	let idx = -1;
	for (let i = 0; i < spacesBeforePath; i++) {
		idx = line.indexOf(" ", idx + 1);
		if (idx < 0) return null;
	}
	return line.slice(idx + 1);
}

function stripPrefix(repoPath: string, prefix: string): string | null {
	if (prefix === "") return repoPath;
	if (!repoPath.startsWith(prefix)) return null;
	const local = repoPath.slice(prefix.length);
	return local === "" ? null : local;
}

/** Clip UTF-8 text to at most `maxBytes` bytes without splitting a multi-byte UTF-8 sequence. */
export function clipUtf8(text: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } {
	if (maxBytes <= 0) return { text: "", truncated: text.length > 0 };
	const byteLength = Buffer.byteLength(text, "utf8");
	if (byteLength <= maxBytes) return { text, truncated: false };
	const buf = Buffer.from(text, "utf8").subarray(0, maxBytes);
	const decoded = new TextDecoder("utf-8", { fatal: false }).decode(buf, { stream: true });
	return { text: decoded, truncated: true };
}

function clipDiffLines(diff: string, maxLines: number): { readonly diff: string; readonly truncated: boolean } {
	if (maxLines <= 0) return { diff: "", truncated: diff.length > 0 };
	let count = 1;
	let pos = diff.indexOf("\n");
	while (pos !== -1) {
		if (count >= maxLines) {
			return { diff: diff.slice(0, pos), truncated: true };
		}
		count++;
		pos = diff.indexOf("\n", pos + 1);
	}
	return { diff, truncated: false };
}

async function mapWithConcurrency<T, R>(
	items: readonly T[],
	concurrency: number,
	mapper: (item: T) => Promise<R>,
): Promise<R[]> {
	if (items.length === 0) return [];
	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const workerCount = Math.min(concurrency, items.length);
	await Promise.all(
		Array.from({ length: workerCount }, async () => {
			for (;;) {
				const idx = nextIndex++;
				if (idx >= items.length) return;
				results[idx] = await mapper(items[idx]!);
			}
		}),
	);
	return results;
}

/**
 * Normalize and validate a workspace-relative Git single-file path.
 * Rejects empty/dot/dotdot/`.git` segments, trailing slashes, control characters, backslashes, and escapes,
 * while permitting valid POSIX filename characters such as double quotes (`"`).
 */
function normalizeWorkspaceGitPath(rawPath: string): string {
	if (rawPath.trim() === "" || rawPath.length > 2048) {
		throw new Error("GIT_INVALID_PATH: Path must be a non-empty relative path inside the workspace.");
	}
	if (
		[...rawPath].some((c) => c.charCodeAt(0) < 32 || c === "\\") ||
		isAbsolute(rawPath) ||
		rawPath.startsWith("/") ||
		rawPath.startsWith("~") ||
		rawPath.endsWith("/")
	) {
		throw new Error("GIT_INVALID_PATH: Path must be a relative file path inside the workspace.");
	}
	const clean = rawPath.startsWith("./") ? rawPath.slice(2) : rawPath;
	if (clean === "") {
		throw new Error("GIT_INVALID_PATH: Path must be a file path inside the workspace.");
	}
	const segments = clean.split("/");
	for (const part of segments) {
		if (part === "" || part === "." || part === ".." || part === ".git") {
			throw new Error("GIT_INVALID_PATH: Path must be a normalized file path inside the workspace.");
		}
	}
	return clean;
}

/** Validate that the parent directory of `cleanPath` resolves inside `workspaceReal`, returning the entry path itself. */
async function validateParentInsideWorkspace(workspaceReal: string, cleanPath: string): Promise<string> {
	const entryPath = resolve(workspaceReal, cleanPath);
	const localCheck = relative(workspaceReal, entryPath);
	if (localCheck === "" || localCheck === ".." || localCheck.startsWith(`..${sep}`) || isAbsolute(localCheck)) {
		throw new Error("GIT_INVALID_PATH: Path is outside the workspace.");
	}
	let probe = dirname(entryPath);
	for (;;) {
		const realAncestor = await realpath(probe).catch(() => null);
		if (realAncestor !== null) {
			const rel = relative(workspaceReal, realAncestor);
			if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
				throw new Error("GIT_INVALID_PATH: Path resolves outside the workspace.");
			}
			return entryPath;
		}
		const parent = dirname(probe);
		if (parent === probe) throw new Error("GIT_INVALID_PATH: Path is outside the workspace.");
		probe = parent;
	}
}

/**
 * Ensure no strict ancestor directory segment of `repoPath` is currently occupied by a regular file or symlink,
 * which `git restore` would otherwise unlink to recreate parent directories.
 */
async function assertNoAncestorFileBlocker(repoRoot: string, repoPath: string): Promise<void> {
	const parts = repoPath.split("/");
	for (let i = 1; i < parts.length; i++) {
		const ancestor = parts.slice(0, i).join("/");
		const info = await lstat(resolve(repoRoot, ancestor)).catch(() => null);
		if (info !== null && !info.isDirectory()) {
			throw new Error(
				"GIT_OVERLAPPING_CHANGES: An ancestor path is occupied by a file or symlink; handle it before restoring.",
			);
		}
	}
}

/** Validate a workspace-relative single-file path for Git reads/writes; rejects directories and escapes. */
async function validateWorkspaceGitPath(workspaceReal: string, rawPath: string): Promise<string> {
	const clean = normalizeWorkspaceGitPath(rawPath);
	const resolved = await validateParentInsideWorkspace(workspaceReal, clean);
	const statInfo = await lstat(resolved).catch(() => null);
	if (statInfo) {
		if (statInfo.isDirectory()) {
			throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
		}
		if (!statInfo.isSymbolicLink()) {
			const realTarget = await realpath(resolved).catch(() => null);
			if (!realTarget) {
				throw new Error("GIT_INVALID_PATH: Path resolves outside the workspace.");
			}
			const rel = relative(workspaceReal, realTarget);
			if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
				throw new Error("GIT_INVALID_PATH: Path resolves outside the workspace.");
			}
		}
	}
	return clean;
}

/** Parse `git diff --numstat -z` output into a map keyed by workspace-relative path. */
export function parseNumstatZ(stdout: string, prefix: string): Map<string, NumstatEntry> {
	const map = new Map<string, NumstatEntry>();
	if (!stdout) return map;
	const tokens = stdout.split("\0");
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (!token) continue;
		const firstTab = token.indexOf("\t");
		if (firstTab < 0) continue;
		const secondTab = token.indexOf("\t", firstTab + 1);
		if (secondTab < 0) continue;
		const addRaw = token.slice(0, firstTab);
		const delRaw = token.slice(firstTab + 1, secondTab);
		const pathPart = token.slice(secondTab + 1);

		let targetRepoPath: string;
		if (pathPart === "") {
			// Rename/copy entry in `-z` format: `<add>\t<del>\t\0<origPath>\0<newPath>\0`
			const newPath = tokens[i + 2];
			i += 2;
			if (!newPath) continue;
			targetRepoPath = newPath;
		} else {
			targetRepoPath = pathPart;
		}

		const local = stripPrefix(targetRepoPath, prefix);
		if (!local) continue;
		const binary = addRaw === "-" || delRaw === "-";
		map.set(local, {
			added: binary ? null : Number.parseInt(addRaw, 10) || 0,
			removed: binary ? null : Number.parseInt(delRaw, 10) || 0,
			binary,
		});
	}
	return map;
}

/** Parse `git diff --cached --name-status -z -C` output into repo-wide staged rename & protection maps. */
function parseNameStatusZ(stdout: string, truncated: boolean): RepoStagedRenameInfo {
	const entries: NameStatusEntry[] = [];
	const stagedRepoPaths = new Set<string>();
	const renamesByDest = new Map<string, StagedRenamePair>();
	const renamesByOrig = new Map<string, StagedRenamePair>();
	const protectedDestRepoPaths = new Set<string>();
	let deletedCount = 0;
	let deletedProtectedCount = 0;
	let addedCount = 0;

	const tokens = stdout.split("\0");
	for (let i = 0; i < tokens.length; i++) {
		const statusToken = tokens[i];
		if (!statusToken) continue;
		const code = statusToken[0];
		if (code === "R" || code === "C") {
			const origRepoPath = tokens[i + 1];
			const destRepoPath = tokens[i + 2];
			i += 2;
			if (!origRepoPath || !destRepoPath) continue;
			const pair: StagedRenamePair = { status: code, origRepoPath, destRepoPath };
			entries.push({ repoPath: destRepoPath, origRepoPath, status: code });
			stagedRepoPaths.add(destRepoPath);
			renamesByDest.set(destRepoPath, pair);
			if (code === "R") {
				stagedRepoPaths.add(origRepoPath);
				renamesByOrig.set(origRepoPath, pair);
			}
			if (isProtectedPath(origRepoPath) || isProtectedPath(destRepoPath)) {
				protectedDestRepoPaths.add(destRepoPath);
			}
		} else {
			const repoPath = tokens[i + 1];
			i += 1;
			if (!repoPath) continue;
			entries.push({ repoPath, status: toStatusCode(code ?? "M") });
			stagedRepoPaths.add(repoPath);
			if (code === "D") {
				deletedCount++;
				if (isProtectedPath(repoPath)) deletedProtectedCount++;
			} else if (code === "A") {
				addedCount++;
			}
			if (isProtectedPath(repoPath)) {
				protectedDestRepoPaths.add(repoPath);
			}
		}
	}

	const limitExceeded =
		deletedProtectedCount > 0 &&
		addedCount > 0 &&
		deletedCount * addedCount > GIT_LIMITS.renameLimit * GIT_LIMITS.renameLimit;

	return {
		truncated: truncated || limitExceeded,
		entries,
		stagedRepoPaths,
		renamesByDest,
		renamesByOrig,
		protectedDestRepoPaths,
	};
}

type ParsedPorcelainStaged = {
	path: string;
	origPath?: string;
	origRepoPath?: string;
	status: GitFileStatusCode;
};

type ParsedPorcelain = {
	branch: string | null;
	headOid: string | null;
	detached: boolean;
	unborn: boolean;
	ahead: number;
	behind: number;
	staged: ParsedPorcelainStaged[];
	unstaged: Array<{ path: string; status: GitFileStatusCode }>;
	untracked: Array<{ path: string }>;
	conflicts: Array<{ path: string }>;
};

/** Parse `git status --porcelain=v2 -z --branch --untracked-files=all` output. */
export function parsePorcelainV2Z(stdout: string, prefix: string): ParsedPorcelain {
	const result: ParsedPorcelain = {
		branch: null,
		headOid: null,
		detached: false,
		unborn: false,
		ahead: 0,
		behind: 0,
		staged: [],
		unstaged: [],
		untracked: [],
		conflicts: [],
	};
	if (!stdout) return result;
	const tokens = stdout.split("\0");
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i];
		if (!token) continue;
		if (token.startsWith("# ")) {
			if (token.startsWith("# branch.oid ")) {
				const oid = token.slice("# branch.oid ".length).trim();
				if (oid === "(initial)") {
					result.unborn = true;
					result.headOid = null;
				} else {
					result.headOid = oid;
				}
			} else if (token.startsWith("# branch.head ")) {
				const head = token.slice("# branch.head ".length).trim();
				if (head === "(detached)") {
					result.detached = true;
					result.branch = null;
				} else {
					result.branch = head;
				}
			} else if (token.startsWith("# branch.ab ")) {
				const match = /^# branch\.ab \+(\d+) -(\d+)/.exec(token);
				if (match) {
					result.ahead = Number.parseInt(match[1]!, 10) || 0;
					result.behind = Number.parseInt(match[2]!, 10) || 0;
				}
			}
			continue;
		}
		if (token.startsWith("1 ")) {
			const xy = token.slice(2, 4);
			const repoPath = nthSpaceFieldRest(token, 8);
			if (!repoPath) continue;
			const local = stripPrefix(repoPath, prefix);
			if (!local) continue;
			const x = xy[0] ?? ".";
			const y = xy[1] ?? ".";
			if (x !== ".") result.staged.push({ path: local, status: toStatusCode(x) });
			if (y !== ".") result.unstaged.push({ path: local, status: toStatusCode(y) });
			continue;
		}
		if (token.startsWith("2 ")) {
			const xy = token.slice(2, 4);
			const repoPath = nthSpaceFieldRest(token, 9);
			const origRepoPath = tokens[i + 1];
			i += 1;
			if (!repoPath) continue;
			const local = stripPrefix(repoPath, prefix);
			if (!local) continue;
			const origLocal = origRepoPath ? (stripPrefix(origRepoPath, prefix) ?? origRepoPath) : undefined;
			const x = xy[0] ?? ".";
			const y = xy[1] ?? ".";
			if (x !== ".") {
				result.staged.push({
					path: local,
					...(origLocal ? { origPath: origLocal } : {}),
					...(origRepoPath ? { origRepoPath } : {}),
					status: toStatusCode(x),
				});
			}
			if (y !== ".") result.unstaged.push({ path: local, status: toStatusCode(y) });
			continue;
		}
		if (token.startsWith("u ")) {
			const repoPath = nthSpaceFieldRest(token, 10);
			if (!repoPath) continue;
			const local = stripPrefix(repoPath, prefix);
			if (!local) continue;
			result.conflicts.push({ path: local });
			continue;
		}
		if (token.startsWith("? ")) {
			const repoPath = token.slice(2);
			const local = stripPrefix(repoPath, prefix);
			if (!local) continue;
			result.untracked.push({ path: local });
		}
	}
	return result;
}

function hasDirectoryDescendant(parsed: ParsedPorcelain, path: string): boolean {
	const dirPrefix = `${path}/`;
	for (const item of parsed.staged) {
		if (item.path.startsWith(dirPrefix)) return true;
	}
	for (const item of parsed.unstaged) {
		if (item.path.startsWith(dirPrefix)) return true;
	}
	for (const item of parsed.untracked) {
		if (item.path.startsWith(dirPrefix)) return true;
	}
	for (const item of parsed.conflicts) {
		if (item.path.startsWith(dirPrefix)) return true;
	}
	return false;
}

function hasIndependentEntryAtOrUnder(parsed: ParsedPorcelain, origRepoPath: string): boolean {
	const dirPrefix = `${origRepoPath}/`;
	const isDescendant = (p: string) => p.startsWith(dirPrefix);
	const isAtOrUnder = (p: string) => p === origRepoPath || p.startsWith(dirPrefix);
	return (
		// Ignore only the rename's own staged source deletion (`D origRepoPath`) emitted when `status.renames=false`.
		parsed.staged.some((item) => isDescendant(item.path) || (item.path === origRepoPath && item.status !== "D")) ||
		parsed.unstaged.some((item) => isAtOrUnder(item.path)) ||
		parsed.untracked.some((item) => isAtOrUnder(item.path)) ||
		parsed.conflicts.some((item) => isAtOrUnder(item.path))
	);
}

function isCrossBoundaryRename(pair: StagedRenamePair, prefix: string): boolean {
	if (prefix === "" || pair.status !== "R") return false;
	const origIn = pair.origRepoPath.startsWith(prefix);
	const destIn = pair.destRepoPath.startsWith(prefix);
	return origIn !== destIn;
}

function gitQuoteDiffPath(prefix: "a/" | "b/", path: string): string {
	const full = `${prefix}${path}`;
	if (!full.includes('"') && !full.includes("\\")) return full;
	return `"${full.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function addAllowedDiffHeaders(target: Set<string>, oldPath: string, newPath: string): void {
	target.add(`diff --git a/${oldPath} b/${newPath}`);
	target.add(`diff --git ${gitQuoteDiffPath("a/", oldPath)} ${gitQuoteDiffPath("b/", newPath)}`);
}

function unquoteGitHeaderPath(raw: string): string {
	if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
		return raw.slice(1, -1).replace(/\\(["\\])/g, "$1");
	}
	return raw;
}

/**
 * Verify every `diff --git` header in `diff` targets only the allowed file path(s).
 * Permits multi-header type changes (e.g., regular file <-> symlink) for the exact same file while rejecting
 * directory expansions that emit unrelated files.
 */
function diffTargetsOnlyAllowedHeaders(diff: string, allowedHeaders: ReadonlySet<string>): boolean {
	for (const line of diff.split("\n")) {
		if (!line.startsWith("diff --git ")) continue;
		if (!allowedHeaders.has(line)) return false;
	}
	return true;
}

function diffContainsProtectedPath(diff: string): boolean {
	for (const line of diff.split("\n")) {
		if (line.startsWith("--- ")) {
			const p = unquoteGitHeaderPath(line.slice(4));
			if (p.startsWith("a/") && isProtectedPath(p.slice(2))) return true;
		} else if (line.startsWith("+++ ")) {
			const p = unquoteGitHeaderPath(line.slice(4));
			if (p.startsWith("b/") && isProtectedPath(p.slice(2))) return true;
		} else if (line.startsWith("rename from ")) {
			if (isProtectedPath(unquoteGitHeaderPath(line.slice("rename from ".length)))) return true;
		} else if (line.startsWith("rename to ")) {
			if (isProtectedPath(unquoteGitHeaderPath(line.slice("rename to ".length)))) return true;
		} else if (line.startsWith("copy from ")) {
			if (isProtectedPath(unquoteGitHeaderPath(line.slice("copy from ".length)))) return true;
		} else if (line.startsWith("copy to ")) {
			if (isProtectedPath(unquoteGitHeaderPath(line.slice("copy to ".length)))) return true;
		} else if (line.startsWith("diff --git a/")) {
			const rest = line.slice("diff --git a/".length);
			const split = rest.indexOf(" b/");
			if (split > 0) {
				if (isProtectedPath(rest.slice(0, split)) || isProtectedPath(rest.slice(split + 3))) return true;
			}
		}
	}
	return false;
}

function countUnifiedDiffLines(diff: string): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	let inHunk = false;
	for (const line of diff.split("\n")) {
		if (line.startsWith("@@ ")) {
			inHunk = true;
			continue;
		}
		if (line.startsWith("diff --git ")) {
			inHunk = false;
			continue;
		}
		if (!inHunk) continue;
		if (line.startsWith("+")) added++;
		else if (line.startsWith("-")) removed++;
	}
	return { added, removed };
}

function looksBinaryDiff(diff: string): boolean {
	if (diff.includes("\n@@ ") || diff.startsWith("@@ ")) return false;
	return /^Binary files .+ differ$/m.test(diff) || /^GIT binary patch$/m.test(diff);
}

/**
 * Inspect an untracked directory entry safely.
 * Symlinks are inspected via `lstat` + `readlink` (Git mode 120000 semantics) and NEVER dereferenced to read targets.
 */
async function inspectUntrackedFile(
	workspaceReal: string,
	localPath: string,
	maxBytes: number,
): Promise<
	| { kind: "protected" }
	| { kind: "symlink"; target: string; size: number; truncated: boolean }
	| { kind: "binary"; size: number; truncated: boolean }
	| { kind: "text"; content: string; lines: number; size: number; truncated: boolean }
	| { kind: "empty" }
> {
	if (isProtectedPath(localPath)) return { kind: "protected" };
	let entryPath: string;
	try {
		entryPath = await validateParentInsideWorkspace(workspaceReal, localPath);
	} catch {
		return { kind: "empty" };
	}
	const info = await lstat(entryPath).catch(() => null);
	if (!info) return { kind: "empty" };

	if (info.isSymbolicLink()) {
		const rawTarget = await readlink(entryPath).catch(() => null);
		if (rawTarget === null) return { kind: "empty" };
		const size = Buffer.byteLength(rawTarget, "utf8");
		const clipped = clipUtf8(rawTarget, maxBytes);
		return { kind: "symlink", target: clipped.text, size, truncated: clipped.truncated };
	}

	if (!info.isFile()) return { kind: "empty" };
	const realTarget = await realpath(entryPath).catch(() => null);
	if (!realTarget) return { kind: "empty" };
	const rel = relative(workspaceReal, realTarget);
	if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
		return { kind: "empty" };
	}
	if (isProtectedPath(realTarget)) return { kind: "protected" };

	let handle: Awaited<ReturnType<typeof open>>;
	try {
		handle = await open(realTarget, "r");
	} catch {
		return { kind: "empty" };
	}
	try {
		const readLength = Math.min(info.size, maxBytes);
		const buffer = Buffer.alloc(readLength);
		const { bytesRead } = readLength === 0 ? { bytesRead: 0 } : await handle.read(buffer, 0, readLength, 0);
		const bytes = buffer.subarray(0, bytesRead);
		const truncated = info.size > bytesRead;
		if (bytes.subarray(0, 8192).includes(0)) {
			return { kind: "binary", size: info.size, truncated };
		}
		try {
			const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
			const lines = content.length === 0 ? 0 : content.split("\n").length - (content.endsWith("\n") ? 1 : 0);
			return { kind: "text", content, lines, size: info.size, truncated };
		} catch {
			return { kind: "binary", size: info.size, truncated };
		}
	} catch {
		return { kind: "empty" };
	} finally {
		await handle.close().catch(() => {});
	}
}

function synthesizeUntrackedSymlinkDiff(path: string, target: string): { diff: string; added: number } {
	return {
		diff: `diff --git a/${path} b/${path}\nnew file mode 120000\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+${target}\n\\ No newline at end of file`,
		added: 1,
	};
}

function synthesizeUntrackedUnifiedDiff(
	path: string,
	content: string,
	maxLines: number,
): { diff: string; added: number; truncated: boolean } {
	if (content.length === 0) {
		return {
			diff: `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}`,
			added: 0,
			truncated: false,
		};
	}
	const endsWithNewline = content.endsWith("\n");
	const allLines = content.split("\n");
	if (endsWithNewline) allLines.pop();
	const truncated = allLines.length > maxLines;
	const shownLines = truncated ? allLines.slice(0, maxLines) : allLines;
	const body = shownLines.map((line) => `+${line}`).join("\n");
	const tail = !truncated && !endsWithNewline ? "\n\\ No newline at end of file" : "";
	return {
		diff: `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${shownLines.length} @@\n${body}${tail}`,
		added: shownLines.length,
		truncated,
	};
}

function cleanCommitMessageDraft(raw: string): string {
	let text = raw.trim();
	// Strip wrapping markdown code fence if the model included one.
	const fenced = /^```(?:[a-zA-Z0-9_-]*)?\r?\n([\s\S]*?)\r?\n```$/.exec(text);
	if (fenced) text = fenced[1]!.trim();
	if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
		text = text.slice(1, -1).trim();
	}
	return text.slice(0, GIT_LIMITS.maxCommitMessageChars);
}

/**
 * Workspace-scoped Git service providing status, diff, staging, discarding, committing, and AI commit message drafts.
 */
export class WorkspaceGitService {
	readonly #runner: GitRunner;
	readonly #revisions = new Map<string, number>();

	constructor(runner: GitRunner) {
		this.#runner = runner;
	}

	/** Current monotonically increasing revision for a workspace directory. */
	revisionFor(workspace: string): number {
		return this.#revisions.get(canonicalKey(workspace)) ?? 1;
	}

	/** Bump the cached revision for a workspace (called after watcher notifications, tool runs, or Git writes). */
	bumpRevision(workspace: string): number {
		const key = canonicalKey(workspace);
		const next = (this.#revisions.get(key) ?? 1) + 1;
		this.#revisions.set(key, next);
		return next;
	}

	async #probe(workspace: string, signal?: AbortSignal): Promise<RepoProbe> {
		const workspaceReal = await realpath(workspace).catch(() => null);
		if (!workspaceReal) return { ok: false, reason: "error" };
		try {
			const res = await this.#runner.exec(
				["rev-parse", "--show-toplevel", "--git-dir", "--is-inside-work-tree", "--show-prefix"],
				{ cwd: workspaceReal, readOnly: true, timeoutSeconds: 5, signal },
			);
			if (res.exitCode !== 0) {
				if (/not a git repository/i.test(res.stderr)) return { ok: false, reason: "not_repo" };
				return { ok: false, reason: "error" };
			}
			const lines = res.stdout.replace(/\r\n/g, "\n").split("\n");
			const toplevel = lines[0]?.trim() ?? "";
			const inside = lines[2]?.trim() ?? "";
			const prefix = (lines[3] ?? "").replace(/\\/g, "/");
			if (!toplevel || inside !== "true") return { ok: false, reason: "not_repo" };
			const repoRoot = await realpath(toplevel).catch(() => resolve(toplevel));
			return { ok: true, workspaceReal, repoRoot, prefix };
		} catch (error) {
			if (error instanceof GitExecError) {
				if (error.code === "GIT_CANCELLED") throw error;
				if (error.code === "GIT_UNAVAILABLE") return { ok: false, reason: "git_unavailable" };
			}
			return { ok: false, reason: "error" };
		}
	}

	async #requireProbe(workspace: string, signal?: AbortSignal): Promise<Extract<RepoProbe, { ok: true }>> {
		const probe = await this.#probe(workspace, signal);
		if (!probe.ok) {
			if (probe.reason === "git_unavailable") {
				throw new Error("GIT_UNAVAILABLE: git executable is not available.");
			}
			throw new Error("GIT_NOT_REPO: Current workspace is not a Git repository.");
		}
		return probe;
	}

	/**
	 * Dedicated repo-wide staged rename detection with explicit `-C` and `diff.renameLimit` override
	 * (immune to user `status.renames=false` / `diff.renames=false` / low `diff.renameLimit`).
	 * Fails closed when output is truncated or Git skips inexact rename detection.
	 */
	async #readRepoStagedRenames(
		probe: Extract<RepoProbe, { ok: true }>,
		signal?: AbortSignal,
	): Promise<RepoStagedRenameInfo> {
		const res = await this.#runner.exec(
			[
				"-c",
				`diff.renameLimit=${GIT_LIMITS.renameLimit}`,
				"diff",
				"--cached",
				"--no-ext-diff",
				"--no-relative",
				"--name-status",
				"-z",
				"-C",
				"--ignore-submodules=none",
			],
			{
				cwd: probe.repoRoot,
				readOnly: true,
				maxStdoutBytes: GIT_LIMITS.commitIsolationMaxBytes,
				timeoutSeconds: 10,
				signal,
			},
		);
		if (res.exitCode !== 0) {
			throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to inspect staged renames."}`);
		}
		const skippedRenameDetection = /rename detection was skipped/i.test(res.stderr);
		return parseNameStatusZ(res.stdout, res.stdoutTruncated || skippedRenameDetection);
	}

	async #readRepoTrackedPorcelain(
		probe: Extract<RepoProbe, { ok: true }>,
		signal?: AbortSignal,
	): Promise<{ readonly parsed: ParsedPorcelain; readonly truncated: boolean }> {
		const res = await this.#runner.exec(
			["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=no", "--ignore-submodules=none"],
			{
				cwd: probe.repoRoot,
				readOnly: true,
				timeoutSeconds: 8,
				signal,
			},
		);
		if (res.exitCode !== 0) {
			throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to read git status."}`);
		}
		return { parsed: parsePorcelainV2Z(res.stdout, ""), truncated: res.stdoutTruncated };
	}

	async #readPathPorcelain(
		probe: Extract<RepoProbe, { ok: true }>,
		cleanPath: string,
		signal?: AbortSignal,
	): Promise<{ readonly parsed: ParsedPorcelain; readonly truncated: boolean }> {
		const res = await this.#runner.exec(
			["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=none", "--", cleanPath],
			{
				cwd: probe.workspaceReal,
				readOnly: true,
				literalPathspecs: true,
				timeoutSeconds: 8,
				signal,
			},
		);
		if (res.exitCode !== 0) {
			throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to read git status."}`);
		}
		return { parsed: parsePorcelainV2Z(res.stdout, probe.prefix), truncated: res.stdoutTruncated };
	}

	async status(workspace: string, signal?: AbortSignal): Promise<GitStatus> {
		const revKey = canonicalKey(workspace);
		const revision = this.revisionFor(revKey);
		const probe = await this.#probe(workspace, signal);
		if (!probe.ok) return emptyStatus(revision, probe.reason);

		const [porcelainRes, stagedNumRes, unstagedNumRes, renameInfo] = await Promise.all([
			this.#runner.exec(WORKSPACE_STATUS_ARGS, {
				cwd: probe.workspaceReal,
				readOnly: true,
				timeoutSeconds: 8,
				signal,
			}),
			this.#runner.exec(STAGED_NUMSTAT_ARGS, {
				cwd: probe.workspaceReal,
				readOnly: true,
				timeoutSeconds: 8,
				signal,
			}),
			this.#runner.exec(["diff", "--numstat", "--no-relative", "-z", "--", "."], {
				cwd: probe.workspaceReal,
				readOnly: true,
				timeoutSeconds: 8,
				signal,
			}),
			this.#readRepoStagedRenames(probe, signal).catch(() => null),
		]);

		if (porcelainRes.exitCode !== 0) {
			return emptyStatus(revision, /not a git repository/i.test(porcelainRes.stderr) ? "not_repo" : "error");
		}

		const parsed = parsePorcelainV2Z(porcelainRes.stdout, probe.prefix);
		// Fail closed if rename detection failed or truncated so renamed credentials can never appear unprotected.
		const renameIncomplete = renameInfo === null || renameInfo.truncated;
		const protectedDestRepoPaths = new Set<string>(renameInfo?.protectedDestRepoPaths ?? []);
		for (const item of parsed.staged) {
			const repoPath = `${probe.prefix}${item.path}`;
			if (
				isProtectedPath(item.path) ||
				(item.origPath !== undefined && isProtectedPath(item.origPath)) ||
				(item.origRepoPath !== undefined && isProtectedPath(item.origRepoPath))
			) {
				protectedDestRepoPaths.add(repoPath);
			}
		}

		const stagedStats = stagedNumRes.exitCode === 0 ? parseNumstatZ(stagedNumRes.stdout, probe.prefix) : new Map();
		const unstagedStats =
			unstagedNumRes.exitCode === 0 ? parseNumstatZ(unstagedNumRes.stdout, probe.prefix) : new Map();

		let remaining: number = GIT_LIMITS.files;
		let truncated = porcelainRes.stdoutTruncated || renameIncomplete;

		const takeBounded = <T>(items: readonly T[]): T[] => {
			if (items.length <= remaining) {
				remaining -= items.length;
				return [...items];
			}
			truncated = true;
			const sliced = items.slice(0, Math.max(0, remaining));
			remaining = 0;
			return sliced;
		};

		const stagedDestRepoSet = new Set(parsed.staged.map((item) => `${probe.prefix}${item.path}`));
		// When `status.renames=false`, Git splits a same-workspace rename into `D orig` + `A dest`;
		// coalesce the redundant `D orig` entry since `dest` is already upgraded to `R orig -> dest`.
		const coalescedStaged = parsed.staged.filter((item) => {
			if (item.status !== "D") return true;
			const repoPath = `${probe.prefix}${item.path}`;
			const pair = renameInfo?.renamesByOrig.get(repoPath);
			return !(pair?.status === "R" && stagedDestRepoSet.has(pair.destRepoPath));
		});

		const conflictRaw = takeBounded(parsed.conflicts);
		const stagedRaw = takeBounded(coalescedStaged);
		const unstagedRaw = takeBounded(parsed.unstaged);
		const untrackedRaw = takeBounded(parsed.untracked);

		const conflictFiles: GitFileEntry[] = conflictRaw.map((item) => {
			const repoPath = `${probe.prefix}${item.path}`;
			const isProt = renameIncomplete || isProtectedPath(item.path) || protectedDestRepoPaths.has(repoPath);
			return {
				path: item.path,
				status: "U",
				added: null,
				removed: null,
				...(isProt ? { protected: true as const } : {}),
			};
		});

		const stagedFiles: GitFileEntry[] = stagedRaw.map((item) => {
			const repoPath = `${probe.prefix}${item.path}`;
			const detectedRename = renameInfo?.renamesByDest.get(repoPath);
			const effectiveStatus = item.status === "C" ? "C" : (detectedRename?.status ?? item.status);
			const effectiveOrigPath =
				item.origPath ??
				(detectedRename
					? (stripPrefix(detectedRename.origRepoPath, probe.prefix) ?? detectedRename.origRepoPath)
					: undefined);
			const stat = stagedStats.get(item.path);
			const isProt =
				renameIncomplete ||
				isProtectedPath(item.path) ||
				protectedDestRepoPaths.has(repoPath) ||
				(effectiveOrigPath !== undefined && isProtectedPath(effectiveOrigPath));
			return {
				path: item.path,
				...(effectiveOrigPath ? { origPath: effectiveOrigPath } : {}),
				status: effectiveStatus,
				added: isProt ? null : (stat?.added ?? null),
				removed: isProt ? null : (stat?.removed ?? null),
				...(stat?.binary ? { binary: true as const } : {}),
				...(isProt ? { protected: true as const } : {}),
			};
		});

		const unstagedFiles: GitFileEntry[] = unstagedRaw.map((item) => {
			const repoPath = `${probe.prefix}${item.path}`;
			const stat = unstagedStats.get(item.path);
			const isProt = renameIncomplete || isProtectedPath(item.path) || protectedDestRepoPaths.has(repoPath);
			return {
				path: item.path,
				status: item.status,
				added: isProt ? null : (stat?.added ?? null),
				removed: isProt ? null : (stat?.removed ?? null),
				...(stat?.binary ? { binary: true as const } : {}),
				...(isProt ? { protected: true as const } : {}),
			};
		});

		const untrackedFiles: GitFileEntry[] = await mapWithConcurrency(
			untrackedRaw,
			UNTRACKED_INSPECT_CONCURRENCY,
			async (item): Promise<GitFileEntry> => {
				const inspected = await inspectUntrackedFile(probe.workspaceReal, item.path, GIT_LIMITS.untrackedPreviewBytes);
				if (inspected.kind === "protected") {
					return { path: item.path, status: "?", added: null, removed: null, protected: true };
				}
				if (inspected.kind === "symlink") {
					return { path: item.path, status: "?", added: 1, removed: 0 };
				}
				if (inspected.kind === "binary") {
					return { path: item.path, status: "?", added: null, removed: null, binary: true };
				}
				if (inspected.kind === "text") {
					return { path: item.path, status: "?", added: inspected.lines, removed: 0 };
				}
				return { path: item.path, status: "?", added: null, removed: null };
			},
		);

		const uniquePaths = new Set<string>();
		for (const item of parsed.conflicts) uniquePaths.add(item.path);
		for (const item of coalescedStaged) uniquePaths.add(item.path);
		for (const item of parsed.unstaged) uniquePaths.add(item.path);
		for (const item of parsed.untracked) uniquePaths.add(item.path);

		let added = 0;
		let removed = 0;
		for (const f of [...stagedFiles, ...unstagedFiles, ...untrackedFiles]) {
			if (f.added !== null) added += f.added;
			if (f.removed !== null) removed += f.removed;
		}

		return {
			available: true,
			branch: parsed.branch,
			headOid: parsed.headOid,
			detached: parsed.detached,
			unborn: parsed.unborn,
			ahead: parsed.ahead,
			behind: parsed.behind,
			files: uniquePaths.size,
			staged: coalescedStaged.length,
			unstaged: parsed.unstaged.length,
			untracked: parsed.untracked.length,
			conflicts: parsed.conflicts.length,
			added,
			removed,
			revision,
			stagedFiles,
			unstagedFiles,
			untrackedFiles,
			conflictFiles,
			truncated,
		};
	}

	/** Lightweight Git summary (single porcelain call, no numstat or untracked file reads; line totals are `null`). */
	async summary(workspace: string, signal?: AbortSignal): Promise<GitSummary> {
		const revKey = canonicalKey(workspace);
		const revision = this.revisionFor(revKey);
		const probe = await this.#probe(workspace, signal);
		if (!probe.ok) return emptySummary(revision, probe.reason);

		const porcelainRes = await this.#runner.exec(WORKSPACE_STATUS_ARGS, {
			cwd: probe.workspaceReal,
			readOnly: true,
			timeoutSeconds: 8,
			signal,
		});
		if (porcelainRes.exitCode !== 0) {
			return emptySummary(revision, /not a git repository/i.test(porcelainRes.stderr) ? "not_repo" : "error");
		}
		const parsed = parsePorcelainV2Z(porcelainRes.stdout, probe.prefix);
		const uniquePaths = new Set<string>();
		for (const item of parsed.conflicts) uniquePaths.add(item.path);
		for (const item of parsed.staged) uniquePaths.add(item.path);
		for (const item of parsed.unstaged) uniquePaths.add(item.path);
		for (const item of parsed.untracked) uniquePaths.add(item.path);

		return {
			available: true,
			branch: parsed.branch,
			headOid: parsed.headOid,
			detached: parsed.detached,
			unborn: parsed.unborn,
			ahead: parsed.ahead,
			behind: parsed.behind,
			files: uniquePaths.size,
			staged: parsed.staged.length,
			unstaged: parsed.unstaged.length,
			untracked: parsed.untracked.length,
			conflicts: parsed.conflicts.length,
			added: null,
			removed: null,
			revision,
		};
	}

	async diff(workspace: string, rawPath: string, scope: GitScope, signal?: AbortSignal): Promise<GitDiffResult> {
		const probe = await this.#requireProbe(workspace, signal);
		const cleanPath = await validateWorkspaceGitPath(probe.workspaceReal, rawPath);
		const repoPath = `${probe.prefix}${cleanPath}`;

		// Unified credential & rename protection before dispatching ANY scope (including untracked).
		if (isProtectedPath(cleanPath)) {
			return { path: cleanPath, scope, kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
		}
		const renameInfo = await this.#readRepoStagedRenames(probe, signal);
		if (renameInfo.truncated) {
			throw new Error("GIT_FAILED: Repository rename detection exceeded safety limits.");
		}
		if (renameInfo.protectedDestRepoPaths.has(repoPath)) {
			return { path: cleanPath, scope, kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
		}

		// Verify path is not a deleted directory via single-path status (never hits repo-wide truncation).
		const exactStatus = await this.#readPathPorcelain(probe, cleanPath, signal);
		if (exactStatus.truncated) {
			throw new Error("GIT_FAILED: Repository status output exceeded safety limits.");
		}
		if (hasDirectoryDescendant(exactStatus.parsed, cleanPath)) {
			throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
		}

		if (scope === "untracked") {
			// A staged deletion (`D`) removes the path from the index, so a recreated file on disk IS genuinely untracked.
			const isActuallyUntracked =
				exactStatus.parsed.untracked.some((item) => item.path === cleanPath) &&
				!exactStatus.parsed.staged.some((item) => item.path === cleanPath && item.status !== "D") &&
				!exactStatus.parsed.unstaged.some((item) => item.path === cleanPath) &&
				!exactStatus.parsed.conflicts.some((item) => item.path === cleanPath);
			if (!isActuallyUntracked) {
				return { path: cleanPath, scope, kind: "empty", diff: "", added: 0, removed: 0, truncated: false };
			}
			const inspected = await inspectUntrackedFile(probe.workspaceReal, cleanPath, GIT_LIMITS.untrackedPreviewBytes);
			if (inspected.kind === "protected") {
				return { path: cleanPath, scope, kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
			}
			if (inspected.kind === "symlink") {
				const synth = synthesizeUntrackedSymlinkDiff(cleanPath, inspected.target);
				return {
					path: cleanPath,
					scope,
					kind: "diff",
					diff: synth.diff,
					added: synth.added,
					removed: 0,
					truncated: inspected.truncated,
					size: inspected.size,
				};
			}
			if (inspected.kind === "binary") {
				return {
					path: cleanPath,
					scope,
					kind: "binary",
					diff: "",
					added: 0,
					removed: 0,
					truncated: inspected.truncated,
					size: inspected.size,
				};
			}
			if (inspected.kind === "empty") {
				return { path: cleanPath, scope, kind: "empty", diff: "", added: 0, removed: 0, truncated: false };
			}
			const synth = synthesizeUntrackedUnifiedDiff(cleanPath, inspected.content, GIT_LIMITS.diffMaxLines);
			return {
				path: cleanPath,
				scope,
				kind: "diff",
				diff: synth.diff,
				added: synth.added,
				removed: 0,
				truncated: inspected.truncated || synth.truncated,
				size: inspected.size,
			};
		}

		let execCwd = probe.workspaceReal;
		// Explicitly pin `--no-relative`, `--src-prefix=a/` & `--dst-prefix=b/` to stay immune to user diff config.
		const args = [
			"diff",
			"--no-ext-diff",
			"--no-color",
			"--no-relative",
			"--src-prefix=a/",
			"--dst-prefix=b/",
			"--unified=3",
		];
		const allowedHeaders = new Set<string>();
		addAllowedDiffHeaders(allowedHeaders, cleanPath, cleanPath);
		addAllowedDiffHeaders(allowedHeaders, repoPath, repoPath);

		if (scope === "staged") {
			args.push("--cached");
			const renamePair = renameInfo.renamesByDest.get(repoPath);
			// Only same-workspace renames (R) pair both paths; copies (C) and cross-boundary renames diff ONLY
			// the workspace-local destination so source content outside the workspace never leaks into Diff or AI prompts.
			if (renamePair?.status === "R") {
				if (isProtectedPath(renamePair.origRepoPath)) {
					return { path: cleanPath, scope, kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
				}
				if (!isCrossBoundaryRename(renamePair, probe.prefix)) {
					execCwd = probe.repoRoot;
					args.push("-M", "--", renamePair.origRepoPath, repoPath);
					addAllowedDiffHeaders(allowedHeaders, renamePair.origRepoPath, repoPath);
					addAllowedDiffHeaders(allowedHeaders, renamePair.origRepoPath, renamePair.origRepoPath);
				} else {
					args.push("--", cleanPath);
				}
			} else {
				args.push("--", cleanPath);
			}
		} else {
			args.push("--", cleanPath);
		}

		const res = await this.#runner.exec(args, {
			cwd: execCwd,
			readOnly: true,
			literalPathspecs: true,
			timeoutSeconds: 10,
			maxStdoutBytes: GIT_LIMITS.diffBytes,
			signal,
		});
		if (res.exitCode !== 0) {
			throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to read git diff."}`);
		}
		const rawDiff = res.stdout;
		if (!rawDiff.trim()) {
			return { path: cleanPath, scope, kind: "empty", diff: "", added: 0, removed: 0, truncated: false };
		}
		if (!diffTargetsOnlyAllowedHeaders(rawDiff, allowedHeaders)) {
			throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
		}
		if (diffContainsProtectedPath(rawDiff)) {
			return { path: cleanPath, scope, kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
		}
		if (looksBinaryDiff(rawDiff)) {
			return { path: cleanPath, scope, kind: "binary", diff: "", added: 0, removed: 0, truncated: res.stdoutTruncated };
		}
		const clipped = clipDiffLines(rawDiff, GIT_LIMITS.diffMaxLines);
		const counts = countUnifiedDiffLines(clipped.diff);
		return {
			path: cleanPath,
			scope,
			kind: "diff",
			diff: clipped.diff,
			added: counts.added,
			removed: counts.removed,
			truncated: res.stdoutTruncated || clipped.truncated,
		};
	}

	async #verifyBaseCommit(
		probe: Extract<RepoProbe, { ok: true }>,
		baseCommit: string,
		signal?: AbortSignal,
	): Promise<string> {
		const trimmed = baseCommit.trim();
		if (!trimmed || trimmed.startsWith("-") || /[\0\r\n\s]/.test(trimmed)) {
			throw new Error("GIT_INVALID_BASE: Invalid base commit reference.");
		}
		const res = await this.#runner.exec(["rev-parse", "--verify", "--quiet", `${trimmed}^{commit}`], {
			cwd: probe.repoRoot,
			readOnly: true,
			timeoutSeconds: 5,
			signal,
		});
		if (res.exitCode !== 0 || !res.stdout.trim()) {
			throw new Error("GIT_INVALID_BASE: Base commit does not exist in this repository.");
		}
		return res.stdout.trim();
	}

	async #readBaseNameStatus(
		probe: Extract<RepoProbe, { ok: true }>,
		resolvedBase: string,
		signal?: AbortSignal,
	): Promise<RepoStagedRenameInfo> {
		const res = await this.#runner.exec(
			[
				"-c",
				`diff.renameLimit=${GIT_LIMITS.renameLimit}`,
				"diff",
				"--no-ext-diff",
				"--no-relative",
				"--name-status",
				"-z",
				"-C",
				"--ignore-submodules=none",
				resolvedBase,
			],
			{
				cwd: probe.repoRoot,
				readOnly: true,
				maxStdoutBytes: GIT_LIMITS.commitIsolationMaxBytes,
				timeoutSeconds: 10,
				signal,
			},
		);
		if (res.exitCode !== 0) {
			throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to inspect changes relative to base commit."}`);
		}
		const skippedRenameDetection = /rename detection was skipped/i.test(res.stderr);
		return parseNameStatusZ(res.stdout, res.stdoutTruncated || skippedRenameDetection);
	}

	/**
	 * Aggregated status from `baseCommit` to the current working tree (commits since `baseCommit`,
	 * staged/unstaged changes, and untracked files). Anchored strictly to `baseCommit` rather than branch names.
	 */
	async statusFromBase(workspace: string, baseCommit: string, signal?: AbortSignal): Promise<GitBaseStatus> {
		const probe = await this.#requireProbe(workspace, signal);
		const resolvedBase = await this.#verifyBaseCommit(probe, baseCommit, signal);

		const [baseInfo, numstatRes, untrackedRes, headRes] = await Promise.all([
			this.#readBaseNameStatus(probe, resolvedBase, signal),
			this.#runner.exec(
				[
					"-c",
					`diff.renameLimit=${GIT_LIMITS.renameLimit}`,
					"diff",
					"--numstat",
					"--no-relative",
					"-z",
					"-M",
					`-l${GIT_LIMITS.renameLimit}`,
					"--ignore-submodules=none",
					resolvedBase,
					"--",
					".",
				],
				{
					cwd: probe.workspaceReal,
					readOnly: true,
					timeoutSeconds: 10,
					signal,
				},
			),
			this.#runner.exec(["ls-files", "--others", "--exclude-standard", "-z", "--", "."], {
				cwd: probe.workspaceReal,
				readOnly: true,
				timeoutSeconds: 10,
				signal,
			}),
			this.#runner.exec(["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=no", "--", "."], {
				cwd: probe.workspaceReal,
				readOnly: true,
				timeoutSeconds: 8,
				signal,
			}),
		]);

		const headInfo = headRes.exitCode === 0 ? parsePorcelainV2Z(headRes.stdout, probe.prefix) : null;
		const stats = numstatRes.exitCode === 0 ? parseNumstatZ(numstatRes.stdout, probe.prefix) : new Map();

		const trackedInWorkspace: Array<{ localPath: string; entry: NameStatusEntry }> = [];
		const trackedLocalSet = new Set<string>();
		for (const entry of baseInfo.entries) {
			const localPath = stripPrefix(entry.repoPath, probe.prefix);
			if (!localPath) continue;
			trackedInWorkspace.push({ localPath, entry });
			trackedLocalSet.add(localPath);
		}

		const untrackedRawPaths: string[] = [];
		if (untrackedRes.exitCode === 0 && untrackedRes.stdout) {
			for (const rel of untrackedRes.stdout.split("\0")) {
				if (!rel || trackedLocalSet.has(rel)) continue;
				untrackedRawPaths.push(rel);
			}
		}

		const totalCount = trackedInWorkspace.length + untrackedRawPaths.length;
		let remaining: number = GIT_LIMITS.files;
		let truncated = baseInfo.truncated || untrackedRes.stdoutTruncated;

		const take = <T>(items: readonly T[]): T[] => {
			if (items.length <= remaining) {
				remaining -= items.length;
				return [...items];
			}
			truncated = true;
			const sliced = items.slice(0, Math.max(0, remaining));
			remaining = 0;
			return sliced;
		};

		const trackedSlice = take(trackedInWorkspace);
		const untrackedSlice = take(untrackedRawPaths);

		const files: GitFileEntry[] = trackedSlice.map(({ localPath, entry }) => {
			const origLocal = entry.origRepoPath
				? (stripPrefix(entry.origRepoPath, probe.prefix) ?? entry.origRepoPath)
				: undefined;
			const isProt =
				baseInfo.truncated ||
				isProtectedPath(localPath) ||
				baseInfo.protectedDestRepoPaths.has(entry.repoPath) ||
				(entry.origRepoPath !== undefined && isProtectedPath(entry.origRepoPath));
			const stat = stats.get(localPath);
			return {
				path: localPath,
				...(origLocal ? { origPath: origLocal } : {}),
				status: entry.status,
				added: isProt ? null : (stat?.added ?? null),
				removed: isProt ? null : (stat?.removed ?? null),
				...(stat?.binary ? { binary: true as const } : {}),
				...(isProt ? { protected: true as const } : {}),
			};
		});

		const untrackedEntries = await mapWithConcurrency(
			untrackedSlice,
			UNTRACKED_INSPECT_CONCURRENCY,
			async (localPath): Promise<GitFileEntry> => {
				if (baseInfo.truncated) {
					return { path: localPath, status: "?", added: null, removed: null, protected: true };
				}
				const inspected = await inspectUntrackedFile(probe.workspaceReal, localPath, GIT_LIMITS.untrackedPreviewBytes);
				if (inspected.kind === "protected") {
					return { path: localPath, status: "?", added: null, removed: null, protected: true };
				}
				if (inspected.kind === "symlink") {
					return { path: localPath, status: "?", added: 1, removed: 0 };
				}
				if (inspected.kind === "binary") {
					return { path: localPath, status: "?", added: null, removed: null, binary: true };
				}
				if (inspected.kind === "text") {
					return { path: localPath, status: "?", added: inspected.lines, removed: 0 };
				}
				return { path: localPath, status: "?", added: null, removed: null };
			},
		);

		files.push(...untrackedEntries);

		let added = 0;
		let removed = 0;
		for (const item of files) {
			if (item.added !== null) added += item.added;
			if (item.removed !== null) removed += item.removed;
		}

		return {
			baseCommit: resolvedBase,
			headOid: headInfo?.headOid ?? null,
			branch: headInfo?.branch ?? null,
			detached: headInfo?.detached ?? false,
			files,
			fileCount: totalCount,
			added,
			removed,
			truncated,
		};
	}

	/**
	 * Single-file unified diff from `baseCommit` to the current working tree, enforcing credential & rename protection,
	 * directory rejection, binary detection, and UTF-8 / line bounds.
	 */
	async diffFromBase(
		workspace: string,
		baseCommit: string,
		rawPath: string,
		signal?: AbortSignal,
	): Promise<GitBaseDiffResult> {
		const probe = await this.#requireProbe(workspace, signal);
		const resolvedBase = await this.#verifyBaseCommit(probe, baseCommit, signal);
		const cleanPath = await validateWorkspaceGitPath(probe.workspaceReal, rawPath);
		const repoPath = `${probe.prefix}${cleanPath}`;

		if (isProtectedPath(cleanPath)) {
			return { path: cleanPath, scope: "base", kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
		}

		const baseInfo = await this.#readBaseNameStatus(probe, resolvedBase, signal);
		if (baseInfo.truncated) {
			throw new Error("GIT_FAILED: Repository rename detection exceeded safety limits.");
		}
		if (baseInfo.protectedDestRepoPaths.has(repoPath)) {
			return { path: cleanPath, scope: "base", kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
		}

		const dirPrefix = `${repoPath}/`;
		for (const candidate of baseInfo.stagedRepoPaths) {
			if (candidate.startsWith(dirPrefix)) {
				throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
			}
		}

		if (!baseInfo.stagedRepoPaths.has(repoPath)) {
			const untrackedRes = await this.#runner.exec(
				["ls-files", "--others", "--exclude-standard", "-z", "--", cleanPath],
				{
					cwd: probe.workspaceReal,
					readOnly: true,
					literalPathspecs: true,
					timeoutSeconds: 8,
					signal,
				},
			);
			const matches = untrackedRes.exitCode === 0 ? untrackedRes.stdout.split("\0").filter(Boolean) : [];
			if (matches.some((m) => m.startsWith(`${cleanPath}/`))) {
				throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
			}
			if (!matches.includes(cleanPath)) {
				return { path: cleanPath, scope: "base", kind: "empty", diff: "", added: 0, removed: 0, truncated: false };
			}
			const inspected = await inspectUntrackedFile(probe.workspaceReal, cleanPath, GIT_LIMITS.untrackedPreviewBytes);
			if (inspected.kind === "protected") {
				return { path: cleanPath, scope: "base", kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
			}
			if (inspected.kind === "symlink") {
				const synth = synthesizeUntrackedSymlinkDiff(cleanPath, inspected.target);
				return {
					path: cleanPath,
					scope: "base",
					kind: "diff",
					diff: synth.diff,
					added: synth.added,
					removed: 0,
					truncated: inspected.truncated,
					size: inspected.size,
				};
			}
			if (inspected.kind === "binary") {
				return {
					path: cleanPath,
					scope: "base",
					kind: "binary",
					diff: "",
					added: 0,
					removed: 0,
					truncated: inspected.truncated,
					size: inspected.size,
				};
			}
			if (inspected.kind === "empty") {
				return { path: cleanPath, scope: "base", kind: "empty", diff: "", added: 0, removed: 0, truncated: false };
			}
			const synth = synthesizeUntrackedUnifiedDiff(cleanPath, inspected.content, GIT_LIMITS.diffMaxLines);
			return {
				path: cleanPath,
				scope: "base",
				kind: "diff",
				diff: synth.diff,
				added: synth.added,
				removed: 0,
				truncated: inspected.truncated || synth.truncated,
				size: inspected.size,
			};
		}

		let execCwd = probe.workspaceReal;
		const args = [
			"diff",
			"--no-ext-diff",
			"--no-color",
			"--no-relative",
			"--src-prefix=a/",
			"--dst-prefix=b/",
			"--unified=3",
			"--ignore-submodules=none",
		];
		const allowedHeaders = new Set<string>();
		addAllowedDiffHeaders(allowedHeaders, cleanPath, cleanPath);
		addAllowedDiffHeaders(allowedHeaders, repoPath, repoPath);

		const renamePair = baseInfo.renamesByDest.get(repoPath);
		if (renamePair?.status === "R") {
			if (isProtectedPath(renamePair.origRepoPath)) {
				return { path: cleanPath, scope: "base", kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
			}
			if (!isCrossBoundaryRename(renamePair, probe.prefix)) {
				execCwd = probe.repoRoot;
				args.push("-M", `-l${GIT_LIMITS.renameLimit}`, resolvedBase, "--", renamePair.origRepoPath, repoPath);
				addAllowedDiffHeaders(allowedHeaders, renamePair.origRepoPath, repoPath);
				addAllowedDiffHeaders(allowedHeaders, renamePair.origRepoPath, renamePair.origRepoPath);
			} else {
				args.push(resolvedBase, "--", cleanPath);
			}
		} else {
			args.push(resolvedBase, "--", cleanPath);
		}

		const res = await this.#runner.exec(args, {
			cwd: execCwd,
			readOnly: true,
			literalPathspecs: true,
			timeoutSeconds: 10,
			maxStdoutBytes: GIT_LIMITS.diffBytes,
			signal,
		});
		if (res.exitCode !== 0) {
			throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to read git diff relative to base commit."}`);
		}
		const rawDiff = res.stdout;
		if (!rawDiff.trim()) {
			return { path: cleanPath, scope: "base", kind: "empty", diff: "", added: 0, removed: 0, truncated: false };
		}
		if (!diffTargetsOnlyAllowedHeaders(rawDiff, allowedHeaders)) {
			throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
		}
		if (diffContainsProtectedPath(rawDiff)) {
			return { path: cleanPath, scope: "base", kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
		}
		if (looksBinaryDiff(rawDiff)) {
			return {
				path: cleanPath,
				scope: "base",
				kind: "binary",
				diff: "",
				added: 0,
				removed: 0,
				truncated: res.stdoutTruncated,
			};
		}
		const clipped = clipDiffLines(rawDiff, GIT_LIMITS.diffMaxLines);
		const counts = countUnifiedDiffLines(clipped.diff);
		return {
			path: cleanPath,
			scope: "base",
			kind: "diff",
			diff: clipped.diff,
			added: counts.added,
			removed: counts.removed,
			truncated: res.stdoutTruncated || clipped.truncated,
		};
	}

	async stage(
		workspace: string,
		input: { readonly paths?: readonly string[]; readonly all?: boolean },
		signal?: AbortSignal,
	): Promise<GitStatus> {
		return this.#runner.withRepoWriteLock(workspace, async () => {
			const probe = await this.#requireProbe(workspace, signal);
			if (input.all) {
				const res = await this.#runner.exec(["add", "-A", "--", "."], {
					cwd: probe.workspaceReal,
					readOnly: false,
					timeoutSeconds: 15,
					signal,
				});
				if (res.exitCode !== 0) {
					throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to stage files."}`);
				}
			} else {
				const paths = input.paths ?? [];
				if (paths.length === 0) {
					throw new Error("GIT_INVALID_PATH: Specify at least one path to stage.");
				}
				const validated: string[] = [];
				for (const p of paths) validated.push(await validateWorkspaceGitPath(probe.workspaceReal, p));
				const { parsed: repoTracked, truncated } = await this.#readRepoTrackedPorcelain(probe, signal);
				if (truncated) {
					throw new Error("GIT_FAILED: Repository status output exceeded safety limits.");
				}
				for (const p of validated) {
					const repoPath = `${probe.prefix}${p}`;
					if (hasDirectoryDescendant(repoTracked, repoPath)) {
						throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
					}
					const existsOnDisk = await lstat(resolve(probe.workspaceReal, p))
						.then((info) => info.isFile() || info.isSymbolicLink())
						.catch(() => false);
					const isTrackedWorktreeEntry =
						repoTracked.unstaged.some((item) => item.path === repoPath) ||
						repoTracked.conflicts.some((item) => item.path === repoPath);
					if (!existsOnDisk && !isTrackedWorktreeEntry) {
						throw new Error("GIT_STALE_STATUS: File is missing or has no changes to stage.");
					}
				}
				const res = await this.#runner.exec(["add", "--", ...validated], {
					cwd: probe.workspaceReal,
					readOnly: false,
					literalPathspecs: true,
					timeoutSeconds: 15,
					signal,
				});
				if (res.exitCode !== 0) {
					throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to stage files."}`);
				}
			}
			this.bumpRevision(probe.workspaceReal);
			return this.status(probe.workspaceReal, signal);
		});
	}

	async unstage(
		workspace: string,
		input: { readonly paths?: readonly string[]; readonly all?: boolean },
		signal?: AbortSignal,
	): Promise<GitStatus> {
		return this.#runner.withRepoWriteLock(workspace, async () => {
			const probe = await this.#requireProbe(workspace, signal);
			const [{ parsed: repoTracked, truncated }, renameInfo] = await Promise.all([
				this.#readRepoTrackedPorcelain(probe, signal),
				this.#readRepoStagedRenames(probe, signal),
			]);
			if (renameInfo.truncated) {
				throw new Error("GIT_FAILED: Repository rename detection exceeded safety limits.");
			}

			if (input.all) {
				if (probe.prefix !== "") {
					for (const pair of renameInfo.renamesByDest.values()) {
						if (isCrossBoundaryRename(pair, probe.prefix)) {
							throw new Error("GIT_OUT_OF_SCOPE_STAGED: A staged rename crosses this workspace boundary.");
						}
					}
				}
				const hasLocalStaged =
					[...renameInfo.stagedRepoPaths].some((p) => (probe.prefix === "" ? true : p.startsWith(probe.prefix))) ||
					repoTracked.staged.some((item) => (probe.prefix === "" ? true : item.path.startsWith(probe.prefix)));
				if (!hasLocalStaged && !truncated) {
					return this.status(probe.workspaceReal, signal);
				}
				if (repoTracked.unborn) {
					const res = await this.#runner.exec(["rm", "--cached", "-f", "-r", "--quiet", "--", "."], {
						cwd: probe.workspaceReal,
						readOnly: false,
						timeoutSeconds: 15,
						signal,
					});
					if (res.exitCode !== 0) {
						throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to unstage files."}`);
					}
				} else {
					let res = await this.#runner.exec(["restore", "--staged", "--", "."], {
						cwd: probe.workspaceReal,
						readOnly: false,
						timeoutSeconds: 15,
						signal,
					});
					if (res.exitCode !== 0 && /unknown command|is not a git command/i.test(res.stderr)) {
						res = await this.#runner.exec(["reset", "HEAD", "--", "."], {
							cwd: probe.workspaceReal,
							readOnly: false,
							timeoutSeconds: 15,
							signal,
						});
					}
					if (res.exitCode !== 0) {
						throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to unstage files."}`);
					}
				}
				this.bumpRevision(probe.workspaceReal);
				return this.status(probe.workspaceReal, signal);
			}

			if (truncated) {
				throw new Error("GIT_FAILED: Repository status output exceeded safety limits.");
			}
			const paths = input.paths ?? [];
			if (paths.length === 0) {
				throw new Error("GIT_INVALID_PATH: Specify at least one path to unstage.");
			}
			const repoTargets = new Set<string>();
			for (const p of paths) {
				const clean = await validateWorkspaceGitPath(probe.workspaceReal, p);
				const repoPath = `${probe.prefix}${clean}`;
				if (hasDirectoryDescendant(repoTracked, repoPath)) {
					throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
				}
				// Consistent cross-boundary rename guard in BOTH directions (moved into OR moved out of subdir).
				const renameByDest = renameInfo.renamesByDest.get(repoPath);
				const renameByOrig = renameInfo.renamesByOrig.get(repoPath);
				if (
					(renameByDest && isCrossBoundaryRename(renameByDest, probe.prefix)) ||
					(renameByOrig && isCrossBoundaryRename(renameByOrig, probe.prefix))
				) {
					throw new Error("GIT_OUT_OF_SCOPE_STAGED: Staged rename crosses this workspace boundary.");
				}

				const stagedEntry = repoTracked.staged.find((item) => item.path === repoPath);
				if (!stagedEntry) {
					throw new Error("GIT_STALE_STATUS: File has no staged changes to unstage.");
				}
				// Only renames (R) own the source deletion; copies (C) leave the source file's staged state intact.
				const renameOrig =
					renameByDest?.status === "R"
						? renameByDest.origRepoPath
						: stagedEntry.status === "R"
							? stagedEntry.origRepoPath
							: undefined;
				if (renameOrig) {
					if (probe.prefix !== "" && !renameOrig.startsWith(probe.prefix)) {
						throw new Error("GIT_OUT_OF_SCOPE_STAGED: Staged rename crosses this workspace boundary.");
					}
					// Protect independent staged/tracked files created under the rename's original path (e.g. `a/keep`).
					if (hasIndependentEntryAtOrUnder(repoTracked, renameOrig)) {
						throw new Error(
							"GIT_OVERLAPPING_CHANGES: Original rename path has independent staged or tracked entries; handle them separately.",
						);
					}
					repoTargets.add(renameOrig);
				}
				repoTargets.add(repoPath);
			}
			const targetArgs = [...repoTargets];

			if (repoTracked.unborn) {
				const res = await this.#runner.exec(["rm", "--cached", "-f", "--quiet", "--", ...targetArgs], {
					cwd: probe.repoRoot,
					readOnly: false,
					literalPathspecs: true,
					timeoutSeconds: 15,
					signal,
				});
				if (res.exitCode !== 0) {
					throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to unstage files."}`);
				}
			} else {
				let res = await this.#runner.exec(["restore", "--staged", "--", ...targetArgs], {
					cwd: probe.repoRoot,
					readOnly: false,
					literalPathspecs: true,
					timeoutSeconds: 15,
					signal,
				});
				if (res.exitCode !== 0 && /unknown command|is not a git command/i.test(res.stderr)) {
					res = await this.#runner.exec(["reset", "HEAD", "--", ...targetArgs], {
						cwd: probe.repoRoot,
						readOnly: false,
						literalPathspecs: true,
						timeoutSeconds: 15,
						signal,
					});
				}
				if (res.exitCode !== 0) {
					throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to unstage files."}`);
				}
			}
			this.bumpRevision(probe.workspaceReal);
			return this.status(probe.workspaceReal, signal);
		});
	}

	async discard(
		workspace: string,
		input: {
			readonly path?: string;
			readonly paths?: readonly string[];
			readonly scope: GitScope;
			readonly confirmUntracked?: boolean;
		},
		signal?: AbortSignal,
	): Promise<GitStatus> {
		return this.#runner.withRepoWriteLock(workspace, async () => {
			const probe = await this.#requireProbe(workspace, signal);
			if (input.paths !== undefined) {
				if (input.scope !== "unstaged") {
					throw new Error("GIT_INVALID_PATH: Bulk discard only supports unstaged tracked files.");
				}
				if (input.paths.length === 0 || input.paths.length > GIT_LIMITS.files) {
					throw new Error("GIT_INVALID_PATH: Specify a valid list of unstaged files to discard.");
				}
				const validatedSet = new Set<string>();
				for (const raw of input.paths) {
					validatedSet.add(await validateWorkspaceGitPath(probe.workspaceReal, raw));
				}
				const { parsed: repoTracked, truncated } = await this.#readRepoTrackedPorcelain(probe, signal);
				if (truncated) {
					throw new Error("GIT_FAILED: Repository status output exceeded safety limits.");
				}
				const unstagedRepoSet = new Set(repoTracked.unstaged.map((u) => u.path));
				for (const p of validatedSet) {
					const repoPath = `${probe.prefix}${p}`;
					if (hasDirectoryDescendant(repoTracked, repoPath)) {
						throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
					}
					if (!unstagedRepoSet.has(repoPath)) {
						throw new Error("GIT_STALE_STATUS: Selection is out of date; refresh before discarding.");
					}
					await assertNoAncestorFileBlocker(probe.repoRoot, repoPath);
				}
				const res = await this.#runner.exec(["restore", "--worktree", "--", ...validatedSet], {
					cwd: probe.workspaceReal,
					readOnly: false,
					literalPathspecs: true,
					timeoutSeconds: 15,
					signal,
				});
				if (res.exitCode !== 0) {
					throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to discard changes."}`);
				}
				this.bumpRevision(probe.workspaceReal);
				return this.status(probe.workspaceReal, signal);
			}

			if (!input.path) {
				throw new Error("GIT_INVALID_PATH: Path is required to discard changes.");
			}
			const cleanPath = await validateWorkspaceGitPath(probe.workspaceReal, input.path);
			const destRepoPath = `${probe.prefix}${cleanPath}`;

			if (input.scope === "untracked") {
				if (input.confirmUntracked !== true) {
					throw new Error("GIT_CONFIRM_REQUIRED: Deleting an untracked file requires explicit confirmation.");
				}
				const { parsed: exactStatus, truncated } = await this.#readPathPorcelain(probe, cleanPath, signal);
				if (truncated) {
					throw new Error("GIT_FAILED: Repository status output exceeded safety limits.");
				}
				if (hasDirectoryDescendant(exactStatus, cleanPath)) {
					throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
				}
				const stillUntracked =
					exactStatus.untracked.some((item) => item.path === cleanPath) &&
					!exactStatus.staged.some((item) => item.path === cleanPath && item.status !== "D") &&
					!exactStatus.unstaged.some((item) => item.path === cleanPath) &&
					!exactStatus.conflicts.some((item) => item.path === cleanPath);
				if (!stillUntracked) {
					throw new Error("GIT_STALE_STATUS: File is no longer untracked; refresh before deleting.");
				}
				const entryPath = await validateParentInsideWorkspace(probe.workspaceReal, cleanPath);
				const info = await lstat(entryPath).catch(() => null);
				if (!info || (!info.isFile() && !info.isSymbolicLink())) {
					throw new Error("GIT_INVALID_PATH: Target is not a removable file.");
				}
				// Unlink the directory entry itself so an untracked symlink is removed without deleting its target.
				await unlink(entryPath);
			} else if (input.scope === "unstaged") {
				const { parsed: repoTracked, truncated } = await this.#readRepoTrackedPorcelain(probe, signal);
				if (truncated) {
					throw new Error("GIT_FAILED: Repository status output exceeded safety limits.");
				}
				if (hasDirectoryDescendant(repoTracked, destRepoPath)) {
					throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
				}
				if (!repoTracked.unstaged.some((item) => item.path === destRepoPath)) {
					throw new Error("GIT_STALE_STATUS: File has no unstaged changes to discard.");
				}
				await assertNoAncestorFileBlocker(probe.repoRoot, destRepoPath);
				const res = await this.#runner.exec(["restore", "--worktree", "--", cleanPath], {
					cwd: probe.workspaceReal,
					readOnly: false,
					literalPathspecs: true,
					timeoutSeconds: 15,
					signal,
				});
				if (res.exitCode !== 0) {
					throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to discard file changes."}`);
				}
			} else {
				// scope === "staged": verify no overlapping working-tree, directory, ancestor-file, or ignored replacements.
				const [{ parsed: repoTracked, truncated }, renameInfo] = await Promise.all([
					this.#readRepoTrackedPorcelain(probe, signal),
					this.#readRepoStagedRenames(probe, signal),
				]);
				if (truncated || renameInfo.truncated) {
					throw new Error("GIT_FAILED: Repository status output exceeded safety limits.");
				}
				if (hasDirectoryDescendant(repoTracked, destRepoPath)) {
					throw new Error("GIT_INVALID_PATH: Directory paths are not supported for single-file Git operations.");
				}
				const renameByDest = renameInfo.renamesByDest.get(destRepoPath);
				const renameByOrig = renameInfo.renamesByOrig.get(destRepoPath);
				if (
					(renameByDest && isCrossBoundaryRename(renameByDest, probe.prefix)) ||
					(renameByOrig && isCrossBoundaryRename(renameByOrig, probe.prefix))
				) {
					throw new Error("GIT_OUT_OF_SCOPE_STAGED: Staged rename crosses this workspace boundary.");
				}
				const stagedEntry = repoTracked.staged.find((item) => item.path === destRepoPath);
				if (!stagedEntry) {
					throw new Error("GIT_STALE_STATUS: File has no staged changes to discard.");
				}

				const assertNoOverlap = () => {
					throw new Error(
						"GIT_OVERLAPPING_CHANGES: File also has unstaged, untracked, or ignored changes; unstage or handle them separately.",
					);
				};

				// 1. Check destination path for overlapping unstaged, conflict, or untracked entries (including descendants).
				if (
					repoTracked.unstaged.some((item) => item.path === destRepoPath || item.path.startsWith(`${destRepoPath}/`)) ||
					repoTracked.conflicts.some((item) => item.path === destRepoPath || item.path.startsWith(`${destRepoPath}/`))
				) {
					assertNoOverlap();
				}
				const destPathCheck = await this.#readPathPorcelain(probe, cleanPath, signal);
				if (destPathCheck.truncated) {
					throw new Error("GIT_FAILED: Repository status output exceeded safety limits.");
				}
				if (
					destPathCheck.parsed.untracked.some(
						(item) => item.path === cleanPath || item.path.startsWith(`${cleanPath}/`),
					)
				) {
					assertNoOverlap();
				}
				// For a staged deletion (D), check disk directly via lstat so `.gitignore`d replacements are never overwritten.
				if (stagedEntry.status === "D") {
					const diskEntry = await lstat(resolve(probe.repoRoot, destRepoPath)).catch(() => null);
					if (diskEntry !== null) assertNoOverlap();
				}

				const renameOrig =
					renameByDest?.status === "R"
						? renameByDest.origRepoPath
						: stagedEntry.status === "R"
							? stagedEntry.origRepoPath
							: undefined;

				// 2. For a staged rename (R), check workspace scope AND ensure the original path & its ancestors are free.
				if (renameOrig) {
					if (probe.prefix !== "" && !renameOrig.startsWith(probe.prefix)) {
						throw new Error("GIT_OUT_OF_SCOPE_STAGED: Staged rename crosses this workspace boundary.");
					}
					if (hasIndependentEntryAtOrUnder(repoTracked, renameOrig)) {
						assertNoOverlap();
					}
					const origDisk = await lstat(resolve(probe.repoRoot, renameOrig)).catch(() => null);
					if (origDisk !== null) assertNoOverlap();
					await assertNoAncestorFileBlocker(probe.repoRoot, renameOrig);
					const origLocal = stripPrefix(renameOrig, probe.prefix);
					if (origLocal) {
						const origPathCheck = await this.#readPathPorcelain(probe, origLocal, signal);
						if (origPathCheck.truncated) {
							throw new Error("GIT_FAILED: Repository status output exceeded safety limits.");
						}
						if (
							origPathCheck.parsed.untracked.some(
								(item) => item.path === origLocal || item.path.startsWith(`${origLocal}/`),
							)
						) {
							assertNoOverlap();
						}
					}
				}

				if (renameOrig && !repoTracked.unborn) {
					const rmDest = await this.#runner.exec(["rm", "-f", "--quiet", "--", destRepoPath], {
						cwd: probe.repoRoot,
						readOnly: false,
						literalPathspecs: true,
						timeoutSeconds: 15,
						signal,
					});
					if (rmDest.exitCode !== 0) {
						throw new Error(`GIT_FAILED: ${rmDest.stderr.trim() || "Failed to discard renamed file."}`);
					}
					const restoreOrig = await this.#runner.exec(
						["restore", "--source=HEAD", "--staged", "--worktree", "--", renameOrig],
						{
							cwd: probe.repoRoot,
							readOnly: false,
							literalPathspecs: true,
							timeoutSeconds: 15,
							signal,
						},
					);
					if (restoreOrig.exitCode !== 0) {
						throw new Error(`GIT_FAILED: ${restoreOrig.stderr.trim() || "Failed to restore original renamed file."}`);
					}
				} else if (repoTracked.unborn || stagedEntry.status === "A") {
					const rmRes = await this.#runner.exec(["rm", "--cached", "-f", "--quiet", "--", cleanPath], {
						cwd: probe.workspaceReal,
						readOnly: false,
						literalPathspecs: true,
						timeoutSeconds: 15,
						signal,
					});
					if (rmRes.exitCode !== 0) {
						throw new Error(`GIT_FAILED: ${rmRes.stderr.trim() || "Failed to unstage added file."}`);
					}
				} else if (stagedEntry.status === "C") {
					const rmCopy = await this.#runner.exec(["rm", "--cached", "-f", "--quiet", "--", destRepoPath], {
						cwd: probe.repoRoot,
						readOnly: false,
						literalPathspecs: true,
						timeoutSeconds: 15,
						signal,
					});
					if (rmCopy.exitCode !== 0) {
						throw new Error(`GIT_FAILED: ${rmCopy.stderr.trim() || "Failed to unstage copied file."}`);
					}
				} else {
					await assertNoAncestorFileBlocker(probe.repoRoot, destRepoPath);
					const res = await this.#runner.exec(["restore", "--staged", "--worktree", "--", cleanPath], {
						cwd: probe.workspaceReal,
						readOnly: false,
						literalPathspecs: true,
						timeoutSeconds: 15,
						signal,
					});
					if (res.exitCode !== 0) {
						throw new Error(`GIT_FAILED: ${res.stderr.trim() || "Failed to discard staged changes."}`);
					}
				}
			}

			this.bumpRevision(probe.workspaceReal);
			return this.status(probe.workspaceReal, signal);
		});
	}

	async commit(workspace: string, message: string, signal?: AbortSignal): Promise<GitCommitResult> {
		const trimmed = message.trim();
		if (!trimmed) {
			throw new Error("GIT_EMPTY_MESSAGE: Commit message cannot be empty.");
		}
		if (trimmed.length > GIT_LIMITS.maxCommitMessageChars) {
			throw new Error("GIT_INVALID_PATH: Commit message exceeds maximum length.");
		}
		return this.#runner.withRepoWriteLock(workspace, async () => {
			const probe = await this.#requireProbe(workspace, signal);
			const localRes = await this.#runner.exec(
				["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=no", "--ignore-submodules=none", "--", "."],
				{
					cwd: probe.workspaceReal,
					readOnly: true,
					timeoutSeconds: 8,
					signal,
				},
			);
			if (localRes.exitCode !== 0) {
				throw new Error(`GIT_FAILED: ${localRes.stderr.trim() || "Failed to inspect staged changes."}`);
			}
			const before = parsePorcelainV2Z(localRes.stdout, probe.prefix);
			if (before.staged.length === 0 && !localRes.stdoutTruncated) {
				throw new Error("GIT_NOTHING_TO_COMMIT: Stage at least one change before committing.");
			}
			if (probe.prefix !== "") {
				// Index-only query with explicit `--no-renames` and `--ignore-submodules=none` so sibling workspace
				// staged changes, cross-workspace renames, and gitlinks cannot be hidden by user Git config.
				const indexArgs = before.unborn
					? ["ls-files", "--cached", "-z"]
					: ["diff", "--cached", "--no-renames", "--no-relative", "--ignore-submodules=none", "--name-only", "-z"];
				const indexRes = await this.#runner.exec(indexArgs, {
					cwd: probe.repoRoot,
					readOnly: true,
					maxStdoutBytes: GIT_LIMITS.commitIsolationMaxBytes,
					timeoutSeconds: 10,
					signal,
				});
				if (indexRes.exitCode !== 0) {
					throw new Error(`GIT_FAILED: ${indexRes.stderr.trim() || "Failed to inspect repository staged changes."}`);
				}
				if (indexRes.stdoutTruncated) {
					throw new Error(
						"GIT_OUT_OF_SCOPE_STAGED: Staged file list exceeded verification limit; commit from the repository root.",
					);
				}
				let hasLocalStaged = false;
				for (const repoPath of indexRes.stdout.split("\0")) {
					if (!repoPath) continue;
					if (!repoPath.startsWith(probe.prefix)) {
						throw new Error("GIT_OUT_OF_SCOPE_STAGED: Repository has staged changes outside this workspace.");
					}
					hasLocalStaged = true;
				}
				if (!hasLocalStaged) {
					throw new Error("GIT_NOTHING_TO_COMMIT: Stage at least one change before committing.");
				}
			}
			const res = await this.#runner.exec(["commit", "-m", trimmed], {
				cwd: probe.workspaceReal,
				readOnly: false,
				timeoutSeconds: 60,
				signal,
			});
			if (res.exitCode !== 0) {
				const detail = [res.stderr.trim(), res.stdout.trim()].filter(Boolean).join("\n");
				throw new Error(`GIT_COMMIT_FAILED: ${detail || "Git commit failed."}`);
			}
			const headRes = await this.#runner.exec(["log", "-1", "--format=%h%n%s"], {
				cwd: probe.workspaceReal,
				readOnly: true,
				timeoutSeconds: 5,
				signal,
			});
			const [sha = "", summary = trimmed.split("\n")[0] ?? ""] = headRes.stdout.trim().split("\n");
			this.bumpRevision(probe.workspaceReal);
			const nextStatus = await this.status(probe.workspaceReal, signal);
			return { sha, summary, status: nextStatus };
		});
	}

	async generateCommitMessage(
		workspace: string,
		completePrompt: GitCommitPromptCompleter | undefined,
		signal?: AbortSignal,
	): Promise<{ readonly message: string }> {
		if (!completePrompt) {
			throw new Error("GIT_MODEL_UNAVAILABLE: No active model is available to generate a commit message.");
		}
		const probe = await this.#requireProbe(workspace, signal);
		const renameInfo = await this.#readRepoStagedRenames(probe, signal);
		if (renameInfo.truncated) {
			throw new Error("GIT_FAILED: Repository rename detection exceeded safety limits.");
		}
		const current = await this.status(probe.workspaceReal, signal);

		const targets: Array<{ path: string; scope: GitScope; status: GitFileStatusCode }> = [];
		if (current.stagedFiles.length > 0) {
			for (const f of current.stagedFiles) {
				if (!f.protected && !f.binary) targets.push({ path: f.path, scope: "staged", status: f.status });
			}
		} else {
			for (const f of current.unstagedFiles) {
				if (!f.protected && !f.binary) targets.push({ path: f.path, scope: "unstaged", status: f.status });
			}
			for (const f of current.untrackedFiles) {
				if (!f.protected && !f.binary) targets.push({ path: f.path, scope: "untracked", status: f.status });
			}
		}

		if (targets.length === 0) {
			throw new Error("GIT_NO_CHANGES: No non-protected text changes available to summarize.");
		}

		const summaryLines = targets.slice(0, 40).map((t) => `${t.status} ${t.path}`);
		const diffChunks: string[] = [];
		const sepBytes = 2; // "\n\n"
		const truncMarker = "\n... (truncated)";
		const truncMarkerBytes = Buffer.byteLength(truncMarker, "utf8");
		let remainingBytes: number = GIT_LIMITS.commitPromptDiffBytes;

		for (const item of targets.slice(0, 15)) {
			const separatorCost = diffChunks.length > 0 ? sepBytes : 0;
			if (remainingBytes <= separatorCost) break;
			const d = await this.diff(probe.workspaceReal, item.path, item.scope, signal).catch(() => null);
			if (!d || d.kind !== "diff" || !d.diff) continue;
			const available = remainingBytes - separatorCost;
			const diffBytes = Buffer.byteLength(d.diff, "utf8");
			if (diffBytes <= available) {
				diffChunks.push(d.diff);
				remainingBytes -= separatorCost + diffBytes;
			} else {
				if (available <= truncMarkerBytes) break;
				const clipped = clipUtf8(d.diff, available - truncMarkerBytes);
				const piece = `${clipped.text}${truncMarker}`;
				diffChunks.push(piece);
				remainingBytes = 0;
				break;
			}
		}

		const prompt = [
			"Generate a concise, accurate git commit message for the following changes.",
			"Rules:",
			"- Output ONLY the commit message text (no markdown code fences, no quotes, no explanation).",
			"- Prefer a concise Conventional Commits subject line (e.g. `feat: ...`, `fix: ...`, `refactor: ...`) under 72 characters.",
			"- Add a brief bullet body only if multiple distinct changes require it.",
			"",
			"Changed files:",
			...summaryLines,
			"",
			"Diff excerpt:",
			diffChunks.join("\n\n"),
		].join("\n");

		const raw = await completePrompt(prompt, signal);
		const cleaned = cleanCommitMessageDraft(raw);
		if (!cleaned) {
			throw new Error("GIT_FAILED: Model returned an empty commit message.");
		}
		return { message: cleaned };
	}
}
