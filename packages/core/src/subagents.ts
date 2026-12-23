import type { Context } from "@earendil-works/chord/context";
import { StringEnum } from "@earendil-works/pi-ai";
import {
	AssistantEntry,
	type ConversationId,
	configure,
	defineDoc,
	defineExtension,
	defineSignal,
	defineTask,
	defineTool,
	type Extension,
	type Harness,
	LiveDoc,
	type SubmissionId,
	SubmissionSettled,
	type TaskId,
	type TaskOutcome,
	type ToolExecutionResult,
	type ToolPark,
	type Tx,
	UsageDoc,
	type UsageState,
} from "@earendil-works/pi-durable";
import { arr, bool, compile, int, lit, nul, num, obj, oneOf, opt, str, union } from "@earendil-works/pi-schema";
import { agentChangeFor, enabledTools } from "./agent-change.ts";
import { CodemodeDoc } from "./codemode.ts";
import { onCommits } from "./commits.ts";
import { COMPUTER_USE_EXTENSION_NAME, isComputerUseToolName } from "./computer-use/types.ts";
import { NekoInput } from "./input.ts";
import { MCP_EXTENSION_NAME, TOOL_SEARCH_EXTENSION_NAME } from "./mcp-tools.ts";
import { PLAN_CODER_BLOCKED, PlanDoc } from "./plan-doc.ts";
import type { UsageTotals } from "./projection.ts";
import type { Profile, RoleStore } from "./subagent-profiles.ts";
import {
	boundedReport,
	formatWorktreeReportLine,
	type SubagentReport,
	subagentReportPrompt,
} from "./subagent-report.ts";
import { SUBAGENT_READ_TOOLS, type SubagentBase } from "./subagent-tools.ts";
import { emptySubagentUsage, subagentUsageTotals, subtractSubagentUsage } from "./subagent-usage.ts";
import { cancelRoundApprovals } from "./tool-approvals.ts";
import { toSubagentWorktreeView, WorktreeError, type WorktreeManager } from "./worktree-manager.ts";
import {
	type SubagentIsolation,
	type SubagentWorktreeView,
	WORKTREE_FALLBACK_REASONS,
	WORKTREE_OUTCOMES,
	WORKTREE_STATUSES,
} from "./worktree-types.ts";

export type SubagentRole = SubagentBase;

export type Delegation = {
	parentId: number;
	taskId: number;
	callId: string;
	childId: number;
	role: SubagentRole;
	profileId?: string;
	title: string;
	createdAt: number;
	startedAt: number | null;
	endedAt: number | null;
	status: "queued" | "running" | "completed" | "failed" | "cancelled";
	report: string | null;
	agentId?: string;
	round?: number;
	runnerId?: number;
	background?: boolean;
	notified?: boolean;
	waiting?: number[];
	interrupted?: number[];
	/** The queued automatic report that carries this round's outcome; dropped when the model fetches the outcome itself. */
	reportSubmission?: number;
	sent?: { requestId: string; state: "queued" | "delivered" | "undelivered" }[];
	progress?: { id: number; text: string }[];
	inputEntryId?: number;
	answerEntryId?: number;
	usageStart?: UsageState;
	usageEnd?: UsageState;
	roundUsage?: UsageTotals | null;
	approvalCount?: number;
	historyThrough?: number;
	historyUsage?: UsageTotals;
	worktree?: SubagentWorktreeView;
};

export type SubagentIdentity = {
	agentId: string;
	parentId: number;
	childId: number;
	role: SubagentRole;
	profileId?: string;
	cwd: string;
	title: string;
	createdAt: number;
	activeRoundId: number | null;
	isolation?: SubagentIsolation;
	worktreeId?: string;
	worktree?: SubagentWorktreeView;
};

export type SubagentSummary = {
	agentId: string;
	parentId: number;
	childId: number;
	role: SubagentRole;
	profileId?: string;
	title: string;
	status: "idle" | "queued" | "running";
	activeRoundId: number | null;
	lastRoundId: number;
	lastReport?: string | null;
	roundCount: number;
	taskTitle: string;
	approvalCount: number;
	createdAt: number;
	historyThrough?: number;
	historyUsage?: UsageTotals;
	worktree?: SubagentWorktreeView;
};

export const agentIdFor = (childId: number) => `agent-${childId}`;

export const DelegationsDoc = defineDoc<{ items: Delegation[] }>({
	kind: "app.neko.delegations",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
});

export const SubagentsDoc = defineDoc<{ items: SubagentIdentity[] }>({
	kind: "app.neko.subagents",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
});

export const SubagentDoc = defineDoc<{
	role: SubagentRole | null;
	prompt?: string;
	allowed?: string[];
	parentId: number | null;
	isolation?: SubagentIsolation;
	worktreeId?: string;
}>({
	kind: "app.neko.subagent",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ role: null, parentId: null }),
});

export type SlotItem = { taskId: number; runnerId?: number; parentId: number };
export type SlotWaiter = { runnerId: number; taskId: number; parentId: number; wakeSeq: number };

/** Delegation settings of a session that never saved any. */
export const ORCHESTRATION_DEFAULTS = { limit: 4, enabled: true, mode: "background" } as const;

export type Orchestration = {
	overrides?: Record<string, Profile>;
	trust?: Record<string, string>;
	revision?: number;
	limit: number;
	enabled: boolean;
	mode: "foreground" | "background";
};

export const OrchestrationDoc = defineDoc<Orchestration>({
	kind: "app.neko.orchestration",
	version: 1,
	scope: "session",
	checkpointWhen: () => false,
	initial: () => ({ ...ORCHESTRATION_DEFAULTS }),
});

export const SlotsDoc = defineDoc<{ items: SlotItem[]; waiters?: SlotWaiter[] }>({
	kind: "app.neko.subagent-slots",
	checkpointWhen: () => false,
	version: 1,
	scope: "session",
	initial: () => ({ items: [], waiters: [] }),
});

export const SlotWakeSignal = defineSignal({
	name: "app.neko.subagent-slot",
	version: 1,
	schema: obj({
		seq: int(),
	}),
});

export const ROLE_PROMPTS: Record<SubagentRole, string> = {
	explore:
		"You are neko's exploration subagent. Read and search by default. Bash requires explicit user approval for each call and may have side effects. Respect the assigned constraints. After denial use another approach or report the limitation; do not bypass or repeatedly request denied operations. Return findings with paths and line numbers.",
	plan: "You are neko's read-only planning subagent. Read evidence and propose implementation steps, trade-offs and verification. Do not modify files or execute commands.",
	coder:
		"You are neko's coding subagent. Implement only the assigned scope and verify it. Coordinate through the main agent; do not overwrite unrelated changes. Report changed files and verification results.",
};

/** What the main agent reads when choosing a role, until the user writes their own. */
export const ROLE_DESCRIPTIONS: Record<SubagentRole, string> = {
	explore:
		"Read-only investigation: finds files, symbols and behavior and reports findings with paths and line numbers. Bash needs the user's approval for each call.",
	plan: "Read-only planning: studies the evidence and proposes implementation steps, trade-offs and verification. Never edits files or runs commands.",
	coder:
		"Implements and verifies a scoped change: edits files, runs commands and background jobs. Give concurrent coders disjoint files.",
};

export const SUBAGENT_DELIVERY =
	" Work from the assigned task, your own prior conversation context and project resources; you cannot see the main conversation. Do not delegate or ask the user directly. The main agent may send extra instructions while you work; they arrive as new messages and update your assignment. Your final message must be a self-contained delivery to the main agent, including evidence, results and limitations. Skills never expand your allowed tools.";

/** Tools only the main agent may use: a subagent reports to its parent instead of planning for or asking the user. */
export const MAIN_ONLY_TOOLS: ReadonlySet<string> = new Set(["todo", "ask_user", "submit_plan"]);

export const MAIN_ONLY_EXTENSIONS: ReadonlySet<string> = new Set([
	"neko-todos",
	"neko-questions",
	"neko-plan",
	// Not imported: task-context.ts reads SubagentDoc from this module.
	"neko-task-context",
	COMPUTER_USE_EXTENSION_NAME,
]);

const READ_TOOLS: ReadonlySet<string> = new Set(SUBAGENT_READ_TOOLS);

