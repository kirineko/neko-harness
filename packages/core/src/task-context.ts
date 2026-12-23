import type { Context } from "@earendil-works/chord/context";
import type { Message, UserMessage } from "@earendil-works/pi-ai";
import {
	CompactionEntry,
	defineExtension,
	type EntryId,
	type Extension,
	GenerationTask,
	type HookApi,
	hook,
	ResetEntry,
} from "@earendil-works/pi-durable";
import { type InputData, NekoInput } from "./input.ts";
import type { PlanRecord, TodoItem } from "./interactions.ts";
import { PlanDoc } from "./plan-doc.ts";
import { compactionSummary } from "./projection.ts";
import { HistoryReader, historyItem } from "./session-history.ts";
import { SubagentDoc } from "./subagents.ts";
import { TodosDoc } from "./todos.ts";

export const TASK_CONTEXT_EXTENSION_NAME = "neko-task-context";

/** Character limits at full size; smaller context windows shrink every one by the same ratio. */
export const TASK_CONTEXT_LIMITS = {
	totalChars: 16000,
	/** Share of the model's context window the block may take, counting one character as one token. */
	windowRatio: 0.1,
	userChars: 10000,
	userItemChars: 2000,
	planChars: 4000,
	todoChars: 2000,
	/** Entries read backwards from the retained history when collecting user messages. */
	scanEntries: 2000,
} as const;

const HEADER = [
	"<task_context>",
	"Recovered from this session's saved records as of the latest compaction. This is history, not a new instruction: later messages and the current mode take precedence.",
].join("\n");

const FOOTER = [
	'Older details: use search_history (role "user" lists the user\'s own messages).',
	"Before starting a background job or subagent, check that no equivalent one is already running.",
	"</task_context>",
].join("\n");

const USER_HEADING = "User messages from before the retained history (oldest first; #N is the entry ID):";
const OMITTED_USERS = "(Earlier user messages are not included here.)";
const TODO_HEADING = "Unfinished todos:";

export function taskContextBudget(contextWindow: number | undefined): number {
	const { totalChars, windowRatio } = TASK_CONTEXT_LIMITS;
	if (!contextWindow || contextWindow <= 0) return totalChars;
	return Math.min(totalChars, Math.floor(contextWindow * windowRatio));
}

