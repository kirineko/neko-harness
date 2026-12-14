import type { NekoSkillInfo } from "@neko-harness/core";
import { JSDOM } from "jsdom";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatView } from "./support/interaction-fixtures.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Element: dom.window.Element,
	Node: dom.window.Node,
	ShadowRoot: dom.window.ShadowRoot,
	getComputedStyle: dom.window.getComputedStyle,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const submits: unknown[][] = [];
const planCalls: unknown[][] = [];
const permCalls: unknown[][] = [];
const compactCalls: unknown[][] = [];
let listSkillsImpl: (sessionId: string, signal?: AbortSignal) => Promise<readonly NekoSkillInfo[]> = async () => [];

vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		submit: async (...args: unknown[]) => void submits.push(args),
		planMode: async (...args: unknown[]) => {
			planCalls.push(args);
			return {};
		},
		setSessionPermissionMode: async (...args: unknown[]) => {
			permCalls.push(args);
			return { view: { mode: args[1], source: "session", sessionRules: [] }, cascadedCount: 0 };
		},
		clearSessionPermissionRules: async () => ({}),
		compact: async (...args: unknown[]) => void compactCalls.push(args),
		withdraw: async () => ({ result: "unknown" }),
		steer: async () => ({ result: "unknown" }),
		abort: () => {},
		searchFiles: async () => ({ entries: [], limited: false, incomplete: false }),
		listSkills: (sessionId: string, signal?: AbortSignal) => listSkillsImpl(sessionId, signal),
		createSession: async () => {},
		configure: async () => {},
	},
}));

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { Composer } = await import("../src/client/components/composer.tsx");
const { storeActions } = await import("../src/client/lib/store.ts");
const { COMMAND_HISTORY_KEY, commandHistoryStore } = await import("../src/client/lib/command-history.ts");

const baseSkills: readonly NekoSkillInfo[] = [
	{ name: "alpha", description: "Alpha helper", location: "/a/SKILL.md", level: "user" },
	{ name: "beta", description: "Beta helper", location: "/b/SKILL.md", level: "project" },
	{ name: "pdf", description: "Summarize PDF documents", location: "/p/SKILL.md", level: "builtin" },
	{ name: "openspec-explore", description: "Explore architecture ideas", location: "/e/SKILL.md", level: "project" },
	{ name: "skill-05", description: "Extra skill 5", location: "/5/SKILL.md", level: "user" },
	{ name: "skill-06", description: "Extra skill 6", location: "/6/SKILL.md", level: "user" },
	{ name: "skill-07", description: "Extra skill 7", location: "/7/SKILL.md", level: "user" },
	{ name: "skill-08", description: "Extra skill 8", location: "/8/SKILL.md", level: "user" },
];

let sessions = 0;

async function mount(skills: readonly NekoSkillInfo[] = baseSkills) {
	listSkillsImpl = async () => skills;
	storeActions.setPhase("ready");
	storeActions.setSession(`slash-cmd-${++sessions}`);
	storeActions.setView(
		chatView({
			plan: {},
			permissions: { mode: "yolo", source: "default", sessionRules: [] } as never,
		}),
	);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(React.createElement(Composer, { busy: false, status: null })));
	return { host, root, area: host.querySelector("textarea")! };
}

const setInputValue = async (
	el: HTMLTextAreaElement | HTMLInputElement,
	value: string,
	cursor: number = value.length,
) => {
	const proto =
		el instanceof dom.window.HTMLTextAreaElement
			? dom.window.HTMLTextAreaElement.prototype
			: dom.window.HTMLInputElement.prototype;
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(proto, "value")!.set!;
		setter.call(el, value);
		el.setSelectionRange(cursor, cursor);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
};

const pressKey = (
	el: HTMLElement,
	key: string,
	init: { ctrlKey?: boolean; shiftKey?: boolean; isComposing?: boolean } = {},
) =>
	act(async () => {
		const event = new dom.window.KeyboardEvent("keydown", {
			key,
			ctrlKey: init.ctrlKey ?? false,
			shiftKey: init.shiftKey ?? false,
			bubbles: true,
			cancelable: true,
		});
		if (init.isComposing) Object.defineProperty(event, "isComposing", { value: true });
		el.dispatchEvent(event);
	});

