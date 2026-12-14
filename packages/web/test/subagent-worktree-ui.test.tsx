import type { Delegation, SubagentReport, SubagentSummary } from "@neko-harness/core";
import type { WorkspaceClient } from "@neko-harness/gateway/client-session";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chatView } from "./support/interaction-fixtures.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	HTMLElement: dom.window.HTMLElement,
	FormData: dom.window.FormData,
	IS_REACT_ACT_ENVIRONMENT: true,
});

Object.assign(dom.window.HTMLElement.prototype, { scrollTo() {}, scrollIntoView() {} });
Object.assign(dom.window, {
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { SubagentCallCard, SubagentReportCard } = await import("../src/client/components/subagent-cards.tsx");
const { SubagentPanel } = await import("../src/client/components/subagent-panel.tsx");
const { appActions } = await import("../src/client/lib/bootstrap.ts");
const { storeActions } = await import("../src/client/lib/store.ts");

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const baseEntry: SubagentSummary = {
	agentId: "agent-wt-1",
	parentId: 1,
	childId: 101,
	role: "coder",
	profileId: "user:isolated-coder",
	title: "Refactor parser",
	status: "idle",
	activeRoundId: null,
	lastRoundId: 12,
	roundCount: 1,
	taskTitle: "Refactor parser",
	approvalCount: 0,
	createdAt: 0,
};

function setupSubagentMock() {
	const child = {
		...chatView({ busy: false }),
		rounds: [
			{
				taskId: 12,
				status: "completed",
				background: true,
				round: 1,
				createdAt: 1000,
				endedAt: 8000,
				progress: [],
			},
		],
	};
	vi.spyOn(appActions, "subagent").mockReturnValue({
		view: {
			subscribe: (listener: (value: unknown) => void) => {
				listener(child);
				return () => {};
			},
		},
		error: "",
		stop: vi.fn(),
		history: vi.fn(),
		getImage: vi.fn(),
	} as unknown as ReturnType<typeof appActions.subagent>);
}

beforeEach(() => {
	localStorage.clear();
	document.body.innerHTML = "";
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	storeActions.setPhase("ready");
	storeActions.setOperation(false);
	storeActions.setSession("parent-session");
	storeActions.setView(chatView({ busy: false }));
});

afterEach(async () => {
	await act(async () => root.unmount());
	vi.restoreAllMocks();
});

it("renders isolated-copy badges, outcomes, change stats, and fallback reasons on call and report cards", async () => {
	const mergedRound: Delegation = {
		taskId: 12,
		parentId: 1,
		callId: "call-12",
		childId: 101,
		agentId: "agent-wt-1",
		role: "coder",
		title: "Implement helper",
		status: "completed",
		background: true,
		createdAt: 1000,
		startedAt: 1100,
		endedAt: 5000,
		report: "Implemented helper",
		worktree: {
			isolation: "worktree",
			worktreeId: "wt-12",
			branch: "neko/wt/wt-12",
			baseBranch: "main",
			baseCommit: "abcdef1234567890",
			status: "directory_cleaned",
			outcome: "auto_merged",
			files: 2,
			added: 15,
			removed: 3,
		},
	};
	const fallbackReport: SubagentReport = {
		kind: "final",
		roundId: 13,
		agentId: "agent-wt-2",
		role: "coder",
		title: "Non-git folder task",
		status: "completed",
		report: "Finished in shared folder",
		truncated: false,
		worktree: {
			isolation: "worktree",
			outcome: "fallback_shared",
			fallbackReason: "not_repo",
		},
	};
	await act(async () =>
		root.render(
			React.createElement(
				React.Fragment,
				null,
				React.createElement(SubagentCallCard, { round: mergedRound, onOpen: () => {} }),
				React.createElement(SubagentReportCard, { reports: [fallbackReport] }),
			),
		),
	);
	expect(host.textContent).toContain("独立副本");
	expect(host.textContent).toContain("已自动合入");
	expect(host.textContent).toContain("2 个文件");
	expect(host.textContent).toContain("+15");
	expect(host.textContent).toContain("-3");
	expect(host.innerHTML).toContain("neko/wt/wt-12");
	expect(host.innerHTML).toContain("abcdef1");
	expect(host.textContent).toContain("已以共享目录运行");
	expect(host.textContent).toContain("当前目录不是 Git 仓库");
});

it("reviews relative-to-base diffs (including protected files) and applies changes to main", async () => {
	setupSubagentMock();
	const subagentWorktreeStatus = vi.fn(async () => ({
		baseCommit: "abcdef1234567890",
		files: [
			{ path: "src/app.ts", status: "M" as const, added: 2, removed: 1, binary: false, protected: false },
			{ path: ".env", status: "M" as const, added: null, removed: null, binary: false, protected: true },
		],
		added: 2,
		removed: 1,
		truncated: false,
	}));
	const subagentWorktreeDiff = vi.fn(async (_agentId: string, path: string) => {
		if (path === ".env") return { kind: "protected" as const, path };
		return {
			kind: "diff" as const,
			path,
			added: 2,
			removed: 1,
			truncated: false,
			diff: "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,2 @@\n-old\n+new\n+more\n",
		};
	});
	const subagentWorktreeApply = vi.fn(async () => ({
		applied: true,
		outcome: "auto_merged" as const,
		conflictFiles: [],
		files: 2,
		added: 2,
		removed: 1,
	}));
	const subagentWorktreeDiscard = vi.fn();
	vi.spyOn(appActions, "workspace").mockReturnValue({
		subagentWorktreeStatus,
		subagentWorktreeDiff,
		subagentWorktreeApply,
		subagentWorktreeDiscard,
	} as unknown as WorkspaceClient);

	const entry: SubagentSummary = {
		...baseEntry,
		worktree: {
			isolation: "worktree",
			worktreeId: "wt-12",
			branch: "neko/wt/wt-12",
			baseBranch: "main",
			baseCommit: "abcdef1234567890",
			status: "active",
			outcome: "awaiting_review",
			files: 2,
			added: 2,
			removed: 1,
		},
	};
	await act(async () =>
		root.render(
			React.createElement(SubagentPanel, {
				entries: [entry],
				selected: entry.agentId,
				open: true,
				onSelect: () => {},
				onClose: () => {},
			}),
		),
	);

	expect(subagentWorktreeStatus).toHaveBeenCalledWith("agent-wt-1", expect.any(AbortSignal));
	expect(host.querySelector("[data-testid='worktree-file-list']")?.textContent).toContain("app.ts");
	expect(host.querySelector("[data-testid='worktree-file-list']")?.textContent).toContain(".env");

	// Open diff for src/app.ts
	await act(async () => {
		[...host.querySelectorAll<HTMLButtonElement>("[data-testid='worktree-file-list'] button")]
			.find((b) => b.textContent?.includes("app.ts"))!
			.click();
	});
	expect(subagentWorktreeDiff).toHaveBeenCalledWith("agent-wt-1", "src/app.ts", expect.any(AbortSignal));
	expect(host.querySelector("[data-testid='worktree-diff-detail']")?.textContent).toContain("new");

	// Back to list and open protected .env
	await act(async () => {
		[...host.querySelectorAll("button")].find((b) => b.textContent?.includes("返回列表"))!.click();
	});
	await act(async () => {
		[...host.querySelectorAll<HTMLButtonElement>("[data-testid='worktree-file-list'] button")]
			.find((b) => b.textContent?.includes(".env"))!
			.click();
	});
	expect(host.querySelector("[data-testid='worktree-diff-protected']")).toBeTruthy();

	// Apply to main
	await act(async () => {
		[...host.querySelectorAll("button")].find((b) => b.textContent === "合入主目录")!.click();
	});
	expect(subagentWorktreeApply).toHaveBeenCalledWith("agent-wt-1");
	expect(host.querySelector("[data-testid='subagent-worktree-notice']")?.textContent).toContain("已安全合入主目录");
});

it("displays conflict files, branch-changed warnings, and requires confirmation before discarding", async () => {
	setupSubagentMock();
	const subagentWorktreeStatus = vi.fn(async () => ({
		baseCommit: "abcdef1234567890",
		files: [{ path: "src/shared.ts", status: "M" as const, added: 1, removed: 1, binary: false, protected: false }],
		added: 1,
		removed: 1,
		truncated: false,
	}));
	const subagentWorktreeApply = vi
		.fn()
		.mockResolvedValueOnce({
			applied: false,
			outcome: "conflict",
			conflictFiles: ["src/shared.ts"],
			files: 1,
			added: 1,
			removed: 1,
		})
		.mockResolvedValueOnce({
			applied: false,
			outcome: "branch_changed",
			conflictFiles: [],
			files: 1,
			added: 1,
			removed: 1,
			currentBranch: "feature/other",
			baseBranch: "main",
		});
	const subagentWorktreeDiscard = vi.fn(async () => ({ discarded: true }));
	vi.spyOn(appActions, "workspace").mockReturnValue({
		subagentWorktreeStatus,
		subagentWorktreeDiff: vi.fn(),
		subagentWorktreeApply,
		subagentWorktreeDiscard,
	} as unknown as WorkspaceClient);

	const entry: SubagentSummary = {
		...baseEntry,
		worktree: {
			isolation: "worktree",
			worktreeId: "wt-12",
			branch: "neko/wt/wt-12",
			baseBranch: "main",
			baseCommit: "abcdef1234567890",
			status: "active",
			outcome: "awaiting_review",
			files: 1,
			added: 1,
			removed: 1,
		},
	};
	await act(async () =>
		root.render(
			React.createElement(SubagentPanel, {
				entries: [entry],
				selected: entry.agentId,
				open: true,
				onSelect: () => {},
				onClose: () => {},
			}),
		),
	);

	// First apply -> conflict
	await act(async () => {
		[...host.querySelectorAll("button")].find((b) => b.textContent === "合入主目录")!.click();
	});
	expect(host.textContent).toContain("存在冲突");
	expect(host.textContent).toContain("src/shared.ts");

	// Second apply -> branch_changed
	await act(async () => {
		[...host.querySelectorAll("button")].find((b) => b.textContent === "合入主目录")!.click();
	});
	expect(host.textContent).toContain("主分支已切换");
	expect(host.textContent).toContain("feature/other");
	expect(host.textContent).toContain("main");

	// Discard requires confirmation
	await act(async () => {
		[...host.querySelectorAll("button")].find((b) => b.textContent === "丢弃副本")!.click();
	});
	const dialog = host.querySelector("[role='alertdialog']")!;
	expect(dialog.textContent).toContain("确认丢弃这个独立副本");

	// Cancel does not call discard
	await act(async () => {
		[...dialog.querySelectorAll("button")].find((b) => b.textContent === "取消")!.click();
	});
	expect(subagentWorktreeDiscard).not.toHaveBeenCalled();
	expect(host.querySelector("[role='alertdialog']")).toBeNull();

	// Open again and confirm
	await act(async () => {
		[...host.querySelectorAll("button")].find((b) => b.textContent === "丢弃副本")!.click();
	});
	const dialog2 = host.querySelector("[role='alertdialog']")!;
	await act(async () => {
		[...dialog2.querySelectorAll("button")].find((b) => b.textContent === "确认")!.click();
	});
	expect(subagentWorktreeDiscard).toHaveBeenCalledWith("agent-wt-1", { force: true });
	expect(host.querySelector("[data-testid='subagent-worktree-notice']")?.textContent).toContain("已丢弃独立副本");
});
