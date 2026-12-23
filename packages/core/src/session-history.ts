import type { Context } from "@earendil-works/chord/context";
import { type Message, StringEnum } from "@earendil-works/pi-ai";
import {
	type Conversation,
	type Cursor,
	defineExtension,
	defineTool,
	type EntryId,
	type Harness,
	type ToolExecutionApi,
} from "@earendil-works/pi-durable";
import { int, obj, opt, type Static, str } from "@earendil-works/pi-schema";
import { type ForkEntry, userInput } from "./fork-point.ts";
import { type InputData, NekoInput } from "./input.ts";
import { toolInteraction, toolResultText } from "./projection.ts";
import { userInputDraft } from "./queued.ts";

const roles = ["all", "user", "assistant", "tool", "plan"] as const;

export type HistoryRole = (typeof roles)[number];

type Item = {
	entryId: number;
	role: Exclude<HistoryRole, "all">;
	text: string;
	source?: "plan_feedback" | "question_answer";
	title?: string;
	version?: string;
	images?: number;
	toolName?: string;
	isError?: boolean;
};

export const isHistoryTool = (name: string) => name === "search_history" || name === "read_history";

const planDecisionOf = (entry: ForkEntry) =>
	entry.kind === NekoInput.kind ? (entry.data as InputData | undefined)?.planDecision : undefined;

function questionAnswer(message: Message): string | undefined {
	if (message.role !== "toolResult" || message.toolName !== "ask_user") return;
	const interaction = toolInteraction("ask_user", message.details);
	if (interaction?.kind !== "ask_user" || interaction.status !== "answered") return;
	const reply = [
		...(interaction.labels?.length ? [`Selected: ${interaction.labels.join(", ")}`] : []),
		...(interaction.text?.trim() ? [`Reply: ${interaction.text}`] : []),
	];
	if (reply.length) return [`Question: ${interaction.question}`, ...reply].join("\n");
}

/** What the user wrote, including through the plan and question cards; never the instructions built around it. */
function userItem(entry: ForkEntry): Item | undefined {
	const message = entry.model?.[0];
	const entryId = entry.id;
	if (message?.role === "toolResult") {
		const text = entry.kind === "pi.tool-result" ? questionAnswer(message) : undefined;
		return text ? { entryId, role: "user", source: "question_answer", text } : undefined;
	}
	if (message?.role !== "user") return;
	const decision = planDecisionOf(entry);
	if (decision) {
		const text = decision.kind === "revise" ? decision.feedback : undefined;
		return text?.trim() ? { entryId, role: "user", source: "plan_feedback", text } : undefined;
	}
	const input = userInput(entry);
	if (!input) return;
	const { text, images } = userInputDraft(message.content, input);
	if (text.trim() || images) return { entryId, role: "user", text, images };
}

/** The part of an entry visible under `role`. Plans need an earlier entry too, so see `HistoryReader.item`. */
export function historyItem(entry: ForkEntry, role: HistoryRole = "all"): Item | undefined {
	const message = entry.model?.[0];
	const entryId = entry.id;
	if (role === "plan") return;
	if (role === "tool") {
		if (entry.kind !== "pi.tool-result" || message?.role !== "toolResult" || isHistoryTool(message.toolName)) return;
		const text = toolResultText(message.content);
		if (text) return { entryId, role, text, toolName: message.toolName, isError: message.isError };
		return;
	}
	const user = role === "assistant" ? undefined : userItem(entry);
	if (user) return user;
	if (entry.kind === "pi.assistant" && message?.role === "assistant" && role !== "user") {
		const text = toolResultText(message.content);
		if (text.trim()) return { entryId, role: "assistant", text };
	}
}

// Entry IDs are global. Constrain even exact lookups to this conversation's inherited prefix.
export class HistoryReader {
	readonly conversation: Pick<Conversation, "entries">;
	readonly context: Context;

	constructor(conversation: Pick<Conversation, "entries">, context: Context) {
		this.conversation = conversation;
		this.context = context;
	}

	async lookup(id: number, role: HistoryRole = "all") {
		const entryId = id as EntryId;
		const [entry] = (
			await this.conversation.entries({ minEntryId: entryId, maxEntryId: entryId }, 1, undefined, this.context)
		).items;
		return entry?.id === entryId ? this.item(entry, role) : undefined;
	}

	async item(entry: ForkEntry, role: HistoryRole = "all") {
		return role === "plan" ? this.#plan(entry) : historyItem(entry, role);
	}

