import type { NormalizedToolApproval } from "@neko-harness/core";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { commandSuggestions, isCommandMenuQuery } from "../src/client/lib/command-suggestions.ts";
import { sessionStatusText } from "../src/client/lib/interactions.ts";
import { parsePermissionCommandMode, permissionCommandArgs } from "../src/client/lib/permission-ui.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>");

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { ApprovalCard } = await import("../src/client/components/approval-card.tsx");
const { PermissionSettingsPanel } = await import("../src/client/components/permission-settings-panel.tsx");

function mount(node: React.ReactElement) {
	const host = document.createElement("div");
	document.body.appendChild(host);
	const root = createRoot(host);
	act(() => {
		root.render(node);
	});
	return {
		host,
		unmount() {
			act(() => root.unmount());
			host.remove();
		},
	};
}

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
		createdAt: 1_700_000_000_000,
		decidedAt: null,
		scope: "main",
		subagentRole: null,
		subagentTitle: null,
		viaCodemode: false,
		toolName: "bash",
		targetSummary: "pnpm test",
		preview: { kind: "bash", command: "pnpm test", cwd: "/repo", timeout: 30 },
		canonicalDigest: "digest-1",
		risk: [],
		suggestedRule: "bash(pnpm test *)",
		decisionScope: null,
		decisionRule: null,
		reason: null,
		...overrides,
	};
}

