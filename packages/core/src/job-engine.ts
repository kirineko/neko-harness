import { stat } from "node:fs/promises";
import { type Context, withAbortSignal } from "@earendil-works/chord/context";
import { StringEnum } from "@earendil-works/pi-ai";
import {
	type ConversationId,
	defineExtension,
	defineTask,
	defineTool,
	type Extension,
	LiveDoc,
	type ToolExecutionApi,
	type Tx,
} from "@earendil-works/pi-durable";
import type { ExecutionError } from "@earendil-works/pi-durable/env";
import { bool, int, num, obj, opt, str } from "@earendil-works/pi-schema";
import { type JobReportMeta, NekoInput } from "./input.ts";
import { JobLogStore } from "./job-logs.ts";
import {
	compileJobPattern,
	filterJobLines,
	isTerminalJob,
	JOB_LIMITS,
	type JobOutputRead,
	type JobReason,
	type JobRecord,
	type JobStatus,
	type JobStopOrigin,
	type JobSummary,
	JobsDoc,
	type JobsState,
	OutputBuffer,
	type PendingJobReport,
	reportTail,
	resolveJobCwd,
	summarizeJobRecord,
	tailOf,
	testJobPattern,
} from "./jobs.ts";
import { activeRound, DelegationsDoc, SubagentDoc, SubagentsDoc } from "./subagents.ts";
import { CommandResultUnknownError } from "./workspace-files.ts";

type RunnerInput = { jobId: string; command: string; cwd: string; timeoutSeconds?: number };
type RunnerState = { phase: "start" } | { phase: "exec" };

type ReporterInput =
	| { batch: true }
	| { batch?: false; roundId?: number; jobId: string; text: string; status: JobStatus; exitCode: number | null };

/** Commit and read access for one conversation's jobs, from a tool call or from the host. */
export type JobIo = {
	commit<T>(change: (tx: Tx) => T | Promise<T>): Promise<T>;
	state(): Promise<JobsState | undefined>;
};

export type RoundFinishOutcome = "completed" | "failed" | "aborted";

/** Doc items may be tracked proxies; commit results must be plain data. */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

class JobEntry {
	readonly controller = new AbortController();
	readonly buffer = new OutputBuffer();

	/** True while `start` still waits for an early exit; an exit then is part of the start result, not a report. */
	windowOpen = false;

	/** Set synchronously with the decision not to report, so `start` knows to wait for that exit. */
	suppressReport = false;
	shellExit?: ExecutionError["exited"];
	readonly exited: Promise<void>;
	#resolve!: () => void;

	constructor() {
		this.exited = new Promise((resolve) => {
			this.#resolve = resolve;
		});
	}

	finish() {
		this.#resolve();
	}
}

/** Processes live in memory only: a restart loses them, and no job command is ever re-run. */
export class JobRegistry {
	#entries = new Map<string, JobEntry>();

	static key(conversationId: number, jobId: string) {
		return `${conversationId}:${jobId}`;
	}

	ensure(conversationId: number, jobId: string): JobEntry {
		const key = JobRegistry.key(conversationId, jobId);
		let entry = this.#entries.get(key);
		if (!entry) {
			entry = new JobEntry();
			this.#entries.set(key, entry);
		}
		return entry;
	}

	get(conversationId: number, jobId: string) {
		return this.#entries.get(JobRegistry.key(conversationId, jobId));
	}

	delete(conversationId: number, jobId: string) {
		this.#entries.delete(JobRegistry.key(conversationId, jobId));
	}

