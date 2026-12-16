import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { defineExtension, type Extension, GenerationTask, hook } from "@earendil-works/pi-durable";
import { COMPUTER_USE_LIMITS, isComputerUseToolName } from "./types.ts";

export const COMPUTER_USE_SCREENSHOTS_EXTENSION_NAME = "neko-computer-use-screenshots";

export const OMITTED_SCREENSHOT_PLACEHOLDER =
	"[Earlier Computer Use screenshot omitted from model context to stay within the screenshot budget; call cua__get_window_state if fresh pixels are needed.]";

/**
 * Computes how many earliest Computer Use screenshots to replace with text placeholders.
 * Uses fixed batch steps (`max - keepRecent + 1`) so once a batch is pruned down to `keepRecent`,
 * the prefix stays identical for the next `max - keepRecent` turns (preserving prompt caching)
 * and remains 100% deterministic across gateway restarts without mutating stored session entries.
 */
export function computeScreenshotPruneCutoff(
	totalScreenshots: number,
	limits: {
		readonly maxScreenshots?: number;
		readonly keepRecent?: number;
	} = {},
): number {
	const max = limits.maxScreenshots ?? COMPUTER_USE_LIMITS.maxContextScreenshots;
	const keep = Math.min(max, Math.max(0, limits.keepRecent ?? COMPUTER_USE_LIMITS.keepRecentScreenshots));
	if (totalScreenshots <= max) return 0;
	const step = Math.max(1, max - keep + 1);
	const batches = Math.floor((totalScreenshots - max - 1) / step) + 1;
	return Math.min(totalScreenshots - keep, batches * step);
}

export function limitComputerUseContextScreenshots(
	messages: readonly Message[],
	limits: {
		readonly maxScreenshots?: number;
		readonly keepRecent?: number;
	} = {},
): readonly Message[] {
	let total = 0;
	for (const msg of messages) {
		if (msg.role !== "toolResult" || !isComputerUseToolName(msg.toolName)) continue;
		for (const block of msg.content) {
			if (block.type === "image") total += 1;
		}
	}

	const cutoff = computeScreenshotPruneCutoff(total, limits);
	if (cutoff <= 0) return messages;

	let seen = 0;
	return messages.map((msg): Message => {
		if (msg.role !== "toolResult" || !isComputerUseToolName(msg.toolName)) return msg;
		let changed = false;
		const nextContent: ToolResultMessage["content"] = msg.content.map((block) => {
			if (block.type !== "image") return block;
			const idx = seen;
			seen += 1;
			if (idx < cutoff) {
				changed = true;
				return { type: "text", text: OMITTED_SCREENSHOT_PLACEHOLDER };
			}
			return block;
		});
		return changed ? { ...msg, content: nextContent } : msg;
	});
}

export function createComputerUseScreenshotsExtension(): Extension {
	return defineExtension({
		name: COMPUTER_USE_SCREENSHOTS_EXTENSION_NAME,
		hooks: [
			hook(GenerationTask, {
				beforeRequest(request) {
					const pruned = limitComputerUseContextScreenshots(request.messages);
					return pruned === request.messages ? undefined : { messages: pruned };
				},
			}),
		],
	});
}
