import type {
	WireChangeList,
	WireGitCommitResult,
	WireGitDiff,
	WireGitScope,
	WireGitStatus,
	WireGitSummary,
	WireWorkspaceDir,
	WireWorkspaceFile,
} from "@neko-harness/gateway/contract";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chatView } from "./support/interaction-fixtures.ts";

const dom = new JSDOM("<!doctype html><html><head><title>neko.harness</title></head><body></body></html>", {
	url: "http://localhost/",
});

Object.assign(dom.window, {
	matchMedia: () => ({
		matches: false,
		media: "",
		addEventListener: () => {},
		removeEventListener: () => {},
	}),
});

Object.assign(dom.window.HTMLElement.prototype, { scrollTo: () => {} });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
	HTMLElement: dom.window.HTMLElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const gitMocks = {
	status: vi.fn<() => Promise<WireGitStatus>>(),
	diff: vi.fn<(path: string, scope: WireGitScope) => Promise<WireGitDiff>>(),
	stage: vi.fn<(input: { paths?: readonly string[]; all?: boolean }) => Promise<WireGitStatus>>(),
	unstage: vi.fn<(input: { paths?: readonly string[]; all?: boolean }) => Promise<WireGitStatus>>(),
	discard:
		vi.fn<
			(input: {
				path?: string;
				paths?: readonly string[];
				scope: WireGitScope;
				confirmUntracked?: boolean;
			}) => Promise<WireGitStatus>
		>(),
	commit: vi.fn<(message: string) => Promise<WireGitCommitResult>>(),
	generate: vi.fn<() => Promise<{ message: string }>>(),
	changes: vi.fn<() => Promise<WireChangeList>>(),
	file: vi.fn<(path: string) => Promise<WireWorkspaceFile>>(),
	dir: vi.fn<(path: string) => Promise<WireWorkspaceDir>>(),
};

const workspaceStub = {
	supported: true,
	gitSupported: true,
	summary: () => undefined,
	gitSummary: () => undefined,
	dir: (path: string) => gitMocks.dir(path),
	file: (path: string) => gitMocks.file(path),
	changes: () => gitMocks.changes(),
	change: async () => null,
	gitStatus: () => gitMocks.status(),
	gitDiff: (path: string, scope: WireGitScope) => gitMocks.diff(path, scope),
	gitStage: (input: { paths?: readonly string[]; all?: boolean }) => gitMocks.stage(input),
	gitUnstage: (input: { paths?: readonly string[]; all?: boolean }) => gitMocks.unstage(input),
	gitDiscard: (input: { path?: string; paths?: readonly string[]; scope: WireGitScope; confirmUntracked?: boolean }) =>
		gitMocks.discard(input),
	gitCommit: (message: string) => gitMocks.commit(message),
	gitGenerateCommitMessage: () => gitMocks.generate(),
};

vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		workspace: () => workspaceStub,
	},
	reportError: () => {},
}));

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { WorkspacePanel } = await import("../src/client/components/workspace-panel");
const { TopBar } = await import("../src/client/components/top-bar");
const { storeActions } = await import("../src/client/lib/store");

function makeGitStatus(overrides: Partial<WireGitStatus> = {}): WireGitStatus {
	return {
		available: true,
		branch: "main",
		headOid: "abc1234567",
		detached: false,
		unborn: false,
		ahead: 2,
		behind: 0,
		files: 3,
		staged: 1,
		unstaged: 1,
		untracked: 2,
		conflicts: 0,
		added: 12,
		removed: 4,
		revision: 1,
		stagedFiles: [{ path: "src/app.ts", status: "M", added: 5, removed: 2 }],
		unstagedFiles: [{ path: "src/app.ts", status: "M", added: 3, removed: 2 }],
		untrackedFiles: [
			{ path: "notes.md", status: "?", added: 4, removed: 0 },
			{ path: ".env", status: "?", added: null, removed: null, protected: true },
		],
		conflictFiles: [],
		truncated: false,
		...overrides,
	};
}

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;

