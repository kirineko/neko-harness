import type { NekoSelectableModel } from "@neko-harness/core";
import type { QuotaEntry } from "@neko-harness/gateway/client-session";
import { JSDOM } from "jsdom";
import * as React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { NekoCredentialState } from "../src/client/lib/contract.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
	url: "http://localhost/",
	pretendToBeVisual: true,
});

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Node: dom.window.Node,
	Element: dom.window.Element,
	ShadowRoot: dom.window.ShadowRoot,
	getComputedStyle: dom.window.getComputedStyle,
	HTMLElement: dom.window.HTMLElement,
	HTMLDialogElement: dom.window.HTMLDialogElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const dialog = dom.window.HTMLDialogElement.prototype as unknown as { showModal?: () => void; close?: () => void };

dialog.showModal ??= function (this: HTMLDialogElement) {
	this.setAttribute("open", "");
};

dialog.close ??= function (this: HTMLDialogElement) {
	this.removeAttribute("open");
};

const refreshCatalog = vi.fn();
const requestQuota = vi.fn();
const submit = vi.fn();
const login = vi.fn().mockResolvedValue({});
const selectAuth = vi.fn();
const configured: unknown[][] = [];
const savedCredentials: unknown[][] = [];
const enabledCalls: unknown[][] = [];
const defaultCalls: { set: unknown[]; clear: number } = { set: [], clear: 0 };

vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		requestQuota,
		refreshCatalog,
		submit,
		listSkills: async () => [],
		modelLoginClient: () => ({ login, selectAuth }),
		configure: async (...args: unknown[]) => void configured.push(args),
		setProviderEnabled: async (...args: unknown[]) => void enabledCalls.push(args),
		setDefaultModel: async (model: unknown) => void defaultCalls.set.push(model),
		clearDefaultModel: async () => void defaultCalls.clear++,
		saveCredential: async (...args: unknown[]) => void savedCredentials.push(args),
		removeCredential: async () => {},
		setSearchProvider: async () => {},
	},
}));

