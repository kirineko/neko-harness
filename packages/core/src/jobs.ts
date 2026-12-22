import { resolve } from "node:path";
import vm from "node:vm";
import { defineDoc } from "@earendil-works/pi-durable";

export const JOB_LIMITS = {
	/** Running jobs per session. */
	maxRunning: 4,
	/** Terminal jobs kept in the list; older ones are pruned. */
	keepTerminal: 20,
	/** `start` waits this long for an early exit before returning. */
	startWindowMs: 2000,
	/** Retained output tail, in memory and in the final persisted record. */
	tailBytes: 64 * 1024,
	tailLines: 1000,
	/** Bounded per-job log file kept on disk for full search beyond the 64 KiB memory tail. */
	logFileBytes: 4 * 1024 * 1024,
	/** Max time a disk-log read waits for queued writes before falling back to the memory tail. */
	logReadWaitMs: 250,
	/** Output tail included in the completion report. */
	reportBytes: 4 * 1024,
	reportLines: 40,
	/** One `output` read, for tools and frontends. */
	readBytes: 64 * 1024,
	titleChars: 200,
	commandBytes: 32 * 1024,
	patternChars: 500,
	regexTimeoutMs: 250,
	/** The longest timeout a job may request. */
	maxTimeoutSeconds: 7 * 24 * 3600,
	/** The longest an `output` call may wait for new output or the end of a job. */
	maxWaitSeconds: 60,
	/** The longest a client `jobOutput` RPC may long-poll for new output or completion. */
	maxLongPollMs: 25_000,
	/** Default coalescing window for combining rapid main-session job completion reports. */
	reportCoalesceMs: 300,
} as const;

export type JobStatus = "running" | "exited" | "failed" | "stopped" | "lost";
export type JobReason = "timeout" | "spawn-error" | "restart" | "aborted" | "connection-lost";

/** Who asked for the stop; decides whether the session is told. Only `user` is reported. */
export type JobStopOrigin = "model" | "user" | "archive";

export type JobRecord = {
	roundId?: number;
	/** When true on a coder-owned job, normal round completion transfers ownership to the parent session instead of stopping it. */
	handoff?: boolean;
	jobId: string;
	title: string;
	command: string;
	cwd: string;
	status: JobStatus;
	startedAt: number;
	endedAt: number | null;
	exitCode: number | null;
	reason?: JobReason;
	timeoutSeconds?: number;
	stopOrigin?: JobStopOrigin;
	runnerId: number;
	/** The final output tail, kept when the job reaches a terminal state. */
	tail?: string;
	/** Cumulative UTF-8 bytes the job ever wrote; `tail` ends at this offset. */
	totalBytes?: number;
	reporterId?: number;
};

export type PendingJobReport = {
	jobId: string;
	text: string;
	status: JobStatus;
	exitCode: number | null;
};

export type JobsState = {
	next: number;
	items: JobRecord[];
	/** Coalesced main-session completion reports waiting for the batch reporter commit. */
	pendingReports?: PendingJobReport[];
	/** Active batch reporter task id while a coalescing window is open. */
	pendingReporterId?: number;
};

/** Session-level job list; forks start empty, as a process does not belong to a copy of the transcript. */
export const JobsDoc = defineDoc<JobsState>({
	kind: "app.neko.jobs",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ next: 1, items: [] }),
});

/** What frontends see in lists: no output body and no internal task ids. */
export type JobSummary = Omit<JobRecord, "tail" | "totalBytes" | "runnerId" | "reporterId" | "stopOrigin"> & {
	/** Cumulative output bytes known so far; running jobs report it as of the last read. */
	outputBytes: number;
};

export const summarizeJobRecord = (job: JobRecord, outputBytes = job.totalBytes ?? 0): JobSummary => {
	const {
		tail: _tail,
		totalBytes: _total,
		runnerId: _runner,
		reporterId: _reporter,
		stopOrigin: _origin,
		...rest
	} = job;
	return { ...rest, outputBytes };
};

export const isTerminalJob = (status: JobStatus) => status !== "running";