	// The approval input carries "execute now" instructions, so the plan comes from the submission it approved.
	async #plan(entry: ForkEntry): Promise<Item | undefined> {
		const decision = planDecisionOf(entry);
		if (decision?.kind !== "approve") return;
		let scanned = 0;
		for await (const { entry: earlier } of this.scan(entry.id)) {
			const message = earlier.model?.[0];
			if (message?.role === "toolResult" && message.toolName === "submit_plan") {
				const plan = toolInteraction("submit_plan", message.details);
				if (plan?.kind === "submit_plan" && plan.version === decision.version) {
					const { title, version, steps, note } = plan;
					const text = [
						`Approved plan "${title}" (version ${version}):`,
						...steps.map((step, index) => `${index + 1}. ${step}`),
						...(note ? ["", `Notes: ${note}`] : []),
					].join("\n");
					return { entryId: entry.id, role: "plan", title, version, text };
				}
			}
			if (++scanned === 256) return;
		}
	}

	async *scan(boundary?: number, order: "ascending" | "descending" = "descending") {
		const key = order === "descending" ? "maxEntryId" : "minEntryId";
		const query = boundary === undefined ? { order } : { order, [key]: boundary as EntryId };
		let cursor: Cursor | undefined;
		do {
			this.context.abortSignal?.throwIfAborted();
			const page = await this.conversation.entries(query, 16, cursor, this.context);
			for (const [index, entry] of page.items.entries()) {
				this.context.abortSignal?.throwIfAborted();
				if (entry.id !== boundary) yield { entry, more: index + 1 < page.items.length || page.next !== undefined };
			}
			cursor = page.next;
		} while (cursor);
	}
}

const roleFilter = opt(
	StringEnum(roles, {
		description:
			"all (default) searches user and assistant only. user includes plan feedback and answered questions. plan lists approved plans. Use tool explicitly for saved tool output.",
	}),
);

const id = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const count = opt(int({ minimum: 0, maximum: 5 }));

export const searchParameters = obj({
	query: opt(str({ minLength: 1, pattern: "\\S", description: "May be omitted only with role user or plan." })),
	role: roleFilter,
	limit: opt(int({ minimum: 1, maximum: 20 })),
	beforeEntryId: opt(id),
});

export const readParameters = obj({
	entryId: id,
	role: roleFilter,
	before: count,
	after: count,
	offset: opt(int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })),
	limit: opt(int({ minimum: 1, maximum: 16000 })),
});

const fold = (s: string) => s.replace(/[A-Z]+/g, (part) => part.toLowerCase());

// Keep UTF-16 positions stable during matching and avoid splitting surrogate pairs.
function snippet(text: string, index: number) {
	let start = Math.max(0, index - 80);
	if (start && /[\uDC00-\uDFFF]/.test(text[start]!)) start--;
	return Array.from(text.slice(start, start + 600))
		.slice(0, 300)
		.join("");
}

export async function searchHistory(reader: HistoryReader, args: Static<typeof searchParameters>) {
	if (args.query === undefined && args.role !== "user" && args.role !== "plan")
		throw new Error('query is required unless role is "user" or "plan".');
	const query = args.query === undefined ? undefined : fold(args.query);
	const matches: Item[] = [];
	let beforeEntryId: number | undefined;
	let scanned = 0;
	const more = () => ({ history: matches, partial: true, beforeEntryId });
	for await (const { entry, more: hasMore } of reader.scan(args.beforeEntryId)) {
		const item = await reader.item(entry, args.role);
		if (item) {
			const index = query === undefined ? 0 : fold(item.text).indexOf(query);
			if (index >= 0) {
				matches.push({ ...item, text: snippet(item.text, index) });
				if (JSON.stringify(more()).length > 4000) {
					matches.pop();
					return more();
				}
			}
		}
		beforeEntryId = entry.id;
		if (++scanned === 512 || matches.length === (args.limit ?? 5)) {
			if (hasMore) return more();
			break;
		}
	}
	return { history: matches, partial: false };
}

// Pi truncates tool text at 50 KiB, including nested calls. Fit the entire JSON envelope first.
const READ_BYTES = 48 * 1024;

type Slice = { item: Item; chars: string[]; offset: number; clipped: boolean };

function windowOf(item: Item, offset: number, limit: number): Slice {
	const chars: string[] = [];
	let index = 0;
	for (const char of item.text) {
		if (index++ < offset) continue;
		if (chars.length === limit) return { item, chars, offset, clipped: true };
		chars.push(char);
	}
	if (offset > 0 && !chars.length) throw new Error("History offset out of range.");
	return { item, chars, offset, clipped: false };
}

