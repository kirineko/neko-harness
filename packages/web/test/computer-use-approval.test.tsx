import type { NormalizedToolApproval } from "@neko-harness/core";
import { JSDOM } from "jsdom";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { languageStore } from "../src/client/lib/language.ts";
import { storeActions } from "../src/client/lib/store.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>");

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { ApprovalCard } = await import("../src/client/components/approval-card.tsx");
const { ApprovalInbox } = await import("../src/client/components/approval-inbox.tsx");

languageStore().set("en");

function makeComputerApproval(overrides: Partial<NormalizedToolApproval> = {}): NormalizedToolApproval {
	return {
		id: 11,
		version: "v1",
		childId: 0,
		delegationTaskId: 0,
		callId: "c1",
		command: "launch_app",
		cwd: "/work",
		timeout: null,
		status: "pending",
		createdAt: 100,
		decidedAt: null,
		scope: "main",
		subagentRole: null,
		subagentTitle: null,
		viaCodemode: false,
		toolName: "cua__launch_app",
		targetSummary: "Calculator (com.apple.calculator)",
		preview: {
			kind: "computer_app",
			appId: "com.apple.calculator",
			displayId: "com.apple.calculator",
			appName: "Calculator",
			sensitive: false,
		},
		canonicalDigest: "d1",
		risk: [],
		suggestedRule: null,
		decisionScope: null,
		decisionRule: null,
		reason: null,
		...overrides,
	};
}

function mount(ui: React.ReactElement) {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	act(() => {
		root.render(ui);
	});
	return {
		container,
		unmount() {
			act(() => {
				root.unmount();
			});
			container.remove();
		},
	};
}

describe("Computer Use app authorization card", () => {
	it("shows four decisions for ordinary apps and never shows command/cwd/rule previews", async () => {
		const decide = vi.fn().mockResolvedValue({});
		const item = makeComputerApproval();
		const view = mount(<ApprovalCard item={item} decide={decide} />);
		try {
			expect(view.container.textContent).toContain("Calculator");
			expect(view.container.textContent).toContain("com.apple.calculator");
			expect(view.container.querySelector("textarea")).toBeNull();
			expect(view.container.textContent).not.toContain("/work");

			const actions = [...view.container.querySelectorAll("[data-approval-action]")].map((el) =>
				el.getAttribute("data-approval-action"),
			);
			expect(actions).toEqual(["allow_once", "allow_session", "allow_always", "deny"]);

			await act(async () => {
				(view.container.querySelector('[data-approval-action="allow_always"]') as HTMLButtonElement).click();
			});
			expect(decide).toHaveBeenCalledWith({ decision: "allow_always" });
		} finally {
			view.unmount();
		}
	});

	it("shows high-risk warning and hides allow_always for sensitive apps", async () => {
		const decide = vi.fn().mockResolvedValue({});
		const item = makeComputerApproval({
			id: 12,
			preview: {
				kind: "computer_app",
				appId: "com.apple.terminal",
				displayId: "com.apple.terminal",
				appName: "Terminal",
				sensitive: true,
			},
			risk: ["sensitive_app"],
		});
		const view = mount(<ApprovalCard item={item} decide={decide} />);
		try {
			expect(view.container.querySelector("[data-approval-high-risk]")).not.toBeNull();
			expect(view.container.textContent).toContain("Sensitive app");
			const actions = [...view.container.querySelectorAll("[data-approval-action]")].map((el) =>
				el.getAttribute("data-approval-action"),
			);
			expect(actions).toEqual(["allow_once", "allow_session", "deny"]);

			await act(async () => {
				(view.container.querySelector('[data-approval-action="allow_session"]') as HTMLButtonElement).click();
			});
			expect(decide).toHaveBeenCalledWith({ decision: "allow_session" });
		} finally {
			view.unmount();
		}
	});

	it("remains visible in ApprovalInbox under yolo mode and does not steal focus", () => {
		const input = document.createElement("input");
		document.body.appendChild(input);
		input.focus();
		expect(document.activeElement).toBe(input);

		storeActions.setPhase("ready");
		storeActions.setOperation(false);
		storeActions.setSession("1");
		storeActions.setView({
			model: "faux/faux-1",
			agent: { model: null, thinkingLevel: null },
			cwd: "/work",
			busy: true,
			status: "running",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
			items: [],
			streaming: null,
			permissions: { mode: "yolo", source: "session", sessionRules: [] },
			approvals: [makeComputerApproval()],
		});

		const view = mount(<ApprovalInbox />);
		try {
			expect(view.container.querySelector('[data-approval-card="11"]')).not.toBeNull();
			expect(document.activeElement).toBe(input);
		} finally {
			view.unmount();
			storeActions.setView(null);
			input.remove();
		}
	});
});