/** Resolve an optional `job start` cwd against the session's base working directory. */
export function resolveJobCwd(rawCwd: unknown, baseCwd: string): string {
	if (rawCwd === undefined) return baseCwd;
	if (typeof rawCwd !== "string" || !rawCwd.trim())
		throw new Error("Invalid job arguments: cwd must be a nonempty string.");
	const trimmed = rawCwd.trim();
	return baseCwd ? resolve(baseCwd, trimmed) : resolve(trimmed);
}

/** Compile a user/model-supplied regex string for `waitFor` or `pattern`. */
export function compileJobPattern(raw: unknown, name: string): RegExp {
	if (typeof raw !== "string" || !raw) throw new Error(`Invalid job arguments: ${name} must be a nonempty string.`);
	if (raw.length > JOB_LIMITS.patternChars)
		throw new Error(`Invalid job arguments: ${name} is too long (max ${JOB_LIMITS.patternChars} characters).`);
	try {
		return new RegExp(raw);
	} catch (error) {
		throw new Error(
			`Invalid job arguments: ${name} is not a valid regular expression (${error instanceof Error ? error.message : String(error)}).`,
		);
	}
}

const REGEX_TEST_SCRIPT = new vm.Script("new RegExp(source, flags).test(input)");

const REGEX_FILTER_SCRIPT = new vm.Script(`(() => {
	const re = new RegExp(source, flags);
	const kept = [];
	for (let i = 0; i < lines.length; i++) {
		if (re.test(lines[i])) kept.push(lines[i]);
	}
	return kept;
})()`);

function runBoundedRegex<T>(script: vm.Script, sandbox: Record<string, unknown>, timeoutMs: number): T {
	const ctx = vm.createContext(sandbox);
	try {
		return script.runInContext(ctx, { timeout: timeoutMs }) as T;
	} catch (error) {
		if ((error as { code?: string })?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
			throw new Error(`Job output pattern matching timed out after ${timeoutMs}ms; simplify the regular expression.`);
		}
		throw error;
	}
}

/** Test a compiled regex against text under a hard V8 execution timeout to prevent ReDoS stalls. */
export function testJobPattern(pattern: RegExp, text: string, timeoutMs: number = JOB_LIMITS.regexTimeoutMs): boolean {
	if (!text)
		return runBoundedRegex<boolean>(
			REGEX_TEST_SCRIPT,
			{ source: pattern.source, flags: pattern.flags, input: "" },
			timeoutMs,
		);
	return runBoundedRegex<boolean>(
		REGEX_TEST_SCRIPT,
		{ source: pattern.source, flags: pattern.flags, input: text },
		timeoutMs,
	);
}

