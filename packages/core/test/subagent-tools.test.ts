import { expect, it } from "vitest";
import { SUBAGENT_BASE_TOOLS, SUBAGENT_BASES, SUBAGENT_READ_TOOLS } from "../src/subagent-tools.ts";
import { MAIN_ONLY_TOOLS } from "../src/subagents.ts";

it("lists each base role's tools without main-only tools", () => {
	for (const base of SUBAGENT_BASES)
		for (const tool of SUBAGENT_BASE_TOOLS[base]) {
			expect(MAIN_ONLY_TOOLS.has(tool)).toBe(false);
			expect(tool).not.toBe("subagent");
			expect(SUBAGENT_READ_TOOLS.every((read) => SUBAGENT_BASE_TOOLS[base].includes(read))).toBe(true);
		}
	expect(SUBAGENT_BASE_TOOLS.plan).toEqual(SUBAGENT_READ_TOOLS);
	expect(SUBAGENT_BASE_TOOLS.explore).toEqual([...SUBAGENT_READ_TOOLS, "bash"]);
	expect(SUBAGENT_BASE_TOOLS.coder).toEqual(
		expect.arrayContaining([...SUBAGENT_BASE_TOOLS.explore, "edit", "write", "job"]),
	);
});
