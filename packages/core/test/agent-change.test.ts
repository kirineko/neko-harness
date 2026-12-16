import type { Agent, Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { agentChangeFor, agentSyncChange, enabledTools, onlyModeTools } from "../src/agent-change.ts";
import { CODEMODE_MODES } from "../src/codemode-mode.ts";
import { PLAN_INSTRUCTIONS } from "../src/plan-doc.ts";

const names = (list: readonly { name: string }[] | undefined) => list?.map((item) => item.name);
const tool = (name: string, deferred?: true) => ({ name, ...(deferred ? { deferred } : {}) }) as ToolRegistration;
const extension = (name: string) => ({ name }) as Extension;

const fakeAgent = (input: {
	tools: Array<string | { name: string; deferred?: true }>;
	callable?: string[];
	extensions?: string[];
	planning?: boolean;
}): Agent => {
	const mappedTools = input.tools.map((item) =>
		typeof item === "string" ? tool(item) : tool(item.name, item.deferred),
	);
	const callableNames = input.callable ?? mappedTools.map((t) => t.name);
	return {
		tools: mappedTools,
		callable: callableNames.map((n) => tool(n)),
		extensions: (input.extensions ?? ["codemode"]).map(extension),
		deferred: [],
		sections: [],
		thinkingLevel: "high",
		...(input.planning ? { instructions: PLAN_INSTRUCTIONS } : {}),
	} as unknown as Agent;
};

it("derives the agent configuration for every combination of plan mode and codemode mode", () => {
	const table = [
		{ codemode: "off", plan: "normal" },
		{ codemode: "off", plan: "plan" },
		{ codemode: "on", plan: "normal" },
		{ codemode: "on", plan: "plan" },
		{ codemode: "only", plan: "normal" },
		{ codemode: "only", plan: "plan" },
	] as const;
	for (const { codemode, plan } of table) {
		const change = agentChangeFor({ plan, codemode, role: "main" });
		const removed = names((change.tools as { remove?: ToolRegistration[] } | null)?.remove);
		expect(removed).toEqual(plan === "plan" ? ["edit", "write", "job"] : undefined);
		expect(change.instructions).toBe(plan === "plan" ? PLAN_INSTRUCTIONS : null);
		const extensions = change.extensions as { add?: Extension[]; remove?: Extension[] };
		expect(names(extensions.remove)).toEqual([
			...(codemode === "off" ? ["codemode"] : ["tool-search"]),
			...(plan === "plan" ? ["neko-computer-use"] : []),
		]);
		expect(names(extensions.add)).toEqual(codemode === "off" ? undefined : ["codemode"]);
		const modelTools = change.modelTools;
		if (codemode === "only")
			expect(names(modelTools as ToolRegistration[])).toEqual([
				"codemode",
				"todo",
				"ask_user",
				"subagent",
				...(plan === "plan" ? ["submit_plan"] : []),
			]);
		else if (plan === "plan") expect(names((modelTools as { add: ToolRegistration[] }).add)).toEqual(["submit_plan"]);
		else expect(modelTools).toBeNull();
	}
});

it("offers a subagent in only mode the codemode tool and its progress report", () => {
	for (const plan of ["normal", "plan"] as const)
		expect(onlyModeTools(plan, "subagent")).toEqual(["codemode", "report_progress"]);
	expect(
		names(agentChangeFor({ plan: "normal", codemode: "only", role: "subagent" }).modelTools as ToolRegistration[]),
	).toEqual(["codemode", "report_progress"]);
	const child = { plan: "normal", codemode: "only", role: "subagent" } as const;
	expect(
		agentSyncChange(fakeAgent({ tools: ["codemode", "report_progress"], callable: ["read", "codemode"] }), child),
	).toBeUndefined();
	expect(CODEMODE_MODES).toHaveLength(3);
});

it("changes nothing when the agent already matches, and only the mismatched aspect otherwise", () => {
	const on = { plan: "normal", codemode: "on", role: "main" } as const;
	expect(agentSyncChange(fakeAgent({ tools: ["read", "codemode"] }), on)).toBeUndefined();
	expect(agentSyncChange(fakeAgent({ tools: ["read"], extensions: [] }), on)?.extensions).toBeDefined();
	const off = { plan: "normal", codemode: "off", role: "main" } as const;
	expect(agentSyncChange(fakeAgent({ tools: ["read"], extensions: [] }), off)).toBeUndefined();
	const fix = agentSyncChange(fakeAgent({ tools: ["read", "codemode"] }), off)!;
	expect(names((fix.extensions as { remove: Extension[] }).remove)).toEqual(["codemode"]);
	expect(fix.tools).toBeUndefined();
	expect(fix.instructions).toBeUndefined();
	const only = { plan: "normal", codemode: "only", role: "main" } as const;
	expect(
		agentSyncChange(
			fakeAgent({ tools: ["codemode", "todo", "ask_user", "subagent"], callable: ["read", "codemode"] }),
			only,
		),
	).toBeUndefined();
	expect(agentSyncChange(fakeAgent({ tools: ["codemode", "bash"] }), only)).toBeDefined();
	const planOnly = { plan: "plan", codemode: "only", role: "main" } as const;
	expect(
		agentSyncChange(fakeAgent({ tools: ["codemode", "todo", "ask_user", "subagent"] }), planOnly)?.instructions,
	).toBe(PLAN_INSTRUCTIONS);
});

it("lists every enabled tool, including those that only scripts reach", () => {
	const agent = fakeAgent({ tools: ["codemode", "todo"], callable: ["read", "bash", "todo"] });
	expect(names(enabledTools(agent))).toEqual(["codemode", "todo", "read", "bash"]);
});

it("preserves deferred MCP tools loaded via tool_search across plan mode transitions", () => {
	const loaded = fakeAgent({
		tools: ["read", { name: "mcp__github__list_issues", deferred: true }],
		extensions: ["tool-search", "neko-mcp"],
	});
	const enterPlan = agentSyncChange(loaded, { plan: "plan", codemode: "off", role: "main" });
	expect(names((enterPlan?.modelTools as { add?: ToolRegistration[] })?.add)).toEqual([
		"submit_plan",
		"mcp__github__list_issues",
	]);

	const inPlan = fakeAgent({
		tools: ["read", { name: "submit_plan", deferred: true }, { name: "mcp__github__list_issues", deferred: true }],
		extensions: ["tool-search", "neko-mcp"],
		planning: true,
	});
	const leavePlan = agentSyncChange(inPlan, { plan: "normal", codemode: "off", role: "main" });
	expect(names((leavePlan?.modelTools as { add?: ToolRegistration[] })?.add)).toEqual(["mcp__github__list_issues"]);
});

it("preserves deferred cua__* tools across plan mode transitions and removes neko-computer-use while planning", () => {
	const loaded = fakeAgent({
		tools: ["read", { name: "cua__launch_app", deferred: true }],
		extensions: ["tool-search", "neko-computer-use"],
	});
	const enterPlan = agentSyncChange(loaded, { plan: "plan", codemode: "off", role: "main" });
	expect(names((enterPlan?.extensions as { remove?: Extension[] })?.remove)).toContain("neko-computer-use");
	expect(names((enterPlan?.modelTools as { add?: ToolRegistration[] })?.add)).toEqual([
		"submit_plan",
		"cua__launch_app",
	]);

	// While in plan mode, neko-computer-use is absent so agent.tools has no cua__* entries;
	// exiting plan mode restores stashed deferred cua__* tool declarations.
	const inPlan = fakeAgent({
		tools: ["read", { name: "submit_plan", deferred: true }],
		extensions: ["tool-search"],
		planning: true,
	});
	const leavePlan = agentSyncChange(
		inPlan,
		{ plan: "normal", codemode: "off", role: "main" },
		{ restoreDeferredTools: ["cua__launch_app", "cua__get_window_state"] },
	);
	expect(names((leavePlan?.modelTools as { add?: ToolRegistration[] })?.add)).toEqual([
		"cua__launch_app",
		"cua__get_window_state",
	]);
});