describe("Web permissions & unified approval UI", () => {
	let mounted: ReturnType<typeof mount> | undefined;

	afterEach(() => {
		mounted?.unmount();
		mounted = undefined;
	});

	it("renders 4 approval actions for normal bash/edit calls and supports optional deny reason", async () => {
		const decide = vi.fn(async () => ({ status: "allowed", cascadedCount: 0, appliedRule: null }));
		const item = makeApproval({
			viaCodemode: true,
			toolName: "edit",
			preview: { kind: "edit", path: "a.ts", resolvedPath: "/repo/a.ts", diff: "- old\n+ new", truncated: false },
			suggestedRule: "edit(workspace)",
		});
		mounted = mount(React.createElement(ApprovalCard, { item, decide }));

		expect(mounted.host.textContent).toContain("codemode");
		expect(mounted.host.textContent).toContain("/repo/a.ts");
		expect(mounted.host.querySelector('[data-approval-action="allow_once"]')).not.toBeNull();
		expect(mounted.host.querySelector('[data-approval-action="allow_session"]')).not.toBeNull();
		expect(mounted.host.querySelector('[data-approval-action="allow_always"]')).not.toBeNull();
		expect(mounted.host.querySelector('[data-approval-action="deny"]')).not.toBeNull();

		await act(async () => {
			mounted!.host.querySelector<HTMLButtonElement>('[data-approval-action="allow_session"]')?.click();
		});
		expect(decide).toHaveBeenCalledWith({ decision: "allow_session" });
	});

	it("hides remember buttons and shows high-risk warning for destructive or outside-workspace approvals", async () => {
		const decide = vi.fn(async () => ({ status: "denied", cascadedCount: 0, appliedRule: null }));
		const item = makeApproval({
			risk: ["outside_workspace", "protected_path"],
			suggestedRule: null,
			toolName: "write",
			preview: {
				kind: "write",
				path: "/etc/secret",
				resolvedPath: "/etc/secret",
				contentPreview: "TOKEN=123",
				bytes: 9,
				lines: 1,
				overwrite: true,
				truncated: false,
			},
		});
		mounted = mount(React.createElement(ApprovalCard, { item, decide }));

		expect(mounted.host.querySelector("[data-approval-high-risk]")).not.toBeNull();
		expect(mounted.host.querySelector('[data-approval-action="allow_once"]')).not.toBeNull();
		expect(mounted.host.querySelector('[data-approval-action="allow_session"]')).toBeNull();
		expect(mounted.host.querySelector('[data-approval-action="allow_always"]')).toBeNull();
		expect(mounted.host.querySelector('[data-approval-action="deny"]')).not.toBeNull();
	});

	it("validates and manages global permission settings and deny presets", async () => {
		const onSetDefaultMode = vi.fn(async () => {});
		const onAddRule = vi.fn(async () => {});
		const onRemoveRule = vi.fn(async () => {});
		const onReset = vi.fn(async () => {});

		mounted = mount(
			React.createElement(PermissionSettingsPanel, {
				settings: {
					revision: 1,
					effective: { defaultMode: "yolo", allow: ["bash(pnpm test *)"], deny: [] },
					saved: { defaultMode: null, allow: null, deny: null },
					config: {},
					source: "default",
				},
				ready: true,
				onSetDefaultMode,
				onAddRule,
				onRemoveRule,
				onReset,
			}),
		);

		const askRadio = mounted.host.querySelector<HTMLInputElement>('input[type="radio"][value="ask"]');
		expect(askRadio).not.toBeNull();
		await act(async () => {
			askRadio!.click();
		});
		expect(onSetDefaultMode).toHaveBeenCalledWith("ask");

		const presetBtn = mounted.host.querySelector<HTMLButtonElement>('button[title="write(**/.env*)"]');
		expect(presetBtn).not.toBeNull();
		await act(async () => {
			presetBtn!.click();
		});
		expect(onAddRule).toHaveBeenCalledWith("deny", "write(**/.env*)");
	});

	it("parses complete /permission command (never /perm) and includes awaitingApproval session suffix", () => {
		expect(permissionCommandArgs("/permission")).toBe("");
		expect(permissionCommandArgs("/permission ask")).toBe("ask");
		expect(permissionCommandArgs("/permission   auto-edit ")).toBe("auto-edit");
		expect(permissionCommandArgs("/perm ask")).toBeNull();
		expect(permissionCommandArgs("/permissions")).toBeNull();
		// A single unknown word still counts as a (mistyped) mode, so it shows the usage hint.
		expect(permissionCommandArgs("/permission ak")).toBe("ak");
		// Several words or lines are ordinary text and must be sent to the model.
		expect(permissionCommandArgs("/permission denied when I run foo")).toBeNull();
		expect(permissionCommandArgs("/permission ask\nplease explain")).toBeNull();
		expect(permissionCommandArgs("/permission\nplease explain")).toBeNull();

		expect(parsePermissionCommandMode("yolo")).toBe("yolo");
		expect(parsePermissionCommandMode("auto-edit")).toBe("auto-edit");
		expect(parsePermissionCommandMode("ask")).toBe("ask");
		expect(parsePermissionCommandMode("full")).toBeNull();

		const suggestions = commandSuggestions("/per", [], { plan: true, permissions: true });
		expect(suggestions.map((s) => s.label)).toEqual(["/permission"]);
		expect(commandSuggestions("/per", [], { permissions: false })).toEqual([]);

		// Mode choices follow the command name, filtered by what has been typed so far.
		expect(commandSuggestions("/permission ", []).map((s) => s.label)).toEqual([
			"/permission ask",
			"/permission auto-edit",
			"/permission yolo",
		]);
		expect(commandSuggestions("/permission a", []).map((s) => s.label)).toEqual([
			"/permission ask",
			"/permission auto-edit",
		]);
		expect(commandSuggestions("/permission au", []).map((s) => s.label)).toEqual(["/permission auto-edit"]);
		expect(commandSuggestions("/permission edit", []).map((s) => s.label)).toEqual(["/permission auto-edit"]);
		expect(commandSuggestions("/permission zzz", [])).toEqual([]);
		expect(
			commandSuggestions("/permission ", [], { permissions: false }).some((s) => s.label.startsWith("/permission ")),
		).toBe(false);
		expect(commandSuggestions("/permission ask ", [])).not.toContainEqual(
			expect.objectContaining({ label: "/permission ask" }),
		);
		expect(commandSuggestions("/permission ", [])[0]?.description).toBeTruthy();
		expect(isCommandMenuQuery("/permission ")).toBe(true);
		expect(isCommandMenuQuery("/permission au")).toBe(true);
		expect(isCommandMenuQuery("/permission ask ")).toBe(false);
		expect(isCommandMenuQuery("/permission denied when")).toBe(false);
		expect(isCommandMenuQuery("hello")).toBe(false);

		expect(sessionStatusText({ status: "running", awaitingApproval: true })).not.toBe(
			sessionStatusText({ status: "running" }),
		);
	});
});
