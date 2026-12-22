import type { ConversationAbortResult, ConversationId, ConversationView } from "@earendil-works/pi-durable";
import { savedDefaultImagePrompt } from "./image-prompt.ts";
import { type InputData, NekoInput } from "./input.ts";

/** Longest preview broadcast with the view; the full text is read from the transcript once it is placed. */
export const QUEUED_PREVIEW_CHARS = 300;

/** A user input waiting in the conversation's inbox for a boundary. */
export type QueuedInput = {
	/** Submission id; pass it to `NekoSession.withdraw`. */
	id: number;
	mode: "steer" | "followUp";
	preview: string;
	images: number;
	skill?: { name: string; args: string };
};

/** A queued user input that stopping the run withdrew, as the user typed it; images are only counted. */
export type NekoWithdrawnInput = { text: string; images: number };

const textOf = (content: unknown): string => {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.flatMap((b) => (b && b.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("");
};

const clip = (text: string) => {
	const chars = [...text.replace(/\s+/g, " ").trim()];
	return chars.length > QUEUED_PREVIEW_CHARS ? `${chars.slice(0, QUEUED_PREVIEW_CHARS - 1).join("")}…` : chars.join("");
};

/**
 * What the user originally typed for one input, from its message content and saved `InputData`: a skill call is
 * restored as `/skill:<name> <args>`, the default image prompt the system added is not part of the text, and
 * images are only counted. Shared by queued-input withdrawal and fork-at-entry so both give the same text.
 */
export function userInputDraft(
	content: unknown,
	data: InputData,
): { text: string; images: number; skill?: { name: string; args: string } } {
	const defaultPrompt = Array.isArray(content)
		? savedDefaultImagePrompt(content as never, data.defaultImagePrompt)
		: undefined;
	const body = defaultPrompt && Array.isArray(content) ? content.slice(1) : content;
	const skill = data.skill ? { name: data.skill.name, args: data.skill.args } : undefined;
	return {
		text: skill ? `/skill:${skill.name}${skill.args ? ` ${skill.args}` : ""}` : textOf(body),
		images: data.images?.length ?? 0,
		...(skill ? { skill } : {}),
	};
}

/**
 * A queued input with its full text. `instructions` also admits the extra instructions the parent sent to a running
 * subagent (`InputData.subagentRoundId`); they are shown but are not the user's drafts, so withdrawal and steering,
 * which never pass it, leave them alone. System inputs (job reports, subagent reports) and writes are `undefined`.
 */
function queuedInput(
	raw: unknown,
	instructions: boolean,
): (Omit<QueuedInput, "preview"> & { text: string }) | undefined {
	const item = raw as { id: number; mode: string; content?: unknown; entry?: { kind?: string; data?: unknown } };
	if (item.mode !== "steer" && item.mode !== "followUp") return undefined;
	if (item.entry?.kind !== NekoInput.kind) return undefined;
	const data = item.entry.data as InputData | undefined;
	if (!data || data.subagentReport || data.jobReport || data.planDecision) return undefined;
	if (data.subagentRoundId && !instructions) return undefined;
	return { id: item.id, mode: item.mode, ...userInputDraft(item.content, data) };
}

/** A queued user input with its full text; system inputs (job reports, subagent rounds) and writes are `undefined`. */
export function queuedUserInput(raw: unknown): (Omit<QueuedInput, "preview"> & { text: string }) | undefined {
	return queuedInput(raw, false);
}

/** The session's own user inputs among what an abort withdrew, in acceptance order; system inputs are dropped. */
export function stoppedInputs(
	withdrawn: ConversationAbortResult["withdrawn"],
	conversationId: ConversationId,
): NekoWithdrawnInput[] {
	return withdrawn.flatMap((item) => {
		if (item.conversationId !== conversationId) return [];
		const input = queuedUserInput(item);
		return input ? [{ text: input.text, images: input.images }] : [];
	});
}

/**
 * User inputs of `pi.inbox` in acceptance order, with a bounded preview. A subagent's view also lists the
 * instructions sent to it, which stay queued until the child reaches its next boundary.
 */
export function projectQueued(view: ConversationView): QueuedInput[] {
	const items = (view.docs["pi.inbox"] as { items?: unknown[] } | undefined)?.items ?? [];
	return items.flatMap((raw) => {
		const input = queuedInput(raw, true);
		if (!input) return [];
		const { text, ...rest } = input;
		return [{ ...rest, preview: clip(text) }];
	});
}