export async function refreshDelegations(tx: Tx, id: ConversationId): Promise<Delegation[]> {
	const doc = await tx.doc(DelegationsDoc, id);
	const identities = await tx.doc(SubagentsDoc, id);
	for (const item of doc.items) {
		item.agentId ??= agentIdFor(item.childId);
		item.round ??= doc.items.filter((d) => d.childId === item.childId && d.taskId <= item.taskId).length;
		if (item.historyThrough !== undefined) continue;
		if (item.inputEntryId === undefined) {
			const submission = await tx.submissionByRequest(item.childId as ConversationId, `subagent:${item.taskId}`);
			if (submission?.type === "input" && submission.entry !== undefined) item.inputEntryId = submission.entry;
		}
		for (const message of item.sent ?? []) {
			if (message.state !== "queued") continue;
			const status = await tx.submissionByRequest(item.childId as ConversationId, message.requestId);
			if (status?.type === "input" && status.entry !== undefined) message.state = "delivered";
			else if (!activeRound(item) || status?.status === "unanswered") message.state = "undelivered";
		}
		let identity = identities.items.find((a) => a.childId === item.childId);
		if (!identity) {
			const role = await tx.doc(SubagentDoc, item.childId as ConversationId);
			if (role.parentId !== id || role.role !== item.role) continue;
			identity = {
				agentId: item.agentId,
				parentId: id,
				childId: item.childId,
				role: item.role,
				cwd: "",
				title: item.title,
				createdAt: item.createdAt,
				activeRoundId: item.taskId,
			};
			identities.items.push(identity);
			identity = identities.items.at(-1)!;
		}
		const task = await tx.task(executionId(item));
		const runner = item.runnerId === undefined ? undefined : await tx.task(item.runnerId as TaskId);
		const live = await tx.doc(LiveDoc, item.childId as ConversationId);
		const idle = live.run === undefined && !live.compactions?.length;
		if (task?.state.status === "terminal") {
			if (item.status === "queued" || item.status === "running") {
				item.status = task.state.outcome.status === "aborted" ? "cancelled" : "failed";
				item.endedAt ??= Date.now();
			}
			if (identity.activeRoundId === item.taskId && idle && (!runner || runner.state.status === "terminal"))
				identity.activeRoundId = null;
		}
	}
	return JSON.parse(JSON.stringify(doc.items));
}

export function summarizeSubagents(
	rounds: readonly Delegation[],
	identities: readonly SubagentIdentity[] = [],
): SubagentSummary[] {
	const groups = new Map<string, Delegation[]>();
	for (const round of rounds) {
		const id = round.agentId ?? agentIdFor(round.childId);
		groups.set(id, [...(groups.get(id) ?? []), round]);
	}
	return [...groups].map(([agentId, entries]) => {
		const first = entries[0]!;
		const last = entries.at(-1)!;
		const identity = identities.find((a) => a.agentId === agentId);
		const active = entries.find((r) =>
			identity ? r.taskId === identity.activeRoundId : r.status === "running" || r.status === "queued",
		);
		return {
			agentId,
			parentId: first.parentId,
			childId: first.childId,
			role: first.role,
			...(first.profileId ? { profileId: first.profileId } : {}),
			title: identity?.title ?? first.title,
			status: active ? (active.status === "queued" ? "queued" : "running") : "idle",
			activeRoundId: active?.taskId ?? null,
			lastRoundId: last.taskId,
			lastReport: last.report?.slice(0, 512) ?? null,
			roundCount: entries.length,
			taskTitle: (active ?? last).title,
			approvalCount: active?.approvalCount ?? 0,
			createdAt: first.createdAt,
			...(first.historyThrough !== undefined
				? { historyThrough: first.historyThrough, historyUsage: first.historyUsage }
				: {}),
			...((identity?.worktree ?? last.worktree) ? { worktree: identity?.worktree ?? last.worktree } : {}),
		};
	});
}

/** A report steered into the parent is only read once its current tool call returns, so until then it is unread. */
async function hasUnreadReport(tx: Tx, parent: ConversationId, rounds: readonly Delegation[]): Promise<boolean> {
	for (const round of rounds) {
		if (round.historyThrough !== undefined) continue;
		for (const note of round.progress ?? []) {
			const submission = await tx.submissionByRequest(parent, `progress:${note.id}`);
			if (submission?.type === "input" && submission.status === "queued") return true;
		}
	}
	return false;
}

async function taskLive(tx: Tx, id: number): Promise<boolean> {
	const task = await tx.task(id as TaskId);
	return !!task && !task.abortRequested && task.state.status !== "terminal" && task.state.status !== "completing";
}

function canAcquire(items: readonly SlotItem[], parentId: number, limit: number): boolean {
	return items.filter((slot) => slot.parentId === parentId).length < limit;
}

async function readLiveSlots(tx: Tx, freedTaskId?: number) {
	const slots = await tx.doc(SlotsDoc);
	const liveItems: SlotItem[] = [];
	for (const slot of slots.items) {
		if (slot.taskId === freedTaskId) continue;
		if (await taskLive(tx, slot.runnerId ?? slot.taskId)) {
			liveItems.push({ ...slot });
		}
	}
	const liveWaiters: SlotWaiter[] = [];
	for (const waiter of slots.waiters ?? []) {
		if (waiter.taskId === freedTaskId) continue;
		if (await taskLive(tx, waiter.runnerId)) {
			liveWaiters.push({ ...waiter });
		}
	}
	return { slots, liveItems, liveWaiters };
}

async function acquireOrParkSlot(tx: Tx, round: Delegation, runnerId: number): Promise<number | null> {
	const { slots, liveItems, liveWaiters } = await readLiveSlots(tx);
	const held = liveItems.find((slot) => slot.taskId === round.taskId);
	if (held) {
		held.runnerId = runnerId;
		slots.items = liveItems;
		slots.waiters = liveWaiters.filter((w) => w.runnerId !== runnerId && w.taskId !== round.taskId);
		return null;
	}
	if (canAcquire(liveItems, round.parentId, (await tx.doc(OrchestrationDoc)).limit)) {
		liveItems.push({ taskId: round.taskId, runnerId, parentId: round.parentId });
		slots.items = liveItems;
		slots.waiters = liveWaiters.filter((w) => w.runnerId !== runnerId && w.taskId !== round.taskId);
		return null;
	}
	const existing = liveWaiters.find((w) => w.runnerId === runnerId);
	let seq: number;
	if (existing) {
		existing.wakeSeq += 1;
		seq = existing.wakeSeq;
	} else {
		seq = 1;
		liveWaiters.push({ runnerId, taskId: round.taskId, parentId: round.parentId, wakeSeq: seq });
	}
	slots.items = liveItems;
	slots.waiters = liveWaiters;
	return seq;
}

export async function releaseAndWakeSlots(tx: Tx, freedTaskId?: number): Promise<void> {
	const { slots, liveItems, liveWaiters } = await readLiveSlots(tx, freedTaskId);
	slots.items = liveItems;
	slots.waiters = liveWaiters;
	const projected: SlotItem[] = [...liveItems];
	const toWake: SlotWaiter[] = [];
	for (const waiter of liveWaiters) {
		if (canAcquire(projected, waiter.parentId, (await tx.doc(OrchestrationDoc)).limit)) {
			projected.push({ taskId: waiter.taskId, runnerId: waiter.runnerId, parentId: waiter.parentId });
			toWake.push(waiter);
		}
	}
	if (toWake.length > 0) {
		await Promise.all(
			toWake.map((w) => tx.signal(w.runnerId as TaskId, SlotWakeSignal, String(w.wakeSeq), { seq: w.wakeSeq })),
		);
	}
}

type RoundInput = { parentId: number; childId: number; taskId: number; task: string; cwd: string };
type RoundState = { phase: "admission" | "deliver" | "settle" };
type RoundResult = { status: "completed" | "failed" | "cancelled"; report: string; worktree?: SubagentWorktreeView };

type SubagentParkCheckpoint = {
	runnerId: number;
	childId: number;
	agentId: string;
	roundId: number;
	role: SubagentRole;
	title: string;
};

type SubagentToolDetails = {
	conversationId: number;
	agentId: string;
	roundId: number;
	role: SubagentRole;
	title: string;
	status?: RoundResult["status"];
};

// Moonshot rejects property schemas without `type`, which `oneOf` omits; every model-visible enum goes through StringEnum.
const mode = opt(
	StringEnum(["foreground", "background", "default"], {
		description:
			"create/continue only. background returns a receipt at once; foreground blocks for the final report; default follows the user's setting (normally background). Omitted means foreground.",
	}),
);

const roundIds = arr(int({ minimum: 1 }), {
	minItems: 1,
	maxItems: 100,
	description: "wait only: the rounds to wait for.",
});

const policy = opt(
	StringEnum(["any", "all"], {
		description: "wait only. any returns once one round has ended; all waits for every round. Defaults to any.",
	}),
);