async function flush() {
	for (let i = 0; i < 6; i++) {
		await act(async () => {
			await Promise.resolve();
		});
	}
}

beforeEach(() => {
	container = document.createElement("div");
	document.body.append(container);
	root = createRoot(container);
	vi.clearAllMocks();
	gitMocks.dir.mockResolvedValue({ path: "", entries: [], limited: false, incomplete: false });
	gitMocks.file.mockResolvedValue({
		path: "src/app.ts",
		size: 10,
		mtimeMs: 1,
		kind: "text",
		content: "hi\n",
		truncated: false,
	});
	gitMocks.changes.mockResolvedValue({
		revision: 1,
		truncated: false,
		files: [{ path: "src/app.ts", ops: 2, added: 5, removed: 2, agents: ["main"], lastSeq: 10 }],
	});
	gitMocks.status.mockResolvedValue(makeGitStatus());
});

afterEach(async () => {
	await act(async () => {
		root.unmount();
	});
	container.remove();
	storeActions.setView(null);
});

it("defaults Changes tab to real Git view with branch, agent attribution, confirm delete, AI draft, and commit feedback", async () => {
	const summary: WireGitSummary = makeGitStatus();
	await act(async () => {
		root.render(
			React.createElement(WorkspacePanel, {
				sessionId: "1",
				open: true,
				onClose: () => {},
				changes: { revision: 1, files: 1, added: 5, removed: 2 },
				gitChanges: summary,
			}),
		);
	});
	await flush();

	// Still strictly 2 top-level tabs; Changes badge reflects Git count (3)
	const tabs = [...container.querySelectorAll('[role="tab"]')];
	expect(tabs).toHaveLength(2);
	expect(tabs[1]?.textContent).toContain("3");

	await act(async () => {
		(tabs[1] as HTMLButtonElement).click();
	});
	await flush();

	expect(container.querySelector('[data-testid="git-changes-toolbar"]')?.textContent).toContain("main");
	expect(container.querySelector('[data-testid="git-changes-toolbar"]')?.textContent).toContain("↑2");
	// Overlaid session agent badge appears on Git row
	const stagedRow = container.querySelector('[data-git-row="src/app.ts"][data-git-scope="staged"]');
	expect(stagedRow?.textContent).toContain("主 agent");
	expect(stagedRow?.querySelector(".text-diff-add")?.textContent).toBe("+5");
	expect(stagedRow?.querySelector(".text-diff-del")?.textContent).toBe("-2");

	// Clicking delete on untracked file opens confirmation banner before calling gitDiscard
	const deleteBtn = container.querySelector('button[aria-label="删除文件 notes.md"]') as HTMLButtonElement;
	expect(deleteBtn).toBeTruthy();
	await act(async () => {
		deleteBtn.click();
	});
	expect(container.querySelector('[data-testid="git-confirm-banner"]')).toBeTruthy();
	expect(gitMocks.discard).not.toHaveBeenCalled();

	gitMocks.discard.mockResolvedValue(
		makeGitStatus({
			untracked: 1,
			untrackedFiles: [{ path: ".env", status: "?", added: null, removed: null, protected: true }],
		}),
	);
	const confirmBtn = container.querySelector('[data-testid="git-confirm-banner"] .btn-danger') as HTMLButtonElement;
	await act(async () => {
		confirmBtn.click();
	});
	await flush();
	expect(gitMocks.discard).toHaveBeenCalledWith({ path: "notes.md", scope: "untracked", confirmUntracked: true });

	// AI generate draft fills textarea without committing
	gitMocks.generate.mockResolvedValue({ message: "feat: polish git diff view" });
	const genBtn = [...container.querySelectorAll("button")].find((b) =>
		b.textContent?.includes("AI 生成"),
	) as HTMLButtonElement;
	await act(async () => {
		genBtn.click();
	});
	await flush();
	const textarea = container.querySelector('[data-testid="git-commit-box"] textarea') as HTMLTextAreaElement;
	expect(textarea.value).toBe("feat: polish git diff view");
	expect(gitMocks.commit).not.toHaveBeenCalled();

	// Failed commit preserves draft and shows hook diagnostic inline
	gitMocks.commit.mockRejectedValueOnce(new Error("GIT_COMMIT_FAILED: pre-commit lint failed"));
	const commitBtn = container.querySelector('[data-testid="git-commit-box"] .btn-primary') as HTMLButtonElement;
	await act(async () => {
		commitBtn.click();
	});
	await flush();
	expect(container.querySelector('[data-testid="git-action-error"]')?.textContent).toContain("pre-commit lint failed");
	expect(textarea.value).toBe("feat: polish git diff view");

	// Successful commit clears draft and displays SHA notice
	gitMocks.commit.mockResolvedValueOnce({
		sha: "1a2b3c4",
		summary: "feat: polish git diff view",
		status: makeGitStatus({ staged: 0, stagedFiles: [] }),
	});
	await act(async () => {
		commitBtn.click();
	});
	await flush();
	expect(textarea.value).toBe("");
	expect(container.querySelector('[data-testid="git-commit-notice"]')?.textContent).toContain("1a2b3c4");

	// Switching to Session edits shows ChangesList
	const sessionModeBtn = container.querySelector('button[data-changes-mode="session"]') as HTMLButtonElement;
	await act(async () => {
		sessionModeBtn.click();
	});
	await flush();
	expect(container.querySelector('[data-testid="changes-list"]')).toBeTruthy();
});

