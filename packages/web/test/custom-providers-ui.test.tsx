import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NekoCredentialState, NekoCustomProvidersState } from "../src/client/lib/contract.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/settings" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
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

const upsertCalls: unknown[] = [];
const removeCalls: string[] = [];
const enableCalls: unknown[][] = [];
const rawCalls: string[] = [];
const discoverCalls: unknown[] = [];

const discoverResult = {
	models: [
		{ id: "qwen2.5-coder:32b", contextWindow: 32768 },
		{ id: "llama3.2", contextWindow: 131072 },
	],
	truncated: false,
};

vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		setProviderEnabled: async () => {},
		saveCredential: async () => {},
		removeCredential: async () => {},
		upsertCustomProvider: async (input: unknown) => {
			upsertCalls.push(input);
			return emptyCustom();
		},
		removeCustomProvider: async (id: string) => {
			removeCalls.push(id);
			return emptyCustom();
		},
		setCustomProviderEnabled: async (id: string, enabled: boolean) => {
			enableCalls.push([id, enabled]);
			return emptyCustom();
		},
		saveCustomProvidersRawConfig: async (rawJson: string) => {
			rawCalls.push(rawJson);
			return emptyCustom();
		},
		discoverCustomProviderModels: async (input: unknown) => {
			discoverCalls.push(input);
			return discoverResult;
		},
	},
}));

vi.doMock("@tanstack/react-router", () => ({
	Link: ({ to, children, ...rest }: { to: string; children?: React.ReactNode } & Record<string, unknown>) =>
		React.createElement("a", { href: to, ...rest }, children),
}));

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { storeActions } = await import("../src/client/lib/store.ts");
const { ModelPicker } = await import("../src/client/components/model-picker.tsx");
const { SettingsPage } = await import("../src/client/pages/settings-page.tsx");

function emptyCustom(): NekoCustomProvidersState {
	return {
		revision: 1,
		configPath: "/Users/test/.neko/providers.json",
		configError: null,
		entryErrors: [],
		rawJson: '{\n  "providers": {}\n}\n',
		providers: [],
	};
}

function baseCreds(extra: NekoCredentialState["statuses"] = {}): NekoCredentialState {
	return {
		revision: 1,
		statuses: {
			deepseek: { savedConfigured: true, environmentConfigured: false, source: "saved", enabled: true },
			...extra,
		},
	};
}

async function mount(element: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	return { host, unmount: () => act(async () => root.unmount()) };
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const proto =
		input instanceof dom.window.HTMLTextAreaElement
			? dom.window.HTMLTextAreaElement.prototype
			: dom.window.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	setter?.call(input, value);
	input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
}

