import "./support/lang-en.ts";
import { stripTerminalSequences, Text } from "@earendil-works/pi-tui";
import { renderLayoutFrame } from "@earendil-works/pi-tui/dist/layout.js";
import type { NormalizedToolApproval } from "@neko-harness/core";
import { expect, it } from "vitest";
import { ApprovalDock } from "../src/approval-dock.ts";
import { createAppLayout } from "../src/layout.ts";

function makeApproval(overrides: Partial<NormalizedToolApproval> = {}): NormalizedToolApproval {
	return {
		id: 3,
		version: "v",
		childId: 2,
		delegationTaskId: 1,
		callId: "bash",
		command: "git status --short",
		cwd: "/work",
		timeout: null,
		status: "pending",
		createdAt: 0,
		decidedAt: null,
		scope: "subagent",
		subagentRole: "explore",
		subagentTitle: "Inspect",
		viaCodemode: false,
		toolName: "bash",
		targetSummary: "git status --short",
		preview: { kind: "bash", command: "git status --short", cwd: "/work", timeout: null },
		canonicalDigest: "d1",
		risk: [],
		suggestedRule: null,
		decisionScope: null,
		decisionRule: null,
		reason: null,
		...overrides,
	};
}

it("reviews unified approvals, automatically selects and explicitly confirms, and settled requests disappear", async () => {
	let items = [makeApproval()];
	const decisions: Array<{ id: number; decision: string; reason?: string }> = [];
	const decide = async (input: { id: number; version: string; decision: string; reason?: string }) => {
		decisions.push({ id: input.id, decision: input.decision, ...(input.reason ? { reason: input.reason } : {}) });
		const status = input.decision === "deny" ? ("denied" as const) : ("allowed" as const);
		items = items.map((a) => (a.id === input.id ? { ...a, status } : a));
		dock.update(items, decide);
		return { status, cascadedCount: 0, appliedRule: null };
	};
	const dock = new ApprovalDock(() => {});
	dock.update(items, decide);
	expect(dock.visible).toBe(true);
	for (const panelOpen of [false, true]) {
		for (const [width, height] of [
			[60, 16],
			[80, 24],
		] as const) {
			const layout = createAppLayout({
				transcript: new Text("Transcript", 0, 0),
				panel: { height: 1, render: () => ["Agent"], invalidate() {} },
				editor: new Text("Draft\nline\nline", 0, 0),
				footer: new Text("Footer\nKeys", 0, 0),
				notices: new Text("", 0, 0),
				panelOpen: () => panelOpen,
				approval: dock,
				approvalVisible: () => dock.visible,
			});
			const rows = renderLayoutFrame(layout, width, height, () => {})
				.lines.map(stripTerminalSequences)
				.join("\n");
			expect(rows).toContain("git status --short");
			expect(rows).toContain("Allow once");
			expect(rows).toContain("Confirm");
		}
	}
	// Esc never authorizes
	expect(dock.handleInput("\x1b")).toBe(true);
	expect(decisions).toEqual([]);
	expect(dock.handleInput("a")).toBe(true);
	expect(decisions).toEqual([]);
	dock.handleInput("\x1b[B");
	expect(decisions).toEqual([]);
	dock.handleInput("\r");
	await Promise.resolve();
	expect(decisions).toEqual([{ id: 3, decision: "deny" }]);
	expect(items[0]!.status).toBe("denied");
	expect(dock.visible).toBe(false);
	expect(dock.render(60)).toEqual([]);

	items = [
		makeApproval({
			id: 4,
			command: "echo next",
			preview: { kind: "bash", command: "echo next", cwd: "/work", timeout: null },
		}),
	];
	dock.update(items, decide);
	expect(dock.visible).toBe(true);
	expect(dock.focused).toBe(true);
	expect(dock.handleInput("a")).toBe(true);
	expect(decisions).toEqual([{ id: 3, decision: "deny" }]);
	dock.handleInput("\r"); // A new request cannot confirm before it has been rendered.
	expect(decisions).toEqual([{ id: 3, decision: "deny" }]);
	dock.render(60);
	// Number keys 1-4 select an option without immediately submitting; Enter confirms it.
	dock.handleInput("2");
	expect(decisions).toEqual([{ id: 3, decision: "deny" }]);
	dock.handleInput("1");
	expect(decisions).toEqual([{ id: 3, decision: "deny" }]);
	dock.handleInput("\r");
	await Promise.resolve();
	expect(decisions).toEqual([
		{ id: 3, decision: "deny" },
		{ id: 4, decision: "allow_once" },
	]);
	expect(items[0]!.status).toBe("allowed");
	dock.close();
});

it("ignores desktop-only computer_app approvals so TUI input is never blocked", () => {
	const dock = new ApprovalDock(() => {});
	const cuaApproval = makeApproval({
		id: 9,
		toolName: "cua__launch_app",
		preview: {
			kind: "computer_app",
			appId: "com.apple.calculator",
			displayId: "com.apple.calculator",
			appName: "Calculator",
			sensitive: false,
		},
	});
	dock.update([cuaApproval]);
	expect(dock.visible).toBe(false);
	expect(dock.focused).toBe(false);
	expect(dock.render(60)).toEqual([]);
	expect(dock.handleInput("a")).toBe(false);
	dock.close();
});
