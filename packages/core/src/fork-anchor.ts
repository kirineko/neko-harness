import type { ChatItem } from "./projection.ts";

/** `before` stops ahead of a user message and hands its text back; `after` keeps a finished assistant answer. */
export type ForkAnchor = { readonly kind: "before" | "after"; readonly entryId: number };

/**
 * The fork anchor a projected item offers, or `undefined` when it offers none: user messages (not a sub-agent's
 * round input) fork `before`, normally finished assistant answers fork `after`. Tool cards, system records, job
 * reports and plan decisions never do. Frontends use it to decide where to show the entry; the server validates
 * the anchor on its own (`resolveForkPoint`).
 */
export function forkAnchorOf(item: ChatItem): ForkAnchor | undefined {
	if (item.type === "user") return item.subagentRoundId ? undefined : { kind: "before", entryId: item.id };
	if (item.type === "assistant" && item.stopReason === "stop") return { kind: "after", entryId: item.id };
	return undefined;
}
