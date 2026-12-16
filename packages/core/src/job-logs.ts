import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { JOB_LIMITS } from "./jobs.ts";
import { renameWithRetry } from "./rename-with-retry.ts";

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

const safeJobSegment = (jobId: string): string => jobId.replace(/[^A-Za-z0-9_-]/g, "_");

/**
 * Derive the database-scoped job log root for a SQLite storage path.
 * Shared by runtime and offline storage maintenance so two databases in the same
 * directory never share or cross-delete each other's job logs.
 */
export function jobLogsDirForStorage(storagePath: string): string {
	return join(dirname(storagePath), "job-logs", basename(storagePath));
}

/** Trim raw UTF-8 bytes to at most `maxBytes` from the tail without splitting a multibyte character. */
function trimUtf8Tail(bytes: Uint8Array, maxBytes: number): Uint8Array {
	if (bytes.length <= maxBytes) return bytes;
	let start = bytes.length - maxBytes;
	while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
	return bytes.subarray(start);
}

// Only rotated files have a header. 0xff cannot start UTF-8 output. Keep the
// absolute start and payload in one atomic replacement, even across a crash.
const HEADER_BYTES = 9;

function unpack(raw: Buffer) {
	if (raw[0] !== 0xff) return { base: 0, bytes: raw };
	const base = Number(raw.readBigUInt64BE(1));
	if (!Number.isSafeInteger(base + raw.length)) throw new Error("Invalid job log offset");
	return { base, bytes: raw.subarray(HEADER_BYTES) };
}

function trimStringTail(text: string, maxBytes: number): { text: string; bytes: number } {
	const raw = Buffer.from(text, "utf8");
	if (raw.length <= maxBytes) return { text, bytes: raw.length };
	const kept = trimUtf8Tail(raw, maxBytes);
	return { text: decoder.decode(kept), bytes: kept.length };
}

type SeqWaiter = {
	targetSeq: number;
	resolve: (flushed: boolean) => void;
};

type JobLogQueue = {
	chunks: string[];
	chunkBytes: number[];
	bytes: number;
	dropped: boolean;
	seq: number;
	flushedSeq: number;
	waiters: SeqWaiter[];
	draining: Promise<void> | undefined;
};

export type JobLogReadOptions = {
	/** Exclusive byte boundary of the caller's in-memory snapshot. */
	endOffset?: number;
	/** Max milliseconds to wait for already-queued writes before falling back to `undefined`. */
	maxWaitMs?: number;
	signal?: AbortSignal;
};

/**
 * Bounded per-job log store on disk (`<rootDir>/<conversationId>/<jobId>.log`).
 * Writes are batched per job behind a single drain loop with a bounded pending-byte queue,
 * lazy trimming above `1.5 * maxBytes` while running, and exact `maxBytes` trimming on `finalize()`.
 * Reads only wait for the queued snapshot as of the read call within a bounded timeout, and any write
 * failure marks the disk copy unreliable (with best-effort removal) so callers fall back to memory.
 */
export class JobLogStore {
	readonly rootDir: string;
	readonly maxBytes: number;
	readonly maxPendingBytes: number;
	readonly #trimThreshold: number;
	#queues = new Map<string, JobLogQueue>();
	#sizes = new Map<string, number>();
	#ends = new Map<string, number>();
	#failed = new Set<string>();
	#ensuredDirs = new Set<string>();

	constructor(rootDir: string, maxBytes: number = JOB_LIMITS.logFileBytes, maxPendingBytes?: number) {
		this.rootDir = rootDir;
		if (maxBytes <= HEADER_BYTES) throw new RangeError("Job log limit must exceed the offset header size");
		this.maxBytes = maxBytes;
		this.maxPendingBytes = Math.max(1, maxPendingBytes ?? this.maxBytes);
		this.#trimThreshold = Math.max(this.maxBytes + 1, Math.floor(this.maxBytes * 1.5));
	}