	abortAll() {
		for (const entry of this.#entries.values()) entry.controller.abort();
	}

	abortConversation(conversationId: number) {
		for (const [key, entry] of this.#entries) if (key.startsWith(`${conversationId}:`)) entry.controller.abort();
	}
}

type Outcome = {
	status: Exclude<JobStatus, "running">;
	exitCode: number | null;
	reason?: JobReason;
	shellExit?: ExecutionError["exited"];
};
type Tail = { text: string; totalBytes: number };

const statusWord: Record<JobStatus, string> = {
	running: "running",
	exited: "exited",
	failed: "failed",
	stopped: "stopped",
	lost: "lost",
};

const describe = (job: JobRecord, shellExit?: ExecutionError["exited"]) => {
	const parts: string[] = [statusWord[job.status]];
	if (job.exitCode !== null) parts.push(`exit code ${job.exitCode}`);
	if (job.reason === "timeout") {
		parts.push(`timed out after ${job.timeoutSeconds} seconds`);
		if (shellExit)
			parts.push(
				`shell exited with code ${shellExit.exitCode} after ${Math.round(shellExit.afterMs)} ms while background processes kept the output open`,
			);
	}
	if (job.reason === "spawn-error") parts.push("could not start");
	if (job.reason === "restart") parts.push("the process was lost when the gateway restarted and was not re-run");
	if (job.reason === "connection-lost")
		parts.push("the command helper connection was lost, so the result is unknown and it was not re-run");
	return parts.join(", ");
};

function reportText(job: JobRecord, tail: string, shellExit?: ExecutionError["exited"]): string {
	const body = reportTail(tail);
	return [
		`[Background job ${job.jobId} "${job.title}" ${describe(job, shellExit)}]`,
		`Command: ${job.command}`,
		body
			? `Last output (use the job tool's output action with jobId "${job.jobId}" for more):\n${body}`
			: "It produced no output.",
	].join("\n");
}

function buildMainReportPayload(batch: readonly PendingJobReport[]) {
	const sorted = [...batch].sort((a, b) => a.jobId.localeCompare(b.jobId, undefined, { numeric: true }));
	if (sorted.length === 1) {
		const single = sorted[0]!;
		return {
			requestId: `job-report:${single.jobId}`,
			content: single.text,
			jobReport: { jobId: single.jobId, status: single.status, exitCode: single.exitCode } as JobReportMeta & {
				items?: JobReportMeta[];
			},
		};
	}
	const items: JobReportMeta[] = sorted.map(({ jobId, status, exitCode }) => ({ jobId, status, exitCode }));
	const first = items[0]!;
	return {
		requestId: `job-report:${sorted.map((item) => item.jobId).join(",")}`,
		content: sorted.map((item) => item.text).join("\n\n"),
		jobReport: {
			jobId: first.jobId,
			status: first.status,
			exitCode: first.exitCode,
			items,
		},
	};
}

/** Settle in `tx`; returns the record and pruned jobIds, or `undefined` when already terminal. */
async function settleJob(
	tx: Tx,
	conversationId: ConversationId,
	jobId: string,
	outcome: Outcome,
	tail: Tail,
	quiet: boolean,
	reporter: ReturnType<typeof createReporter>,
	coalesceMs: number,
): Promise<{ job: JobRecord; droppedIds: string[] } | undefined> {
	const state = await tx.doc(JobsDoc, conversationId);
	const job = state.items.find((item) => item.jobId === jobId);
	if (!job || isTerminalJob(job.status)) return undefined;
	job.status = outcome.status;
	job.exitCode = outcome.exitCode;
	if (outcome.reason) job.reason = outcome.reason;
	job.endedAt = Date.now();
	job.tail = tail.text;
	job.totalBytes = tail.totalBytes;
	delete job.handoff;
	// A user stop is reported because the model may not know; the model's own stop and an archive are not.
	if (!quiet && (job.status !== "stopped" || job.stopOrigin === "user")) {
		const text = reportText(job, tail.text, outcome.shellExit);
		if (job.roundId || coalesceMs <= 0) {
			job.reporterId = await tx.createTask(
				reporter,
				{
					...(job.roundId ? { roundId: job.roundId } : {}),
					jobId,
					text,
					status: job.status,
					exitCode: job.exitCode,
				},
				{ ownership: { kind: "conversation" }, conversationId, background: true },
			);
		} else {
			state.pendingReports ??= [];
			if (!state.pendingReports.some((item) => item.jobId === jobId)) {
				state.pendingReports.push({ jobId, text, status: job.status, exitCode: job.exitCode });
			}
			if (state.pendingReporterId === undefined) {
				state.pendingReporterId = await tx.createTask(
					reporter,
					{ batch: true },
					{ ownership: { kind: "conversation" }, conversationId, background: true },
				);
			}
			job.reporterId = state.pendingReporterId;
		}
	}
	const droppedIds: string[] = [];
	const terminal = state.items.filter((item) => isTerminalJob(item.status));
	if (terminal.length > JOB_LIMITS.keepTerminal) {
		const drop = new Set(
			terminal
				.sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
				.slice(0, terminal.length - JOB_LIMITS.keepTerminal)
				.map((item) => item.jobId),
		);
		droppedIds.push(...drop);
		state.items = state.items.filter((item) => !drop.has(item.jobId));
	}
	return { job, droppedIds };
}

const CODER_DELIVERY_WAIT_MS = 2000;
const CODER_DELIVERY_STEP_MS = 40;

function createReporter(coalesceMs: number) {
	return defineTask<ReporterInput, { phase: "report" }, null>({
		name: "app.neko.job-reporter",
		version: 1,
		initial: () => ({ phase: "report" }),
		phases: {
			report: async (task, runtime, ctx) => {
				if (task.input.batch) {
					if (coalesceMs > 0) await delay(coalesceMs, ctx.abortSignal);
					if (ctx.abortSignal?.aborted) return;
					const target = (await runtime.conversation(runtime.conversationId, ctx))!;
					await runtime.commit(async (tx) => {
						const state = await tx.doc(JobsDoc, runtime.conversationId);
						const batch = state.pendingReports?.splice(0) ?? [];
						delete state.pendingReporterId;
						if (batch.length > 0) {
							const payload = buildMainReportPayload(batch);
							await target.admit(tx, {
								type: "input",
								content: payload.content,
								whenBusy: "followUp",
								requestId: payload.requestId,
								entry: {
									kind: NekoInput.kind,
									data: {
										at: Date.now(),
										prompt: payload.content,
										images: [],
										jobReport: payload.jobReport,
									},
								},
							});
						}
						return { status: "terminal", outcome: { status: "completed", result: null } };
					}, ctx);
					return;
				}
				const single = task.input;
				if (single.roundId) {
					const roundId = single.roundId;
					const deadline = Date.now() + CODER_DELIVERY_WAIT_MS;
					while (!ctx.abortSignal?.aborted) {
						const round = (await runtime.snapshot(DelegationsDoc, runtime.conversationId, ctx))?.items.find(
							(r) => r.taskId === roundId,
						);
						if (!round || !activeRound(round)) break;
						const child = await runtime.conversation(round.childId as ConversationId, ctx);
						if (!child) break;
						let deliveredOrClosed = false;
						await runtime.commit(async (tx) => {
							const current = (await tx.doc(DelegationsDoc, runtime.conversationId)).items.find(
								(r) => r.taskId === round.taskId,
							);
							if (!current || !activeRound(current)) {
								deliveredOrClosed = true;
								return { status: "terminal", outcome: { status: "completed", result: null } };
							}
							if ((await tx.doc(LiveDoc, child.id)).run !== undefined) {
								await child.admit(tx, {
									type: "input",
									content: single.text,
									whenBusy: "steer",
									whenIdle: "reject",
									requestId: `job-report:${single.jobId}`,
									entry: {
										kind: NekoInput.kind,
										data: {
											at: Date.now(),
											prompt: single.text,
											images: [],
											jobReport: {
												jobId: single.jobId,
												status: single.status,
												exitCode: single.exitCode,
											},
										},
									},
								});
								deliveredOrClosed = true;
								return { status: "terminal", outcome: { status: "completed", result: null } };
							}
							return undefined;
						}, ctx);
						if (deliveredOrClosed) return;
						if (Date.now() >= deadline) break;
						await delay(CODER_DELIVERY_STEP_MS, ctx.abortSignal);
					}
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
					return;
				}
				const target = (await runtime.conversation(runtime.conversationId, ctx))!;
				// A repeat returns the first submission, so a job is reported at most once, restarts included.
				await target.submit(
					{
						type: "input",
						content: task.input.text,
						whenBusy: "followUp",
						requestId: `job-report:${task.input.jobId}`,
						entry: {
							kind: NekoInput.kind,
							data: {
								at: Date.now(),
								prompt: task.input.text,
								images: [],
								jobReport: { jobId: task.input.jobId, status: task.input.status, exitCode: task.input.exitCode },
							},
						},
					},
					ctx,
				);
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
			},
		},
		abort: (_task, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
	});
}

const delay = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((resolve) => {
		const timer = setTimeout(done, ms);
		function done() {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		}
		if (signal?.aborted) done();
		else signal?.addEventListener("abort", done, { once: true });
	});

const action = StringEnum(["takeover", "start", "output", "stop", "list"]);

const parameters = obj(
	{
		action,
		roundId: opt(int({ description: "takeover: the active coder roundId that owns the job (shown by list)." })),
		command: opt(str({ description: "start: shell command to run in the target working directory." })),
		title: opt(str({ description: "start: short label shown in the job list." })),
		cwd: opt(str({ description: "start: optional working directory (relative to the session cwd or absolute)." })),
		timeout: opt(num({ description: "start: optional timeout in seconds; no default timeout." })),
		waitSeconds: opt(
			num({
				description: `start/output: wait up to this many seconds (max ${JOB_LIMITS.maxWaitSeconds}). On start, overrides the default 2s early-exit window (0 returns immediately). On output, waits for matching/new output or job completion.`,
			}),
		),
		handoff: opt(
			bool({
				description:
					"start (coder subagent only): when true, normal round completion transfers this running job to the parent session instead of stopping it.",
			}),
		),
		jobId: opt(str({ description: "output/stop/takeover: the job id returned by start or list." })),
		since: opt(int({ description: "output: resume after this byte offset returned by the previous output call." })),
		waitFor: opt(
			str({
				description:
					"output: optional regular expression or text to wait for when waitSeconds > 0 (returns once matched or job ends).",
			}),
		),
		waitExit: opt(
			bool({
				description:
					"output: when true with waitSeconds > 0, wait until the job reaches a terminal state or the timeout expires.",
			}),
		),
		pattern: opt(
			str({
				description:
					"output: optional regular expression to filter returned output lines (searches the bounded disk log when since is omitted).",
			}),
		),
		tailLines: opt(
			int({
				description: "output: optional maximum number of trailing lines to return after any pattern filtering.",
			}),
		),
	},
	{ open: true },
);

const stringField = (value: unknown, name: string) => {
	if (typeof value !== "string" || !value.trim())
		throw new Error(`Invalid job arguments: ${name} must be a nonempty string.`);
	return value;
};

type StartArgs = {
	roundId?: number;
	handoff?: boolean;
	command: string;
	title: string;
	timeoutSeconds?: number;
	waitMs?: number;
};

type OutputOptions = {
	wait?: { ms: number; signal?: AbortSignal };
	waitFor?: RegExp;
	waitExit?: boolean;
	pattern?: RegExp;
	tailLines?: number;
};

type JobAuthGuard = (args: Record<string, unknown>, api: ToolExecutionApi, context: Context) => Promise<void>;

export class JobManager {
	readonly registry = new JobRegistry();
	readonly logStore: JobLogStore | undefined;
	readonly #reporter: ReturnType<typeof createReporter>;
	readonly #runner: ReturnType<typeof defineTask<RunnerInput, RunnerState, { status: JobStatus }>>;
	readonly extension: Extension;

	readonly #startWindowMs: number;
	readonly #reportCoalesceMs: number;
	readonly #stopTimeoutMs: number;
	readonly #assertAuthorized: JobAuthGuard | undefined;

	constructor(
		options: {
			readonly startWindowMs?: number;
			readonly reportCoalesceMs?: number;
			readonly stopTimeoutMs?: number;
			readonly logDir?: string;
			readonly assertAuthorized?: JobAuthGuard;
		} = {},
	) {
		this.#startWindowMs = options.startWindowMs ?? JOB_LIMITS.startWindowMs;
		this.#reportCoalesceMs = options.reportCoalesceMs ?? JOB_LIMITS.reportCoalesceMs;
		this.#stopTimeoutMs = options.stopTimeoutMs ?? 10_000;
		this.logStore = options.logDir ? new JobLogStore(options.logDir) : undefined;
		this.#assertAuthorized = options.assertAuthorized;
		this.#reporter = createReporter(this.#reportCoalesceMs);
		this.#runner = this.#createRunner();
		this.extension = this.#createExtension();
	}

	#closing = false;

	#pruneLogs(conversationId: number, droppedIds: readonly string[]) {
		if (!this.logStore || droppedIds.length === 0) return;
		for (const jobId of droppedIds) void this.logStore.removeJob(conversationId, jobId);
	}

	#createRunner() {
		const registry = this.registry;
		const reporter = this.#reporter;
		const logStore = this.logStore;
		const coalesceMs = this.#reportCoalesceMs;
		return defineTask<RunnerInput, RunnerState, { status: JobStatus }>({
			name: "app.neko.job-runner",
			version: 1,
			initial: () => ({ phase: "start" }),
			phases: {
				// The checkpoint comes before the process: after a restart the task is aborted, never resumed into exec.
				start: (_task, runtime, ctx) =>
					runtime.commit(() => ({ status: "running", checkpoint: { phase: "exec" } }), ctx),
				exec: async (task, runtime, ctx) => {
					const { jobId, command, cwd, timeoutSeconds } = task.input;
					const entry = registry.ensure(runtime.conversationId, jobId);
					let outcome: Outcome;
					try {
						const env = await runtime.env(ctx);
						if (!env) {
							outcome = { status: "failed", exitCode: null, reason: "spawn-error" };
						} else {
							const result = await env.exec(
								command,
								{
									...(cwd ? { cwd } : {}),
									...(timeoutSeconds === undefined ? {} : { timeout: timeoutSeconds }),
									onOutput: (text) => {
										entry.buffer.append(text);
										logStore?.append(runtime.conversationId, jobId, text);
									},
								},
								withAbortSignal(entry.controller.signal, ctx),
							);
							if (result.ok)
								outcome = {
									status: result.value.exitCode === 0 ? "exited" : "failed",
									exitCode: result.value.exitCode,
								};
							else if (result.error.code === "timeout")
								outcome = { status: "failed", exitCode: null, reason: "timeout", shellExit: result.error.exited };
							else if (result.error.code === "aborted")
								outcome = { status: "stopped", exitCode: null, reason: "aborted" };
							else {
								// Surface why nothing ran (e.g. no Git Bash on Windows) in the job output the model reads.
								const msg = `${result.error.message}\n`;
								entry.buffer.append(msg);
								logStore?.append(runtime.conversationId, jobId, msg);
								outcome =
									result.error instanceof CommandResultUnknownError
										? { status: "lost", exitCode: null, reason: "connection-lost" }
										: { status: "failed", exitCode: null, reason: "spawn-error" };
							}
						}
						if (this.#closing) {
							// Shutdown killed the process; stay unsettled so the next open reports the job as lost.
							await new Promise<void>((resolve) => {
								if (!ctx.abortSignal || ctx.abortSignal.aborted) resolve();
								else ctx.abortSignal.addEventListener("abort", () => resolve(), { once: true });
							});
							throw ctx.abortSignal?.reason ?? new Error("Job runner interrupted by shutdown");
						}
						const quiet = entry.windowOpen;
						if (quiet) {
							entry.suppressReport = true;
							entry.shellExit = outcome.shellExit;
						}
						const tail = { text: entry.buffer.tail(), totalBytes: entry.buffer.totalBytes };
						let droppedIds: string[] = [];
						await runtime.commit(async (tx) => {
							const settled = await settleJob(
								tx,
								runtime.conversationId,
								jobId,
								outcome,
								tail,
								quiet,
								reporter,
								coalesceMs,
							);
							if (settled) droppedIds = settled.droppedIds;
							return {
								status: "terminal",
								outcome: { status: "completed", result: { status: settled?.job.status ?? outcome.status } },
							};
						}, ctx);
						if (!droppedIds.includes(jobId)) await logStore?.finalize(runtime.conversationId, jobId);
						this.#pruneLogs(runtime.conversationId, droppedIds);
					} finally {
						registry.delete(runtime.conversationId, jobId);
						entry.finish();
					}
				},
			},
			abort: async (task, runtime, ctx) => {
				const { jobId } = task.input;
				const entry = registry.get(runtime.conversationId, jobId);
				entry?.controller.abort();
				const restart = task.abortReason === "restart";
				// Recover only durable bytes. Do filesystem I/O outside the transaction.
				const recovered = restart && !entry ? await logStore?.readText(runtime.conversationId, jobId) : undefined;
				const outcome: Outcome = restart
					? { status: "lost", exitCode: null, reason: "restart" }
					: { status: "stopped", exitCode: null, reason: "aborted" };
				let droppedIds: string[] = [];
				try {
					await runtime.commit(async (tx) => {
						const known = (await tx.doc(JobsDoc, runtime.conversationId)).items.find((item) => item.jobId === jobId);
						let tail = { text: known?.tail ?? "", totalBytes: known?.totalBytes ?? 0 };
						if (entry) tail = { text: entry.buffer.tail(), totalBytes: entry.buffer.totalBytes };
						else if (recovered && recovered.offset > tail.totalBytes) {
							tail = {
								text: tailOf(recovered.text, JOB_LIMITS.tailBytes, JOB_LIMITS.tailLines),
								totalBytes: recovered.offset,
							};
						}
						const settled = await settleJob(
							tx,
							runtime.conversationId,
							jobId,
							outcome,
							tail,
							false,
							reporter,
							coalesceMs,
						);
						if (settled) droppedIds = settled.droppedIds;
						return { status: "terminal", outcome: { status: "aborted" } };
					}, ctx);
					if (!droppedIds.includes(jobId)) await logStore?.finalize(runtime.conversationId, jobId);
					this.#pruneLogs(runtime.conversationId, droppedIds);
				} finally {
					registry.delete(runtime.conversationId, jobId);
					entry?.finish();
				}
			},
		});
	}

	#createExtension(): Extension {
		return defineExtension({
			name: "neko-jobs",
			tasks: [this.#runner, this.#reporter],
			tools: [
				defineTool({
					name: "job",
					description:
						"Run long-lived commands (dev servers, watchers, long builds) in the background. start: command (optional title, cwd, timeout seconds, waitSeconds to override the 2s early-exit window, and coder-only handoff: true to transfer a service to the parent on normal completion) returns a jobId immediately; the command has no stdin. output: jobId (optional since offset, waitSeconds up to 60, waitFor regex, waitExit, pattern regex, tailLines) reads incremental or filtered output and waits without polling or looping in a script (a script's clock does not advance). stop: jobId terminates the whole process tree. list: show permitted jobs. Parent only: takeover with jobId and roundId before a coder finishes. When a job ends you receive a report; do not poll. At most 4 jobs run at once.",
					parameters,
					replay: "unsafe",
					execute: async (input, api, context) => {
						const args = input as Record<string, unknown>;
						const owner = await api.snapshot(SubagentDoc, api.conversationId, context);
						if (owner?.role && (owner.role !== "coder" || (owner.allowed && !owner.allowed.includes("job"))))
							throw new Error("Only coder subagents can use jobs.");
						const parent = (owner?.parentId ?? api.conversationId) as ConversationId;
						const roundId = owner?.role
							? (await api.snapshot(SubagentsDoc, parent, context))?.items.find((a) => a.childId === api.conversationId)
									?.activeRoundId
							: undefined;
						if (owner?.role && !roundId) throw new Error("Missing active coder round");
						const io: JobIo = {
							commit: (change) => api.commit(change, context),
							state: async () => {
								const state = await api.snapshot(JobsDoc, parent, context);
								return state && roundId ? { ...state, items: state.items.filter((j) => j.roundId === roundId) } : state;
							},
						};
						if (args.action === "takeover") {
							if (roundId) throw new Error("Only parent can take over jobs");
							await takeOverJob(io, parent, stringField(args.jobId, "jobId"), Number(args.roundId));
							return this.#text("Job transferred to parent.");
						}
						const kind = args.action;
						if (kind === "list") return this.#text(this.#listText((await io.state())?.items ?? []));
						if (kind === "output") {
							const jobId = stringField(args.jobId, "jobId");
							const since = args.since;
							if (since !== undefined && (!Number.isInteger(since) || (since as number) < 0))
								throw new Error("Invalid job arguments: since must be a non-negative integer.");
							const waitSeconds = args.waitSeconds;
							if (
								waitSeconds !== undefined &&
								(typeof waitSeconds !== "number" || !Number.isFinite(waitSeconds) || waitSeconds < 0)
							)
								throw new Error("Invalid job arguments: waitSeconds must be a non-negative number of seconds.");
							const waitFor = args.waitFor === undefined ? undefined : compileJobPattern(args.waitFor, "waitFor");
							const waitExit = args.waitExit;
							if (waitExit !== undefined && typeof waitExit !== "boolean")
								throw new Error("Invalid job arguments: waitExit must be a boolean.");
							const pattern = args.pattern === undefined ? undefined : compileJobPattern(args.pattern, "pattern");
							const tailLines = args.tailLines;
							if (tailLines !== undefined && (!Number.isInteger(tailLines) || (tailLines as number) <= 0))
								throw new Error("Invalid job arguments: tailLines must be a positive integer.");
							return this.#text(
								await this.output(io, parent, jobId, since as number | undefined, {
									wait: {
										ms: Math.min(waitSeconds ?? 0, JOB_LIMITS.maxWaitSeconds) * 1000,
										...(context.abortSignal ? { signal: context.abortSignal } : {}),
									},
									...(waitFor ? { waitFor } : {}),
									...(waitExit ? { waitExit } : {}),
									...(pattern ? { pattern } : {}),
									...(tailLines === undefined ? {} : { tailLines: tailLines as number }),
								}),
							);
						}
						if (kind === "stop") {
							const jobId = stringField(args.jobId, "jobId");
							const job = await this.stop(io, parent, jobId, "model", context, roundId ?? undefined);
							if (!isTerminalJob(job.status)) {
								return this.#text(
									`Job ${job.jobId} is still stopping (termination signal sent, but the process tree did not exit within ${Math.round(this.#stopTimeoutMs / 1000)} seconds).`,
								);
							}
							return this.#text(`Job ${job.jobId} ${describe(job)}.`);
						}
						if (kind !== "start") throw new Error("Invalid job arguments: action must be start, output, stop or list.");
						const command = stringField(args.command, "command");
						if (Buffer.byteLength(command) > JOB_LIMITS.commandBytes)
							throw new Error("Invalid job arguments: command is too long.");
						const timeout = args.timeout;
						if (
							timeout !== undefined &&
							(typeof timeout !== "number" ||
								!Number.isFinite(timeout) ||
								timeout <= 0 ||
								timeout > JOB_LIMITS.maxTimeoutSeconds)
						)
							throw new Error("Invalid job arguments: timeout must be a positive number of seconds.");
						const startWait = args.waitSeconds;
						if (
							startWait !== undefined &&
							(typeof startWait !== "number" ||
								!Number.isFinite(startWait) ||
								startWait < 0 ||
								startWait > JOB_LIMITS.maxWaitSeconds)
						)
							throw new Error(
								`Invalid job arguments: waitSeconds must be between 0 and ${JOB_LIMITS.maxWaitSeconds} seconds.`,
							);
						const handoff = args.handoff;
						if (handoff !== undefined && typeof handoff !== "boolean")
							throw new Error("Invalid job arguments: handoff must be a boolean.");
						if (handoff && !roundId)
							throw new Error("Invalid job arguments: handoff can only be used by coder subagents.");
						const agent = await api.agent(context);
						const resolvedCwd = resolveJobCwd(args.cwd, agent.cwd ?? "");
						if (args.cwd !== undefined) {
							try {
								const info = await stat(resolvedCwd);
								if (!info.isDirectory())
									throw new Error(`Invalid job arguments: cwd "${resolvedCwd}" is not a directory.`);
							} catch (error) {
								if (error instanceof Error && error.message.startsWith("Invalid job arguments:")) throw error;
								throw new Error(`Invalid job arguments: cwd "${resolvedCwd}" does not exist.`);
							}
						}
						const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : command;
						if (this.#assertAuthorized) await this.#assertAuthorized(args, api, context);
						return this.#text(
							await this.start(
								io,
								parent,
								resolvedCwd,
								{
									command,
									...(roundId ? { roundId } : {}),
									...(handoff ? { handoff: true } : {}),
									title: title.slice(0, JOB_LIMITS.titleChars),
									...(timeout === undefined ? {} : { timeoutSeconds: timeout as number }),
									...(startWait === undefined ? {} : { waitMs: (startWait as number) * 1000 }),
								},
								context,
							),
						);
					},
				}),
			],
		});
	}

	#text(text: string) {
		return { output: [{ type: "text" as const, text }] };
	}

	#listText(items: JobRecord[]) {
		if (!items.length) return "No jobs.";
		return items
			.map(
				(job) =>
					`${job.jobId}${job.roundId ? ` (round ${job.roundId}${job.handoff ? ", handoff" : ""})` : ""} [${describe(job)}] "${job.title}" — ${job.command}`,
			)
			.join("\n");
	}

	async #allocateAndLaunch(
		io: JobIo,
		conversationId: ConversationId,
		cwd: string,
		args: StartArgs,
		openWindow: boolean,
	) {
		let allocated: string | undefined;
		let entry: JobEntry | undefined;
		try {
			const created = await io.commit(async (tx) => {
				const state = await tx.doc(JobsDoc, conversationId);
				const running = state.items.filter((item) => item.status === "running");
				if (running.length >= JOB_LIMITS.maxRunning) {
					const active = running
						.map((item) => `${item.jobId}${item.roundId ? ` (round ${item.roundId})` : ""} "${item.title}"`)
						.join(", ");
					throw new Error(
						`Too many running jobs (limit ${JOB_LIMITS.maxRunning}): ${active}. Stop one with the job tool's stop action first.`,
					);
				}
				const jobId = `job-${state.next++}`;
				if (
					args.roundId &&
					!(await tx.doc(DelegationsDoc, conversationId)).items.some((r) => r.taskId === args.roundId && activeRound(r))
				)
					throw new Error("Inactive round");
				const record: JobRecord = {
					...(args.roundId ? { roundId: args.roundId } : {}),
					...(args.roundId && args.handoff ? { handoff: true } : {}),
					jobId,
					title: args.title,
					command: args.command,
					cwd,
					status: "running",
					startedAt: Date.now(),
					endedAt: null,
					exitCode: null,
					...(args.timeoutSeconds === undefined ? {} : { timeoutSeconds: args.timeoutSeconds }),
					runnerId: 0,
				};
				// Open the window before the runner can exist, so an instant exit is never mistaken for a late one.
				allocated = jobId;
				entry = this.registry.ensure(conversationId, jobId);
				entry.windowOpen = openWindow;
				record.runnerId = await tx.createTask(
					this.#runner,
					{
						jobId,
						command: args.command,
						cwd,
						...(args.timeoutSeconds === undefined ? {} : { timeoutSeconds: args.timeoutSeconds }),
					},
					{ ownership: { kind: "conversation" }, conversationId, background: true, abandonOnRestart: true },
				);
				state.items.push(record);
				return plain(record);
			});
			return { created, entry: entry! };
		} catch (error) {
			if (allocated) this.registry.delete(conversationId, allocated);
			throw error;
		}
	}

	async start(io: JobIo, conversationId: ConversationId, cwd: string, args: StartArgs, context: Context) {
		const windowMs = args.waitMs ?? this.#startWindowMs;
		const { created, entry: live } = await this.#allocateAndLaunch(io, conversationId, cwd, args, windowMs > 0);
		if (windowMs > 0) {
			await Promise.race([live.exited, delay(windowMs, context.abortSignal)]);
		}
		live.windowOpen = false;
		if (live.suppressReport) await live.exited;
		const job = (await io.state())?.items.find((item) => item.jobId === created.jobId) ?? created;
		const read = live.buffer.read();
		return this.#render(job, read.text, read.offset, read.dropped, { shellExit: live.shellExit });
	}

	/** Explicitly restart an existing terminal/lost job under a fresh jobId owned by the parent session. */
	async restart(io: JobIo, conversationId: ConversationId, jobId: string): Promise<JobSummary> {
		const source = await this.#find(io, jobId);
		if (!isTerminalJob(source.status)) throw new Error(`Job ${jobId} is still running.`);
		const { created } = await this.#allocateAndLaunch(
			io,
			conversationId,
			source.cwd,
			{
				command: source.command,
				title: source.title,
				...(source.timeoutSeconds === undefined ? {} : { timeoutSeconds: source.timeoutSeconds }),
			},
			false,
		);
		return summarizeJobRecord(created, 0);
	}

	#render(
		job: JobRecord,
		text: string,
		offset: number,
		dropped: number,
		{ filtered, shellExit }: { filtered?: boolean; shellExit?: ExecutionError["exited"] } = {},
	) {
		const lines = [`Job ${job.jobId} ${describe(job, shellExit)}.`, `Title: ${job.title}`, `Command: ${job.command}`];
		if (job.cwd) lines.push(`Cwd: ${job.cwd}`);
		if (dropped > 0) lines.push(`(${dropped} bytes of earlier output were dropped)`);
		lines.push(
			text
				? `Output (next offset ${offset}):\n${text}`
				: filtered
					? `No matching output (next offset ${offset}).`
					: `No new output (next offset ${offset}).`,
		);
		return lines.join("\n");
	}

	/**
	 * With `wait`, a running job is awaited until:
	 * - `waitExit`: it reaches a terminal state;
	 * - `waitFor`: its output in range matches the pattern (or it ends);
	 * - default: any new output arrives (or it ends);
	 * or the wait budget expires.
	 */
	async output(io: JobIo, conversationId: ConversationId, jobId: string, since?: number, options?: OutputOptions) {
		const wait = options?.wait;
		const waitFor = options?.waitFor;
		const waitExit = options?.waitExit === true;
		const pattern = options?.pattern;
		const tailLines = options?.tailLines;

		let job = await this.#find(io, jobId);
		let output = this.read(conversationId, job, since);
		const entry = this.registry.get(conversationId, jobId);

		const isSatisfied = (currentJob: JobRecord, currentOutput: JobOutputRead) => {
			if (isTerminalJob(currentJob.status)) return true;
			if (waitExit) return false;
			if (waitFor) return testJobPattern(waitFor, currentOutput.text);
			return currentOutput.text.length > 0;
		};

		if (wait && wait.ms > 0 && entry && !isSatisfied(job, output)) {
			const deadline = Date.now() + wait.ms;
			while (!isSatisfied(job, output)) {
				const remaining = deadline - Date.now();
				if (remaining <= 0 || wait.signal?.aborted) break;
				const over = new AbortController();
				const signal = wait.signal ? AbortSignal.any([wait.signal, over.signal]) : over.signal;
				try {
					await Promise.race([entry.exited, entry.buffer.next(signal), delay(remaining, signal)]);
				} finally {
					over.abort();
				}
				job = await this.#find(io, jobId);
				output = this.read(conversationId, job, since);
			}
		}

		if (pattern || tailLines !== undefined) {
			let sourceText = output.text;
			let dropped = output.dropped;
			if (since === undefined && this.logStore) {
				const disk = await this.logStore.readText(conversationId, jobId, {
					endOffset: output.offset,
					...(wait?.signal ? { signal: wait.signal } : {}),
				});
				// A rotation may have discarded part of this snapshot while we waited.
				// Prefer disk only when it contains the entire authoritative tail.
				if (disk?.text.endsWith(output.text)) {
					sourceText = disk.text;
					dropped = disk.offset - Buffer.byteLength(sourceText, "utf8");
				}
			}
			const filtered = filterJobLines(sourceText, {
				...(pattern ? { pattern } : {}),
				...(tailLines === undefined ? {} : { tailLines }),
			});
			const bounded = tailOf(filtered, JOB_LIMITS.readBytes, Number.MAX_SAFE_INTEGER);
			if (bounded.length < filtered.length) {
				dropped += Buffer.byteLength(filtered, "utf8") - Buffer.byteLength(bounded, "utf8");
			}
			return this.#render(job, bounded, output.offset, dropped, { filtered: Boolean(pattern) });
		}

		return this.#render(job, output.text, output.offset, output.dropped);
	}

	async readOutput(
		io: JobIo,
		conversationId: ConversationId,
		jobId: string,
		since?: number,
		wait?: { ms: number; signal?: AbortSignal },
	) {
		let job = await this.#find(io, jobId);
		let output = this.read(conversationId, job, since);
		if (wait && wait.ms > 0 && !isTerminalJob(job.status) && !output.text && !output.truncated) {
			const entry = this.registry.get(conversationId, jobId);
			if (entry) {
				const waitMs = Math.min(wait.ms, JOB_LIMITS.maxLongPollMs);
				const over = new AbortController();
				const signal = wait.signal ? AbortSignal.any([wait.signal, over.signal]) : over.signal;
				try {
					await Promise.race([entry.exited, entry.buffer.next(signal), delay(waitMs, signal)]);
				} finally {
					over.abort();
				}
				job = await this.#find(io, jobId);
				output = this.read(conversationId, job, since);
			}
		}
		return { job: summarizeJobRecord(job, output.offset), output };
	}

	async #find(io: JobIo, jobId: string) {
		const job = (await io.state())?.items.find((item) => item.jobId === jobId);
		if (!job) throw new Error(`Unknown job ${jobId}.`);
		return job;
	}

	async list(io: JobIo, conversationId: ConversationId): Promise<JobSummary[]> {
		return ((await io.state())?.items ?? []).map((job) =>
			summarizeJobRecord(job, this.registry.get(conversationId, job.jobId)?.buffer.totalBytes ?? job.totalBytes ?? 0),
		);
	}

	/** Live output while running, the persisted tail after. */
	read(conversationId: ConversationId, job: JobRecord, since?: number) {
		const entry = isTerminalJob(job.status) ? undefined : this.registry.get(conversationId, job.jobId);
		return (entry?.buffer ?? OutputBuffer.fromTail(job.tail ?? "", job.totalBytes ?? 0)).read(since);
	}

	/** Stop one job, only that run; an already ended job is returned as it is. */
	async stop(
		io: JobIo,
		conversationId: ConversationId,
		jobId: string,
		origin: JobStopOrigin,
		context?: Context,
		roundId?: number,
	) {
		// The live entry stays outside the commit result, which is structured-cloned.
		let live: JobEntry | undefined;
		let droppedIds: string[] = [];
		const found = await io.commit(async (tx) => {
			live = undefined;
			droppedIds = [];
			const job = (await tx.doc(JobsDoc, conversationId)).items.find((item) => item.jobId === jobId);
			if (!job || (roundId && job.roundId !== roundId)) throw new Error(`Unknown job ${jobId}.`);
			if (isTerminalJob(job.status)) return { job: plain(job) };
			job.stopOrigin ??= origin;
			live = this.registry.get(conversationId, jobId);
			if (live) return { job: plain(job) };
			// No process behind a running record: nothing can settle it later, so settle it here.
			const settled = await settleJob(
				tx,
				conversationId,
				jobId,
				{ status: "stopped", exitCode: null },
				{ text: job.tail ?? "", totalBytes: job.totalBytes ?? 0 },
				false,
				this.#reporter,
				this.#reportCoalesceMs,
			);
			if (settled) droppedIds = settled.droppedIds;
			return { job: plain(settled?.job ?? job) };
		});
		this.#pruneLogs(conversationId, droppedIds);
		const entry = live as JobEntry | undefined;
		if (entry) {
			entry.controller.abort();
			await Promise.race([entry.exited, delay(this.#stopTimeoutMs, context?.abortSignal)]);
			return (await io.state())?.items.find((item) => item.jobId === jobId) ?? found.job;
		}
		return found.job;
	}

	/**
	 * Finish a coder round's jobs:
	 * - On normal `"completed"` delivery, running jobs marked `handoff: true` are transferred to the parent session;
	 * - All remaining (or all jobs on `"failed"` / `"aborted"`) are stopped without reporting.
	 */
	async finishRound(io: JobIo, id: ConversationId, round: number, outcome: RoundFinishOutcome = "aborted") {
		if (outcome === "completed") {
			await io.commit(async (tx) => {
				for (const j of (await tx.doc(JobsDoc, id)).items) {
					if (j.roundId === round && j.status === "running" && j.handoff && !j.stopOrigin) {
						delete j.roundId;
						delete j.handoff;
					}
				}
			});
		}
		for (const j of (await io.state())?.items ?? [])
			if (j.roundId === round && j.status === "running") {
				try {
					await this.stop(io, id, j.jobId, "archive", undefined, round);
				} catch (error) {
					if ((await io.state())?.items.some((x) => x.jobId === j.jobId && x.roundId === round)) throw error;
				}
			}
	}

	/** Stop jobs that still belong to the ending round, respecting concurrent transfers. */
	async stopRound(io: JobIo, id: ConversationId, round: number) {
		await this.finishRound(io, id, round, "aborted");
	}

	/** Stop every running job of a conversation without reporting, as an archive does. */
	async stopAll(io: JobIo, conversationId: ConversationId, origin: JobStopOrigin = "archive") {
		const running = ((await io.state())?.items ?? []).filter((item) => item.status === "running");
		for (const job of running) await this.stop(io, conversationId, job.jobId, origin);
	}

	/** Delete persisted bounded log files for a removed conversation. */
	async cleanupConversationLogs(conversationId: number): Promise<void> {
		await this.logStore?.removeConversation(conversationId);
	}

	/** The runtime is closing: kill every process but leave the records running, so the next open reports them lost. */
	shutdown() {
		this.#closing = true;
		this.registry.abortAll();
	}
}

export async function takeOverJob(io: JobIo, id: ConversationId, jobId: string, roundId: number) {
	await io.commit(async (tx) => {
		const job = (await tx.doc(JobsDoc, id)).items.find((j) => j.jobId === jobId);
		if (
			!roundId ||
			job?.roundId !== roundId ||
			job.status !== "running" ||
			job.stopOrigin ||
			!(await tx.doc(DelegationsDoc, id)).items.some(
				(r) => r.taskId === roundId && r.historyThrough === undefined && activeRound(r),
			)
		)
			throw new Error("Inactive job or round");
		delete job.roundId;
		delete job.handoff;
	});
}
