import type { ChatView } from "@neko-harness/core";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

dom.window.HTMLElement.prototype.scrollTo = () => {};

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
	HTMLElement: dom.window.HTMLElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	IntersectionObserver: class {
		observe() {}
		disconnect() {}
	},
	IS_REACT_ACT_ENVIRONMENT: true,
});

const submits: unknown[][] = [];

vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		submit: async (...args: unknown[]) => void submits.push(args),
		withdraw: async () => ({ result: "unknown" }),
		steer: async () => ({ result: "unknown" }),
		abort: () => {},
		compact: async () => {},
		searchFiles: async () => ({ items: [] }),
		listSkills: async () => [],
		createSession: async () => {},
		configure: async () => {},
	},
}));

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { MessageList } = await import("../src/client/components/message-list.tsx");
const { Composer, seedComposerDraft } = await import("../src/client/components/composer.tsx");
const { storeActions, useNekoState } = await import("../src/client/lib/store.ts");
const { chatView } = await import("./support/interaction-fixtures.ts");

const NOTE = "只回退对话，不还原磁盘文件";
const roots: { unmount(): void }[] = [];

afterEach(() => {
	act(() => {
		for (const root of roots.splice(0)) root.unmount();
	});
	document.body.replaceChildren();
});

beforeEach(() => {
	submits.length = 0;
});

function render(node: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(node));
	return host;
}

const click = (el: Element) => act(() => void el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })));

const assistant = (id: number, over: Record<string, unknown> = {}) =>
	({
		type: "assistant",
		key: `e${id}`,
		id,
		thinking: "",
		text: `answer ${id}`,
		stopReason: "stop",
		errorMessage: null,
		note: null,
		...over,
	}) as ChatView["items"][number];

const toolItem = (id: number) =>
	({
		type: "tool",
		key: `t${id}`,
		callId: `c${id}`,
		name: "bash",
		summary: "echo hi",
		detail: "echo hi",
		phase: "done",
		isError: false,
		output: null,
		result: "hi",
		durationMs: 12,
		note: null,
		diff: null,
		diffAdded: null,
		diffRemoved: null,
		images: [],
	}) as ChatView["items"][number];

const items: ChatView["items"] = [
	{ type: "user", key: "e1", id: 1, text: "first question" },
	assistant(2, { stopReason: "toolUse", text: "let me check" }),
	toolItem(3),
	assistant(4),
	{ type: "system", key: "e5", id: 5, text: "[context compacted]" },
	{ type: "system", key: "e6", id: 6, text: "job done", jobId: "j1" },
	{ type: "system", key: "e7", id: 7, text: "Plan approved: x", planDecision: { version: "p", kind: "approve" } },
	{ type: "user", key: "e8", id: 8, text: "sub-agent input", subagentRoundId: 3 },
	{
		type: "assistant",
		key: "e9",
		id: 9,
		thinking: "",
		text: "cut off",
		stopReason: "aborted",
		errorMessage: null,
		note: "Interrupted",
	},
	{
		type: "user",
		key: "e10",
		id: 10,
		text: "",
		images: [{ entryId: 10, contentIndex: 1, name: "a.png", mimeType: "image/png", width: 1, height: 1, bytes: 1 }],
	},
];

const forkButtons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>("[data-fork-button]")];

it("offers fork only on user messages and finished answers", () => {
	const onFork = vi.fn();
	const host = render(
		React.createElement(MessageList, {
			view: chatView({ items, busy: false }),
			busy: false,
			fork: { onFork, disabled: false },
		}),
	);
	const buttons = forkButtons(host);
	// user 1, answer 4 and the image-only user 10; not the tool-turn answer, tool card, system rows, sub-agent input or aborted answer.
	expect(buttons.map((b) => b.dataset.forkButton)).toEqual(["user", "assistant", "user"]);
	expect(host.querySelector('[data-entry-id="8"] [data-fork-button]')).toBeNull();
	expect(host.querySelector("[data-plan-decision] [data-fork-button]")).toBeNull();
});

it("still offers fork on a final answer with no text, without drawing an empty bubble", async () => {
	const onFork = vi.fn();
	const empty = [
		{ type: "user", key: "e1", id: 1, text: "question" },
		assistant(2, { text: "" }),
		// Only a tool call and no text: no answer to fork at, and no bubble either.
		assistant(3, { text: "", stopReason: "toolUse" }),
	] as ChatView["items"];
	const host = render(
		React.createElement(MessageList, {
			view: chatView({ items: empty, busy: false }),
			busy: false,
			fork: { onFork, disabled: false },
		}),
	);
	expect(forkButtons(host).map((b) => b.dataset.forkButton)).toEqual(["user", "assistant"]);
	expect(host.querySelectorAll(".bubble-assistant")).toHaveLength(0);
	await click(forkButtons(host)[1]!);
	expect(onFork.mock.calls.map((call) => call[0])).toEqual([{ kind: "after", entryId: 2 }]);
	const withoutHandler = render(
		React.createElement(MessageList, { view: chatView({ items: empty, busy: false }), busy: false }),
	);
	expect(withoutHandler.querySelectorAll(".chat-row")).toHaveLength(1);
});