	static #key(conversationId: number, jobId: string): string {
		return `${conversationId}:${jobId}`;
	}

	conversationDir(conversationId: number): string {
		return join(this.rootDir, String(conversationId));
	}

	pathFor(conversationId: number, jobId: string): string {
		return join(this.conversationDir(conversationId), `${safeJobSegment(jobId)}.log`);
	}

	/** Current queued bytes waiting to flush for a job (used by tests and diagnostics). */
	pendingBytes(conversationId: number, jobId: string): number {
		return this.#queues.get(JobLogStore.#key(conversationId, jobId))?.bytes ?? 0;
	}

	append(conversationId: number, jobId: string, chunk: string): void {
		if (!chunk) return;
		const key = JobLogStore.#key(conversationId, jobId);
		if (this.#failed.has(key)) return;
		let queue = this.#queues.get(key);
		if (!queue) {
			queue = {
				chunks: [],
				chunkBytes: [],
				bytes: 0,
				dropped: false,
				seq: 0,
				flushedSeq: 0,
				waiters: [],
				draining: undefined,
			};
			this.#queues.set(key, queue);
		}
		queue.seq++;
		const byteCount = Buffer.byteLength(chunk, "utf8");
		this.#ends.set(key, (this.#ends.get(key) ?? 0) + byteCount);
		if (byteCount > this.maxPendingBytes) {
			const trimmed = trimStringTail(chunk, this.maxPendingBytes);
			queue.chunks = trimmed.text ? [trimmed.text] : [];
			queue.chunkBytes = trimmed.text ? [trimmed.bytes] : [];
			queue.bytes = trimmed.bytes;
			queue.dropped = true;
		} else {
			queue.chunks.push(chunk);
			queue.chunkBytes.push(byteCount);
			queue.bytes += byteCount;
			while (queue.bytes > this.maxPendingBytes && queue.chunks.length > 1) {
				queue.chunks.shift();
				queue.bytes -= queue.chunkBytes.shift() ?? 0;
				queue.dropped = true;
			}
		}
		if (!queue.draining) {
			queue.draining = this.#drain(key, conversationId, jobId, queue);
		}
	}

	async flush(conversationId: number, jobId: string): Promise<void> {
		const key = JobLogStore.#key(conversationId, jobId);
		while (true) {
			const draining = this.#queues.get(key)?.draining;
			if (!draining) return;
			await draining;
		}
	}

	async #replaceTail(key: string, filePath: string, bytes: Buffer, end: number) {
		const kept = trimUtf8Tail(bytes, this.maxBytes - HEADER_BYTES);
		const header = Buffer.alloc(HEADER_BYTES);
		header[0] = 0xff;
		header.writeBigUInt64BE(BigInt(end - kept.length), 1);
		const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
		try {
			await writeFile(tmpPath, Buffer.concat([header, kept]));
			await renameWithRetry(tmpPath, filePath);
			this.#sizes.set(key, HEADER_BYTES + kept.length);
		} catch (error) {
			await rm(tmpPath, { force: true }).catch(() => {});
			throw error;
		}
	}

	/**
	 * Flush pending writes for a terminal job and trim its log file down to `maxBytes`
	 * so finished job logs strictly respect the per-job disk size limit.
	 */
	async finalize(conversationId: number, jobId: string): Promise<void> {
		const key = JobLogStore.#key(conversationId, jobId);
		if (this.#failed.has(key)) return;
		await this.flush(conversationId, jobId);
		if (this.#failed.has(key)) return;
		const trackedSize = this.#sizes.get(key);
		if (trackedSize !== undefined && trackedSize <= this.maxBytes) return;
		const filePath = this.pathFor(conversationId, jobId);
		let raw: Buffer;
		try {
			raw = await readFile(filePath);
		} catch {
			return;
		}
		if (raw.length <= this.maxBytes) {
			this.#sizes.set(key, raw.length);
			return;
		}
		try {
			const { base, bytes } = unpack(raw);
			await this.#replaceTail(key, filePath, bytes, base + bytes.length);
		} catch {
			// Best-effort final trim; readText still trims returned content to maxBytes.
		}
	}

	async readText(
		conversationId: number,
		jobId: string,
		options?: JobLogReadOptions,
	): Promise<{ text: string; truncated: boolean; offset: number } | undefined> {
		const key = JobLogStore.#key(conversationId, jobId);
		if (this.#failed.has(key)) return undefined;
		const queue = this.#queues.get(key);
		if (queue?.draining) {
			const maxWaitMs = options?.maxWaitMs ?? JOB_LIMITS.logReadWaitMs;
			const ready = await this.#waitForSeq(queue, queue.seq, maxWaitMs, options?.signal);
			if (!ready) return undefined;
		}
		if (this.#failed.has(key)) return undefined;
		try {
			const raw = await readFile(this.pathFor(conversationId, jobId));
			if (this.#failed.has(key)) return undefined;
			const { base, bytes } = unpack(raw);
			const offset = options?.endOffset ?? base + bytes.length;
			if (offset < base || offset > base + bytes.length) return undefined;
			const kept = trimUtf8Tail(bytes.subarray(0, offset - base), this.maxBytes);
			return { text: decoder.decode(kept), truncated: offset > kept.length, offset };
		} catch {
			return undefined;
		}
	}

	async removeJob(conversationId: number, jobId: string): Promise<void> {
		const key = JobLogStore.#key(conversationId, jobId);
		const queue = this.#queues.get(key);
		if (queue) {
			queue.chunks = [];
			queue.chunkBytes = [];
			queue.bytes = 0;
			queue.dropped = false;
			this.#notifyWaiters(queue, false);
		}
		this.#failed.add(key);
		await this.flush(conversationId, jobId);
		this.#queues.delete(key);
		this.#sizes.delete(key);
		this.#ends.delete(key);
		this.#failed.delete(key);
		try {
			await rm(this.pathFor(conversationId, jobId), { force: true });
		} catch {
			// Best-effort cleanup.
		}
	}

	async removeConversation(conversationId: number): Promise<void> {
		const prefix = `${conversationId}:`;
		const waits: Promise<void>[] = [];
		for (const [key, queue] of this.#queues) {
			if (!key.startsWith(prefix)) continue;
			queue.chunks = [];
			queue.chunkBytes = [];
			queue.bytes = 0;
			queue.dropped = false;
			this.#failed.add(key);
			this.#notifyWaiters(queue, false);
			if (queue.draining) waits.push(queue.draining);
		}
		if (waits.length > 0) await Promise.allSettled(waits);
		for (const key of [...this.#queues.keys()]) {
			if (key.startsWith(prefix)) this.#queues.delete(key);
		}
		for (const key of [...this.#sizes.keys()]) {
			if (key.startsWith(prefix)) this.#sizes.delete(key);
		}
		for (const key of [...this.#ends.keys()]) {
			if (key.startsWith(prefix)) this.#ends.delete(key);
		}
		for (const key of [...this.#failed]) {
			if (key.startsWith(prefix)) this.#failed.delete(key);
		}
		const dir = this.conversationDir(conversationId);
		this.#ensuredDirs.delete(dir);
		try {
			await rm(dir, { recursive: true, force: true });
		} catch {
			// Best-effort cleanup.
		}
	}

	#waitForSeq(queue: JobLogQueue, targetSeq: number, maxWaitMs: number, signal?: AbortSignal): Promise<boolean> {
		if (queue.flushedSeq >= targetSeq || !queue.draining) return Promise.resolve(true);
		if (signal?.aborted || maxWaitMs <= 0) return Promise.resolve(false);
		return new Promise((resolve) => {
			let settled = false;
			const finish = (flushed: boolean) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				signal?.removeEventListener("abort", onAbort);
				const idx = queue.waiters.indexOf(waiter);
				if (idx >= 0) queue.waiters.splice(idx, 1);
				resolve(flushed);
			};
			const onAbort = () => finish(false);
			const waiter: SeqWaiter = { targetSeq, resolve: finish };
			queue.waiters.push(waiter);
			const timer = setTimeout(() => finish(false), maxWaitMs);
			timer.unref?.();
			signal?.addEventListener("abort", onAbort, { once: true });
		});
	}

	#notifyWaiters(queue: JobLogQueue, flushed: boolean): void {
		if (queue.waiters.length === 0) return;
		const remaining: SeqWaiter[] = [];
		const ready: SeqWaiter[] = [];
		for (const waiter of queue.waiters) {
			if (!flushed || waiter.targetSeq <= queue.flushedSeq) ready.push(waiter);
			else remaining.push(waiter);
		}
		queue.waiters = remaining;
		for (const waiter of ready) waiter.resolve(flushed);
	}

	async #drain(key: string, conversationId: number, jobId: string, queue: JobLogQueue): Promise<void> {
		const filePath = this.pathFor(conversationId, jobId);
		try {
			while (queue.chunks.length > 0 && !this.#failed.has(key)) {
				const batch = queue.chunks.join("");
				const batchBytes = queue.bytes;
				const batchSeq = queue.seq;
				const batchEnd = this.#ends.get(key)!;
				const dropped = queue.dropped;
				queue.chunks = [];
				queue.chunkBytes = [];
				queue.bytes = 0;
				queue.dropped = false;
				try {
					const dir = dirname(filePath);
					if (!this.#ensuredDirs.has(dir)) {
						await mkdir(dir, { recursive: true });
						this.#ensuredDirs.add(dir);
					}
					const nextSize = (this.#sizes.get(key) ?? 0) + batchBytes;
					if (dropped || batchBytes > this.maxBytes) {
						await this.#replaceTail(key, filePath, Buffer.from(batch), batchEnd);
					} else if (nextSize > this.#trimThreshold) {
						const { bytes } = unpack(await readFile(filePath));
						await this.#replaceTail(key, filePath, Buffer.concat([bytes, Buffer.from(batch)]), batchEnd);
					} else {
						await appendFile(filePath, batch, "utf8");
						this.#sizes.set(key, nextSize);
					}
					queue.flushedSeq = batchSeq;
					this.#notifyWaiters(queue, true);
				} catch {
					// Mark disk copy unreliable, drop pending bytes, and best-effort remove any stale partial file
					// so a later restart cannot trust incomplete disk output.
					this.#failed.add(key);
					this.#sizes.delete(key);
					queue.chunks = [];
					queue.chunkBytes = [];
					queue.bytes = 0;
					queue.dropped = false;
					this.#notifyWaiters(queue, false);
					try {
						await rm(filePath, { force: true });
					} catch {
						// Best-effort removal; callers also verify disk logs against persisted job tails.
					}
					break;
				}
			}
		} finally {
			queue.draining = undefined;
			if (queue.chunks.length > 0 && !this.#failed.has(key)) {
				queue.draining = this.#drain(key, conversationId, jobId, queue);
			} else {
				this.#notifyWaiters(queue, !this.#failed.has(key));
				if (this.#queues.get(key) === queue) {
					this.#queues.delete(key);
				}
			}
		}
	}
}
