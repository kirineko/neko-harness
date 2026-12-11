import { expect, it } from "vitest";
import { forkAnchorOf } from "../src/fork-anchor.ts";
import type { ChatItem } from "../src/projection.ts";

const item = (value: Record<string, unknown>) => value as unknown as ChatItem;

it("anchors a user message before it", () => {
	expect(forkAnchorOf(item({ type: "user", id: 7, text: "hi" }))).toEqual({ kind: "before", entryId: 7 });
});

it("offers nothing for a sub-agent round input", () => {
	expect(forkAnchorOf(item({ type: "user", id: 7, text: "x", subagentRoundId: 3 }))).toBeUndefined();
});

it("anchors only a normally finished assistant answer, after it", () => {
	expect(forkAnchorOf(item({ type: "assistant", id: 9, stopReason: "stop" }))).toEqual({ kind: "after", entryId: 9 });
	for (const stopReason of ["toolUse", "aborted", "error", "length", null])
		expect(forkAnchorOf(item({ type: "assistant", id: 9, stopReason }))).toBeUndefined();
});

it("offers nothing for tool cards and system records", () => {
	expect(forkAnchorOf(item({ type: "tool", callId: "c" }))).toBeUndefined();
	expect(forkAnchorOf(item({ type: "system", id: 5, text: "[context compacted]" }))).toBeUndefined();
	expect(forkAnchorOf(item({ type: "system", id: 6, text: "done", jobId: "j1" }))).toBeUndefined();
});
