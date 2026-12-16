import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
	computeScreenshotPruneCutoff,
	limitComputerUseContextScreenshots,
	OMITTED_SCREENSHOT_PLACEHOLDER,
} from "../src/computer-use/screenshots.ts";

function makeCuaToolResult(id: number): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: `c${id}`,
		toolName: "cua__get_window_state",
		content: [
			{ type: "text", text: `snapshot ${id}` },
			{ type: "image", mimeType: "image/jpeg", data: `IMG_${id}` },
		],
		isError: false,
		timestamp: id,
	};
}

function makeReadToolResult(id: number): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId: `r${id}`,
		toolName: "read",
		content: [{ type: "image", mimeType: "image/png", data: `READ_${id}` }],
		isError: false,
		timestamp: id,
	};
}

describe("Computer Use context screenshot budget", () => {
	it("computes deterministic batch cutoffs (max 6, keepRecent 3, stride 4)", () => {
		expect(computeScreenshotPruneCutoff(0)).toBe(0);
		expect(computeScreenshotPruneCutoff(6)).toBe(0);
		expect(computeScreenshotPruneCutoff(7)).toBe(4); // keeps 3
		expect(computeScreenshotPruneCutoff(8)).toBe(4); // keeps 4 (prefix stable!)
		expect(computeScreenshotPruneCutoff(9)).toBe(4); // keeps 5 (prefix stable!)
		expect(computeScreenshotPruneCutoff(10)).toBe(4); // keeps 6 (prefix stable!)
		expect(computeScreenshotPruneCutoff(11)).toBe(8); // prunes next batch of 4, keeps 3
	});

	it("replaces earliest cua__* screenshots with placeholders while preserving non-cua images and originals", () => {
		const messages: Message[] = [
			makeReadToolResult(0),
			...Array.from({ length: 7 }, (_, i) => makeCuaToolResult(i + 1)),
		];

		const pruned = limitComputerUseContextScreenshots(messages);
		// Non-cua `read` image is untouched
		expect((pruned[0] as ToolResultMessage).content[0]).toEqual({
			type: "image",
			mimeType: "image/png",
			data: "READ_0",
		});

		const remainingCuaImages = pruned
			.slice(1)
			.flatMap((m) => (m as ToolResultMessage).content)
			.filter((b) => b.type === "image");
		expect(remainingCuaImages).toHaveLength(3);
		expect(remainingCuaImages.map((b) => b.type === "image" && b.data)).toEqual(["IMG_5", "IMG_6", "IMG_7"]);

		const firstPruned = pruned[1] as ToolResultMessage;
		expect(firstPruned.content[1]).toEqual({ type: "text", text: OMITTED_SCREENSHOT_PLACEHOLDER });

		// Original message array is never mutated (transcript / UI retain all screenshots)
		expect((messages[1] as ToolResultMessage).content[1]).toEqual({
			type: "image",
			mimeType: "image/jpeg",
			data: "IMG_1",
		});

		// Deterministic across restarts (same input -> identical output)
		expect(limitComputerUseContextScreenshots(messages)).toEqual(pruned);
	});
});
