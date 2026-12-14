import { readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, resolve, win32 } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";

export type GitEnvProvider = (cwd: string) => Pick<ExecutionEnv, "exec">;

export type GitExecOptions = {
	readonly cwd: string;
	readonly env?: Record<string, string>;
	/** Set `GIT_OPTIONAL_LOCKS=0` for read-only commands so they never contend with `.git/index.lock`. */
	readonly readOnly?: boolean;
	/** Treat pathspec arguments literally (`--literal-pathspecs` + `GIT_LITERAL_PATHSPECS=1`). */
	readonly literalPathspecs?: boolean;
	/** Command timeout in seconds. Defaults to 10s. */
	readonly timeoutSeconds?: number;
	/** Maximum UTF-8 bytes collected from stdout before setting `stdoutTruncated`. Defaults to 2 MiB. */
	readonly maxStdoutBytes?: number;
	/** Maximum UTF-8 bytes collected from stderr before setting `stderrTruncated`. Defaults to 128 KiB. */
	readonly maxStderrBytes?: number;
	readonly signal?: AbortSignal;
};

export type ResolveGitBinaryOptions = {
	readonly platform?: NodeJS.Platform;
	readonly pathEnv?: string;
	readonly cwd?: string;
	readonly programFiles?: readonly string[];
	readonly isFile?: (candidate: string) => boolean;
};

function defaultIsFile(candidate: string): boolean {
	try {
		return statSync(candidate).isFile();
	} catch {
		return false;
	}
}

function normalizeWinDir(dir: string): string {
	return win32
		.normalize(dir)
		.replace(/[\\/]+$/, "")
		.toLowerCase();
}

/**
 * Resolve a trusted Git executable path.
 * On Windows, argv execution searches `cwd` before `PATH`, so bare `"git"` must never be used with a workspace `cwd`.
 * Resolves an absolute executable from `PATH` (excluding relative entries and `cwd`) or standard Git install folders.
 */
export function resolveGitBinary(options: ResolveGitBinaryOptions = {}): string {
	const platform = options.platform ?? process.platform;
	if (platform !== "win32") return "git";

	const isFile = options.isFile ?? defaultIsFile;
	const cwdNorm = options.cwd ? normalizeWinDir(options.cwd) : null;
	const pathEnv = options.pathEnv ?? process.env.PATH ?? process.env.Path ?? "";
	const sepChar = platform === "win32" ? ";" : delimiter;
	const seen = new Set<string>();

	for (const rawEntry of pathEnv.split(sepChar)) {
		const trimmed = rawEntry
			.trim()
			.replace(/^"(.*)"$/, "$1")
			.trim();
		if (!trimmed || !win32.isAbsolute(trimmed)) continue;
		const norm = normalizeWinDir(trimmed);
		if (seen.has(norm)) continue;
		seen.add(norm);
		if (cwdNorm !== null && norm === cwdNorm) continue;
		for (const exe of ["git.exe", "git.cmd"]) {
			const candidate = win32.join(trimmed, exe);
			if (isFile(candidate)) return candidate;
		}
	}

	const roots =
		options.programFiles ??
		[process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter((v): v is string =>
			Boolean(v && win32.isAbsolute(v)),
		);
	for (const root of roots) {
		for (const rel of [win32.join("Git", "cmd", "git.exe"), win32.join("Git", "bin", "git.exe")]) {
			const candidate = win32.join(root, rel);
			if (isFile(candidate)) return candidate;
		}
	}

	throw new GitExecError("GIT_UNAVAILABLE", "GIT_UNAVAILABLE: git executable is not available.");
}

export type GitExecResult = {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
	readonly stdoutTruncated: boolean;
	readonly stderrTruncated: boolean;
};

export type GitErrorCode = "GIT_UNAVAILABLE" | "GIT_TIMEOUT" | "GIT_CANCELLED" | "GIT_FAILED";

export class GitExecError extends Error {
	readonly code: GitErrorCode;
	readonly exitCode?: number;
	readonly stderr?: string;

	constructor(code: GitErrorCode, message: string, options?: { exitCode?: number; stderr?: string; cause?: unknown }) {
		super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = "GitExecError";
		this.code = code;
		if (options?.exitCode !== undefined) this.exitCode = options.exitCode;
		if (options?.stderr !== undefined) this.stderr = options.stderr;
	}
}

const DEFAULT_TIMEOUT_SECONDS = 10;
const DEFAULT_MAX_STDOUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 128 * 1024;

function appendBounded(
	chunks: string[],
	state: { bytes: number; truncated: boolean },
	text: string,
	limit: number,
): void {
	if (state.truncated || text.length === 0) return;
	const byteLength = Buffer.byteLength(text, "utf8");
	if (state.bytes + byteLength <= limit) {
		chunks.push(text);
		state.bytes += byteLength;
		return;
	}
	const remaining = Math.max(0, limit - state.bytes);
	if (remaining > 0) {
		// Trim at UTF-8 codepoint boundary by slicing from Buffer.
		const buf = Buffer.from(text, "utf8").subarray(0, remaining);
		chunks.push(new TextDecoder("utf-8", { fatal: false }).decode(buf, { stream: true }));
		state.bytes += remaining;
	}
	state.truncated = true;
}

function isGitMissingMessage(message: string): boolean {
	return /ENOENT|not found|cannot find|no such file/i.test(message);
}

function canonicalGitPath(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return resolve(path);
	}
}