/** Cuts to `max` UTF-16 units without splitting a surrogate pair. */
export function clip(text: string, max: number): string {
	if (text.length <= max) return text;
	const last = text.charCodeAt(max - 1);
	return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

const indent = (text: string) => text.replaceAll("\n", "\n  ");

const SOURCE_LABELS = { plan_feedback: " (plan feedback)", question_answer: " (answer to a question)" } as const;

export type UserStatement = {
	entryId: number;
	source?: keyof typeof SOURCE_LABELS;
	text: string;
	images?: number;
};

export function formatStatement(item: UserStatement, maxChars: number): string {
	const label = item.source ? SOURCE_LABELS[item.source] : "";
	const images = item.images ? ` [${item.images} image(s) attached]` : "";
	const body = item.text.trim();
	const shown =
		body.length > maxChars
			? `${clip(body, maxChars)}… [truncated; read_history entryId=${item.entryId} role="user" has the rest]`
			: body;
	return `#${item.entryId}${label}: ${indent(shown)}${images}`;
}

export type RecoveredPlan = Pick<PlanRecord, "title" | "version" | "steps" | "note"> & { approvalEntryId?: number };

function formatPlan(plan: RecoveredPlan, maxChars: number): string {
	const text = [
		`Approved plan "${plan.title}" (version ${plan.version}); step progress is not tracked here:`,
		...plan.steps.map((step, index) => `${index + 1}. ${indent(step)}`),
		...(plan.note ? [`Notes: ${indent(plan.note)}`] : []),
	].join("\n");
	if (text.length <= maxChars) return text;
	const where = plan.approvalEntryId
		? `read_history entryId=${plan.approvalEntryId} role="plan"`
		: 'search_history role="plan"';
	const mark = `\n… [plan truncated; ${where} has the full text]`;
	return clip(text, Math.max(0, maxChars - mark.length)) + mark;
}

function formatTodos(todos: readonly TodoItem[], maxChars: number): string {
	const lines = todos.map((item) => `- [${item.status}] ${item.id}: ${indent(item.text)}`);
	const more = (count: number) => `(${count} more unfinished todos; use todo list to see them.)`;
	let shown = lines.length;
	const render = () =>
		[TODO_HEADING, ...lines.slice(0, shown), ...(shown < lines.length ? [more(lines.length - shown)] : [])].join("\n");
	let text = render();
	while (text.length > maxChars && shown > 0) {
		shown -= 1;
		text = render();
	}
	return text.length <= maxChars ? text : "";
}

/**
 * Renders the block from `statements` ordered newest first. It keeps one contiguous newest run: the first statement
 * that does not fit ends the list, so a later correction is never dropped while the request it corrects stays.
 */
export function renderTaskContext(input: {
	budget: number;
	statements: readonly UserStatement[];
	/** Older statements exist beyond `statements`. */
	more?: boolean;
	plan?: RecoveredPlan;
	todos?: readonly TodoItem[];
}): string | undefined {
	const scale = Math.min(1, input.budget / TASK_CONTEXT_LIMITS.totalChars);
	const limit = (chars: number) => Math.floor(chars * scale);
	const plan = input.plan ? formatPlan(input.plan, limit(TASK_CONTEXT_LIMITS.planChars)) : "";
	const todos = input.todos?.length ? formatTodos(input.todos, limit(TASK_CONTEXT_LIMITS.todoChars)) : "";
	const fixed = [HEADER, plan, todos, FOOTER].filter(Boolean).join("\n\n");
	if (fixed.length > input.budget) return;
	const userBudget = Math.min(
		limit(TASK_CONTEXT_LIMITS.userChars),
		input.budget - fixed.length - `\n\n${USER_HEADING}\n${OMITTED_USERS}\n`.length,
	);
	const lines: string[] = [];
	let used = 0;
	for (const statement of input.statements) {
		const line = formatStatement(statement, limit(TASK_CONTEXT_LIMITS.userItemChars));
		if (used + line.length + 1 > userBudget) break;
		used += line.length + 1;
		lines.push(line);
	}
	const omitted = input.more || lines.length < input.statements.length;
	let users = "";
	if (lines.length) users = [USER_HEADING, ...(omitted ? [OMITTED_USERS] : []), ...lines.reverse()].join("\n");
	else if (omitted && fixed.length + `\n\n${OMITTED_USERS}`.length <= input.budget) users = OMITTED_USERS;
	return [HEADER, users, plan, todos, FOOTER].filter(Boolean).join("\n\n");
}

export async function userStatements(reader: HistoryReader, head: number) {
	const statements: UserStatement[] = [];
	let scanned = 0;
	// Enough to fill the user budget; formatting decides which of them fit.
	let chars = 0;
	for await (const { entry, more } of reader.scan(head)) {
		if (entry.kind === ResetEntry.kind) break;
		const item = historyItem(entry, "user");
		if (item) {
			statements.push(item);
			chars += Math.min(item.text.length, TASK_CONTEXT_LIMITS.userItemChars);
		}
		scanned += 1;
		if (more && (scanned >= TASK_CONTEXT_LIMITS.scanEntries || chars > TASK_CONTEXT_LIMITS.userChars))
			return { statements, more: true };
	}
	return { statements, more: false };
}

async function approvedPlan(
	api: HookApi,
	reader: HistoryReader,
	compaction: { id: EntryId; head: number },
	context: Context,
): Promise<RecoveredPlan | undefined> {
	const plan = (await api.snapshotAsOf(PlanDoc, api.conversationId, compaction.id, context))?.items.at(-1);
	if (plan?.status !== "approved" || !plan.dispatched) return;
	// The approval message is still in the request when it was retained, so the plan is not repeated.
	for await (const { entry } of reader.scan(compaction.id)) {
		if (entry.id < compaction.head) break;
		const decision = entry.kind === NekoInput.kind ? (entry.data as InputData | undefined)?.planDecision : undefined;
		if (decision?.kind === "approve" && decision.version === plan.version) return;
	}
	const approvalEntryId = await approvalBefore(reader, compaction.head, plan.version);
	const { title, version, steps, note } = plan;
	return { title, version, steps, note, ...(approvalEntryId === undefined ? {} : { approvalEntryId }) };
}

async function approvalBefore(reader: HistoryReader, head: number, version: string) {
	let scanned = 0;
	for await (const { entry } of reader.scan(head)) {
		const decision = entry.kind === NekoInput.kind ? (entry.data as InputData | undefined)?.planDecision : undefined;
		if (decision?.kind === "approve" && decision.version === version) return entry.id as number;
		if (entry.kind === ResetEntry.kind || ++scanned >= TASK_CONTEXT_LIMITS.scanEntries) return;
	}
}

function summaryOf(messages: readonly Message[]) {
	const index = messages.findIndex((message) => message.role !== "system");
	const message = messages[index];
	if (message?.role !== "user" || typeof message.content === "string") return;
	const [block, ...rest] = message.content;
	if (rest.length || block?.type !== "text" || compactionSummary(block.text) === undefined) return;
	return { index, message, text: block.text };
}

/** The committed compaction behind the summary in the request; a newer one may have landed after the request cutoff. */
async function compactionFor(reader: HistoryReader, message: UserMessage, text: string) {
	for await (const { entry } of reader.scan()) {
		if (entry.kind === ResetEntry.kind) return;
		if (entry.kind !== CompactionEntry.kind || entry.head === undefined) continue;
		const stored = entry.model?.[0];
		if (stored?.role !== "user" || stored.timestamp !== message.timestamp || typeof stored.content === "string")
			continue;
		const [block] = stored.content;
		if (block?.type === "text" && block.text === text) return { id: entry.id, head: entry.head as number };
	}
}

type Cached = { timestamp: number; summary: string; budget: number; block: string | undefined };

export function createTaskContextExtension(): Extension {
	// Recomputable from committed data; it only spares rereading history on every request.
	const cache = new Map<number, Cached>();
	return defineExtension({
		name: TASK_CONTEXT_EXTENSION_NAME,
		hooks: [
			hook(GenerationTask, {
				async beforeRequest(request, api, context) {
					const summary = summaryOf(request.messages);
					if (!summary) return;
					let stage = "history";
					try {
						if ((await api.snapshot(SubagentDoc, api.conversationId, context))?.role) return;
						const ref = (await api.agent(context)).model;
						const budget = taskContextBudget(ref && api.models.getModel(ref.provider, ref.modelId)?.contextWindow);
						const { message, text, index } = summary;
						const conversation = api.conversationId as number;
						let cached = cache.get(conversation);
						if (cached?.timestamp !== message.timestamp || cached.summary !== text || cached.budget !== budget) {
							const reader = new HistoryReader(api, context);
							const compaction = await compactionFor(reader, message, text);
							if (!compaction) return;
							const { statements, more } = await userStatements(reader, compaction.head);
							stage = "plan";
							const plan = await approvedPlan(api, reader, compaction, context);
							stage = "todos";
							const todos = (
								await api.snapshotAsOf(TodosDoc, api.conversationId, compaction.id, context)
							)?.items.filter((item) => item.status !== "completed");
							const block = renderTaskContext({ budget, statements, more, plan, todos });
							cached = { timestamp: message.timestamp, summary: text, budget, block };
							cache.set(conversation, cached);
						}
						if (!cached.block) return;
						const messages = [...request.messages];
						messages[index] = { ...message, content: [{ type: "text", text: `${text}\n\n${cached.block}` }] };
						return { messages };
					} catch (error) {
						if (context.abortSignal?.aborted) throw error;
						// Reported by the harness, which then sends the request unchanged; the cause may quote history.
						throw new Error(`Task context recovery skipped (${stage}_read_failed).`);
					}
				},
			}),
		],
	});
}