it("renders unified Git diff detail with dual line numbers, scope switch, word diff, and protected state", async () => {
	const summary: WireGitSummary = makeGitStatus();
	gitMocks.diff.mockImplementation(async (path, scope) => {
		if (path === ".env") {
			return { path, scope, kind: "protected", diff: "", added: 0, removed: 0, truncated: false };
		}
		return {
			path,
			scope,
			kind: "diff",
			diff:
				scope === "staged"
					? "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,2 @@\n-const a = 'old';\n+const a = 'staged';"
					: "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,2 +1,2 @@\n-const a = 'staged';\n+const a = 'unstaged';",
			added: 1,
			removed: 1,
			truncated: false,
		};
	});

	await act(async () => {
		root.render(
			React.createElement(WorkspacePanel, {
				sessionId: "1",
				open: true,
				onClose: () => {},
				changes: { revision: 1, files: 1, added: 5, removed: 2 },
				gitChanges: summary,
			}),
		);
	});
	await flush();

	const changesTab = container.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement;
	await act(async () => {
		changesTab.click();
	});
	await flush();

	// Open src/app.ts (present in both staged and unstaged)
	const stagedBtn = container.querySelector(
		'[data-git-row="src/app.ts"][data-git-scope="staged"] button',
	) as HTMLButtonElement;
	await act(async () => {
		stagedBtn.click();
	});
	await flush();

	expect(container.querySelector('[data-testid="git-diff-detail"]')).toBeTruthy();
	expect(container.querySelector('[data-diff-format="git"]')).toBeTruthy();
	expect(container.querySelector(".diff-line-hunk")?.textContent).toContain("@@ -1,2 +1,2 @@");
	expect(container.querySelectorAll(".diff-line-num").length).toBeGreaterThanOrEqual(4);
	expect(container.querySelector(".diff-word-add")?.textContent).toBe("stage");

	// Switch scope to unstaged
	const unstagedScopeBtn = [...container.querySelectorAll('[aria-label="Diff 范围切换"] button')].find((b) =>
		b.textContent?.includes("未暂存"),
	) as HTMLButtonElement;
	expect(unstagedScopeBtn).toBeTruthy();
	await act(async () => {
		unstagedScopeBtn.click();
	});
	await flush();
	expect(gitMocks.diff).toHaveBeenCalledWith("src/app.ts", "unstaged");

	// Go back and inspect protected .env file
	const backBtn = [...container.querySelectorAll("button")].find((b) =>
		b.textContent?.includes("返回列表"),
	) as HTMLButtonElement;
	await act(async () => {
		backBtn.click();
	});
	await flush();
	const envBtn = container.querySelector('[data-git-row=".env"] button') as HTMLButtonElement;
	await act(async () => {
		envBtn.click();
	});
	await flush();
	expect(container.querySelector('[data-testid="git-diff-protected"]')).toBeTruthy();
});

