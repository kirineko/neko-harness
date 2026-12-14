import { describe, expect, it } from "vitest";
import {
	commandQueryAt,
	commandSuggestions,
	isCommandMenuQuery,
	isCommandQuery,
	leadingCommandToken,
	replaceCommandToken,
} from "../src/client/lib/command-suggestions.ts";

const skills = [
	{ name: "alpha", description: "First helper", location: "/a/SKILL.md", level: "user" as const },
	{ name: "beta", description: "Second helper", location: "/b/SKILL.md", level: "project" as const },
	{ name: "plugin:task", description: "Namespaced task", location: "/c/SKILL.md", level: "builtin" as const },
	{
		name: "openspec-explore",
		description: "Explore ideas and architecture",
		location: "/d/SKILL.md",
		level: "project" as const,
	},
];

describe("commandSuggestions", () => {
	it("groups built-ins and skills in browse mode and discovers skills by prefix or namespace", () => {
		const browse = commandSuggestions("/", skills);
		expect(browse.map((s) => s.label)).toEqual([
			"/compact",
			"/permission",
			"/skill:alpha",
			"/skill:beta",
			"/skill:plugin:task",
			"/skill:openspec-explore",
		]);
		expect(browse.map((s) => s.group)).toEqual(["commands", "commands", "skills", "skills", "skills", "skills"]);

		for (const text of ["/skill", "/skill:"]) {
			const matched = commandSuggestions(text, skills);
			expect(matched).toHaveLength(4);
			expect(matched.every((s) => s.label.startsWith("/skill:"))).toBe(true);
			expect(matched.every((s) => s.group === undefined)).toBe(true);
		}
		expect(commandSuggestions("/s", skills).filter((s) => s.label.startsWith("/skill:"))).toHaveLength(4);
		expect(commandSuggestions("/skill:b", skills).map((s) => s.label)).toEqual(["/skill:beta"]);
		expect(commandSuggestions("/co", skills)[0]?.label).toBe("/compact");
		expect(commandSuggestions("/unknown", skills)).toEqual([]);
		expect(commandSuggestions("/skill:", [])).toEqual([]);
	});

	it("lists /plan only when the gateway supports plan mode while still matching bare skill names", () => {
		expect(commandSuggestions("/", skills).map((s) => s.label)).not.toContain("/plan");
		const plNoPlan = commandSuggestions("/pl", skills, { plan: false }).map((s) => s.label);
		expect(plNoPlan).not.toContain("/plan");
		expect(plNoPlan[0]).toBe("/skill:plugin:task");
		expect(commandSuggestions("/pl", [], { plan: false })).toEqual([]);
		const withPlan = commandSuggestions("/", skills, { plan: true }).map((s) => s.label);
		expect(withPlan).toEqual([
			"/compact",
			"/plan",
			"/permission",
			"/skill:alpha",
			"/skill:beta",
			"/skill:plugin:task",
			"/skill:openspec-explore",
		]);
		const plWithPlan = commandSuggestions("/pl", skills, { plan: true });
		expect(plWithPlan.slice(0, 2).map((s) => s.label)).toEqual(["/plan", "/skill:plugin:task"]);
		expect(commandSuggestions("/plan", [], { plan: true })[0]).toMatchObject({
			label: "/plan",
			action: "execute",
		});
		expect(commandSuggestions("/plan", [], { plan: true })[0]?.description).toBeTruthy();
	});

	it("matches skills by bare name, word-boundary acronym, subsequence, and namespace-scoped fuzzy query", () => {
		const byExplore = commandSuggestions("/explore", skills);
		expect(byExplore[0]?.label).toBe("/skill:openspec-explore");
		expect(byExplore[0]?.labelMatches).toEqual([16, 17, 18, 19, 20, 21, 22]);

		const byAcronym = commandSuggestions("/oe", skills);
		expect(byAcronym[0]?.label).toBe("/skill:openspec-explore");
		expect(byAcronym[0]?.labelMatches).toEqual([7, 16]);

		const byNamespaced = commandSuggestions("/skill:oe", skills, { plan: true });
		expect(byNamespaced.map((s) => s.label)).toEqual(["/skill:openspec-explore"]);
		expect(byNamespaced[0]?.labelMatches).toEqual([1, 2, 3, 4, 5, 6, 7, 16]);

		const bySubseq = commandSuggestions("/CMPT", skills);
		expect(bySubseq[0]?.label).toBe("/compact");
		expect(bySubseq[0]?.labelMatches).toEqual([1, 3, 4, 7]);
	});

	it("supports description substring matching while blocking single ASCII letter noise", () => {
		const zhCompact = commandSuggestions("/压缩", skills, { plan: true });
		expect(zhCompact[0]?.label).toBe("/compact");
		expect(zhCompact[0]?.descriptionMatches?.length).toBe(2);

		const zhPerm = commandSuggestions("/权限", skills, { plan: true });
		expect(zhPerm[0]?.label).toBe("/permission");

		// Single ASCII letter "f" must not match "First helper" in description of `alpha`.
		const singleF = commandSuggestions("/f", skills, { plan: true });
		expect(singleF.map((s) => s.label)).not.toContain("/skill:alpha");

		// Two-letter English description query works as a lower-tier fallback.
		const arch = commandSuggestions("/arch", skills);
		expect(arch.map((s) => s.label)).toEqual(["/skill:openspec-explore"]);
		expect(arch[0]?.descriptionMatches?.length).toBe(4);
	});

	it("supports fuzzy /permission mode matching and toolbar rawQuery without leading slash", () => {
		expect(commandSuggestions("/permission edit", []).map((s) => s.label)).toEqual(["/permission auto-edit"]);
		expect(commandSuggestions("/permission ae", []).map((s) => s.label)).toEqual(["/permission auto-edit"]);
		expect(commandSuggestions("/permission 询问", []).map((s) => s.label)).toEqual(["/permission ask"]);

		expect(commandSuggestions("", skills, { rawQuery: "explore" })[0]?.label).toBe("/skill:openspec-explore");
		expect(commandSuggestions("", skills, { rawQuery: "openspec arch" })[0]?.label).toBe("/skill:openspec-explore");
		expect(commandSuggestions("", [], { rawQuery: "edit", mode: "permission-mode" }).map((s) => s.label)).toEqual([
			"/permission auto-edit",
		]);
	});

	it("assigns action semantics and builtin badges accurately", () => {
		const byLabel = new Map(commandSuggestions("/", skills, { plan: true }).map((s) => [s.label, s]));
		expect(byLabel.get("/compact")?.action).toBe("complete");
		expect(byLabel.get("/plan")?.action).toBe("execute");
		expect(byLabel.get("/permission")?.action).toBe("chain");
		expect(byLabel.get("/skill:alpha")?.action).toBe("complete");
		expect(commandSuggestions("/permission ", [])[0]?.action).toBe("execute");

		expect(byLabel.get("/skill:plugin:task")?.badge).toBe("内置");
		expect(byLabel.get("/skill:alpha")).not.toHaveProperty("badge");
		expect(byLabel.get("/skill:beta")).not.toHaveProperty("badge");
		expect(byLabel.get("/compact")).not.toHaveProperty("badge");
	});

	it("surfaces up to 3 deduplicated recent items in browse mode and boosts same-tier search matches without beating exact hits", () => {
		const extraSkills = [
			{ name: "openspec-archive", description: "Archive change", location: "/1/SKILL.md", level: "project" as const },
			{ name: "openspec-explore", description: "Explore ideas", location: "/2/SKILL.md", level: "project" as const },
			{ name: "plan-review", description: "Review plans", location: "/3/SKILL.md", level: "user" as const },
			{ name: "alpha", description: "Alpha", location: "/4/SKILL.md", level: "user" as const },
		];
		const recentKeys = ["skill:openspec-explore", "skill:deleted", "compact", "skill:alpha", "plan"];
		const browse = commandSuggestions("/", extraSkills, { plan: true, recentKeys });
		const recent = browse.filter((s) => s.group === "recent");
		expect(recent.map((s) => s.key)).toEqual(["skill:openspec-explore", "compact", "skill:alpha"]);
		// Deduplicated: items in "recent" do not appear again in later sections.
		expect(new Set(browse.map((s) => s.key)).size).toBe(browse.length);

		// Same-tier prefix search: MRU boosts openspec-explore ahead of openspec-archive.
		const openMatches = commandSuggestions("/open", extraSkills, {
			plan: true,
			recentKeys: ["skill:openspec-explore"],
		});
		expect(openMatches.map((s) => s.label)).toEqual(["/skill:openspec-explore", "/skill:openspec-archive"]);
		expect(openMatches.every((s) => s.group === undefined)).toBe(true);

		// Exact match (/plan) strictly beats MRU prefix match (/skill:plan-review) and same-named MRU skill (/skill:plan).
		const withSameNameSkill = [
			...extraSkills,
			{ name: "plan", description: "Custom plan skill", location: "/5/SKILL.md", level: "user" as const },
		];
		const planMatches = commandSuggestions("/plan", withSameNameSkill, {
			plan: true,
			recentKeys: ["skill:plan", "skill:plan-review"],
		});
		expect(planMatches[0]?.label).toBe("/plan");
		expect(planMatches[1]?.label).toBe("/skill:plan");
		expect(
			commandSuggestions("/skill:plan", withSameNameSkill, {
				plan: true,
				recentKeys: ["skill:plan"],
			}).map((s) => s.label),
		).toEqual(["/skill:plan", "/skill:plan-review"]);
	});
});

