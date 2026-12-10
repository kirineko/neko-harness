import "./support/lang-en.ts";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { NormalizedToolApproval } from "@neko-harness/core";
import { expect, it } from "vitest";
import { ApprovalDock } from "../src/approval-dock.ts";
import { StatusFooter } from "../src/components/footer.ts";
import { helpLines } from "../src/help-ui.ts";
import { commands } from "../src/labels.ts";
import { permissionItems, runPermissionSubcommand } from "../src/permission-ui.ts";
import { sessionStatusText } from "../src/workspace.ts";

const plain = (lines: readonly string[]) => lines.map(stripTerminalSequences).join("\n");

function makeApproval(overrides: Partial<NormalizedToolApproval> = {}): NormalizedToolApproval {
	return {
		id: 1,
		version: "v1",
		childId: 0,
		delegationTaskId: 0,
		callId: "call-1",
		command: "pnpm test",
		cwd: "/repo",
		timeout: 30,
		status: "pending",
		createdAt: 100,
		decidedAt: null,
		scope: "main",
		subagentRole: null,
		subagentTitle: null,
		viaCodemode: false,
		toolName: "bash",
		targetSummary: "pnpm test",
		preview: { kind: "bash", command: "pnpm test", cwd: "/repo", timeout: 30 },
		canonicalDigest: "d1",
		risk: [],
		suggestedRule: "bash(pnpm test *)",
		decisionScope: null,
		decisionRule: null,
		reason: null,
		...overrides,
	};
}

it("ApprovalDock renders 4 options with 1-4 shortcuts, supports R inline deny reason, and hides remember options on high risk", async () => {
	const notices: string[] = [];
	const calls: Array<{ id: number; decision: string; reason?: string }> = [];
	const dock = new ApprovalDock(
		() => {},
		(msg) => notices.push(msg),
	);

	// 1. Normal approval with suggestedRule -> 4 choices + 1-4 shortcut + cascade notice
	const editApproval = makeApproval({
		id: 10,
		viaCodemode: true,
		toolName: "edit",
		preview: { kind: "edit", path: "src/a.ts", resolvedPath: "/repo/src/a.ts", diff: "- old\n+ new", truncated: false },
		suggestedRule: "edit(workspace)",
	});
	dock.update([editApproval], async (input) => {
		calls.push({ id: input.id, decision: input.decision, ...(input.reason ? { reason: input.reason } : {}) });
		return { status: "allowed", cascadedCount: 2, appliedRule: "edit(workspace)" };
	});
	const rendered = plain(dock.render(100));
	expect(rendered).toContain("Via codemode");
	expect(rendered).toContain("Allow for session (edit(workspace))");
	expect(rendered).toContain("Always allow (edit(workspace))");
	expect(rendered).toContain("1-4");

	// Press '2' selects allow_session without submitting; Enter confirms it.
	dock.handleInput("2");
	await Promise.resolve();
	expect(calls).toEqual([]);
	dock.handleInput("\r");
	await Promise.resolve();
	expect(calls).toEqual([{ id: 10, decision: "allow_session" }]);
	expect(notices[0]).toContain("2");

	// 2. High-risk approval -> only 2 choices (no remember buttons), R enters deny reason input
	const highRisk = makeApproval({
		id: 11,
		risk: ["destructive_command"],
		suggestedRule: null,
		command: "rm -rf /tmp/x",
		preview: { kind: "bash", command: "rm -rf /tmp/x", cwd: "/repo", timeout: null },
	});
	dock.update([highRisk], async (input) => {
		calls.push({ id: input.id, decision: input.decision, ...(input.reason ? { reason: input.reason } : {}) });
		return { status: "denied", cascadedCount: 0, appliedRule: null };
	});
	const riskRendered = plain(dock.render(100));
	expect(riskRendered).toContain("High-risk");
	expect(riskRendered).not.toContain("Always allow");
	expect(riskRendered).toContain("1-2");

	dock.handleInput("r");
	for (const ch of "no rm") dock.handleInput(ch);
	dock.handleInput("\r");
	await Promise.resolve();
	expect(calls.at(-1)).toEqual({ id: 11, decision: "deny", reason: "no rm" });
});

it("StatusFooter displays non-yolo permission mode badge and standalone approval count", () => {
	const footer = new StatusFooter();
	footer.setStats({
		model: "deepseek/deepseek-flash",
		thinkingLevel: "high",
		busy: undefined,
		usageText: "In: 0 Out: 0 Cache: 0 $0.0000",
		cwd: "/work/demo",
		permissionMode: "yolo",
		approvalCount: 2,
		subagentCount: 0,
	});
	const yoloText = plain(footer.render(100));
	expect(yoloText).not.toContain("[yolo]");
	expect(yoloText).toContain("Approval 2");

	footer.setStats({
		model: "deepseek/deepseek-flash",
		thinkingLevel: "high",
		busy: undefined,
		usageText: "In: 0 Out: 0 Cache: 0 $0.0000",
		cwd: "/work/demo",
		permissionMode: "ask",
		approvalCount: 0,
		subagentCount: 0,
	});
	expect(plain(footer.render(100))).toContain("[ask]");

	expect(sessionStatusText({ status: "running", awaitingApproval: true })).toBe("Awaiting approval");
});

it("registers complete /permission command (no /perm) and supports instant switching and panel items", async () => {
	const names = commands().map((c) => c.name);
	expect(names).toContain("permission");
	expect(names).not.toContain("perm");
	expect(plain(helpLines("darwin"))).toContain("/permission");

	const notices: string[] = [];
	const switched: string[] = [];
	await runPermissionSubcommand(
		"auto-edit",
		{
			setPermissionMode: async ({ mode }) => {
				switched.push(mode);
				return { view: { mode, source: "session", sessionRules: [] }, cascadedCount: 0 };
			},
			clearSessionPermissionRules: async () => ({ mode: "auto-edit", source: "session", sessionRules: [] }),
		},
		(msg) => notices.push(msg),
	);
	expect(switched).toEqual(["auto-edit"]);
	expect(notices[0]).toContain("Auto-edit");

	await runPermissionSubcommand("invalid", undefined, (msg) => notices.push(msg));
	expect(notices[1]).toContain("/permission");

	const items = permissionItems(
		{
			revision: 1,
			effective: { defaultMode: "yolo", allow: ["bash(pnpm test *)"], deny: ["bash(rm -rf *)"] },
			saved: { defaultMode: null, allow: null, deny: null },
			config: {},
			source: "default",
		},
		{ mode: "ask", source: "session", sessionRules: ["edit(workspace)"] },
	);
	expect(items.some((i) => i.value === "session:ask" && i.rightLabel)).toBe(true);
	expect(items.some((i) => i.value === "session:clear")).toBe(true);
	expect(items.some((i) => i.value === "rm:deny:bash(rm -rf *)")).toBe(true);
	expect(items.some((i) => i.value === "rm:allow:bash(pnpm test *)")).toBe(true);
});