const options = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="option"]')];
const selectedOption = () => options().find((o) => o.getAttribute("aria-selected") === "true");

beforeEach(() => {
	submits.length = 0;
	planCalls.length = 0;
	permCalls.length = 0;
	compactCalls.length = 0;
	localStorage.clear();
	commandHistoryStore().clear();
	document.body.innerHTML = "";
});

describe("Composer slash command experience", () => {
	it("replaces only the leading command token at the cursor while preserving trailing arguments", async () => {
		const { area, root } = await mount();
		await setInputValue(area, "/skill:b 请总结变更", 8);
		expect(options().map((o) => o.textContent ?? "")).toHaveLength(1);
		expect(options()[0]?.textContent).toContain("/skill:beta");

		await pressKey(area, "Enter");
		expect(area.value).toBe("/skill:beta 请总结变更");
		expect(area.selectionStart).toBe(12);
		expect(options()).toHaveLength(0);
		await act(async () => root.unmount());
	});

	it("opens an auto-focused inline search from the toolbar button and prepends without wiping existing draft", async () => {
		const { host, area, root } = await mount();
		await setInputValue(area, "帮我整理会议纪要");

		const menuBtn = host.querySelector<HTMLButtonElement>('button[aria-label="输入操作菜单"]')!;
		await act(async () => menuBtn.click());

		const searchInput = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		expect(searchInput).not.toBeNull();
		expect(document.activeElement).toBe(searchInput);

		await setInputValue(searchInput, "pdf");
		expect(options()[0]?.textContent).toContain("/skill:pdf");
		await pressKey(searchInput, "Enter");

		expect(area.value).toBe("/skill:pdf 帮我整理会议纪要");
		expect(document.activeElement).toBe(area);
		expect(options()).toHaveLength(0);

		// Executing a terminal command via the toolbar button preserves an unrelated plain draft.
		await setInputValue(area, "保留这段普通草稿");
		await act(async () => menuBtn.click());
		const search2 = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await setInputValue(search2, "plan");
		await pressKey(search2, "Enter");
		expect(planCalls).toHaveLength(1);
		expect(area.value).toBe("保留这段普通草稿");
		await act(async () => root.unmount());
	});

	it("supports Tab complete vs Enter direct execution for /plan and records MRU without arguments", async () => {
		const { area, root } = await mount();
		await setInputValue(area, "/pl");
		expect(options()[0]?.textContent).toContain("/plan");

		// Tab only completes; does not execute.
		await pressKey(area, "Tab");
		expect(area.value).toBe("/plan ");
		expect(planCalls).toEqual([]);

		// Typing /pl and pressing Enter executes directly and clears the slash draft.
		await setInputValue(area, "/pl");
		await pressKey(area, "Enter");
		expect(planCalls).toHaveLength(1);
		expect(area.value).toBe("");

		// Submitting /compact with sensitive instructions only records the key `compact` in localStorage.
		await setInputValue(area, "/compact 只保留关键结论");
		await pressKey(area, "Enter");
		expect(compactCalls).toHaveLength(1);
		const stored = JSON.parse(localStorage.getItem(COMMAND_HISTORY_KEY) ?? "[]") as string[];
		expect(stored[0]).toBe("compact");
		expect(stored).toContain("plan");
		expect(localStorage.getItem(COMMAND_HISTORY_KEY)).not.toContain("只保留关键结论");

		// Empty query now displays the Recent group first.
		await setInputValue(area, "/");
		const headers = [...document.body.querySelectorAll('[role="presentation"]')].map((el) => el.textContent);
		expect(headers[0]).toBe("最近使用");
		expect(options()[0]?.textContent).toContain("/compact");
		await act(async () => root.unmount());
	});

	it("wraps ArrowUp/ArrowDown, jumps by page on PageDown/PageUp, supports Ctrl+N/P, and leaves Home/End untouched", async () => {
		const { area, root } = await mount();
		await setInputValue(area, "/");
		const count = options().length;
		expect(count).toBeGreaterThan(7);
		expect(selectedOption()?.id).toBe(options()[0]?.id);

		// Wrap from first to last on ArrowUp
		await pressKey(area, "ArrowUp");
		expect(selectedOption()?.id).toBe(options()[count - 1]?.id);

		// Wrap from last to first on ArrowDown
		await pressKey(area, "ArrowDown");
		expect(selectedOption()?.id).toBe(options()[0]?.id);

		// PageDown jumps by page step (6)
		await pressKey(area, "PageDown");
		expect(selectedOption()?.id).toBe(options()[6]?.id);

		// Ctrl+P moves up one
		await pressKey(area, "p", { ctrlKey: true });
		expect(selectedOption()?.id).toBe(options()[5]?.id);

		// Home is NOT hijacked by the menu (selection stays at index 5)
		await pressKey(area, "Home");
		expect(selectedOption()?.id).toBe(options()[5]?.id);
		await act(async () => root.unmount());
	});

	it("uses SWR skill caching to avoid flicker on reopen, keeps selection stable across refresh, and blocks premature Enter while initial load is in flight", async () => {
		let resolveInitial!: (list: readonly NekoSkillInfo[]) => void;
		listSkillsImpl = () =>
			new Promise<readonly NekoSkillInfo[]>((resolve) => {
				resolveInitial = resolve;
			});

		storeActions.setPhase("ready");
		storeActions.setSession(`slash-swr-${++sessions}`);
		storeActions.setView(chatView({ plan: {} }));
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		await act(async () => root.render(React.createElement(Composer, { busy: false, status: null })));
		const area = host.querySelector("textarea")!;

		// Initial load still in flight: typing `/explore` + Enter must NOT prematurely send `/explore` as chat text.
		await setInputValue(area, "/explore");
		expect(options()).toHaveLength(0);
		await pressKey(area, "Enter");
		expect(submits).toEqual([]);

		// Finish initial load -> cached skills populate immediately.
		await act(async () => resolveInitial(baseSkills.slice(0, 4)));
		expect(options()[0]?.textContent).toContain("/skill:openspec-explore");

		// Close and reopen menu with a slow refresh that adds a new skill at the front:
		// cached skills stay visible immediately (no flicker) and highlighted item stays on `skill:pdf`.
		let resolveRefresh!: (list: readonly NekoSkillInfo[]) => void;
		listSkillsImpl = () =>
			new Promise<readonly NekoSkillInfo[]>((resolve) => {
				resolveRefresh = resolve;
			});

		await pressKey(area, "Escape");
		await setInputValue(area, "/");
		expect(options().some((o) => o.textContent?.includes("/skill:pdf"))).toBe(true);

		const pdfIndex = options().findIndex((o) => o.textContent?.includes("/skill:pdf"));
		for (let i = 0; i < pdfIndex; i++) await pressKey(area, "ArrowDown");
		expect(selectedOption()?.textContent).toContain("/skill:pdf");

		const addedSkill: NekoSkillInfo = {
			name: "aaa-new-skill",
			description: "Newly created on disk",
			location: "/new/SKILL.md",
			level: "project",
		};
		await act(async () => resolveRefresh([addedSkill, ...baseSkills.slice(0, 4)]));
		expect(options().some((o) => o.textContent?.includes("/skill:aaa-new-skill"))).toBe(true);
		expect(selectedOption()?.textContent).toContain("/skill:pdf");

		await act(async () => root.unmount());
	});

	it("keeps the command menu open during Chinese IME composition and filters upon compositionend", async () => {
		const { area, root } = await mount();
		await setInputValue(area, "/");
		expect(options().length).toBeGreaterThan(0);

		await act(async () => {
			area.dispatchEvent(new dom.window.Event("compositionstart", { bubbles: true }));
		});
		// Menu stays visible while composing!
		expect(options().length).toBeGreaterThan(0);

		// Enter during composition is ignored (neither accepts nor submits).
		await pressKey(area, "Enter", { isComposing: true });
		expect(submits).toEqual([]);
		expect(area.value).toBe("/");

		// Commit Chinese keyword `压缩` -> filters straight to `/compact` with highlight.
		await act(async () => {
			const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
			setter.call(area, "/压缩");
			area.setSelectionRange(3, 3);
			area.dispatchEvent(new dom.window.Event("compositionend", { bubbles: true }));
			area.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		expect(options()[0]?.textContent).toContain("/compact");
		expect(options()[0]?.querySelector("mark")?.textContent).toBe("压缩");

		await act(async () => root.unmount());
	});

	it("preserves trailing arguments and unrelated slash drafts when executing terminal commands", async () => {
		const { host, area, root } = await mount();

		// 1. Slash mode with trailing arguments: `/pl keep these notes` + Enter must NOT bypass no-args validation or clear the draft.
		await setInputValue(area, "/pl keep these notes", 3);
		expect(options()[0]?.textContent).toContain("/plan");
		await pressKey(area, "Enter");
		expect(planCalls).toEqual([]);
		expect(area.value).toBe("/pl keep these notes");
		expect(host.textContent).toContain("不接受参数");

		// 2. Toolbar button executing `/plan` or `/permission auto-edit` must preserve an unrelated single-token slash draft like `/skill:pdf`.
		await setInputValue(area, "/skill:pdf");
		const menuBtn = host.querySelector<HTMLButtonElement>('button[aria-label="输入操作菜单"]')!;
		await act(async () => menuBtn.click());
		const search1 = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await setInputValue(search1, "plan");
		await pressKey(search1, "Enter");
		expect(planCalls).toHaveLength(1);
		expect(area.value).toBe("/skill:pdf");

		await act(async () => menuBtn.click());
		const search2 = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await setInputValue(search2, "permission");
		await pressKey(search2, "Enter");
		expect(options()).toHaveLength(3);
		const search3 = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await setInputValue(search3, "edit");
		await pressKey(search3, "Enter");
		expect(permCalls).toHaveLength(1);
		expect(area.value).toBe("/skill:pdf");

		await act(async () => root.unmount());
	});

	it("keeps /permission mode chaining independent of existing single-word, multi-word, or toolbar drafts", async () => {
		const { host, area, root } = await mount();

		// 1. Slash mode with multi-word suffix: `/perm existing draft` -> shows 3 permission modes cleanly and strips only `/perm ` on execute.
		await setInputValue(area, "/perm existing draft", 5);
		expect(options()[0]?.textContent).toContain("/permission");
		await pressKey(area, "Enter");
		expect(options().map((o) => o.textContent ?? "")).toHaveLength(3);
		expect(options().every((o) => o.textContent?.startsWith("/permission "))).toBe(true);
		const modeSearch = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await setInputValue(modeSearch, "edit");
		await pressKey(modeSearch, "Enter");
		expect(permCalls.at(-1)?.[1]).toBe("auto-edit");
		expect(area.value).toBe("existing draft");

		// 2. Slash mode with single-word suffix: `/perm hello` -> `"hello"` is NOT treated as a mode filter!
		await setInputValue(area, "/perm hello", 5);
		await pressKey(area, "Enter");
		expect(options()).toHaveLength(3);
		const modeSearch2 = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await pressKey(modeSearch2, "Escape");
		expect(area.value).toBe("/perm hello");

		// 3. Toolbar button + Tab on `/permission` with nonempty plain draft -> opens 3 permission modes without corrupting draft.
		await setInputValue(area, "keep my plain draft");
		const menuBtn = host.querySelector<HTMLButtonElement>('button[aria-label="输入操作菜单"]')!;
		await act(async () => menuBtn.click());
		const btnSearch = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await setInputValue(btnSearch, "permission");
		await pressKey(btnSearch, "Tab");
		expect(options()).toHaveLength(3);
		expect(options().every((o) => o.textContent?.startsWith("/permission "))).toBe(true);
		const modeSearch3 = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await setInputValue(modeSearch3, "ask");
		await pressKey(modeSearch3, "Enter");
		expect(permCalls.at(-1)?.[1]).toBe("ask");
		expect(area.value).toBe("keep my plain draft");

		// 4. Draft `/permission hello` + toolbar `/permission` (both Enter and Tab) shows all 3 modes and preserves `/permission hello` on execute.
		await setInputValue(area, "/permission hello");
		await act(async () => menuBtn.click());
		const btnSearch2 = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await setInputValue(btnSearch2, "permission");
		await pressKey(btnSearch2, "Tab");
		expect(options()).toHaveLength(3);
		expect(options().every((o) => o.textContent?.startsWith("/permission "))).toBe(true);
		const modeSearch4 = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		await setInputValue(modeSearch4, "ask");
		await pressKey(modeSearch4, "Enter");
		expect(permCalls.at(-1)?.[1]).toBe("ask");
		expect(area.value).toBe("/permission hello");

		await act(async () => root.unmount());
	});

	it("keeps exact built-in /plan ahead of a recently used skill named `plan`", async () => {
		const skillsWithPlan: readonly NekoSkillInfo[] = [
			...baseSkills.slice(0, 2),
			{ name: "plan", description: "Custom plan skill", location: "/plan/SKILL.md", level: "user" },
		];
		commandHistoryStore().record("skill:plan");
		const { area, root } = await mount(skillsWithPlan);

		await setInputValue(area, "/plan");
		expect(options()[0]?.textContent).toContain("/plan");
		expect(options()[0]?.textContent).not.toContain("/skill:plan");
		await pressKey(area, "Enter");
		expect(planCalls).toHaveLength(1);
		expect(area.value).toBe("");

		await act(async () => root.unmount());
	});

	it("preserves the implicitly highlighted first item across background SWR skill refreshes", async () => {
		const initialSkills: readonly NekoSkillInfo[] = [
			{ name: "beta", description: "Beta helper", location: "/b/SKILL.md", level: "project" },
			{ name: "pdf", description: "PDF helper", location: "/p/SKILL.md", level: "builtin" },
		];
		const { area, root } = await mount(initialSkills);

		let resolveRefresh!: (list: readonly NekoSkillInfo[]) => void;
		listSkillsImpl = () =>
			new Promise<readonly NekoSkillInfo[]>((resolve) => {
				resolveRefresh = resolve;
			});

		// Open `/skill:` without pressing any arrow keys: index 0 (`skill:beta`) is implicitly highlighted.
		await setInputValue(area, "/skill:");
		expect(selectedOption()?.textContent).toContain("/skill:beta");

		// Background refresh prepends `aaa-first` ahead of `beta`: highlight MUST stay on `beta`!
		const prepended: NekoSkillInfo = {
			name: "aaa-first",
			description: "Inserted ahead of beta",
			location: "/a/SKILL.md",
			level: "project",
		};
		await act(async () => resolveRefresh([prepended, ...initialSkills]));
		expect(options()[0]?.textContent).toContain("/skill:aaa-first");
		expect(selectedOption()?.textContent).toContain("/skill:beta");

		// Enter accepts `skill:beta`, NOT the newly prepended `aaa-first`.
		await pressKey(area, "Enter");
		expect(area.value).toBe("/skill:beta ");
		await act(async () => root.unmount());
	});

	it("keeps premature Enter protection active during retry after a failed skill prewarm", async () => {
		let calls = 0;
		let resolveRetry!: (list: readonly NekoSkillInfo[]) => void;
		listSkillsImpl = () => {
			calls++;
			if (calls === 1) return Promise.reject(new Error("transient network error"));
			return new Promise<readonly NekoSkillInfo[]>((resolve) => {
				resolveRetry = resolve;
			});
		};

		storeActions.setPhase("ready");
		storeActions.setSession(`slash-retry-${++sessions}`);
		storeActions.setView(chatView({ plan: {} }));
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		await act(async () => root.render(React.createElement(Composer, { busy: false, status: null })));
		const area = host.querySelector("textarea")!;
		expect(calls).toBe(1);

		// Opening the menu triggers retry #2; while in flight, Enter on `/explore` must NOT submit as chat text.
		await setInputValue(area, "/explore");
		expect(calls).toBe(2);
		expect(options()).toHaveLength(0);
		await pressKey(area, "Enter");
		expect(submits).toEqual([]);

		// Once retry succeeds, `/skill:openspec-explore` appears and Enter completes it.
		await act(async () => resolveRetry(baseSkills.slice(0, 4)));
		expect(options()[0]?.textContent).toContain("/skill:openspec-explore");
		await pressKey(area, "Enter");
		expect(area.value).toBe("/skill:openspec-explore ");
		expect(submits).toEqual([]);

		await act(async () => root.unmount());
	});
});