const actionParameters = union([
	obj({ action: lit("send"), roundId: int(), message: str({ minLength: 1, maxLength: 8192 }) }),
	obj({ action: lit("wait"), roundIds, policy }),
	obj({ action: lit("stop"), roundId: int({ minimum: 1 }) }),
	obj({ action: lit("result"), roundId: int({ minimum: 1 }) }),
	obj({
		action: opt(lit("create")),
		mode,
		type: str({ minLength: 1, maxLength: 80 }),
		title: str({ minLength: 1, maxLength: 80 }),
		task: str({ minLength: 1, maxLength: 32768 }),
	}),
	obj({
		action: lit("continue"),
		mode,
		agentId: str(),
		title: str({ minLength: 1, maxLength: 80 }),
		task: str({ minLength: 1, maxLength: 32768 }),
	}),
	obj({
		action: lit("list"),
		cursor: opt(int({ minimum: 0 })),
		limit: opt(int({ minimum: 1, maximum: 100 })),
	}),
	obj({
		action: lit("resolve"),
		agentId: str({ minLength: 1 }),
	}),
]);

const isActionParameters = compile(actionParameters).check;

// Providers require an object at the tool-schema root. Keep action-specific
// validation local so invalid combinations cannot reach the admission transaction.
const parameters = obj({
	action: opt(
		StringEnum(["create", "continue", "list", "wait", "result", "stop", "send", "resolve"], {
			description: "Defaults to create.",
		}),
	),
	message: opt(str({ description: "send only: the instruction for the running round." })),
	mode,
	roundId: opt(int({ description: "send, result and stop: the target round, from a receipt, a report or list." })),
	roundIds: opt(roundIds),
	policy,
	type: opt(str({ description: "Required for create only: a role id from the available list in the system prompt." })),
	agentId: opt(
		str({
			description:
				"Required for continue and resolve; use an ID returned by create/list (resolve cleans up a conflicted isolated copy after you merge its changes into the main workspace).",
		}),
	),
	title: opt(str({ minLength: 1, maxLength: 80, description: "Required for create/continue: a short label." })),
	task: opt(
		str({
			minLength: 1,
			maxLength: 32768,
			description:
				"Required for create/continue. The subagent cannot see this conversation, so state the goal, relevant paths, constraints and the report you expect.",
		}),
	),
	cursor: opt(int({ minimum: 0, description: "List pagination cursor only." })),
	limit: opt(int({ minimum: 1, maximum: 100, description: "List page size only." })),
});

const worktreeViewSchema = opt(
	obj({
		isolation: lit("worktree"),
		worktreeId: opt(str()),
		branch: opt(str()),
		baseBranch: opt(union([str(), nul()])),
		baseCommit: opt(str()),
		status: opt(oneOf([...WORKTREE_STATUSES])),
		outcome: oneOf([...WORKTREE_OUTCOMES]),
		fallbackReason: opt(oneOf([...WORKTREE_FALLBACK_REASONS])),
		files: opt(int()),
		added: opt(int()),
		removed: opt(int()),
		conflictFiles: opt(arr(str())),
		currentParentBranch: opt(union([str(), nul()])),
	}),
);

const structuredOutputSchema = union([
	obj({ agentId: str(), roundId: int(), status: str(), worktree: worktreeViewSchema }),
	obj({ roundId: int(), queued: lit(true) }),
	obj({ agentId: str(), resolved: lit(true), worktree: worktreeViewSchema }),
	obj({
		rounds: arr(
			obj({
				agentId: str(),
				roundId: int(),
				status: oneOf(["queued", "running", "completed", "failed", "cancelled"]),
				report: union([str(), nul()]),
				worktree: worktreeViewSchema,
			}),
		),
		early: bool(),
	}),
	obj({
		agentId: str(),
		roundId: int(),
		status: oneOf(["completed", "failed", "cancelled"]),
		report: str(),
		worktree: worktreeViewSchema,
	}),
	obj({
		items: arr(
			obj({
				agentId: str(),
				parentId: int(),
				childId: int(),
				role: oneOf(["explore", "plan", "coder"]),
				profileId: opt(str()),
				title: str(),
				status: oneOf(["idle", "queued", "running"]),
				activeRoundId: union([int(), nul()]),
				lastRoundId: int(),
				lastReport: opt(union([str(), nul()])),
				roundCount: int(),
				taskTitle: str(),
				approvalCount: int(),
				createdAt: num(),
				worktree: worktreeViewSchema,
			}),
		),
		next: union([int(), nul()]),
	}),
]);

function formatRoundOutcome(
	cp: SubagentParkCheckpoint,
	outcome: TaskOutcome<RoundResult>,
): ToolExecutionResult<SubagentToolDetails> {
	const result: RoundResult =
		outcome.status === "completed"
			? outcome.result
			: {
					status: outcome.status === "aborted" ? "cancelled" : "failed",
					report: `Subagent ${outcome.status}`,
				};
	const wtLine = result.worktree ? `\n${formatWorktreeReportLine(result.worktree)}` : "";
	return {
		output: [
			{
				type: "text",
				text: `Agent: ${cp.agentId}\nStatus: ${result.status}\n${result.report || "Subagent completed without a text report."}${wtLine}`,
			},
		],
		isError: result.status !== "completed",
		structuredOutput: { agentId: cp.agentId, roundId: cp.roundId, ...result },
		details: {
			conversationId: cp.childId,
			agentId: cp.agentId,
			roundId: cp.roundId,
			role: cp.role,
			title: cp.title,
			status: result.status,
		},
	};
}

/** The mechanics of each action, read by the model on every request; strategy lives in the prompt's subagent guideline. */
const SUBAGENT_TOOL_DESCRIPTION = [
	"Delegate work to persistent subagents. They run in their own context and cannot see this conversation, so make each task self-contained. An agent (agentId) keeps its context across rounds; each dispatch is one round (roundId).",
	"create (default): type is a role id from the available list in the system prompt (built in: explore = read-only research, plan = read-only planning, coder = edits files, runs commands and jobs), title, task. continue: agentId, title, task; reuses the agent's context and role, only while it is idle. list: discover this session's agents, optional cursor/limit.",
	"mode: background returns {agentId, roundId, status} at once while the round keeps running; foreground blocks until the final report; default follows the user's setting (normally background); omitted means foreground.",
	'Reports arrive on their own as a message like "Subagent agent-N round R completed: ...": the final report of a background round, plus progress or blocked notes a subagent sends mid-round. Do not poll. Long reports are truncated; read the rest with result.',
	"wait: roundIds and policy any/all; blocks until those rounds end, and ends early when a subagent reports, so handle the report and wait again if the rounds are still needed. result: roundId; reads a round's report without blocking (partial while it runs). stop: roundId; cancels a round, edits already made stay. send: roundId and message; adds an instruction to a running round, delivered at its next step, and is rejected once the round has ended.",
	"A few rounds run at once (default 4, set by the user); the rest queue. Coders share the working directory: give them disjoint files, because a write to a file that changed since it was read is rejected and must be re-read. A job a coder started stops when its round ends unless you take it over with the job tool's takeover (jobId, roundId). Explore's bash needs per-call user approval. Subagents cannot delegate.",
].join(" ");

const WAIT_INTERRUPTED =
	"The wait ended early because a subagent reported; the report follows. Handle it, then wait again if the rounds above are still needed.";

/**
 * A round per block, headed by its identity, so several outcomes stay apart and multi-line reports read as written.
 * `early` marks a wait that a report ended while a round still runs.
 */
function roundsOutcome(rounds: readonly Delegation[], early: boolean): ToolExecutionResult<SubagentToolDetails> {
	const text = rounds
		.map((r) => {
			const head = `Round ${r.taskId} · ${r.agentId ?? agentIdFor(r.childId)} · ${r.status}`;
			const body = r.report?.trim() || (activeRound(r) ? "(still running; no report yet)" : "(no report)");
			const wtLine = r.worktree ? `\n${formatWorktreeReportLine(r.worktree)}` : "";
			return `${head}\n${body}${wtLine}`;
		})
		.join("\n\n");
	const interrupted = early && rounds.some(activeRound);
	return {
		output: [{ type: "text", text: interrupted ? `${text}\n\n${WAIT_INTERRUPTED}` : text }],
		structuredOutput: {
			rounds: rounds.map((r) => ({
				agentId: r.agentId ?? agentIdFor(r.childId),
				roundId: r.taskId,
				status: r.status,
				report: r.report,
				...(r.worktree ? { worktree: r.worktree } : {}),
			})),
			early: interrupted,
		},
	};
}

const RoundWake = defineSignal({ name: "app.neko.round-ready", version: 1, schema: obj({ seq: int() }) });
export const activeRound = (r: Delegation) => r.status === "queued" || r.status === "running";
export const executionId = (r: Delegation) => (r.background ? r.runnerId! : r.taskId) as TaskId;