/** Filter lines by optional regex (under a hard execution timeout) and/or keep only the last N lines. */
export function filterJobLines(
	text: string,
	options: { pattern?: RegExp; tailLines?: number; timeoutMs?: number },
): string {
	if (!text) return "";
	const trailingNewline = text.endsWith("\n");
	let lines = trailingNewline ? text.slice(0, -1).split("\n") : text.split("\n");
	if (options.pattern) {
		const timeoutMs = options.timeoutMs ?? JOB_LIMITS.regexTimeoutMs;
		lines = runBoundedRegex<string[]>(
			REGEX_FILTER_SCRIPT,
			{ source: options.pattern.source, flags: options.pattern.flags, lines },
			timeoutMs,
		);
	}
	if (options.tailLines !== undefined) {
		if (options.tailLines <= 0) return "";
		if (lines.length > options.tailLines) lines = lines.slice(lines.length - options.tailLines);
	}
	if (lines.length === 0) return "";
	return trailingNewline ? `${lines.join("\n")}\n` : lines.join("\n");
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const byteLength = (text: string) => encoder.encode(text).length;

/** Cut `text` to its last `maxBytes` bytes without splitting a character, and to its last `maxLines` lines. */
export function tailOf(text: string, maxBytes: number, maxLines: number): string {
	let bytes = encoder.encode(text);
	if (bytes.length > maxBytes) {
		let start = bytes.length - maxBytes;
		while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
		bytes = bytes.subarray(start);
		text = decoder.decode(bytes);
	}
	let index = text.length;
	let seen = 0;
	// A trailing newline ends the last line; it does not start another one.
	if (text.endsWith("\n")) index--;
	while (index > 0) {
		const found = text.lastIndexOf("\n", index - 1);
		if (found < 0) break;
		if (++seen >= maxLines) return text.slice(found + 1);
		index = found;
	}
	return text;
}

export type JobOutputRead = {
	text: string;
	/** Pass this as `since` next time. */
	offset: number;
	/** Earlier output in range was dropped; `dropped` bytes were skipped before `text`. */
	truncated: boolean;
	dropped: number;
};

/** Output tail of one job with cumulative byte offsets, so readers resume without gaps or repeats. */
export class OutputBuffer {
	#chunks: string[] = [];
	#bytes = 0;
	#total = 0;
	#cachedText: string | null = null;
	#cachedBytes: Uint8Array | null = null;
	readonly #maxBytes: number;
	readonly #maxLines: number;
	#waiters = new Set<() => void>();

	constructor(maxBytes: number = JOB_LIMITS.tailBytes, maxLines: number = JOB_LIMITS.tailLines) {
		this.#maxBytes = maxBytes;
		this.#maxLines = maxLines;
	}

	static fromTail(tail: string, totalBytes: number): OutputBuffer {
		const buffer = new OutputBuffer();
		const encoded = encoder.encode(tail);
		buffer.#chunks = [tail];
		buffer.#bytes = encoded.length;
		buffer.#total = totalBytes;
		buffer.#cachedText = tail;
		buffer.#cachedBytes = encoded;
		return buffer;
	}

	get totalBytes() {
		return this.#total;
	}

	append(text: string) {
		if (!text) return;
		const size = byteLength(text);
		this.#total += size;
		this.#bytes += size;
		this.#chunks.push(text);
		this.#cachedText = null;
		this.#cachedBytes = null;
		for (const wake of [...this.#waiters]) wake();
		// Trimming is lazy so a chatty process does not recopy the tail per chunk; reads always trim first.
		if (this.#bytes > this.#maxBytes * 2) this.#trim();
	}

	/** Resolves with the next appended output, or when `signal` aborts. */
	next(signal?: AbortSignal): Promise<void> {
		return new Promise((resolve) => {
			const done = () => {
				this.#waiters.delete(done);
				signal?.removeEventListener("abort", done);
				resolve();
			};
			this.#waiters.add(done);
			if (signal?.aborted) done();
			else signal?.addEventListener("abort", done, { once: true });
		});
	}

	#trim() {
		if (this.#cachedText !== null && this.#cachedBytes !== null) return this.#cachedText;
		const text = tailOf(this.#chunks.join(""), this.#maxBytes, this.#maxLines);
		const encoded = encoder.encode(text);
		this.#chunks = [text];
		this.#bytes = encoded.length;
		this.#cachedText = text;
		this.#cachedBytes = encoded;
		return text;
	}

	/** The retained tail. */
	tail(): string {
		return this.#trim();
	}

	read(since?: number, maxBytes: number = JOB_LIMITS.readBytes): JobOutputRead {
		this.#trim();
		const all = this.#cachedBytes!;
		const start = this.#total - this.#bytes;
		let begin = since === undefined ? start : Math.min(Math.max(since, start), this.#total);
		let bytes = all.subarray(begin - start);
		// Over the per-read cap, or a resume point inside a character: keep the newest whole characters.
		let cut = Math.max(0, bytes.length - maxBytes);
		while (cut < bytes.length && (bytes[cut]! & 0xc0) === 0x80) cut++;
		begin += cut;
		bytes = bytes.subarray(cut);
		const dropped = Math.max(0, begin - (since ?? 0));
		return { text: decoder.decode(bytes), offset: this.#total, truncated: dropped > 0, dropped };
	}
}

/** The lines of a report-sized tail. */
export const reportTail = (text: string) => tailOf(text, JOB_LIMITS.reportBytes, JOB_LIMITS.reportLines);