it("gives no entry point when the list is not a main session (no fork handler)", () => {
	const host = render(React.createElement(MessageList, { view: chatView({ items, busy: false }), busy: false }));
	expect(forkButtons(host)).toHaveLength(0);
});

it("names the object type and promises a conversation-only rewind, reachable by keyboard", () => {
	const host = render(
		React.createElement(MessageList, {
			view: chatView({ items, busy: false }),
			busy: false,
			fork: { onFork: () => {}, disabled: false },
		}),
	);
	const [userButton, answerButton] = forkButtons(host);
	expect(userButton!.getAttribute("aria-label")).toBe(`从这条用户消息分叉（${NOTE}）`);
	expect(answerButton!.getAttribute("aria-label")).toBe(`从这条回答分叉（${NOTE}）`);
	expect(userButton!.getAttribute("title")).toBe(userButton!.getAttribute("aria-label"));
	// Same action row as the copy button, so it is shown on hover, on keyboard focus and always on touch devices.
	expect(userButton!.closest(".copy-row")).not.toBeNull();
	expect(userButton!.tabIndex).toBe(0);
	act(() => userButton!.focus());
	expect(document.activeElement).toBe(userButton);
});

it("right-aligns the action row of user messages (plain and /skill:) but not of answers", () => {
	const skillUser = {
		type: "user",
		key: "e20",
		id: 20,
		text: "/skill:demo go",
		skill: { name: "demo", location: "/skills/demo/SKILL.md", body: "body", args: "go" },
	} as ChatView["items"][number];
	const host = render(
		React.createElement(MessageList, {
			view: chatView({ items: [items[0]!, assistant(2), skillUser], busy: false }),
			busy: false,
			fork: { onFork: () => {}, disabled: false },
		}),
	);
	const rows = [...host.querySelectorAll<HTMLElement>(".copy-row")];
	expect(rows.map((row) => row.dataset.align)).toEqual(["end", "start", "end"]);
});

it("forks at the item's anchor and does nothing while disabled", async () => {
	const onFork = vi.fn();
	const props = { view: chatView({ items, busy: false }), busy: false };
	const host = render(React.createElement(MessageList, { ...props, fork: { onFork, disabled: false } }));
	const [userButton, answerButton, imageButton] = forkButtons(host);
	await click(userButton!);
	await click(answerButton!);
	await click(imageButton!);
	expect(onFork.mock.calls.map((call) => call[0])).toEqual([
		{ kind: "before", entryId: 1 },
		{ kind: "after", entryId: 4 },
		{ kind: "before", entryId: 10 },
	]);

	onFork.mockClear();
	const busyHost = render(React.createElement(MessageList, { ...props, fork: { onFork, disabled: true } }));
	for (const button of forkButtons(busyHost)) {
		expect(button.disabled).toBe(true);
		await click(button);
	}
	expect(onFork).not.toHaveBeenCalled();
});

// Mirrors how the chat page disables the composer while the connection is busy.
function PageComposer() {
	const { phase, operating } = useNekoState();
	return React.createElement(Composer, { busy: false, status: null, disabled: phase !== "ready" || operating });
}

const idleView = { ...chatView({ busy: false }) } as ChatView;

async function mountComposer() {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => root.render(React.createElement(PageComposer)));
	return host;
}

it("fills the fork's composer with the handed-back text, focuses it once it is enabled, and never sends it", async () => {
	storeActions.setPhase("ready");
	// The fork is still opening: the app holds the connection busy, so the composer is disabled.
	storeActions.setOperation(true);
	seedComposerDraft("fork-a", "the third question");
	storeActions.setSession("fork-a");
	storeActions.setView(idleView);
	const host = await mountComposer();
	const area = host.querySelector("textarea")!;
	expect(area.value).toBe("the third question");
	expect(document.activeElement).not.toBe(area);

	await act(async () => storeActions.setOperation(false));
	expect(document.activeElement).toBe(area);
	expect(area.selectionStart).toBe("the third question".length);
	expect(submits).toHaveLength(0);

	// Focus was a one-off: leaving the input and a later busy period do not pull it back.
	act(() => area.blur());
	await act(async () => storeActions.setOperation(true));
	await act(async () => storeActions.setOperation(false));
	expect(document.activeElement).not.toBe(area);
});

it("does not replace a draft that already has text", async () => {
	storeActions.setPhase("ready");
	storeActions.setOperation(false);
	seedComposerDraft("fork-b", "kept");
	seedComposerDraft("fork-b", "handed back later");
	storeActions.setSession("fork-b");
	storeActions.setView(idleView);
	const host = await mountComposer();
	expect(host.querySelector("textarea")!.value).toBe("kept");
});