export async function stopBackground(harness: Harness, id: ConversationId, ctx: Context) {
	const ids = await harness.commit(async (tx) => {
		const ids: TaskId[] = [];
		for (const r of (await tx.doc(DelegationsDoc, id)).items) {
			if (!r.background || r.historyThrough !== undefined) continue;
			r.notified = true;
			// The parent is being cancelled: a parked wait must not wake when the first round stops, ahead of its own abort.
			r.waiting = [];
			r.interrupted = [];
			if (activeRound(r)) ids.push(executionId(r));
		}
		return ids;
	}, ctx);
	await Promise.all(
		ids.map(async (task) => {
			await harness.abortTask(task, ctx);
			await harness.waitForTask(task, ctx);
		}),
	);
}

export async function sendRound(
	h: Harness,
	parent: ConversationId,
	id: number,
	message: string,
	key: string,
	ctx: Context,
) {
	if (!message.trim() || message.length > 8192 || !key || key.length > 128) throw new Error("Invalid message");
	const round = (await h.snapshot(DelegationsDoc, parent, ctx))?.items.find(
		(r) => r.taskId === id && r.historyThrough === undefined,
	);
	if (!round) throw new Error("Unknown round");
	const child = await h.conversation(round.childId as ConversationId, ctx);
	if (!child) throw new Error("Unknown child");
	await h.commit(async (tx) => {
		const requestId = `subagent-send:${id}:${key}`;
		if (await tx.submissionByRequest(child.id, requestId)) return;
		const r = (await tx.doc(DelegationsDoc, parent)).items.find((x) => x.taskId === id);
		if (r?.status !== "running" || !(await taskLive(tx, executionId(r)))) throw new Error("Inactive round");
		r.sent = [...(r.sent ?? []).slice(-19), { requestId, state: "queued" }];
		await child.admit(tx, {
			type: "input",
			whenBusy: "steer",
			whenIdle: "reject",
			requestId,
			content: message,
			entry: { kind: NekoInput.kind, data: { at: Date.now(), prompt: message, images: [], subagentRoundId: id } },
		});
	}, ctx);
}

export type SubagentAutoApplyMode = "all" | "non_sensitive" | "none";

export type SubagentWorktreeHooks = {
	readonly getWorktrees: () => WorktreeManager;
	/** Determines whether a completed isolated subagent round may auto-apply changes to the parent workspace. */
	readonly canAutoApply: (parentId: ConversationId, context: Context) => Promise<SubagentAutoApplyMode>;
};