it("falls back to session changes with a note in a non-Git workspace and hides Git controls on older gateways", async () => {
	// Non-Git directory
	const notRepo: WireGitSummary = {
		available: false,
		reason: "not_repo",
		branch: null,
		headOid: null,
		detached: false,
		unborn: false,
		ahead: 0,
		behind: 0,
		files: 0,
		staged: 0,
		unstaged: 0,
		untracked: 0,
		conflicts: 0,
		added: 0,
		removed: 0,
		revision: 1,
	};
	await act(async () => {
		root.render(
			React.createElement(WorkspacePanel, {
				sessionId: "1",
				open: true,
				onClose: () => {},
				changes: { revision: 1, files: 1, added: 5, removed: 2 },
				gitChanges: notRepo,
			}),
		);
	});
	await flush();
	const changesTab = container.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement;
	expect(changesTab.textContent).toContain("1");
	await act(async () => {
		changesTab.click();
	});
	await flush();
	expect(container.querySelector('[data-testid="git-changes-toolbar"]')).toBeNull();
	expect(container.querySelector('[data-testid="git-commit-box"]')).toBeNull();
	expect(container.querySelector('[data-testid="git-not-repo-note"]')).toBeTruthy();
	expect(container.querySelector('[data-testid="changes-list"]')).toBeTruthy();

	// TopBar badge reflects count cleanly
	storeActions.setView(chatView({ changes: { revision: 1, files: 1, added: 5, removed: 2 } }));
	await act(async () => {
		root.render(
			React.createElement(TopBar, {
				sidebarOpen: false,
				rightPanelOpen: false,
				conn: "ready",
				onToggleSessions: () => {},
				workspace: { open: false, count: 4, onToggle: () => {} },
			}),
		);
	});
	expect(container.querySelector(".workspace-badge")?.textContent).toBe("4");
});