describe("commandQueryAt and replaceCommandToken", () => {
	it("preserves isCommandQuery / isCommandMenuQuery compatibility", () => {
		expect(isCommandQuery("/skill:plugin:task")).toBe(true);
		expect(isCommandQuery("  /plan")).toBe(true);
		expect(isCommandQuery("/skill:alpha args")).toBe(false);
		expect(isCommandQuery("/skill:alpha\nargs")).toBe(false);
		expect(isCommandQuery("email@example.com")).toBe(false);
		expect(isCommandMenuQuery("/permission au")).toBe(true);
		expect(isCommandMenuQuery("/permission ask ")).toBe(false);
	});

	it("detects leading command tokens with cursor awareness even when arguments follow", () => {
		const text = "/skill:b 请总结变更";
		expect(commandQueryAt(text, 8)).toEqual({ kind: "command", start: 0, end: 8, query: "skill:b" });
		expect(commandQueryAt(text, 4)).toEqual({ kind: "command", start: 0, end: 8, query: "skill:b" });
		expect(commandQueryAt(text, 9)).toBeNull();
		expect(commandQueryAt(text, text.length)).toBeNull();

		expect(commandQueryAt("  /co extra", 5)).toEqual({ kind: "command", start: 2, end: 5, query: "co" });
		expect(commandQueryAt("/permission au", 14)).toEqual({
			kind: "permission-mode",
			start: 0,
			end: 14,
			argStart: 12,
			query: "au",
		});
		expect(commandQueryAt("/permission ask ", 16)).toBeNull();
	});

	it("replaces command tokens in place without duplicating spaces and prepends cleanly to plain drafts", () => {
		const token = commandQueryAt("/skill:b 请总结变更", 8);
		expect(replaceCommandToken("/skill:b 请总结变更", token, "/skill:beta")).toEqual({
			text: "/skill:beta 请总结变更",
			cursor: 12,
			replaceStart: 0,
			replaceEnd: 8,
			inserted: "/skill:beta",
		});

		expect(replaceCommandToken("帮我整理会议纪要", null, "/skill:pdf")).toEqual({
			text: "/skill:pdf 帮我整理会议纪要",
			cursor: 11,
			replaceStart: 0,
			replaceEnd: 0,
			inserted: "/skill:pdf ",
		});

		const leading = leadingCommandToken("/skill:old 帮我整理");
		expect(replaceCommandToken("/skill:old 帮我整理", leading, "/skill:pdf")).toEqual({
			text: "/skill:pdf 帮我整理",
			cursor: 11,
			replaceStart: 0,
			replaceEnd: 10,
			inserted: "/skill:pdf",
		});

		const permToken = commandQueryAt("/permission au", 14);
		expect(replaceCommandToken("/permission au", permToken, "/permission auto-edit")).toEqual({
			text: "/permission auto-edit ",
			cursor: 22,
			replaceStart: 0,
			replaceEnd: 14,
			inserted: "/permission auto-edit ",
		});

		// Core splits `/skill:<name> <args>` strictly on literal ASCII space `" "`, so tabs must still get a space.
		const tabToken = commandQueryAt("/skill:p\targuments", 8);
		expect(replaceCommandToken("/skill:p\targuments", tabToken, "/skill:pdf")).toEqual({
			text: "/skill:pdf \targuments",
			cursor: 11,
			replaceStart: 0,
			replaceEnd: 8,
			inserted: "/skill:pdf ",
		});
		expect(replaceCommandToken("\tindented notes", null, "/skill:pdf")).toEqual({
			text: "/skill:pdf \tindented notes",
			cursor: 11,
			replaceStart: 0,
			replaceEnd: 0,
			inserted: "/skill:pdf ",
		});
	});
});