export function createSubagentExtension(
	prepare: (id: ConversationId, requestId: string, cwd: string) => Promise<void>,
	discard: (id: ConversationId, requestId: string) => void,
	/** `fromRole` marks a model the role itself names: unlike an inherited one, nothing has proven it exists. */
	guard?: (model: { provider: string; modelId: string }, fromRole: boolean) => Promise<void>,
	getHarness?: () => Harness,
	cleanup?: (id: ConversationId, round: number, outcome?: "completed" | "failed" | "aborted") => Promise<void>,
	profiles?: RoleStore,
	/** Settles the child's thinking level for its model: a level the role set itself must be supported, an inherited one is clamped. */
	resolveThinking?: (
		model: { provider: string; modelId: string },
		level: NonNullable<Profile["thinking"]>,
		explicit: boolean,
	) => NonNullable<Profile["thinking"]>,
	worktreeHooks?: SubagentWorktreeHooks,
): Extension {
	const finish = async (
		tx: Tx,
		input: RoundInput,
		status: RoundResult["status"],
		report: string,
		worktreeView?: SubagentWorktreeView,
	) => {
		await cancelRoundApprovals(tx, input.parentId as ConversationId, input.taskId);
		const round = (await tx.doc(DelegationsDoc, input.parentId as ConversationId)).items.find(
			(r) => r.taskId === input.taskId,
		)!;
		round.status = status;
		round.report = report;
		if (worktreeView) round.worktree = JSON.parse(JSON.stringify(worktreeView)) as SubagentWorktreeView;
		round.endedAt ??= Date.now();
		round.usageEnd = JSON.parse(JSON.stringify(await tx.doc(UsageDoc, input.childId as ConversationId)));
		round.roundUsage = round.usageStart
			? subagentUsageTotals(subtractSubagentUsage(round.usageEnd!, round.usageStart))
			: round.startedAt === null
				? subagentUsageTotals(emptySubagentUsage())
				: null;
		const identity = (await tx.doc(SubagentsDoc, input.parentId as ConversationId)).items.find(
			(a) => a.childId === input.childId,
		);
		if (identity && worktreeView) {
			identity.worktree = JSON.parse(JSON.stringify(worktreeView)) as SubagentWorktreeView;
		}
		const live = await tx.doc(LiveDoc, input.childId as ConversationId);
		if (identity?.activeRoundId === input.taskId && live.run === undefined && !live.compactions?.length) {
			identity.activeRoundId = null;
		}
		await releaseAndWakeSlots(tx, input.taskId);
	};
	const RoundTask = defineTask<RoundInput, RoundState, RoundResult>({
		name: "app.neko.subagent-round",
		version: 1,
		initial: () => ({ phase: "admission" }),
		phases: {
			admission: async (task, runtime, ctx) => {
				await runtime.commit(async (tx) => {
					const round = (await tx.doc(DelegationsDoc, task.input.parentId as ConversationId)).items.find(
						(r) => r.taskId === task.input.taskId,
					)!;
					const waitSeq = await acquireOrParkSlot(tx, round, runtime.taskId);
					if (waitSeq !== null) {
						return {
							status: "sleeping",
							checkpoint: { phase: "admission" },
							signals: [SlotWakeSignal.key(String(waitSeq))],
						};
					}
					const duplicate = await tx.submissionByRequest(
						task.input.childId as ConversationId,
						`subagent:${round.taskId}`,
					);
					if (!duplicate && !round.usageStart)
						round.usageStart = JSON.parse(JSON.stringify(await tx.doc(UsageDoc, task.input.childId as ConversationId)));
					round.status = "running";
					round.startedAt ??= Date.now();
					return { status: "running", checkpoint: { phase: "deliver" } };
				}, ctx);
			},
			deliver: async (task, runtime, ctx) => {
				const input = task.input;
				const child = (await runtime.conversation(input.childId as ConversationId, ctx))!;
				const requestId = `subagent:${input.taskId}`;
				const notifyKey = `round:${input.taskId}`;
				try {
					let duplicate = false;
					await runtime.commit(async (tx) => {
						duplicate = !!(await tx.submissionByRequest(input.childId as ConversationId, requestId));
					}, ctx);
					if (!duplicate) await prepare(input.childId as ConversationId, requestId, input.cwd);
					const submission = await child.submit(
						{
							type: "input",
							content: input.task,
							requestId,
							whenBusy: "reject",
							notify: { taskId: runtime.taskId, key: notifyKey },
							entry: {
								kind: NekoInput.kind,
								data: { at: Date.now(), prompt: input.task, images: [], subagentRoundId: input.taskId },
							},
						},
						ctx,
					);
					const placed = await submission.status(ctx);
					const settled = placed.status === "done" || placed.status === "unanswered";
					await runtime.commit(async (tx) => {
						if (placed.type === "input" && placed.entry !== undefined)
							(await tx.doc(DelegationsDoc, input.parentId as ConversationId)).items.find(
								(r) => r.taskId === input.taskId,
							)!.inputEntryId = placed.entry;
						return settled
							? { status: "running", checkpoint: { phase: "settle" } }
							: {
									status: "sleeping",
									checkpoint: { phase: "settle" },
									signals: [SubmissionSettled.key(notifyKey)],
								};
					}, ctx);
				} catch (error) {
					discard(input.childId as ConversationId, requestId);
					if (ctx.abortSignal?.aborted) throw error;
					await child.abort(ctx);
					await cleanup?.(input.parentId as ConversationId, input.taskId, "failed");
					const report = `Subagent failed: ${String(error)}`;
					await runtime.commit(async (tx) => {
						await finish(tx, input, "failed", report);
						return { status: "terminal", outcome: { status: "completed", result: { status: "failed", report } } };
					}, ctx);
				}
			},
			settle: async (task, runtime, ctx) => {
				const input = task.input;
				const child = (await runtime.conversation(input.childId as ConversationId, ctx))!;
				const notifyKey = `round:${input.taskId}`;
				const signaled = await runtime.readSignal(SubmissionSettled, notifyKey, ctx);
				let settled = signaled?.kind === "value" ? signaled.value : undefined;
				if (settled === undefined) {
					// Legacy checkpoint created before SubmissionSettled notification was wired.
					const submission = await child.submit(
						{ type: "input", content: input.task, requestId: `subagent:${input.taskId}` },
						ctx,
					);
					const current = await submission.status(ctx);
					settled = current.status === "done" || current.status === "unanswered" ? current : await submission.wait(ctx);
				}
				await child.waitForIdle(ctx);
				const isCompleted = settled.status === "done" && settled.type === "input";
				await cleanup?.(input.parentId as ConversationId, input.taskId, isCompleted ? "completed" : "failed");
				const identitySnap = (await runtime.snapshot(SubagentsDoc, input.parentId as ConversationId, ctx))?.items.find(
					(a) => a.childId === input.childId,
				);
				let worktreeView: SubagentWorktreeView | undefined = identitySnap?.worktree;
				let worktreeNote = "";
				if (identitySnap?.worktreeId && worktreeHooks) {
					const autoApplyMode: SubagentAutoApplyMode = isCompleted
						? await worktreeHooks.canAutoApply(input.parentId as ConversationId, ctx).catch(() => "none")
						: "none";
					const settleMode =
						autoApplyMode === "all" ? "apply" : autoApplyMode === "non_sensitive" ? "apply_non_sensitive" : "review";
					try {
						const wtManager = worktreeHooks.getWorktrees();
						await wtManager.settleOrApply(identitySnap.worktreeId, {
							mode: settleMode,
							roundId: input.taskId,
							...(ctx.abortSignal ? { signal: ctx.abortSignal } : {}),
						});
						const latestRec = await wtManager.get(identitySnap.worktreeId);
						if (latestRec) {
							worktreeView = toSubagentWorktreeView(latestRec);
							if (latestRec.outcome === "conflict" && autoApplyMode !== "none") {
								const excerpt = await wtManager
									.conflictExcerpt(latestRec.id, latestRec.conflictFiles ?? [], ctx.abortSignal)
									.catch(() => "");
								if (excerpt) {
									worktreeNote = `\n\n[Conflict diff from isolated copy (merge into main workspace with edit/write, then call subagent action="resolve" agentId="${identitySnap.agentId}")]\n${excerpt}`;
								}
							}
						}
					} catch (wtError) {
						worktreeNote = `\n[Isolated copy settlement warning: ${wtError instanceof Error ? wtError.message : String(wtError)}]`;
					}
				}
				await runtime.commit(async (tx) => {
					let report = "";
					let status: RoundResult["status"] = "failed";
					const round = (await tx.doc(DelegationsDoc, input.parentId as ConversationId)).items.find(
						(r) => r.taskId === input.taskId,
					)!;
					if (settled.type === "input" && settled.entry !== undefined) round.inputEntryId = settled.entry;
					if (settled.status === "done" && settled.type === "input") {
						// An instruction sent mid-round is answered by its own submission, after the first answer settled.
						let answer = settled.answer;
						for (const message of round.sent ?? []) {
							const sent = await tx.submissionByRequest(input.childId as ConversationId, message.requestId);
							if (sent?.type === "input" && sent.status === "done" && sent.answer > answer) answer = sent.answer;
						}
						round.answerEntryId = answer;
						const message = (await tx.entry(AssistantEntry, answer))?.model?.[0];
						report =
							message?.role === "assistant"
								? message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("")
								: "";
						status = "completed";
					} else if (settled.status === "unanswered") {
						status = settled.reason === "aborted" ? "cancelled" : "failed";
						report = `Subagent ${status}: ${settled.reason}`;
					}
					if (worktreeNote) report = `${report}${worktreeNote}`;
					await finish(tx, input, status, report, worktreeView);
					const result: RoundResult = { status, report, ...(worktreeView ? { worktree: worktreeView } : {}) };
					return { status: "terminal", outcome: { status: "completed", result } };
				}, ctx);
			},
		},
		abort: async (task, runtime, ctx) => {
			const input = task.input;
			let own = false;
			let worktreeId: string | undefined;
			await runtime.commit(async (tx) => {
				const identity = (await tx.doc(SubagentsDoc, input.parentId as ConversationId)).items.find(
					(a) => a.childId === input.childId,
				);
				own = identity?.activeRoundId === input.taskId;
				worktreeId = identity?.worktreeId;
			}, ctx);
			let worktreeView: SubagentWorktreeView | undefined;
			if (own) {
				await (await runtime.conversation(input.childId as ConversationId, ctx))?.abort(ctx);
				await cleanup?.(input.parentId as ConversationId, input.taskId, "aborted");
				if (worktreeId && worktreeHooks) {
					try {
						const wtManager = worktreeHooks.getWorktrees();
						await wtManager.settleOrApply(worktreeId, { mode: "review", roundId: input.taskId });
						const latestRec = await wtManager.get(worktreeId);
						if (latestRec) worktreeView = toSubagentWorktreeView(latestRec);
					} catch {
						// Best-effort checkpoint/review on abort; never block cancellation.
					}
				}
			}
			await runtime.commit(async (tx) => {
				await finish(tx, input, "cancelled", "Subagent cancelled", worktreeView);
				return { status: "terminal", outcome: { status: "aborted" } };
			}, ctx);
		},
	});
	const report = defineTool({
		name: "report_progress",
		description:
			"Send an interim message to the main agent without ending your assignment. kind=blocked: you cannot continue without its decision or input; keep going on whatever does not depend on it, and if nothing is left, end with a final report that states the blocker. kind=progress (default): a finding or milestone it should know before your final report. Not for routine status: your final message is the delivery.",
		replay: "safe",
		callers: ["model"],
		deferred: true,
		parameters: obj({
			message: str({ minLength: 1, maxLength: 4096 }),
			kind: opt(StringEnum(["progress", "blocked"])),
		}),
		execute: async ({ message, kind }, api, ctx) => {
			const id = (await api.snapshot(SubagentDoc, api.conversationId, ctx))?.parentId as ConversationId | undefined;
			if (!id) throw new Error("Subagents only");
			const parent = await getHarness!().conversation(id, ctx);
			if (!parent) throw new Error("Unknown parent");
			await api.commit(async (tx) => {
				const r = (await tx.doc(DelegationsDoc, id)).items.find(
					(r) => r.childId === api.conversationId && r.historyThrough === undefined && r.status === "running",
				);
				if (!r) throw new Error("Inactive round");
				const requestId = `progress:${api.taskId}`;
				if (await tx.submissionByRequest(id, requestId)) return;
				// A steered report is only read once the parent's tool call returns, so a parked wait must end now or a
				// report would sit unread until every awaited round finished.
				if (r.waiting?.length) r.interrupted = [...r.waiting];
				const reports = [reportOf(r, kind === "blocked" ? "blocked" : "progress", message)];
				const prompt = subagentReportPrompt(reports);
				r.progress = [...(r.progress ?? []).slice(-9), { id: api.taskId, text: message }];
				await parent.admit(tx, {
					type: "input",
					whenBusy: "steer",
					requestId,
					content: prompt,
					entry: { kind: NekoInput.kind, data: { at: Date.now(), prompt, images: [], subagentReport: reports } },
				});
			}, ctx);
			return { output: [{ type: "text", text: "Reported" }] };
		},
	});
	const extension: Extension = defineExtension({
		name: "neko-subagents",
		tasks: [RoundTask],
		tools: [
			defineTool<typeof parameters, SubagentToolDetails, SubagentParkCheckpoint>({
				name: "subagent",
				description: SUBAGENT_TOOL_DESCRIPTION,
				parameters,
				structuredOutputSchema,
				replay: "safe",
				// Scripts cannot start subagents: a batch of them is hard to follow and to approve.
				callers: ["model"],
				execute: async (
					input,
					api,
					context,
				): Promise<ToolExecutionResult<SubagentToolDetails> | ToolPark<SubagentParkCheckpoint>> => {
					if (api.wake !== undefined && api.checkpoint !== undefined) {
						const cp = api.checkpoint;
						const settled = await api.getTask(cp.runnerId as TaskId<RoundResult>, context);
						if (!settled || settled.state.status !== "terminal") {
							return { kind: "wait", on: [cp.runnerId as TaskId], policy: "allSettled", checkpoint: cp };
						}
						return formatRoundOutcome(cp, settled.state.outcome);
					}
					if (!isActionParameters(input))
						throw new Error(
							"Invalid subagent arguments. create requires type/title/task; continue requires agentId/title/task; list accepts only cursor/limit. Do not mix fields from different actions.",
						);
					const args = input;
					if ((await api.snapshot(SubagentDoc, api.conversationId, context))?.role)
						throw new Error("Subagents cannot delegate.");
					if (args.action === "list") {
						const list = await api.commit(async (tx) => {
							const rounds = await refreshDelegations(tx, api.conversationId);
							return summarizeSubagents(rounds, (await tx.doc(SubagentsDoc, api.conversationId)).items).filter(
								(a) => a.historyThrough === undefined,
							);
						}, context);
						const offset = args.cursor ?? 0;
						const items = list.slice(offset, offset + (args.limit ?? 50));
						const result = { items, next: offset + items.length < list.length ? offset + items.length : null };
						return { output: [{ type: "text", text: JSON.stringify(result) }], structuredOutput: result };
					}
					if (args.action === "send") {
						await sendRound(getHarness!(), api.conversationId, args.roundId, args.message, String(api.taskId), context);
						return {
							output: [{ type: "text", text: "Message queued" }],
							structuredOutput: { roundId: args.roundId, queued: true },
						};
					}
					if (args.action === "resolve") {
						if (!worktreeHooks) throw new Error("Isolated copy management is unavailable.");
						const autoApplyMode = await worktreeHooks.canAutoApply(api.conversationId, context);
						if (autoApplyMode === "none") {
							throw new Error(
								"WORKTREE_FAILED: Automatic conflict resolution is disabled in the current permission or Plan mode; ask the user to review in the UI.",
							);
						}
						const ident = (await api.snapshot(SubagentsDoc, api.conversationId, context))?.items.find(
							(a) => a.agentId === args.agentId,
						);
						if (!ident) throw new Error("Unknown subagent or it belongs to another conversation.");
						if (ident.activeRoundId !== null) throw new Error("Subagent is still running; resolve only when idle.");
						if (!ident.worktreeId) throw new Error("Subagent does not have an isolated copy.");
						const resolvedRec = await worktreeHooks.getWorktrees().markResolved(ident.worktreeId, {
							requireNonSensitive: autoApplyMode === "non_sensitive",
							...(context.abortSignal ? { signal: context.abortSignal } : {}),
						});
						const view = toSubagentWorktreeView(resolvedRec);
						await api.commit(async (tx) => {
							const identities = await tx.doc(SubagentsDoc, api.conversationId);
							const item = identities.items.find((a) => a.agentId === args.agentId);
							if (item) item.worktree = JSON.parse(JSON.stringify(view)) as SubagentWorktreeView;
							const delDoc = await tx.doc(DelegationsDoc, api.conversationId);
							const lastRound = [...delDoc.items]
								.reverse()
								.find((r) => r.agentId === args.agentId && r.historyThrough === undefined);
							if (lastRound) lastRound.worktree = JSON.parse(JSON.stringify(view)) as SubagentWorktreeView;
						}, context);
						return {
							output: [{ type: "text", text: `Resolved and cleaned up isolated copy for ${args.agentId}.` }],
							structuredOutput: { agentId: args.agentId, resolved: true, worktree: view },
						};
					}
					if (args.action === "wait" || args.action === "result" || args.action === "stop") {
						const ids = args.action === "wait" ? [...new Set(args.roundIds)] : [args.roundId];
						const selected = await api.commit(async (tx) => {
							const records = (await tx.doc(DelegationsDoc, api.conversationId)).items;
							const rounds = ids.map((id) => {
								const r = records.find((x) => x.taskId === id && x.historyThrough === undefined);
								if (!r) throw new Error("Unknown subagent round");
								return r;
							});
							const pending = rounds.filter(activeRound);
							// A report that arrived before this wait registered cannot wake it, so the wait must not park on it.
							const early =
								rounds.some((r) => r.interrupted?.includes(api.taskId)) ||
								(args.action === "wait" &&
									pending.length > 0 &&
									(await hasUnreadReport(tx, api.conversationId, records)));
							const park =
								!early &&
								args.action === "wait" &&
								pending.length > 0 &&
								(args.policy === "all" || pending.length === rounds.length);
							const queued = new Map<number, number[]>();
							for (const r of rounds) {
								if (r.interrupted) r.interrupted = r.interrupted.filter((id) => id !== api.taskId);
								r.waiting = r.waiting?.filter((id) => id !== api.taskId) ?? [];
								if (park && activeRound(r)) r.waiting.push(api.taskId);
								// The model already has this outcome in hand, so the coordinator need not report it again.
								if (args.action === "stop" || !activeRound(r)) r.notified = true;
								if (!activeRound(r) && r.reportSubmission !== undefined)
									queued.set(r.reportSubmission, [...(queued.get(r.reportSubmission) ?? []), r.taskId]);
							}
							return {
								park,
								early,
								queued: [...queued],
								rounds: JSON.parse(JSON.stringify(rounds)) as Delegation[],
							};
						}, context);
						if (selected.park)
							return {
								kind: "sleep",
								signals: selected.rounds.filter(activeRound).map((r) => RoundWake.key(String(r.taskId))),
							};
						for (const [submission, delivered] of selected.queued)
							await retractReport(getHarness!(), api.conversationId, submission, delivered, context);
						if (args.action === "stop" && activeRound(selected.rounds[0]!)) {
							const h = getHarness!();
							const id = executionId(selected.rounds[0]!);
							await h.abortTask(id, context);
							await h.waitForTask(id, context);
							selected.rounds = (await listDelegations(h, api.conversationId, context)).filter((r) =>
								ids.includes(r.taskId),
							);
						}
						return roundsOutcome(selected.rounds, selected.early);
					}
					if (!args.task.trim() || !args.title.trim() || Buffer.byteLength(args.task) > 32768)
						throw new Error("Task/title must be nonempty; task limit is 32 KiB.");
					const agent = await api.agent(context);
					const previous =
						args.action === "continue"
							? (await api.snapshot(SubagentsDoc, api.conversationId, context))?.items.find(
									(a) => a.agentId === args.agentId,
								)
							: undefined;
					// A committed receipt survives role changes and must remain replayable.
					const accepted = (await api.snapshot(DelegationsDoc, api.conversationId, context))?.items.find(
						(r) => r.taskId === api.taskId && r.runnerId !== undefined,
					);
					const profileId = args.action === "continue" ? (previous?.profileId ?? previous?.role) : args.type;
					const entry = accepted ? undefined : (await profiles?.list(agent.cwd))?.find((e) => e.id === profileId);
					if (
						!accepted &&
						profileId &&
						(profiles ? !entry?.trusted || !entry.profile.enabled : !Object.hasOwn(ROLE_PROMPTS, profileId))
					)
						throw new Error("Unknown, disabled or untrusted subagent role");
					const profile: Profile | undefined =
						entry?.profile ??
						(profileId && Object.hasOwn(ROLE_PROMPTS, profileId)
							? {
									base: profileId as SubagentRole,
									enabled: true,
									description: ROLE_DESCRIPTIONS[profileId as SubagentRole],
									prompt: ROLE_PROMPTS[profileId as SubagentRole],
								}
							: undefined);
					const childAgent =
						previous && getHarness
							? await (await getHarness().conversation(previous.childId as ConversationId, context))?.agent(context)
							: undefined;
					const model = childAgent?.model ?? profile?.model ?? agent.model;
					if (!accepted && model) await guard?.(model, !childAgent?.model && profile?.model !== undefined);
					const requestedThinking = childAgent?.thinkingLevel ?? profile?.thinking ?? agent.thinkingLevel;
					const thinkingLevel =
						model && requestedThinking && !childAgent
							? (resolveThinking?.(model, requestedThinking, profile?.thinking !== undefined) ?? requestedThinking)
							: requestedThinking;

					// Prepare isolated Git worktree (or fallback to shared if non-Git / unborn / git_unavailable) BEFORE commit.
					let createdWorktree: Awaited<ReturnType<WorktreeManager["createSubagentWorktree"]>> | undefined;
					let worktreeViewForRound: SubagentWorktreeView | undefined;
					let effectiveTask = args.task;
					if (!accepted && worktreeHooks) {
						const preSettings = await api.snapshot(OrchestrationDoc, context);
						const prePlan = (await api.snapshot(PlanDoc, api.conversationId, context))?.mode === "plan";
						if (args.action !== "continue") {
							const wantsWorktree = profile?.base === "coder" && profile?.isolation === "worktree";
							if (wantsWorktree && preSettings?.enabled !== false && !prePlan && agent.cwd) {
								try {
									createdWorktree = await worktreeHooks.getWorktrees().createSubagentWorktree({
										agentId: `wt-${api.taskId}`,
										parentSessionId: api.conversationId,
										childId: 0,
										parentWorkspaceRoot: agent.cwd,
										...(context.abortSignal ? { signal: context.abortSignal } : {}),
									});
									worktreeViewForRound = toSubagentWorktreeView(createdWorktree);
								} catch (wtError) {
									if (wtError instanceof WorktreeError && wtError.fallbackReason) {
										worktreeViewForRound = {
											isolation: "worktree",
											outcome: "fallback_shared",
											fallbackReason: wtError.fallbackReason,
										};
									} else {
										throw wtError;
									}
								}
							}
						} else if (previous?.worktreeId) {
							if (preSettings?.enabled === false) throw new Error("Delegation disabled");
							if (prePlan && previous.role === "coder") throw new Error(PLAN_CODER_BLOCKED);
							if (previous.activeRoundId !== null) throw new Error("Subagent is busy; continue only when idle.");
							const prep = await worktreeHooks
								.getWorktrees()
								.ensureForContinue(previous.worktreeId, context.abortSignal);
							worktreeViewForRound = toSubagentWorktreeView(prep.record);
							const notices: string[] = [];
							if (prep.baseSyncConflicts.length > 0) {
								const files = prep.baseSyncConflicts.join(", ");
								notices.push(
									`Parent branch "${prep.record.baseBranch ?? "main"}" diverged with conflicts on ${files}; your isolated copy kept your previous branch state without auto-merging those files.`,
								);
							}
							if (prep.existingConflicts.length > 0) {
								const files = prep.existingConflicts.join(", ");
								notices.push(
									`Previous auto-apply to the main directory conflicted on: ${files}. Your isolated copy was kept as-is without auto-merging main; adjust your edits inside your isolated copy or report what needs reconciliation.`,
								);
							}
							if (prep.existingBranchMismatch) {
								notices.push(
									`Main directory is on branch "${prep.existingBranchMismatch.current ?? "detached HEAD"}" instead of baseline "${prep.existingBranchMismatch.base ?? "detached HEAD"}", so previous changes were not applied automatically.`,
								);
							}
							if (notices.length > 0) {
								effectiveTask = `[Worktree note: ${notices.join(" ")}]\n\n${args.task}`;
							}
						}
					}

					let round: Delegation;
					try {
						round = await api.commit(async (tx) => {
							const rounds = await refreshDelegations(tx, api.conversationId);
							const receipt = rounds.find((r) => r.taskId === api.taskId);
							if (receipt?.runnerId !== undefined) return receipt;
							const settings = await tx.doc(OrchestrationDoc);
							if (!settings.enabled) throw new Error("Delegation disabled");
							const identities = await tx.doc(SubagentsDoc, api.conversationId);
							let identity: SubagentIdentity | undefined;
							// A coder writes files, so plan mode must not start or resume one; a started round is not re-checked.
							const planning = !receipt && (await tx.doc(PlanDoc, api.conversationId)).mode === "plan";
							if (planning && args.action !== "continue" && profile?.base === "coder")
								throw new Error(PLAN_CODER_BLOCKED);
							if (args.action === "continue") {
								identity = identities.items.find((a) => a.agentId === args.agentId);
								if (!identity) throw new Error("Unknown subagent or it belongs to another conversation.");
								const info = await tx.doc(SubagentDoc, identity.childId as ConversationId);
								if (info.parentId !== api.conversationId || info.role !== identity.role)
									throw new Error("Subagent ownership mismatch.");
								if (planning && identity.role === "coder") throw new Error(PLAN_CODER_BLOCKED);
								if (identity.activeRoundId !== null) throw new Error("Subagent is busy; continue only when idle.");
							} else if (receipt) {
								identity = identities.items.find((a) => a.childId === receipt.childId);
							}
							const existing = identity
								? undefined
								: (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
							const child = identity ? await tx.conversation(identity.childId as ConversationId) : existing;
							if (!identity) {
								const created =
									child ?? (await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } }));
								const role = profile!.base;
								const effectiveChildCwd = createdWorktree?.effectiveCwd ?? agent.cwd;
								const effectiveIsolation: SubagentIsolation = createdWorktree
									? "worktree"
									: (profile?.isolation ?? "shared");
								const codemode = (await tx.doc(CodemodeDoc, api.conversationId)).mode;
								(await tx.doc(CodemodeDoc, created.id)).mode = codemode;
								// The parent's offered tools can be narrowed to codemode; the child starts from everything enabled.
								const enabled = enabledTools(agent);
								await configure(tx, created.id, {
									model,
									thinkingLevel,
									cwd: effectiveChildCwd,
									// The parent's turn limit, set from the configuration when it was created.
									maxTurns: profile?.maxTurns ?? agent.maxTurns ?? null,
									extensions: agent.extensions.filter(
										(e) =>
											!MAIN_ONLY_EXTENSIONS.has(e.name) &&
											(role === "coder" || (e.name !== MCP_EXTENSION_NAME && e.name !== TOOL_SEARCH_EXTENSION_NAME)),
									),
									modelTools:
										codemode === "only"
											? agentChangeFor({ plan: "normal", codemode, role: "subagent" }).modelTools
											: { add: [report] },
									tools: [
										report,
										...enabled.filter(
											(t) =>
												t.name !== "report_progress" &&
												t.name !== "subagent" &&
												(!profile?.tools || profile.tools.includes(t.name)) &&
												!MAIN_ONLY_TOOLS.has(t.name) &&
												!isComputerUseToolName(t.name) &&
												(role === "coder" || READ_TOOLS.has(t.name) || (role === "explore" && t.name === "bash")),
										),
									],
								});
								Object.assign(await tx.doc(SubagentDoc, created.id), {
									role,
									parentId: api.conversationId,
									prompt: profile!.prompt,
									...(profile?.tools ? { allowed: profile.tools } : {}),
									...(effectiveIsolation === "worktree" ? { isolation: "worktree" as const } : {}),
									...(createdWorktree ? { worktreeId: createdWorktree.id } : {}),
								});
								identity = {
									agentId: agentIdFor(created.id),
									profileId: profileId!,
									parentId: api.conversationId,
									childId: created.id,
									role,
									cwd: effectiveChildCwd ?? "",
									title: args.title,
									createdAt: Date.now(),
									activeRoundId: null,
									...(effectiveIsolation === "worktree" ? { isolation: "worktree" as const } : {}),
									...(createdWorktree ? { worktreeId: createdWorktree.id } : {}),
									...(worktreeViewForRound
										? { worktree: JSON.parse(JSON.stringify(worktreeViewForRound)) as SubagentWorktreeView }
										: {}),
								};
								identities.items.push(identity);
							} else if (worktreeViewForRound) {
								identity.worktree = JSON.parse(JSON.stringify(worktreeViewForRound)) as SubagentWorktreeView;
							}
							const roundWorktree = worktreeViewForRound ?? identity.worktree;
							const record: Delegation = receipt ?? {
								parentId: api.conversationId,
								background: args.mode === "background" || (args.mode === "default" && settings.mode === "background"),
								taskId: api.taskId,
								callId: api.callId,
								childId: identity.childId,
								agentId: identity.agentId,
								round: rounds.filter((r) => r.childId === identity!.childId).length + 1,
								role: identity.role,
								...(identity.profileId ? { profileId: identity.profileId } : {}),
								title: args.title,
								createdAt: Date.now(),
								startedAt: null,
								endedAt: null,
								status: "queued",
								report: null,
								...(roundWorktree
									? { worktree: JSON.parse(JSON.stringify(roundWorktree)) as SubagentWorktreeView }
									: {}),
							};
							identities.items.find((a) => a.agentId === identity!.agentId)!.activeRoundId = api.taskId;
							const runner = await tx.createTask(
								RoundTask,
								{
									parentId: api.conversationId,
									childId: identity.childId,
									taskId: api.taskId,
									task: effectiveTask,
									cwd: identity.cwd || agent.cwd || "",
								},
								record.background
									? { ownership: { kind: "conversation" }, conversationId: api.conversationId, background: true }
									: { ownership: { kind: "task", taskId: api.taskId } },
							);
							record.runnerId = runner;
							const doc = await tx.doc(DelegationsDoc, api.conversationId);
							if (receipt) Object.assign(doc.items.find((r) => r.taskId === receipt.taskId)!, record);
							else doc.items.push(record);
							return JSON.parse(JSON.stringify(record)) as Delegation;
						}, context);
					} catch (commitError) {
						if (createdWorktree && worktreeHooks) {
							await worktreeHooks
								.getWorktrees()
								.compensateFailedCreate(createdWorktree.id)
								.catch(() => {});
						}
						throw commitError;
					}
					if (createdWorktree && worktreeHooks) {
						await worktreeHooks
							.getWorktrees()
							.bindChild(createdWorktree.id, { childId: round.childId, agentId: round.agentId! })
							.catch(() => {});
					}
					await api.details(
						{
							conversationId: round.childId,
							agentId: round.agentId!,
							roundId: round.taskId,
							role: round.role,
							title: round.title,
						},
						context,
					);
					const cp: SubagentParkCheckpoint = {
						runnerId: round.runnerId!,
						childId: round.childId,
						agentId: round.agentId!,
						roundId: round.taskId,
						role: round.role,
						title: round.title,
					};
					if (round.background) {
						const receipt = {
							agentId: cp.agentId,
							roundId: cp.roundId,
							status: round.status,
							...(round.worktree ? { worktree: round.worktree } : {}),
						};
						return { output: [{ type: "text", text: JSON.stringify(receipt) }], structuredOutput: receipt };
					}
					const current = await api.getTask(cp.runnerId as TaskId<RoundResult>, context);
					if (current?.state.status === "terminal") {
						return formatRoundOutcome(cp, current.state.outcome);
					}
					return { kind: "wait", on: [cp.runnerId as TaskId], policy: "allSettled", checkpoint: cp };
				},
			}),
			report,
		],
	});
	return extension;
}