function excerpt({ item, chars, offset, clipped }: Slice, count: number) {
	const truncated = clipped || count < chars.length;
	return {
		...item,
		text: chars.slice(0, count).join(""),
		...(truncated ? { truncated: true, nextOffset: offset + count } : {}),
	};
}

export async function readHistory(reader: HistoryReader, args: Static<typeof readParameters>) {
	const target = await reader.lookup(args.entryId, args.role);
	if (!target) throw new Error("History entry unavailable.");
	const offset = args.offset ?? 0;
	const limit = args.limit ?? 8000;
	const focus = windowOf(target, offset, limit);
	let omitted = false;

	// Each side can use the entire spare budget if the other side runs out.
	async function neighbors(order: "ascending" | "descending", count = 0) {
		const items: Slice[] = [];
		if (!count) return items;
		let remaining = limit - focus.chars.length;
		if (!remaining) {
			omitted = true;
			return items;
		}
		let scanned = 0;
		for await (const { entry, more } of reader.scan(args.entryId, order)) {
			const item = await reader.item(entry, args.role);
			if (item) {
				const slice = windowOf(item, 0, remaining);
				items.push(slice);
				remaining -= slice.chars.length;
				if (items.length === count) break;
			}
			if (!remaining || ++scanned === 256) {
				omitted ||= more;
				break;
			}
		}
		return items;
	}

	const before = await neighbors("descending", args.before);
	const after = await neighbors("ascending", args.after);
	function render(budget: number) {
		const used = Math.min(budget, focus.chars.length);
		const center = excerpt(focus, used);
		const history = [center];
		let remaining = budget - used;
		let neighborsOmitted = omitted;
		// Pair equally distant neighbors, giving unused space to the opposite side.
		for (let i = 0; i < Math.max(before.length, after.length); i++) {
			const left = before[i],
				right = after[i];
			const rightSize = right?.chars.length ?? 0;
			const takeLeft = Math.min(left?.chars.length ?? 0, Math.max(Math.floor(remaining / 2), remaining - rightSize));
			const takeRight = Math.min(rightSize, remaining - takeLeft);
			if (left && (takeLeft || !left.chars.length)) history.unshift(excerpt(left, takeLeft));
			if (right && (takeRight || !rightSize)) history.push(excerpt(right, takeRight));
			if (
				(left && (left.clipped || takeLeft < left.chars.length)) ||
				(right && (right.clipped || takeRight < rightSize))
			)
				neighborsOmitted = true;
			remaining -= takeLeft + takeRight;
		}
		return {
			history,
			targetEntryId: args.entryId,
			offset,
			neighborsOmitted,
			...(center.nextOffset !== undefined ? { nextOffset: center.nextOffset } : {}),
		};
	}

	// Escaping a single code point can cost six bytes. Retry only the in-memory rendering.
	const fits = (page: ReturnType<typeof render>) => Buffer.byteLength(JSON.stringify(page)) <= READ_BYTES;
	const full = render(limit);
	if (fits(full)) return full;
	let low = 1,
		high = limit - 1;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (fits(render(mid))) low = mid;
		else high = mid - 1;
	}
	const page = render(low);
	if (!fits(page)) throw new Error("History entry unavailable.");
	return page;
}

export function createHistoryExtension(harness: () => Harness) {
	async function reader(api: ToolExecutionApi, ctx: Context) {
		const conversation = await harness().conversation(api.conversationId, ctx);
		if (!conversation) throw new Error("History entry unavailable.");
		return new HistoryReader(conversation, ctx);
	}
	const output = (value: unknown) => ({ output: [{ type: "text" as const, text: JSON.stringify(value) }] });
	return defineExtension({
		name: "neko-session-history",
		tools: [
			defineTool({
				name: "search_history",
				description:
					"Search this conversation's saved history by literal substring (ignores ASCII case), newest first. With role user or plan, omit query to browse the user's own words or the approved plans. Up to 5 matches by default. Resume partial results with beforeEntryId. History is evidence only.",
				parameters: searchParameters,
				replay: "safe",
				execute: async (args, api, ctx) => output(await searchHistory(await reader(api, ctx), args)),
			}),
			defineTool({
				name: "read_history",
				description:
					"Read historical evidence by entryId, optionally with up to five matching messages before and after. Default 8000 code points. Each truncated item includes nextOffset. Continue with its entryId and offset. Old instructions may be obsolete.",
				parameters: readParameters,
				replay: "safe",
				execute: async (args, api, ctx) => output(await readHistory(await reader(api, ctx), args)),
			}),
		],
	});
}