function unwrapCommonDirSync(gitDir: string): string {
	const canonicalDir = canonicalGitPath(gitDir);
	try {
		const commonFile = resolve(canonicalDir, "commondir");
		if (statSync(commonFile).isFile()) {
			const rel = readFileSync(commonFile, "utf8").trim();
			if (rel) return canonicalGitPath(resolve(canonicalDir, rel));
		}
	} catch {
		// Standard repositories and submodules have no `commondir` indirection.
	}
	return canonicalDir;
}

function isBareOrGitDirSync(dir: string): boolean {
	try {
		if (statSync(resolve(dir, "commondir")).isFile()) return true;
	} catch {
		// Fall through to standard gitdir marker check.
	}
	try {
		return statSync(resolve(dir, "HEAD")).isFile() && statSync(resolve(dir, "objects")).isDirectory();
	} catch {
		return false;
	}
}

/**
 * Synchronously resolve the canonical in-process lock key (`git-common-dir`) for a workspace, subdirectory,
 * linked worktree, submodule, bare repository, or explicit `GIT_DIR`.
 * Resolves synchronously before any `await` so concurrent write lock acquisitions preserve strict FIFO order.
 */
export function resolveCommonGitDirSync(
	workspace: string,
	options?: {
		readonly env?: NodeJS.ProcessEnv;
		readonly cache?: ReadonlyMap<string, string>;
	},
): string {
	const start = canonicalGitPath(workspace);
	const cached = options?.cache?.get(start);
	if (cached) return cached;

	const envGitDir = options?.env?.GIT_DIR?.trim();
	if (envGitDir) {
		const resolved = isAbsolute(envGitDir) ? envGitDir : resolve(start, envGitDir);
		return unwrapCommonDirSync(resolved);
	}

	if (isBareOrGitDirSync(start)) {
		return unwrapCommonDirSync(start);
	}

	let dir = start;
	for (;;) {
		const candidate = resolve(dir, ".git");
		try {
			const info = statSync(candidate);
			if (info.isDirectory()) return unwrapCommonDirSync(candidate);
			if (info.isFile()) {
				const content = readFileSync(candidate, "utf8");
				const match = /^gitdir:\s*(.+)$/m.exec(content);
				const rawTarget = match?.[1]?.trim();
				if (rawTarget) return unwrapCommonDirSync(resolve(dir, rawTarget));
				return canonicalGitPath(dir);
			}
		} catch {
			// Continue walking up ancestors.
		}
		const parent = dirname(dir);
		if (parent === dir) return start;
		dir = parent;
	}
}

const MAX_COMMON_DIR_CACHE = 512;

/**
 * Shared argument-array Git runner backed by `ExecutionEnv.exec`.
 * Avoids shell parsing (injection-safe, works on Windows without Git Bash) and serializes mutating commands per repo
 * using a single in-process `git-common-dir` FIFO write lock.
 */
export class GitRunner {
	readonly #envFor: GitEnvProvider;
	readonly #resolveBinary: (cwd: string) => string;
	readonly #locks = new Map<string, Promise<void>>();
	readonly #commonDirCache = new Map<string, string>();
	#cachedWinBinary?: string;

	constructor(envFor: GitEnvProvider, options?: { readonly resolveBinary?: (cwd: string) => string }) {
		this.#envFor = envFor;
		this.#resolveBinary =
			options?.resolveBinary ??
			((cwd: string) => {
				if (process.platform !== "win32") return "git";
				const cwdNorm = normalizeWinDir(cwd);
				if (this.#cachedWinBinary && normalizeWinDir(win32.dirname(this.#cachedWinBinary)) !== cwdNorm) {
					return this.#cachedWinBinary;
				}
				const resolved = resolveGitBinary({ cwd });
				this.#cachedWinBinary = resolved;
				return resolved;
			});
	}