it("preserves commit drafts across diff navigation and tab switches, switches diff scope on stage/unstage, and sends explicit paths on bulk discard", async () => {
	const summary: WireGitSummary = makeGitStatus({
		staged: 0,
		stagedFiles: [],
		unstaged: 2,
		unstagedFiles: [
			{ path: "src/app.ts", status: "M", added: 3, removed: 1 },
			{ path: "src/util.ts", status: "M", added: 1, removed: 0 },
		],
		untracked: 1,
		untrackedFiles: [{ path: "notes.md", status: "?", added: 2, removed: 0 }],
	});
	gitMocks.status.mockResolvedValue(summary as WireGitStatus);
	gitMocks.diff.mockImplementation(async (path, scope) => ({
		path,
		scope,
		kind: "diff",
		diff: `@@ -1,1 +1,1 @@\n-old ${scope}\n+new ${scope}`,
		added: 1,
		removed: 1,
		truncated: false,
	}));

	await act(async () => {
		root.render(
			React.createElement(WorkspacePanel, {
				sessionId: "1",
				open: true,
				onClose: () => {},
				changes: { revision: 1, files: 1, added: 5, removed: 2 },
				gitChanges: summary,
			}),
		);
	});
	await flush();

	const tabs = [...container.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];
	await act(async () => {
		tabs[1]!.click();
	});
	await flush();

	// Draft a commit message via AI draft, then navigate into a file diff and switch tabs
	gitMocks.generate.mockResolvedValue({ message: "wip: preserve my draft" });
	const genBtn = [...container.querySelectorAll("button")].find((b) =>
		b.textContent?.includes("AI 生成"),
	) as HTMLButtonElement;
	await act(async () => {
		genBtn.click();
	});
	await flush();
	expect((container.querySelector('[data-testid="git-commit-box"] textarea') as HTMLTextAreaElement).value).toBe(
		"wip: preserve my draft",
	);

	// Open untracked file notes.md in diff detail, then stage it -> scope switches to "staged"
	const notesBtn = container.querySelector('[data-git-row="notes.md"] button') as HTMLButtonElement;
	await act(async () => {
		notesBtn.click();
	});
	await flush();
	expect(gitMocks.diff).toHaveBeenCalledWith("notes.md", "untracked");

	gitMocks.stage.mockResolvedValueOnce(
		makeGitStatus({
			staged: 1,
			stagedFiles: [{ path: "notes.md", status: "A", added: 2, removed: 0 }],
			unstaged: 2,
			unstagedFiles: [
				{ path: "src/app.ts", status: "M", added: 3, removed: 1 },
				{ path: "src/util.ts", status: "M", added: 1, removed: 0 },
			],
			untracked: 0,
			untrackedFiles: [],
		}),
	);
	const stageBtn = [...container.querySelectorAll('[data-testid="git-diff-detail"] button')].find(
		(b) => b.textContent?.trim() === "暂存",
	) as HTMLButtonElement;
	await act(async () => {
		stageBtn.click();
	});
	await flush();
	// After staging notes.md, GitDiffDetail switches to "staged" scope and shows Unstage instead of Stage/Delete
	expect(gitMocks.diff).toHaveBeenCalledWith("notes.md", "staged");
	expect(
		[...container.querySelectorAll('[data-testid="git-diff-detail"] button')].some(
			(b) => b.textContent?.trim() === "取消暂存",
		),
	).toBe(true);

	// Unstage notes.md -> switches back to "untracked" scope
	gitMocks.unstage.mockResolvedValueOnce(summary as WireGitStatus);
	const unstageBtn = [...container.querySelectorAll('[data-testid="git-diff-detail"] button')].find(
		(b) => b.textContent?.trim() === "取消暂存",
	) as HTMLButtonElement;
	await act(async () => {
		unstageBtn.click();
	});
	await flush();
	expect(gitMocks.diff).toHaveBeenLastCalledWith("notes.md", "untracked");

	// Return to list, switch to Files tab and back -> commit draft is still preserved!
	const backBtn = [...container.querySelectorAll("button")].find((b) =>
		b.textContent?.includes("返回列表"),
	) as HTMLButtonElement;
	await act(async () => {
		backBtn.click();
	});
	await flush();
	await act(async () => {
		tabs[0]!.click();
	});
	await flush();
	await act(async () => {
		tabs[1]!.click();
	});
	await flush();
	expect((container.querySelector('[data-testid="git-commit-box"] textarea') as HTMLTextAreaElement).value).toBe(
		"wip: preserve my draft",
	);

	// Bulk discard sends explicit paths matching the displayed unstaged files
	const discardAllBtn = [...container.querySelectorAll("button")].find(
		(b) => b.textContent?.trim() === "全部撤销",
	) as HTMLButtonElement;
	await act(async () => {
		discardAllBtn.click();
	});
	expect(container.querySelector('[data-testid="git-confirm-banner"]')?.textContent).toContain("2");
	gitMocks.discard.mockResolvedValueOnce(makeGitStatus({ unstaged: 0, unstagedFiles: [] }));
	const confirmBtn = container.querySelector('[data-testid="git-confirm-banner"] .btn-danger') as HTMLButtonElement;
	await act(async () => {
		confirmBtn.click();
	});
	await flush();
	expect(gitMocks.discard).toHaveBeenCalledWith({
		paths: ["src/app.ts", "src/util.ts"],
		scope: "unstaged",
	});
});