export async function listDelegations(harness: Harness, parent: ConversationId, context: Context) {
	const rounds = await harness.commit((tx) => refreshDelegations(tx, parent), context);
	// Reconcile an unexpectedly ended driver/legacy invocation before unlocking its reusable conversation.
	for (const round of rounds) {
		if (round.historyThrough !== undefined) continue;
		const task = await harness.getTask(executionId(round), context);
		if (task?.state.status !== "terminal") continue;
		const child = await harness.conversation(round.childId as ConversationId, context);
		const live = await harness.snapshot(LiveDoc, round.childId as ConversationId, context);
		const identity = (await harness.snapshot(SubagentsDoc, parent, context))?.items.find(
			(a) => a.childId === round.childId,
		);
		if (identity?.activeRoundId === round.taskId && live?.run !== undefined) await child?.abort(context);
	}
	return harness.commit((tx) => refreshDelegations(tx, parent), context);
}

export async function listSubagents(harness: Harness, parent: ConversationId, context: Context) {
	const rounds = await listDelegations(harness, parent, context);
	return summarizeSubagents(rounds, (await harness.snapshot(SubagentsDoc, parent, context))?.items);
}

/** Older children persisted fixed lists. Preserve their original role restrictions and model visibility. */
export async function reconcileSubagentTools(
	harness: Harness,
	history: Extension,
	ids: ConversationId[],
	context: Context,
) {
	for (const id of ids) {
		const info = await harness.snapshot(SubagentDoc, id, context);
		if (!info?.role) continue;
		const agent = await (await harness.conversation(id, context))!.agent(context);
		const enabled = enabledTools(agent);
		const tools = enabled.filter((t) => !MAIN_ONLY_TOOLS.has(t.name) && !isComputerUseToolName(t.name));
		const extensions = agent.extensions.filter((e) => !MAIN_ONLY_EXTENSIONS.has(e.name));
		const additions = history.tools?.filter((t) => !info.allowed || info.allowed.includes(t.name)) ?? [];
		for (const tool of additions) if (!tools.some((t) => t.name === tool.name)) tools.push(tool);
		if (additions.length && !extensions.some((e) => e.name === history.name)) extensions.push(history);
		const toolsChanged = tools.length !== enabled.length || tools.some((t, i) => t !== enabled[i]);
		const extensionsChanged =
			extensions.length !== agent.extensions.length || extensions.some((e, i) => e !== agent.extensions[i]);
		if (!toolsChanged && !extensionsChanged) continue;
		await harness.commit(
			(tx) =>
				configure(tx, id, {
					...(toolsChanged ? { tools } : {}),
					...(extensionsChanged ? { extensions } : {}),
				}),
			context,
		);
	}
}