vi.doMock("@tanstack/react-router", () => ({
	Link: ({
		activeOptions: _activeOptions,
		to,
		hash,
		children,
		...rest
	}: { to: string; hash?: string; children?: React.ReactNode } & Record<string, unknown>) =>
		React.createElement("a", { href: `${to}${hash ? `#${hash}` : ""}`, ...rest }, children),
}));

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { Composer } = await import("../src/client/components/composer.tsx");
const { languageStore } = await import("../src/client/lib/language.ts");
const { getState, storeActions } = await import("../src/client/lib/store.ts");
const { ModelPicker } = await import("../src/client/components/model-picker.tsx");
const { SettingsPage } = await import("../src/client/pages/settings-page.tsx");
const { SettingsSearchPage } = await import("../src/client/pages/settings-search-page.tsx");

const model = (provider: string, modelId: string, name: string, available: boolean): NekoSelectableModel => ({
	provider,
	modelId,
	name,
	available,
	contextWindow: 128_000,
	input: ["text"],
	reasoning: true,
	supportedThinkingLevels: ["off", "high", "max"],
	thinkingLevelAdjustments: {
		off: "off",
		minimal: "off",
		low: "high",
		medium: "high",
		high: "high",
		xhigh: "max",
		max: "max",
	},
});

const status = (source: "saved" | "none" | "keyless", enabled?: boolean) => ({
	savedConfigured: source === "saved",
	environmentConfigured: false,
	source,
	...(enabled === undefined ? {} : { enabled }),
});

const credentials = (): NekoCredentialState => ({
	revision: 1,
	statuses: {
		deepseek: status("saved", true),
		openrouter: status("none", true),
		openai: status("saved", false),
		tavily: status("keyless"),
	},
});

const view = (provider: string, modelId: string) =>
	({
		model: `${provider}/${modelId}`,
		agent: { model: { provider, modelId }, thinkingLevel: "high" },
		cwd: "/w",
		busy: false,
		status: null,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
		items: [],
		streaming: null,
	}) as unknown as import("@neko-harness/core").ChatView;

async function mount(element: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	return { host, unmount: () => act(async () => root.unmount()) };
}

const click = (element: Element | null) => act(async () => (element as HTMLElement).click());
const combobox = () => document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;

async function chooseProvider(name: string) {
	await click(combobox());
	const option = [...document.body.querySelectorAll('[role="option"]')].find((item) =>
		item.textContent?.includes(name),
	);
	await click(option ?? null);
}

beforeEach(() => {
	configured.length = 0;
	requestQuota.mockClear();
	storeActions.setCatalog(null);
	storeActions.setQuota(null);
	savedCredentials.length = 0;
	enabledCalls.length = 0;
	selectAuth.mockClear();
	defaultCalls.set.length = 0;
	defaultCalls.clear = 0;
	document.body.innerHTML = "";
	storeActions.setPhase("ready");
	storeActions.setSession("s1");
	storeActions.setDefaultModel(null);
	storeActions.setCredentials(null);
	storeActions.setCredentials({ ...credentials(), revision: 100 });
	storeActions.setModels([
		model("deepseek", "deepseek-flash", "DeepSeek Flash", true),
		model("deepseek", "deepseek-v4-pro", "DeepSeek Pro", true),
		model("openrouter", "anthropic/claude-haiku-4.5", "Claude Haiku", false),
		model("openrouter", "openai/gpt-x", "GPT X", false),
	]);
});

const oauth = { ...status("saved", true), source: "oauth", mode: "oauth", oauthConfigured: true } as const;

function subscription(remainingPercent: number): QuotaEntry {
	return {
		updatedAt: Date.now(),
		quota: {
			kind: "subscription",
			plan: "plus",
			windows: [
				{ durationMs: 18000000, remainingPercent, resetAt: Date.now() + 120000 },
				{ durationMs: 604800000, remainingPercent: 72 },
			],
		},
	};
}

function withQuota(remainingPercent: number) {
	storeActions.setCredentials({
		revision: 101,
		statuses: { ...credentials().statuses, openai: oauth, openrouter: oauth },
	});
	storeActions.setQuota({
		revision: 1,
		items: {
			openai: subscription(remainingPercent),
			openrouter: { updatedAt: Date.now(), quota: { kind: "usd", limit: 20, remaining: 15, used: 5 } },
		},
	});
	storeActions.setModels([
		model("openai", "a", "GPT A", true),
		model("openai", "b", "GPT B", true),
		model("openrouter", "c", "GPT C", true),
	]);
	storeActions.setView(view("openai", "a"));
}

it("keeps OAuth windows on refresh, counts down locally and drops the card on Key selection", async () => {
	vi.useFakeTimers();
	withQuota(12);
	dom.window.history.replaceState(null, "", "/settings#credential-openai");
	const page = await mount(React.createElement(SettingsPage));
	try {
		expect(requestQuota.mock.calls).toEqual([["openai", false]]);
		expect(page.host.textContent).toContain("2分钟后重置");
		await act(async () => {
			vi.advanceTimersByTime(60000);
		});
		expect(page.host.textContent).toContain("1分钟后重置");
		await click(page.host.querySelector('[aria-label="刷新额度"]'));
		expect(requestQuota.mock.calls).toEqual([
			["openai", false],
			["openai", true],
		]);
		const entry = subscription(12);
		await act(async () => storeActions.setQuota({ revision: 2, items: { openai: { ...entry, refreshing: true } } }));
		const card = page.host.querySelector("section[aria-label='授权额度']")!.textContent!;
		expect(card).toMatch(/5小时.*12%.*每周.*72%/);
		expect(card).not.toContain("5h");
		expect(card).not.toContain("7d");
		expect(page.host.querySelector("button[aria-busy=true]:disabled")).not.toBeNull();
		await act(async () => storeActions.setQuota({ revision: 3, items: { openai: { ...entry, failed: true } } }));
		expect(page.host.textContent).toContain("旧数据");
		expect(page.host.textContent).toContain("更新于");
		expect(page.host.textContent).toContain("额度暂不可用");
		await act(async () =>
			storeActions.setQuota({ revision: 4, items: { openai: { ...entry, failed: true, reason: "proxy" } } }),
		);
		expect(page.host.textContent).toContain("无法连接网络代理");
		expect(getState().notice).toBeNull();
		await act(async () =>
			storeActions.setCredentials({ revision: 102, statuses: { openai: { ...oauth, mode: "key", source: "saved" } } }),
		);
		expect(page.host.textContent).not.toContain("刷新额度");
		expect(page.host.textContent).not.toContain("12%");
	} finally {
		await page.unmount();
		dom.window.history.replaceState(null, "", "/");
		vi.useRealTimers();
	}
});

it("explains why a Sign in with ChatGPT login has no quota and links to where to read it", async () => {
	withQuota(12);
	storeActions.setQuota({ revision: 5, items: { openai: { failed: true, reason: "unsupported" } } });
	dom.window.history.replaceState(null, "", "/settings#credential-openai");
	const page = await mount(React.createElement(SettingsPage));
	try {
		expect(page.host.textContent).toContain("暂未对「使用 ChatGPT 登录」开放额度 API");
		expect(page.host.querySelector('a[href="https://chatgpt.com/settings/usage"]')).not.toBeNull();
		expect(page.host.querySelector('[aria-label="刷新额度"]')).toBeNull();
	} finally {
		await page.unmount();
		dom.window.history.replaceState(null, "", "/");
	}
});

it("waits for a ready connection before the panel hint and does not repeat it after a reconnect", async () => {
	withQuota(12);
	storeActions.setPhase("connecting");
	dom.window.history.replaceState(null, "", "/settings#credential-openai");
	const page = await mount(React.createElement(SettingsPage));
	try {
		expect(requestQuota).not.toHaveBeenCalled();
		await act(async () => storeActions.setPhase("ready"));
		expect(requestQuota.mock.calls).toEqual([["openai", false]]);
		await act(async () => storeActions.setPhase("reconnecting"));
		await act(async () => storeActions.setPhase("ready"));
		expect(requestQuota).toHaveBeenCalledTimes(1);
	} finally {
		await page.unmount();
		dom.window.history.replaceState(null, "", "/");
	}
});

it("holds the panel hint while the page is hidden and sends it once it becomes visible", async () => {
	withQuota(12);
	let visibility: DocumentVisibilityState = "hidden";
	Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
	dom.window.history.replaceState(null, "", "/settings#credential-openai");
	const page = await mount(React.createElement(SettingsPage));
	try {
		expect(requestQuota).not.toHaveBeenCalled();
		visibility = "visible";
		await act(async () => void document.dispatchEvent(new dom.window.Event("visibilitychange")));
		expect(requestQuota.mock.calls).toEqual([["openai", false]]);
		await act(async () => void document.dispatchEvent(new dom.window.Event("visibilitychange")));
		expect(requestQuota).toHaveBeenCalledTimes(1);
	} finally {
		await page.unmount();
		Reflect.deleteProperty(document, "visibilityState");
		dom.window.history.replaceState(null, "", "/");
	}
});

it("keeps quota out of the model picker and never queries from it", async () => {
	withQuota(12);
	const picker = await mount(
		React.createElement(ModelPicker, { current: { provider: "openai", modelId: "a" }, fallbackLabel: "x" }),
	);
	await click(picker.host.querySelector("button"));
	await click(combobox());
	const options = document.querySelector('[role="listbox"]')!;
	expect(options.textContent).toContain("2 个模型");
	expect(options.textContent).not.toMatch(/12%|\$15|剩余/);
	await click(combobox());
	const search = document.querySelector<HTMLInputElement>("#model-search")!;
	await act(async () => {
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(search, "GPT");
		search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	expect(document.querySelector("#models-openai")?.textContent).not.toMatch(/12%|剩余/);
	await chooseProvider("OpenRouter");
	await click(document.querySelector("#models-openrouter li button"));
	expect(requestQuota).not.toHaveBeenCalled();
	await picker.unmount();
});

it("hides the entire summary before it would crowd other controls", async () => {
	let resize = () => {};
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(check: () => void) {
				resize = check;
			}

			observe() {}
			disconnect() {}
		},
	);
	const { SpareSummary } = await import("../src/client/components/model-quota.tsx");
	const page = await mount(React.createElement(SpareSummary, { text: "5h 12%" }));
	try {
		const slot = page.host.firstElementChild as HTMLElement;
		let width = 80;
		Object.defineProperty(slot, "clientWidth", { get: () => width });
		Object.defineProperty(slot.firstElementChild, "offsetWidth", { value: 80 });
		resize();
		expect(slot.style.visibility).toBe("visible");
		width = 79;
		resize();
		expect(slot.style.visibility).toBe("hidden");
	} finally {
		await page.unmount();
		vi.unstubAllGlobals();
	}
});

it("makes telemetry accessible on focus and tap; warns below 20% only while fresh", async () => {
	withQuota(20);
	languageStore().set("en");
	const page = await mount(React.createElement(Composer, { busy: false, status: null }));
	try {
		const usage = page.host.querySelector<HTMLButtonElement>(".telemetry")!;
		const description = () => document.getElementById(usage.getAttribute("aria-describedby")!)?.textContent;
		const hint = () => usage.previousElementSibling?.textContent ?? "";
		expect(description()).toMatch(/5h\s+20%\s+Resets in 2m\s+Weekly\s+72%/);
		expect(description()).not.toMatch(/Updated|Quota unavailable/);
		expect(hint()).not.toContain("20%");
		await act(async () => usage.focus());
		expect(usage.getAttribute("aria-expanded")).toBe("true");
		await act(async () => usage.blur());
		expect(usage.getAttribute("aria-expanded")).toBe("false");
		await click(usage);
		expect(usage.getAttribute("aria-expanded")).toBe("true");
		await act(async () => storeActions.setQuota({ revision: 2, items: { openai: subscription(0) } }));
		expect(hint()).toContain("5h 0%");
		await act(async () =>
			storeActions.setQuota({ revision: 3, items: { openai: { ...subscription(0), updatedAt: Date.now() - 301000 } } }),
		);
		expect(description()).toContain("Outdated");
		expect(hint()).not.toContain("0%");
		expect(requestQuota).not.toHaveBeenCalled();
		await act(async () => storeActions.setView(view("openrouter", "c")));
		expect(requestQuota.mock.calls).toEqual([["openrouter", false]]);
		await act(async () =>
			storeActions.setQuota({
				revision: 4,
				items: { openrouter: { updatedAt: Date.now(), quota: { kind: "usd", limit: null, remaining: null } } },
			}),
		);
		expect(description()).toContain("No Key limit set");
		await act(async () => storeActions.setQuota(null));
		expect(usage.hasAttribute("aria-describedby")).toBe(false);
	} finally {
		await page.unmount();
		languageStore().reset();
	}
});

it("hints only on foreground main run completion, not startup, tool, subagent, title or compaction updates", async () => {
	withQuota(0);
	const page = await mount(React.createElement(Composer, { busy: false, status: null }));
	const initial = view("openai", "a");
	const run = { ...initial, busy: true };
	const update = (value: typeof initial) => act(async () => storeActions.setView(value));
	await update({ ...initial, compaction: { active: [], latest: null } });
	await update(run);
	await update({ ...run, status: "tool", subagents: [] });
	expect(requestQuota).not.toHaveBeenCalled();
	requestQuota.mockReturnValueOnce(new Promise(() => {}));
	await update(initial);
	const area = page.host.querySelector("textarea")!;
	await act(async () => {
		Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(
			area,
			"still available",
		);
		area.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	await click(page.host.querySelector(".btn-primary"));
	expect(submit).toHaveBeenCalledWith("still available", [], expect.any(String), "s1");
	expect(selectAuth).not.toHaveBeenCalled();
	await update(run);
	Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
	try {
		await update(initial);
		expect(requestQuota.mock.calls).toEqual([["openai", false]]);
	} finally {
		Reflect.deleteProperty(document, "visibilityState");
		await page.unmount();
	}
});

it("shows one provider's models, blocks keyless ones and applies a choice", async () => {
	storeActions.setView(view("deepseek", "deepseek-flash"));
	const picker = await mount(
		React.createElement(ModelPicker, {
			current: { provider: "deepseek", modelId: "deepseek-flash" },
			fallbackLabel: "x",
		}),
	);
	await click(picker.host.querySelector("button"));
	const body = document.body;
	expect(combobox().value).toBe("DeepSeek");
	expect(body.querySelector("button[aria-expanded]")).toBeNull();
	expect(body.textContent).toContain("DeepSeek Pro");
	expect(body.textContent).not.toContain("Claude Haiku");
	expect(body.querySelector('a[href="/settings#credential-openrouter"]')).toBeNull();

	await chooseProvider("OpenRouter");
	expect(combobox().value).toBe("OpenRouter");
	expect(body.textContent).not.toContain("DeepSeek Pro");
	expect(body.textContent).toContain("未配置 Key");
	expect(body.querySelector('a[href="/settings#credential-openrouter"]')).not.toBeNull();
	const blocked = [...body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((b) =>
		b.textContent?.includes("Claude Haiku"),
	)!;
	expect(blocked.disabled).toBe(true);

	await chooseProvider("DeepSeek");
	const pro = [...body.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((b) =>
		b.textContent?.includes("DeepSeek Pro"),
	)!;
	await click(pro);
	const apply = [...body.querySelectorAll("button")].find((b) => b.textContent === "应用")!;
	await click(apply);
	expect(configured).toEqual([
		[{ model: { provider: "deepseek", modelId: "deepseek-v4-pro" }, thinkingLevel: "high" }, "s1"],
	]);
	await picker.unmount();
});

it("searches across providers, labelling matches, restores the dropdown view and reports an empty result", async () => {
	storeActions.setView(view("deepseek", "deepseek-flash"));
	const picker = await mount(
		React.createElement(ModelPicker, {
			current: { provider: "deepseek", modelId: "deepseek-flash" },
			fallbackLabel: "x",
		}),
	);
	await click(picker.host.querySelector("button"));
	const search = document.body.querySelector<HTMLInputElement>("#model-search")!;
	const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
	const type = (value: string) =>
		act(async () => {
			setValue.call(search, value);
			search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
	await type("claude");
	expect(document.body.querySelector("dialog")!.textContent).toContain("Claude Haiku");
	expect(document.body.querySelector("dialog")!.textContent).toContain("OpenRouter");
	expect(document.body.querySelector("dialog")!.textContent).not.toContain("DeepSeek Flash");
	await type("zzz");
	expect(document.body.querySelector("dialog")!.textContent).toContain("没有匹配的模型");
	await type("");
	expect(document.body.querySelector("dialog")!.textContent).toContain("DeepSeek Flash");
	expect(document.body.querySelector("dialog")!.textContent).not.toContain("Claude Haiku");
	await picker.unmount();
});

it("keeps hundreds of models in one scrollable list and Escape only closes the dropdown", async () => {
	storeActions.setModels([
		model("deepseek", "deepseek-flash", "DeepSeek Flash", true),
		...Array.from({ length: 400 }, (_, index) => model("openrouter", `vendor/m-${index}`, `Model ${index}`, true)),
	]);
	storeActions.setView(view("deepseek", "deepseek-flash"));
	const picker = await mount(
		React.createElement(ModelPicker, {
			current: { provider: "deepseek", modelId: "deepseek-flash" },
			fallbackLabel: "x",
		}),
	);
	await click(picker.host.querySelector("button"));
	await chooseProvider("OpenRouter");
	const list = document.body.querySelector("fieldset[aria-label='模型']")!;
	expect(list.className).toContain("overflow-y-auto");
	expect(list.querySelectorAll("button[aria-pressed]").length).toBe(800);

	await click(combobox());
	expect(document.body.textContent).toContain("400 个模型");
	const esc = new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
	await act(async () => void combobox().dispatchEvent(esc));
	expect(esc.defaultPrevented).toBe(true);
	expect(combobox().getAttribute("aria-expanded")).toBe("false");
	await picker.unmount();
});

it("still opens for a session whose provider was disabled and explains why", async () => {
	storeActions.setView(view("openai", "gpt-x"));
	const picker = await mount(
		React.createElement(ModelPicker, {
			current: { provider: "openai", modelId: "gpt-x" },
			fallbackLabel: "openai/gpt-x",
		}),
	);
	const trigger = picker.host.querySelector("button")!;
	expect(trigger.disabled).toBe(false);
	await click(trigger);
	expect(combobox().value).toBe("DeepSeek");
	expect(document.body.textContent).toContain("已取消启用");
	expect(document.body.querySelector('a[href="/settings#credential-openai"]')).not.toBeNull();
	const apply = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "应用")!;
	expect(apply.disabled).toBe(true);
	await picker.unmount();
});

it("selects a provider from the dropdown, locks DeepSeek and toggles enablement through the gateway", async () => {
	const page = await mount(React.createElement(SettingsPage));
	const body = page.host;
	expect(body.querySelector("h1")?.textContent).toBe("模型服务");
	expect(body.textContent).not.toContain("Tavily");
	expect(body.querySelector("details")).toBeNull();
	expect(combobox().value).toBe("DeepSeek");
	const deepseek = body.querySelector<HTMLInputElement>('input[aria-label="启用 DeepSeek"]')!;
	expect(deepseek.checked).toBe(true);
	expect(deepseek.disabled).toBe(true);
	expect(body.querySelector('input[aria-label="启用 OpenRouter"]')).toBeNull();

	await chooseProvider("OpenRouter");
	expect(body.querySelector('input[aria-label="启用 DeepSeek"]')).toBeNull();
	expect(body.querySelector<HTMLInputElement>('input[aria-label="启用 OpenRouter"]')!.checked).toBe(true);

	await chooseProvider("OpenAI");
	const openai = body.querySelector<HTMLInputElement>('input[aria-label="启用 OpenAI"]')!;
	expect(openai.checked).toBe(false);
	await click(openai);
	expect(enabledCalls).toEqual([["openai", true]]);
	await page.unmount();
});

it("filters the provider dropdown by name, id and environment variable", async () => {
	const page = await mount(React.createElement(SettingsPage));
	const input = combobox();
	await click(input);
	const options = () => [...document.body.querySelectorAll('[role="option"]')].map((item) => item.textContent ?? "");
	expect(options().length).toBeGreaterThan(20);
	const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
	await act(async () => {
		setValue.call(input, "OPENROUTER_API");
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	expect(options()).toHaveLength(1);
	expect(options()[0]).toContain("OpenRouter");
	expect(options()[0]).toContain("未配置 Key");
	await page.unmount();
});

it("opens the provider named by the credential deep link and clears typed keys on switch", async () => {
	dom.window.history.replaceState(null, "", "/settings#credential-openrouter");
	const page = await mount(React.createElement(SettingsPage));
	expect(combobox().value).toBe("OpenRouter");
	expect(page.host.querySelector("#credential-openrouter")).not.toBeNull();
	const key = page.host.querySelector<HTMLInputElement>("#openrouter-key")!;
	const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
	await act(async () => {
		setValue.call(key, "sk-secret");
		key.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	expect(key.value).toBe("sk-secret");
	await chooseProvider("DeepSeek");
	await chooseProvider("OpenRouter");
	expect(page.host.querySelector<HTMLInputElement>("#openrouter-key")!.value).toBe("");
	dom.window.history.replaceState(null, "", "/");
	await page.unmount();
});

it("keeps web search and the Tavily key on their own page", async () => {
	storeActions.setSearchSettings({ revision: 1, selected: "tavily" });
	const page = await mount(React.createElement(SettingsSearchPage));
	const text = page.host.textContent ?? "";
	expect(page.host.querySelector("h1")?.textContent).toBe("联网搜索");
	expect(text).toContain("搜索服务");
	expect(page.host.querySelector("#credential-tavily")).not.toBeNull();
	expect(page.host.querySelector("#credential-deepseek")).not.toBeNull();
	expect(page.host.querySelector("#credential-deepseek")?.textContent).toContain(
		"环境变量：未配置（DEEPSEEK_API_KEY） · 与「模型服务」共用同一个 DeepSeek Key，在任一页面保存或移除都会同步。",
	);
	expect(page.host.querySelector('input[aria-label^="启用"]')).toBeNull();
	expect(page.host.querySelector('a[href="/settings/search"][aria-current="page"]')).not.toBeNull();
	expect(page.host.querySelector('a[href="/settings"]')).not.toBeNull();
	await page.unmount();
});

it("saves the DeepSeek key from the search page without changing the selected search service", async () => {
	storeActions.setSearchSettings({ revision: 1, selected: "tavily" });
	const page = await mount(React.createElement(SettingsSearchPage));
	const key = page.host.querySelector<HTMLInputElement>("#deepseek-key")!;
	const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
	await act(async () => {
		setValue.call(key, "sk-deepseek");
		key.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	await click(page.host.querySelector("#credential-deepseek button[type='submit']"));
	expect(savedCredentials).toEqual([["deepseek", "sk-deepseek"]]);
	expect(page.host.textContent).toContain("当前使用：Tavily");
	await page.unmount();
});

const star = (name: string, action: "设为默认" | "取消默认") =>
	document.body.querySelector<HTMLButtonElement>(`button[aria-label="${action} ${name}"]`);

it("marks the default model, toggles it from an available row and follows state updates", async () => {
	storeActions.setView(view("deepseek", "deepseek-flash"));
	storeActions.setDefaultModel({
		effective: { provider: "deepseek", modelId: "deepseek-flash" },
		source: "saved",
	});
	const picker = await mount(
		React.createElement(ModelPicker, {
			current: { provider: "deepseek", modelId: "deepseek-flash" },
			fallbackLabel: "x",
		}),
	);
	const trigger = picker.host.querySelector("button")!;
	expect(trigger.textContent).toContain("★");
	await click(trigger);
	// 当前默认模型行带星标，非默认行只提供「设为默认」。
	expect(star("DeepSeek Flash", "取消默认")).not.toBeNull();
	expect(star("DeepSeek Flash", "设为默认")).toBeNull();
	expect(star("DeepSeek Pro", "设为默认")).not.toBeNull();

	await click(star("DeepSeek Pro", "设为默认"));
	expect(defaultCalls.set).toEqual([{ provider: "deepseek", modelId: "deepseek-v4-pro" }]);
	expect(defaultCalls.clear).toBe(0);
	// 设为默认不改变当前会话模型：选中的仍是 Flash。
	expect(document.body.textContent).toContain("DeepSeek Flash ✓");

	// 另一端的修改经订阅同步后无需重开面板即可反映。
	await act(async () =>
		storeActions.setDefaultModel({
			effective: { provider: "deepseek", modelId: "deepseek-v4-pro" },
			source: "saved",
		}),
	);
	expect(star("DeepSeek Pro", "取消默认")).not.toBeNull();
	expect(star("DeepSeek Flash", "设为默认")).not.toBeNull();
	expect(trigger.textContent).not.toContain("★");

	await click(star("DeepSeek Pro", "取消默认"));
	expect(defaultCalls.clear).toBe(1);
	expect(defaultCalls.set).toEqual([{ provider: "deepseek", modelId: "deepseek-v4-pro" }]);
	await picker.unmount();
});

it("offers no default toggle on models that cannot be picked for lack of a key", async () => {
	storeActions.setView(view("deepseek", "deepseek-flash"));
	storeActions.setDefaultModel({
		effective: { provider: "deepseek", modelId: "deepseek-flash" },
		source: "saved",
	});
	const picker = await mount(
		React.createElement(ModelPicker, {
			current: { provider: "deepseek", modelId: "deepseek-flash" },
			fallbackLabel: "x",
		}),
	);
	await click(picker.host.querySelector("button"));
	await chooseProvider("OpenRouter");
	expect(document.body.textContent).toContain("Claude Haiku");
	expect(star("Claude Haiku", "设为默认")).toBeNull();
	expect(star("Claude Haiku", "取消默认")).toBeNull();
	// 未配置 Key 的整组都不带默认键（否则行内会出现 ☆/★ 切换按钮）。
	const panel = document.body.querySelector("#models-openrouter")!;
	expect(panel.textContent).toContain("Claude Haiku");
	expect(panel.querySelectorAll("button[aria-label]")).toHaveLength(0);
	await picker.unmount();
});

it("marks a cli-sourced default and keeps the toggle driven by the subscribed state", async () => {
	// 会话模型是 Pro，而 --model 指定的默认是 Flash：触发器不带星标。
	storeActions.setView(view("deepseek", "deepseek-v4-pro"));
	storeActions.setDefaultModel({
		effective: { provider: "deepseek", modelId: "deepseek-flash" },
		source: "cli",
	});
	const picker = await mount(
		React.createElement(ModelPicker, {
			current: { provider: "deepseek", modelId: "deepseek-v4-pro" },
			fallbackLabel: "x",
		}),
	);
	const trigger = picker.host.querySelector("button")!;
	expect(trigger.textContent).not.toContain("★");
	await click(trigger);
	// cli 来源同样按 effective 匹配打标识，且给出覆盖说明。
	expect(document.body.textContent).toContain("--model 启动参数指定");
	expect(star("DeepSeek Flash", "取消默认")).not.toBeNull();
	expect(star("DeepSeek Pro", "设为默认")).not.toBeNull();

	// 保存另一模型：调用 set，但订阅回的状态仍是 cli 的 effective（保存值被 --model 压过），标识不动。
	await click(star("DeepSeek Pro", "设为默认"));
	expect(defaultCalls.set).toEqual([{ provider: "deepseek", modelId: "deepseek-v4-pro" }]);
	await act(async () =>
		storeActions.setDefaultModel({
			effective: { provider: "deepseek", modelId: "deepseek-flash" },
			source: "cli",
		}),
	);
	expect(star("DeepSeek Flash", "取消默认")).not.toBeNull();
	expect(star("DeepSeek Pro", "设为默认")).not.toBeNull();
	await picker.unmount();
});

it("keeps the active method when viewing credentials and clears temporary device and callback inputs", async () => {
	const { ModelLoginControls } = await import("../src/client/components/model-login-controls.tsx");
	const copy = vi.fn();
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
	const page = await mount(
		React.createElement(ModelLoginControls, {
			provider: "kimi-coding",
			disabled: false,
			status: { ...status("saved"), mode: "key" },
			onSelect: async () => {},
		}),
	);
	const button = () => page.host.querySelector("button");
	try {
		expect(selectAuth).not.toHaveBeenCalled();
		login
			.mockResolvedValueOnce({ phase: "waiting", flowId: "id", url: "https://example.org", code: "DEVICE" })
			.mockResolvedValueOnce({})
			.mockResolvedValueOnce({ phase: "expired" })
			.mockResolvedValueOnce({ phase: "waiting", manual: true, flowId: "id2" });
		await click(button());
		expect(page.host.textContent).toContain("DEVICE");
		await click(button());
		expect(copy).toHaveBeenCalledWith("DEVICE");
		await click(page.host.querySelectorAll("button")[1]!);
		expect(page.host.textContent).not.toContain("DEVICE");
		await click(button());
		expect(page.host.textContent).toMatch(/过期|expired/);
		await click(button());
		expect(page.host.querySelector("input[type=password]")).toBeTruthy();
		expect(page.host.querySelector("button[type=submit]")?.hasAttribute("disabled")).toBe(true);
		await click(button());
		expect(page.host.querySelector("input")).toBeNull();
		expect(selectAuth).not.toHaveBeenCalled();
	} finally {
		await page.unmount();
	}
});

const nameOf = (row: Element) => row.querySelector("[title]")?.getAttribute("title");
const providerRows = (root: ParentNode) => [...root.querySelectorAll<HTMLButtonElement>("ul li button")];
const providerRow = (root: ParentNode, name: string) => providerRows(root).find((row) => nameOf(row) === name)!;

const typeInto = (input: HTMLInputElement, value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});

const press = (element: Element, key: string) =>
	act(
		async () =>
			void element.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
	);

it("lists every provider with its status and switches the detail card from the list", async () => {
	const page = await mount(React.createElement(SettingsPage));
	expect(providerRows(page.host)).toHaveLength(34);
	expect(providerRow(page.host, "DeepSeek").getAttribute("aria-current")).toBe("true");
	expect(providerRow(page.host, "DeepSeek").textContent).toContain("已配置");
	expect(providerRow(page.host, "OpenRouter").textContent).toContain("未配置 Key");
	expect(providerRow(page.host, "OpenAI").textContent).toContain("未启用");
	expect(providerRow(page.host, "DeepSeek").tabIndex).toBe(0);
	expect(providerRow(page.host, "OpenRouter").tabIndex).toBe(-1);

	await click(providerRow(page.host, "OpenRouter"));
	expect(providerRow(page.host, "OpenRouter").getAttribute("aria-current")).toBe("true");
	expect(providerRow(page.host, "DeepSeek").getAttribute("aria-current")).toBeNull();
	expect(page.host.querySelector("#credential-openrouter")).not.toBeNull();
	// 只有 Key 的服务不显示来源卡片。
	expect(page.host.querySelector("section[aria-labelledby]")).toBeNull();
	await page.unmount();
});

it("filters the list by environment variable, moves focus with arrow keys and picks the first match with Enter", async () => {
	const page = await mount(React.createElement(SettingsPage));
	const search = page.host.querySelector<HTMLInputElement>('input[type="search"]')!;
	await typeInto(search, "OPENROUTER_API");
	expect(providerRows(page.host).map(nameOf)).toEqual(["OpenRouter"]);
	await press(search, "Enter");
	expect(providerRow(page.host, "OpenRouter").getAttribute("aria-current")).toBe("true");
	expect(page.host.querySelector("#credential-openrouter")).not.toBeNull();

	await typeInto(search, "zzz");
	expect(providerRows(page.host)).toHaveLength(0);
	expect(page.host.textContent).toContain("没有匹配的服务商");
	await press(search, "Escape");
	expect(search.value).toBe("");

	await press(search, "ArrowDown");
	const rows = providerRows(page.host);
	expect(document.activeElement).toBe(rows[0]);
	await press(rows[0]!, "ArrowDown");
	expect(document.activeElement).toBe(rows[1]);
	await press(rows[1]!, "End");
	expect(document.activeElement).toBe(rows.at(-1));
	await press(rows.at(-1)!, "ArrowDown");
	expect(document.activeElement).toBe(rows.at(-1));
	await press(rows.at(-1)!, "Home");
	expect(document.activeElement).toBe(rows[0]);
	await page.unmount();
});

it("shows OAuth and API key as separate sources, marks the one in use and switches in one click", async () => {
	storeActions.setCredentials({
		revision: 101,
		statuses: {
			...credentials().statuses,
			openai: {
				savedConfigured: true,
				environmentConfigured: false,
				source: "saved",
				enabled: true,
				mode: "key",
				oauthConfigured: true,
			},
		},
	});
	dom.window.history.replaceState(null, "", "/settings#credential-openai");
	const page = await mount(React.createElement(SettingsPage));
	const [oauth, key, ...rest] = [...page.host.querySelectorAll<HTMLElement>("section[aria-labelledby]")];
	expect(rest).toHaveLength(0);
	expect(oauth?.textContent).toContain("ChatGPT");
	expect(oauth?.textContent).toContain("已保存授权");
	expect(key?.textContent).toContain("API Key");
	expect(key?.dataset.active).toBe("true");
	expect(key?.textContent).toContain("当前使用");
	expect(oauth?.dataset.active).toBeUndefined();
	expect(oauth?.textContent).not.toContain("当前使用");
	expect(key?.textContent).not.toContain("使用 API Key");

	const useOauth = [...oauth!.querySelectorAll("button")].find((b) => b.textContent === "使用已保存的授权")!;
	await click(useOauth);
	expect(selectAuth).toHaveBeenCalledWith({ provider: "openai", action: "oauth" });
	dom.window.history.replaceState(null, "", "/");
	await page.unmount();
});

it("offers no switch for a source that is not set up, and flags a missing sign-in in the OAuth source", async () => {
	storeActions.setCredentials({
		revision: 102,
		statuses: {
			...credentials().statuses,
			openai: { savedConfigured: false, environmentConfigured: false, source: "none", enabled: true, mode: "oauth" },
		},
	});
	dom.window.history.replaceState(null, "", "/settings#credential-openai");
	const page = await mount(React.createElement(SettingsPage));
	const [oauth, key] = [...page.host.querySelectorAll<HTMLElement>("section[aria-labelledby]")];
	expect(oauth?.dataset.active).toBe("true");
	expect(oauth?.textContent).toContain("需要登录");
	expect(key?.dataset.active).toBeUndefined();
	expect([...key!.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("使用 API Key");
	dom.window.history.replaceState(null, "", "/");
	await page.unmount();
});

it("keeps cancel, copy and paste usable while the rest of the card is busy", async () => {
	const { ModelLoginControls } = await import("../src/client/components/model-login-controls.tsx");
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn() } });
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const render = (disabled: boolean) =>
		act(async () =>
			root.render(
				React.createElement(ModelLoginControls, {
					provider: "kimi-coding",
					disabled,
					status: { ...status("saved"), mode: "key" },
					onSelect: async () => {},
				}),
			),
		);
	const byText = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;
	try {
		login.mockResolvedValueOnce({
			phase: "waiting",
			flowId: "busy",
			url: "https://example.org",
			code: "CODE",
			manual: true,
		});
		await render(false);
		await click(byText("登录并使用 OAuth"));
		await render(true);
		expect(byText("复制设备码").disabled).toBe(false);
		expect(byText("取消登录").disabled).toBe(false);
		expect(host.querySelector<HTMLInputElement>("input[type=password]")!.disabled).toBe(false);
		await click(byText("取消登录"));
		expect(byText("登录并使用 OAuth").disabled).toBe(true);
	} finally {
		await act(async () => root.unmount());
	}
});

it("refreshes the catalog independently of quota and shows cached or unavailable states", async () => {
	dom.window.history.replaceState(null, "", "/settings#credential-deepseek");
	storeActions.setCatalog({ revision: 1, offline: false, items: [] });
	const page = await mount(React.createElement(SettingsPage));
	const button = () => [...page.host.querySelectorAll("button")].find((b) => b.textContent === "刷新模型列表")!;
	try {
		await click(button());
		expect(refreshCatalog).toHaveBeenCalledWith("deepseek");
		expect(requestQuota).not.toHaveBeenCalled();
		for (const [state, label] of [
			["refreshing", "正在检查模型"],
			["updated", "列表已更新"],
			["unchanged", "已是最新"],
			["failed", "已保留原列表"],
			["cached", "已缓存"],
		] as const) {
			await act(async () =>
				storeActions.setCatalog({
					revision: 2,
					offline: false,
					items: [{ provider: "deepseek", checkedAt: Date.now(), state }],
				}),
			);
			expect(page.host.textContent).toContain(label);
			expect(button().disabled).toBe(state === "refreshing");
		}
		await chooseProvider("OpenRouter");
		expect(button().disabled).toBe(true);
		expect(page.host.textContent).toContain("请先配置凭据");
		await act(async () => storeActions.setCatalog({ revision: 3, offline: true, items: [] }));
		expect(page.host.textContent).toContain("目录联网已关闭");
		expect(button().disabled).toBe(true);
	} finally {
		await page.unmount();
	}
});