describe("Web custom providers settings UI", () => {
	beforeEach(() => {
		upsertCalls.length = 0;
		removeCalls.length = 0;
		enableCalls.length = 0;
		rawCalls.length = 0;
		discoverCalls.length = 0;
		window.history.replaceState(null, "", "/settings");
		storeActions.setPhase("ready");
		storeActions.setCredentials(null);
		storeActions.setCredentials(baseCreds());
		storeActions.setCustomProviders(null);
		storeActions.setCustomProviders(emptyCustom());
	});

	afterEach(() => {
		document.body.innerHTML = "";
	});

	it("renders presets in empty state, pre-fills Ollama, discovers models and submits keyless provider", async () => {
		const { unmount } = await mount(React.createElement(SettingsPage));
		try {
			const tabs = [...document.body.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
			expect(tabs).toHaveLength(2);
			await act(async () => tabs[1]!.click());

			// Empty state shows all 7 presets
			const ollamaBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("Ollama"));
			expect(ollamaBtn).toBeDefined();
			await act(async () => ollamaBtn!.click());

			const dialogEl = document.body.querySelector("dialog[open]")!;
			expect(dialogEl).not.toBeNull();
			expect(dialogEl.classList.contains("dialog-wide")).toBe(false);
			expect(dialogEl.querySelector("select")?.className).toContain("appearance-none");
			expect(dialogEl.querySelector("form > div")?.className).toContain("px-6");
			expect(dialogEl.querySelector('button[type="submit"]')?.className).toContain("btn-primary");
			// Advanced options are collapsed by default
			const advToggle = [...dialogEl.querySelectorAll("button")].find((b) => b.getAttribute("aria-expanded") !== null)!;
			expect(advToggle.getAttribute("aria-expanded")).toBe("false");

			// Click Fetch models
			const fetchBtn = [...dialogEl.querySelectorAll("button")].find((b) => b.textContent?.includes("拉取模型"))!;
			await act(async () => fetchBtn.click());
			expect(discoverCalls).toHaveLength(1);

			// Import selected (2 models auto-preselected since <= 5)
			const importBtn = [...dialogEl.querySelectorAll("button")].find((b) => b.textContent?.includes("导入所选"))!;
			await act(async () => importBtn.click());

			// Submit form
			const submitBtn = dialogEl.querySelector<HTMLButtonElement>('button[type="submit"]')!;
			await act(async () => submitBtn.click());

			expect(upsertCalls).toHaveLength(1);
			expect(upsertCalls[0]).toMatchObject({
				id: "ollama",
				config: {
					name: "Ollama",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:11434/v1",
					auth: "none",
				},
			});
		} finally {
			await unmount();
		}
	});

	it("supports inline API key save in API-key mode, raw JSON dual mode, and deep-link to custom provider", async () => {
		storeActions.setCredentials(
			baseCreds({
				proxy: { savedConfigured: false, environmentConfigured: false, source: "none", enabled: true },
			}),
		);
		storeActions.setCustomProviders({
			revision: 2,
			configPath: "/Users/test/.neko/providers.json",
			configError: null,
			entryErrors: [],
			rawJson: JSON.stringify(
				{
					providers: {
						proxy: {
							name: "Claude Proxy",
							api: "anthropic-messages",
							baseUrl: "https://proxy.example.com",
							auth: "api-key",
							models: [{ id: "claude-sonnet-4-5" }],
						},
					},
				},
				null,
				2,
			),
			providers: [
				{
					id: "proxy",
					name: "Claude Proxy",
					api: "anthropic-messages",
					baseUrl: "https://proxy.example.com",
					enabled: true,
					auth: "api-key",
					models: [{ id: "claude-sonnet-4-5" }],
				},
			],
		});
		window.history.replaceState(null, "", "/settings#credential-proxy");

		const { unmount } = await mount(React.createElement(SettingsPage));
		try {
			// Deep link automatically selects Custom tab and renders the proxy card
			expect(document.getElementById("credential-proxy")).not.toBeNull();
			const editBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "编辑")!;
			await act(async () => editBtn.click());

			const dialogEl = document.body.querySelector("dialog[open]")!;
			const pw = dialogEl.querySelector<HTMLInputElement>('input[type="password"]')!;
			expect(pw.value).toBe("");
			await act(async () => setInputValue(pw, "sk-inline-key"));

			// Expand advanced options
			const advToggle = [...dialogEl.querySelectorAll("button")].find((b) => b.getAttribute("aria-expanded") !== null)!;
			await act(async () => advToggle.click());
			expect(advToggle.getAttribute("aria-expanded")).toBe("true");

			const submitBtn = dialogEl.querySelector<HTMLButtonElement>('button[type="submit"]')!;
			await act(async () => submitBtn.click());
			expect(upsertCalls).toHaveLength(1);
			expect(upsertCalls[0]).toMatchObject({ id: "proxy", apiKey: "sk-inline-key" });

			// Switch to raw JSON mode and save
			const jsonBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("原始 JSON"))!;
			await act(async () => jsonBtn.click());
			const ta = document.body.querySelector<HTMLTextAreaElement>("textarea")!;
			await act(async () => setInputValue(ta, '{\n  "providers": {}\n}\n'));
			const rawSave = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("保存 JSON"))!;
			await act(async () => rawSave.click());
			expect(rawCalls).toHaveLength(1);
		} finally {
			await unmount();
		}
	});

	it("renders custom provider display names in ModelPicker and shows removed-provider guidance", async () => {
		storeActions.setSession("s1");
		storeActions.setModels([
			{
				provider: "ollama",
				providerName: "Ollama Local",
				modelId: "qwen2.5-coder:32b",
				name: "Qwen Coder 32B",
				available: true,
				contextWindow: 32768,
				input: ["text"],
				reasoning: false,
				supportedThinkingLevels: ["off"],
				thinkingLevelAdjustments: {
					off: "off",
					minimal: "off",
					low: "off",
					medium: "off",
					high: "off",
					xhigh: "off",
					max: "off",
				},
			},
		]);
		storeActions.setCustomProviders({
			...emptyCustom(),
			revision: 3,
			providers: [
				{
					id: "ollama",
					name: "Ollama Local",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:11434/v1",
					enabled: true,
					auth: "none",
					models: [{ id: "qwen2.5-coder:32b" }],
				},
			],
		});
		const { unmount } = await mount(
			React.createElement(ModelPicker, {
				current: { provider: "deleted-custom", modelId: "old-model" },
				fallbackLabel: "deleted-custom/old-model",
			}),
		);
		try {
			const trigger = document.body.querySelector("button")!;
			await act(async () => trigger.click());
			const alert = document.body.querySelector('[role="alert"]');
			expect(alert?.textContent).toContain("deleted-custom");
			expect(document.body.textContent).toContain("Qwen Coder 32B");
		} finally {
			await unmount();
		}
	});

	it("keeps header input focus while typing, blocks duplicate id on create, and stays on custom tab after updates", async () => {
		window.history.replaceState(null, "", "/settings#credential-openrouter");
		storeActions.setCustomProviders({
			...emptyCustom(),
			revision: 1,
			providers: [
				{
					id: "ollama",
					name: "Ollama",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:11434/v1",
					enabled: true,
					auth: "none",
					models: [{ id: "qwen2.5-coder:32b" }],
				},
			],
		});
		const { unmount } = await mount(React.createElement(SettingsPage));
		try {
			const tabs = [...document.body.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
			expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
			await act(async () => tabs[1]!.click());
			expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");

			// Updating custom providers snapshot must NOT yank the user back to Built-in tab.
			await act(async () => {
				storeActions.setCustomProviders({
					...emptyCustom(),
					revision: 2,
					providers: [
						{
							id: "ollama",
							name: "Ollama",
							api: "openai-completions",
							baseUrl: "http://127.0.0.1:11434/v1",
							enabled: true,
							auth: "none",
							models: [{ id: "qwen2.5-coder:32b" }],
						},
						{
							id: "lmstudio",
							name: "LM Studio",
							api: "openai-completions",
							baseUrl: "http://127.0.0.1:1234/v1",
							enabled: true,
							auth: "none",
							models: [{ id: "llama3" }],
						},
					],
				});
			});
			expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");

			// Open Add modal, expand advanced options, add header, and verify header key input stays mounted across typing.
			const addBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("添加服务"))!;
			await act(async () => addBtn.click());
			const dialogEl = document.body.querySelector("dialog[open]")!;
			const advToggle = [...dialogEl.querySelectorAll("button")].find((b) => b.getAttribute("aria-expanded") !== null)!;
			await act(async () => advToggle.click());
			const addHeaderBtn = [...dialogEl.querySelectorAll("button")].find((b) => b.textContent?.includes("添加请求头"))!;
			await act(async () => addHeaderBtn.click());
			const headerInput = dialogEl.querySelector<HTMLInputElement>('input[placeholder="Header 名称"]')!;
			headerInput.focus();
			const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
			await act(async () => {
				setter?.call(headerInput, "X");
				headerInput.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			const headerInputAfter = dialogEl.querySelector<HTMLInputElement>('input[placeholder="Header 名称"]')!;
			expect(headerInputAfter).toBe(headerInput);
			expect(document.activeElement).toBe(headerInput);

			// Duplicate ID "ollama" is rejected on create without overwriting.
			const idInput = dialogEl.querySelector<HTMLInputElement>('input[maxlength="64"]')!;
			await act(async () => {
				setter?.call(idInput, "ollama");
				idInput.dispatchEvent(new window.Event("input", { bubbles: true }));
			});
			expect(dialogEl.textContent).toContain("已存在");
		} finally {
			await unmount();
		}
	});

	it("adapts baseUrl, placeholder, and endpoint preview when switching API protocol", async () => {
		const { unmount } = await mount(React.createElement(SettingsPage));
		try {
			const tabs = [...document.body.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
			await act(async () => tabs[1]!.click());

			// Click LM Studio preset in empty state
			const lmBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("LM Studio"))!;
			await act(async () => lmBtn.click());

			const dialogEl = document.body.querySelector("dialog[open]")!;
			const selectEl = dialogEl.querySelector<HTMLSelectElement>("select")!;
			const urlInput = dialogEl.querySelector<HTMLInputElement>('input[type="url"]')!;
			const selectSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value")?.set;
			const changeApi = async (next: string) => {
				await act(async () => {
					selectSetter?.call(selectEl, next);
					selectEl.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
				});
			};

			expect(urlInput.value).toBe("http://127.0.0.1:1234/v1");
			expect(dialogEl.querySelector("[data-endpoint-preview]")?.textContent).toContain(
				"POST http://127.0.0.1:1234/v1/chat/completions",
			);

			// Switch LM Studio -> openai-responses: keeps /v1, preview switches to /responses
			await changeApi("openai-responses");
			expect(urlInput.value).toBe("http://127.0.0.1:1234/v1");
			expect(urlInput.placeholder).toBe("https://api.openai.com/v1");
			expect(dialogEl.querySelector("[data-endpoint-preview]")?.textContent).toContain(
				"POST http://127.0.0.1:1234/v1/responses",
			);

			// Switch LM Studio -> anthropic-messages: strips trailing /v1 so Anthropic SDK won't send /v1/v1/messages
			await changeApi("anthropic-messages");
			expect(urlInput.value).toBe("http://127.0.0.1:1234");
			expect(urlInput.placeholder).toBe("https://api.anthropic.com");
			expect(dialogEl.querySelector("[data-endpoint-preview]")?.textContent).toContain(
				"POST http://127.0.0.1:1234/v1/messages",
			);

			// Switch LM Studio -> google-generative-ai: appends /v1beta
			await changeApi("google-generative-ai");
			expect(urlInput.value).toBe("http://127.0.0.1:1234/v1beta");
			expect(urlInput.placeholder).toBe("https://generativelanguage.googleapis.com/v1beta");
			expect(dialogEl.querySelector("[data-endpoint-preview]")?.textContent).toContain(
				"POST http://127.0.0.1:1234/v1beta/models/{model}:streamGenerateContent",
			);

			// Switch to Anthropic cloud preset, then change protocol -> switches to Gemini cloud default
			const anthropicPreset = [...dialogEl.querySelectorAll("button")].find(
				(b) => b.textContent?.trim() === "Anthropic",
			)!;
			await act(async () => anthropicPreset.click());
			expect(urlInput.value).toBe("https://api.anthropic.com");
			await changeApi("google-generative-ai");
			expect(urlInput.value).toBe("https://generativelanguage.googleapis.com/v1beta");

			// Custom subpath is preserved untouched across protocol switches
			await act(async () => setInputValue(urlInput, "https://gateway.example.com/api/paas/v4"));
			await changeApi("anthropic-messages");
			expect(urlInput.value).toBe("https://gateway.example.com/api/paas/v4");
			expect(dialogEl.querySelector("[data-endpoint-preview]")?.textContent).toContain(
				"POST https://gateway.example.com/api/paas/v4/v1/messages",
			);

			// Empty URL hides endpoint preview
			await act(async () => setInputValue(urlInput, ""));
			expect(dialogEl.querySelector("[data-endpoint-preview]")).toBeNull();
		} finally {
			await unmount();
		}
	});
});
