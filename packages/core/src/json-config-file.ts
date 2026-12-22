import { createHash, randomUUID } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { type RenameWithRetryDeps, renameWithRetry } from "./rename-with-retry.ts";

const STALE_LOCK_MS = 30_000;
const LOCK_ATTEMPTS = 100;
const LOCK_RETRY_MS = 25;

export type JsonConfigFileLockOptions = {
	lockAttempts?: number;
	lockRetryMs?: number;
};

export type WatchedJsonConfigFileOptions = {
	busyMessage: string;
	debounceMs: number;
	renameDeps?: RenameWithRetryDeps;
	lock?: JsonConfigFileLockOptions;
};

function contentDigest(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Shared file-backed JSON config helper: exclusive lockfile + atomic write via `renameWithRetry`,
 * SHA-256 self-write suppression, and debounced directory-level `fs.watch`.
 */
export class WatchedJsonConfigFile {
	readonly path: string;
	readonly #busyMessage: string;
	readonly #debounceMs: number;
	readonly #renameDeps: RenameWithRetryDeps;
	readonly #lockAttempts: number;
	readonly #lockRetryMs: number;

	#lastAppliedDigest: string | null = null;
	#watcher: FSWatcher | null = null;
	#debounceTimer: ReturnType<typeof setTimeout> | null = null;
	#closed = false;
	#onExternalChange: (() => void) | null = null;

	constructor(path: string, options: WatchedJsonConfigFileOptions) {
		this.path = path;
		this.#busyMessage = options.busyMessage;
		this.#debounceMs = options.debounceMs;
		this.#renameDeps = options.renameDeps ?? {};
		this.#lockAttempts = options.lock?.lockAttempts ?? LOCK_ATTEMPTS;
		this.#lockRetryMs = options.lock?.lockRetryMs ?? LOCK_RETRY_MS;
	}

	/** Read raw UTF-8 text from disk; returns `null` on ENOENT, or rethrows other IO errors. */
	async readRaw(): Promise<string | null> {
		try {
			return await readFile(this.path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw error;
		}
	}

	markApplied(text: string | null): void {
		this.#lastAppliedDigest = text === null ? null : contentDigest(text);
	}

	/** Start watching the config file's parent directory for external edits. */
	startWatching(onExternalChange: () => void): void {
		if (this.#closed) return;
		this.#onExternalChange = onExternalChange;
		this.tryAttachWatcher();
	}

	tryAttachWatcher(): void {
		if (this.#closed || this.#watcher || !this.#onExternalChange) return;
		const dir = dirname(this.path);
		const file = basename(this.path);
		try {
			const watcher = watch(dir, (_eventType, filename) => {
				if (this.#closed) return;
				if (filename && filename.toString() !== file) return;
				this.#scheduleExternalCheck();
			});
			watcher.on("error", () => {
				watcher.close();
				if (this.#watcher === watcher) this.#watcher = null;
			});
			this.#watcher = watcher;
		} catch {
			// Directory may not exist yet (e.g. ~/.neko before first save); will attach after first write.
			this.#watcher = null;
		}
	}

	#scheduleExternalCheck(): void {
		if (this.#closed) return;
		if (this.#debounceTimer) clearTimeout(this.#debounceTimer);
		this.#debounceTimer = setTimeout(() => {
			this.#debounceTimer = null;
			if (this.#closed) return;
			void this.#checkAndNotify();
		}, this.#debounceMs);
	}

	async #checkAndNotify(): Promise<void> {
		if (this.#closed || !this.#onExternalChange) return;
		let digest: string | null = null;
		try {
			const text = await readFile(this.path, "utf8");
			digest = contentDigest(text);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				this.#onExternalChange();
				return;
			}
		}
		if (digest === this.#lastAppliedDigest) return;
		this.#onExternalChange();
	}

	/** Acquire exclusive lockfile, read current text, write temp file + fsync + atomic rename. */
	async writeAtomic(buildNext: (currentText: string | null) => Promise<string>, signal?: AbortSignal): Promise<string> {
		await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
		const lockPath = `${this.path}.lock`;
		let lock: Awaited<ReturnType<typeof open>>;
		let reclaimed = false;
		for (let attempt = 0; ; attempt++) {
			signal?.throwIfAborted();
			try {
				lock = await open(lockPath, "wx", 0o600);
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= this.#lockAttempts) {
					throw new Error(this.#busyMessage);
				}
				if (!reclaimed) {
					const info = await stat(lockPath).catch(() => undefined);
					if (info && Date.now() - info.mtimeMs > STALE_LOCK_MS) {
						reclaimed = true;
						await unlink(lockPath).catch(() => {});
						continue;
					}
				}
				await new Promise((r) => setTimeout(r, this.#lockRetryMs));
			}
		}
		const temporary = `${this.path}.${randomUUID()}.tmp`;
		try {
			const currentText = await this.readRaw();
			const nextText = await buildNext(currentText);
			const file = await open(temporary, "wx", 0o600);
			try {
				await file.writeFile(nextText, "utf8");
				await file.sync();
			} finally {
				await file.close();
			}
			signal?.throwIfAborted();
			this.#lastAppliedDigest = contentDigest(nextText);
			await renameWithRetry(temporary, this.path, signal ? { ...this.#renameDeps, signal } : this.#renameDeps);
			return nextText;
		} finally {
			await unlink(temporary).catch(() => {});
			await lock.close();
			await unlink(lockPath).catch(() => {});
		}
	}

	close(): void {
		this.#closed = true;
		this.#onExternalChange = null;
		if (this.#debounceTimer) {
			clearTimeout(this.#debounceTimer);
			this.#debounceTimer = null;
		}
		if (this.#watcher) {
			this.#watcher.close();
			this.#watcher = null;
		}
	}
}