	/**
	 * Resolve and cache the canonical `git-common-dir` via `git rev-parse --git-common-dir` (handles `core.worktree`,
	 * `GIT_DIR`, linked worktrees, and submodules). Returns `null` when `cwd` is not inside a Git repository.
	 */
	async resolveCommonGitDir(
		cwd: string,
		options?: { readonly signal?: AbortSignal; readonly env?: Record<string, string> },
	): Promise<string | null> {
		const res = await this.exec(["rev-parse", "--git-common-dir"], {
			cwd,
			readOnly: true,
			...(options?.signal ? { signal: options.signal } : {}),
			...(options?.env ? { env: options.env } : {}),
		});
		if (res.exitCode !== 0) return null;
		const raw = res.stdout.trim();
		if (!raw) return null;
		const commonDir = canonicalGitPath(isAbsolute(raw) ? raw : resolve(cwd, raw));
		const cacheKey = canonicalGitPath(cwd);
		if (this.#commonDirCache.size >= MAX_COMMON_DIR_CACHE && !this.#commonDirCache.has(cacheKey)) {
			const oldest = this.#commonDirCache.keys().next().value;
			if (oldest !== undefined) this.#commonDirCache.delete(oldest);
		}
		this.#commonDirCache.set(cacheKey, commonDir);
		return commonDir;
	}

	/**
	 * Serialize in-process mutating Git operations sharing the same `git-common-dir` (main repo, subdirectories,
	 * and all linked worktrees) to avoid `.git/index.lock` and ref/worktree races.
	 */
	async withRepoWriteLock<T>(
		workspaceOrGitDir: string,
		work: () => Promise<T>,
		options?: { readonly env?: NodeJS.ProcessEnv },
	): Promise<T> {
		const key = resolveCommonGitDirSync(workspaceOrGitDir, {
			cache: this.#commonDirCache,
			...(options?.env ? { env: options.env } : {}),
		});
		const previous = this.#locks.get(key);
		const { promise, resolve: release } = Promise.withResolvers<void>();
		this.#locks.set(key, promise);
		try {
			await previous;
			return await work();
		} finally {
			release();
			if (this.#locks.get(key) === promise) this.#locks.delete(key);
		}
	}

	async exec(args: readonly string[], options: GitExecOptions): Promise<GitExecResult> {
		if (options.signal?.aborted) {
			throw new GitExecError("GIT_CANCELLED", "GIT_CANCELLED: Git operation cancelled.");
		}
		const gitBin = this.#resolveBinary(options.cwd);
		const maxStdout = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
		const maxStderr = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
		const stdoutChunks: string[] = [];
		const stderrChunks: string[] = [];
		const stdoutState = { bytes: 0, truncated: false };
		const stderrState = { bytes: 0, truncated: false };

		const env: Record<string, string> = {
			GIT_TERMINAL_PROMPT: "0",
			LC_ALL: "C",
			...(options.readOnly ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
			...(options.literalPathspecs ? { GIT_LITERAL_PATHSPECS: "1" } : {}),
			...options.env,
		};

		const argv = [
			gitBin,
			"-C",
			options.cwd,
			"-c",
			"core.quotepath=false",
			...(options.literalPathspecs ? ["--literal-pathspecs"] : []),
			...args,
		];
		const context = options.signal ? withAbortSignal(options.signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;

		let result: Awaited<ReturnType<Pick<ExecutionEnv, "exec">["exec"]>>;
		try {
			result = await this.#envFor(options.cwd).exec(
				argv,
				{
					cwd: options.cwd,
					env,
					inheritEnv: true,
					timeout: options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
					onOutput: (text, _ctx, info) => {
						if (info.stream === "stderr") appendBounded(stderrChunks, stderrState, text, maxStderr);
						else appendBounded(stdoutChunks, stdoutState, text, maxStdout);
					},
				},
				context,
			);
		} catch (cause) {
			if (options.signal?.aborted) {
				throw new GitExecError("GIT_CANCELLED", "GIT_CANCELLED: Git operation cancelled.", { cause });
			}
			const msg = cause instanceof Error ? cause.message : String(cause);
			if (isGitMissingMessage(msg)) {
				throw new GitExecError("GIT_UNAVAILABLE", "GIT_UNAVAILABLE: git executable is not available.", { cause });
			}
			throw new GitExecError("GIT_FAILED", `GIT_FAILED: ${msg}`, { cause });
		}

		if (!result.ok) {
			const error = result.error;
			if (error.code === "aborted" || options.signal?.aborted) {
				throw new GitExecError("GIT_CANCELLED", "GIT_CANCELLED: Git operation cancelled.", { cause: error });
			}
			if (error.code === "timeout") {
				throw new GitExecError("GIT_TIMEOUT", "GIT_TIMEOUT: Git command timed out.", { cause: error });
			}
			if (error.code === "shell_unavailable" || isGitMissingMessage(error.message)) {
				throw new GitExecError("GIT_UNAVAILABLE", "GIT_UNAVAILABLE: git executable is not available.", {
					cause: error,
				});
			}
			throw new GitExecError("GIT_FAILED", `GIT_FAILED: ${error.message}`, { cause: error });
		}

		return {
			exitCode: result.value.exitCode,
			stdout: stdoutChunks.join(""),
			stderr: stderrChunks.join(""),
			stdoutTruncated: stdoutState.truncated,
			stderrTruncated: stderrState.truncated,
		};
	}
}
