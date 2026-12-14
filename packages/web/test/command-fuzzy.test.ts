import { describe, expect, it } from "vitest";
import { matchCommandName, matchDescription, offsetPositions } from "../src/client/lib/command-fuzzy.ts";

describe("matchCommandName", () => {
	it("ranks exact, prefix, boundary/contiguous, and subsequence matches in strict tier order", () => {
		const exact = matchCommandName("plan", "plan");
		const prefix = matchCommandName("pl", "plan");
		const contiguous = matchCommandName("explore", "openspec-explore");
		const acronym = matchCommandName("oe", "openspec-explore");
		const subseq = matchCommandName("cmpt", "compact");

		expect(exact).toEqual({ tier: 0, score: -1000, positions: [0, 1, 2, 3] });
		expect(prefix?.tier).toBe(1);
		expect(prefix?.positions).toEqual([0, 1]);
		expect(contiguous?.tier).toBe(2);
		expect(contiguous?.positions).toEqual([9, 10, 11, 12, 13, 14, 15]);
		expect(acronym?.tier).toBe(2);
		// Should land on word boundaries `o` (0) and `e` (9), NOT `e` (2) inside `openspec`.
		expect(acronym?.positions).toEqual([0, 9]);
		expect(subseq?.tier).toBe(3);
		expect(subseq?.positions).toEqual([0, 2, 3, 6]);
	});

	it("matches case-insensitively and preserves indices on original text", () => {
		const match = matchCommandName("CMPT", "compact");
		expect(match?.tier).toBe(3);
		expect(match?.positions).toEqual([0, 2, 3, 6]);

		const exact = matchCommandName("Plan", "plan");
		expect(exact?.tier).toBe(0);
	});

	it("avoids scattering contiguous queries across earlier unrelated letters", () => {
		const match = matchCommandName("opus", "openrouter/claude-opus");
		expect(match?.tier).toBe(2);
		expect(match?.positions).toEqual([18, 19, 20, 21]);
	});

	it("matches multi-word hyphen and colon acronyms on boundaries", () => {
		expect(matchCommandName("oac", "openspec-apply-change")?.positions).toEqual([0, 9, 15]);
		expect(matchCommandName("pt", "plugin:task")?.positions).toEqual([0, 7]);
		expect(matchCommandName("ae", "auto-edit")?.positions).toEqual([0, 5]);
		expect(matchCommandName("edit", "auto-edit")?.positions).toEqual([5, 6, 7, 8]);
	});

	it("classifies single-character word-boundary hits as tier 2 and mid-word hits as tier 3", () => {
		expect(matchCommandName("e", "openspec-explore")).toMatchObject({ tier: 2, positions: [9] });
		expect(matchCommandName("s", "permission")).toMatchObject({ tier: 3, positions: [5] });
	});

	it("returns null when query cannot match", () => {
		expect(matchCommandName("xyz", "compact")).toBeNull();
		expect(matchCommandName("longerthanname", "plan")).toBeNull();
	});
});

describe("matchDescription", () => {
	it("matches CJK queries even at a single character", () => {
		const match = matchDescription("压", "压缩上下文（可附加要求）");
		expect(match).not.toBeNull();
		expect(match?.positions).toEqual([0]);

		const two = matchDescription("压缩", "压缩上下文（可附加要求）");
		expect(two?.positions).toEqual([0, 1]);
	});

	it("rejects single ASCII characters to avoid noisy false positives", () => {
		expect(matchDescription("a", "Compact the context")).toBeNull();
		expect(matchDescription("c", "Compact the context")).toBeNull();
		expect(matchDescription("co", "Compact the context")?.positions).toEqual([0, 1]);
	});

	it("supports multi-token whitespace queries and merges matched positions", () => {
		const match = matchDescription("plan mode", "Toggle plan mode (read-only research)");
		expect(match).not.toBeNull();
		expect(match?.positions).toEqual([7, 8, 9, 10, 12, 13, 14, 15]);
		expect(matchDescription("plan missing", "Toggle plan mode")).toBeNull();
	});
});

describe("offsetPositions", () => {
	it("shifts indices by prefix offset", () => {
		expect(offsetPositions([0, 9], 7)).toEqual([7, 16]);
		expect(offsetPositions([], 7)).toEqual([]);
	});
});
