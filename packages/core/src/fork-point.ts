import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { ForkAnchor } from "./fork-anchor.ts";
import type { InputData } from "./input.ts";
import { NekoInput } from "./input.ts";
import { userInputDraft } from "./queued.ts";

/** Rejection of a fork point; `CODE: text` like the other core errors, mapped to the UI language by the frontends. */
export const FORK_POINT_INVALID = "FORK_POINT_INVALID: This point cannot be used to fork the conversation.";

export type { ForkAnchor };

export type ForkPoint = {
	/** Last entry the new conversation keeps; `undefined` when nothing worth inheriting precedes the anchor. */
	readonly at: number | undefined;
	/** `before` only: what the user typed for the withdrawn message; images are counted, never restored. */
	readonly restored?: { readonly text: string; readonly images: number };
};

/** The part of a transcript entry the decision reads. */
export type ForkEntry = {
	readonly id: number;
	readonly kind: string;
	readonly model?: readonly Message[];
	readonly data?: unknown;
};

const invalid = () => new Error(FORK_POINT_INVALID);

/** The input data of an entry a user typed; job reports, plan decisions and sub-agent rounds are not user input. */
export function userInput(entry: ForkEntry): InputData | undefined {
	if (entry.kind !== NekoInput.kind || entry.model?.[0]?.role !== "user") return undefined;
	const data = entry.data as InputData | undefined;
	if (!data || data.subagentReport || data.jobReport || data.planDecision || data.subagentRoundId) return undefined;
	return data;
}

/**
 * Every tool call of a `toolUse` answer needs its result among the kept entries. Answers that ended any other way
 * never ran their calls (the projection shows them as "Not run"), so their calls must not block a later fork.
 */
function hasPendingToolCalls(entries: readonly ForkEntry[]): boolean {
	const called = new Set<string>();
	const settled = new Set<string>();
	for (const entry of entries)
		for (const message of entry.model ?? []) {
			if (message.role === "toolResult") settled.add(message.toolCallId);
			else if (message.role === "assistant" && (message as AssistantMessage).stopReason === "toolUse")
				for (const block of message.content) if (block.type === "toolCall") called.add(block.id);
		}
	for (const id of called) if (!settled.has(id)) return true;
	return false;
}

/**
 * Decide where a fork at `anchor` cuts the history, or reject it with `FORK_POINT_INVALID`.
 *
 * `entries` is the source's history through the anchor, newest first (the default scan order), so the anchor
 * must come first. Entry ids are global and not contiguous within one conversation, hence `before` takes the
 * entry that precedes the anchor in the list instead of `entryId - 1`. Pure: the caller reads the entries
 * inside the transaction that creates the fork, so the decision and the copied history are one snapshot.
 */
export function resolveForkPoint(anchor: ForkAnchor, entries: readonly ForkEntry[]): ForkPoint {
	const head = entries[0];
	if (!head || head.id !== anchor.entryId) throw invalid();
	if (anchor.kind === "after") {
		const answer = head.kind === "pi.assistant" ? head.model?.[0] : undefined;
		if (answer?.role !== "assistant" || (answer as AssistantMessage).stopReason !== "stop") throw invalid();
		if (hasPendingToolCalls(entries)) throw invalid();
		return { at: head.id };
	}
	const data = userInput(head);
	if (!data) throw invalid();
	const restored = userInputDraft((head.model![0] as { content: unknown }).content, data);
	const kept = entries.slice(1);
	const result = { text: restored.text, images: restored.images };
	// Without an earlier user input there is no history worth inheriting: the fork is an empty copy.
	if (!kept.some((entry) => userInput(entry))) return { at: undefined, restored: result };
	if (hasPendingToolCalls(kept)) throw invalid();
	return { at: kept[0]!.id, restored: result };
}