function reportOf(r: Delegation, kind: SubagentReport["kind"], text: string): SubagentReport {
	return {
		kind,
		agentId: r.agentId ?? agentIdFor(r.childId),
		roundId: r.taskId,
		title: r.title,
		role: r.role,
		...(r.profileId ? { profileId: r.profileId } : {}),
		status: kind === "final" ? (r.status === "queued" || r.status === "running" ? "failed" : r.status) : "running",
		...boundedReport(text),
		...(r.worktree ? { worktree: r.worktree } : {}),
	};
}

/** A round has something to deliver: a parked waiter to wake, or a background outcome the parent has not seen. */
const needsNotice = (r: Delegation) =>
	r.historyThrough === undefined &&
	(!activeRound(r) || !!r.interrupted?.length) &&
	(!!r.waiting?.length || (!!r.background && !r.notified));

async function notifyRounds(h: Harness, id: ConversationId, ctx: Context) {
	if (!(await listDelegations(h, id, ctx)).some(needsNotice)) return;
	const parent = await h.conversation(id, ctx);
	if (!parent) return;
	await h.commit(async (tx) => {
		const batch: Delegation[] = [];
		// Reports reach the parent in the order the rounds ended, whatever order they were created or listed in.
		const rounds = (await tx.doc(DelegationsDoc, id)).items
			.filter(needsNotice)
			.sort((a, b) => (a.endedAt ?? a.createdAt) - (b.endedAt ?? b.createdAt) || a.taskId - b.taskId);
		for (const r of rounds) {
			const live: number[] = [];
			for (const waiter of r.waiting ?? []) if (await taskLive(tx, waiter)) live.push(waiter);
			if (live.length) {
				await Promise.all(
					live.map((task) => tx.signal(task as TaskId, RoundWake, String(r.taskId), { seq: r.taskId })),
				);
				continue;
			}
			if (!activeRound(r) && r.background && !r.notified) batch.push(r);
		}
		if (!batch.length) return;
		// Rounds that ended together share one turn, so the parent answers them once instead of once per round.
		const reports = batch.map((r) => reportOf(r, "final", r.report ?? ""));
		const prompt = subagentReportPrompt(reports);
		const base = `subagent-report:${batch[0]!.taskId}`;
		let requestId = base;
		// A withdrawn report keeps its request id, so the rounds it carried need a fresh one to be reported again.
		for (let n = 2; (await tx.submissionByRequest(id, requestId))?.status === "unanswered"; n++)
			requestId = `${base}:${n}`;
		const submission = await parent.admit(tx, {
			type: "input",
			content: prompt,
			whenBusy: "followUp",
			requestId,
			entry: { kind: NekoInput.kind, data: { prompt, at: Date.now(), images: [], subagentReport: reports } },
		});
		for (const r of batch) {
			r.notified = true;
			r.reportSubmission = submission;
		}
	}, ctx);
}

/**
 * The model fetched these rounds' outcomes itself (wait, result), so a report of them still queued behind its current
 * turn would show it the same outcomes again. Rounds that report carried but were not fetched are reported afresh.
 */
export async function retractReport(
	h: Harness,
	parent: ConversationId,
	submission: number,
	delivered: readonly number[],
	ctx: Context,
) {
	if ((await h.abortSubmission(submission as SubmissionId, ctx, parent)) !== "aborted") return;
	await h.commit(async (tx) => {
		for (const r of (await tx.doc(DelegationsDoc, parent)).items) {
			if (r.reportSubmission !== submission) continue;
			delete r.reportSubmission;
			if (!delivered.includes(r.taskId)) r.notified = false;
		}
	}, ctx);
	await notifyRounds(h, parent, ctx);
}

export async function installSubagentCoordinator(harness: Harness, parents: ConversationId[], context: Context) {
	const known = new Set(parents);
	let running = false;
	let dirty = false;
	const reconcileSlots = async () => {
		const snap = await harness.snapshot(SlotsDoc, context);
		if (snap?.items.length || snap?.waiters?.length) {
			await harness.commit((tx) => releaseAndWakeSlots(tx), context);
		}
	};
	const reconcile = async () => {
		if (running) {
			dirty = true;
			return;
		}
		running = true;
		try {
			do {
				dirty = false;
				for (const id of known) await notifyRounds(harness, id, context);
				await reconcileSlots();
			} while (dirty);
		} finally {
			running = false;
		}
	};
	for (const parent of parents) {
		await harness.commit((tx) => refreshDelegations(tx, parent), context);
		for (const identity of (await harness.snapshot(SubagentsDoc, parent, context))?.items ?? []) {
			if (identity.cwd) continue;
			const child = await harness.conversation(identity.childId as ConversationId, context);
			const cwd = (await child?.agent(context))?.cwd;
			if (cwd)
				await harness.commit(async (tx) => {
					(await tx.doc(SubagentsDoc, parent)).items.find((a) => a.agentId === identity.agentId)!.cwd = cwd;
				}, context);
		}
	}
	await reconcileSlots();
	const stop = onCommits(harness, ({ changes }) => {
		for (const c of changes)
			if (c.type === "document" && c.record.kind === "app.neko.delegations" && c.conversationId !== undefined)
				known.add(c.conversationId as ConversationId);
		if (changes.some((c) => c.type === "task" && c.value.state.status === "terminal")) void reconcile().catch(() => {});
	});
	await reconcile();
	harness.closed.finally(stop).catch(() => {});
}
