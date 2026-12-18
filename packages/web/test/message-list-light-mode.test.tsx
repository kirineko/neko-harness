import type { ChatImage, ChatView } from "@neko-harness/core";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatView } from "./support/interaction-fixtures.ts";

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: "http://localhost/" });

dom.window.HTMLElement.prototype.scrollTo = () => {};

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	HTMLElement: dom.window.HTMLElement,
	IntersectionObserver: class {
		observe() {}
		disconnect() {}
	},
	IS_REACT_ACT_ENVIRONMENT: true,
});

dom.window.matchMedia ??= (() => ({
	matches: false,
	addEventListener() {},
	removeEventListener() {},
})) as unknown as typeof dom.window.matchMedia;

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { appearanceStore } = await import("../src/client/lib/appearance.ts");
const { MessageList } = await import("../src/client/components/message-list.tsx");
const { TopBar } = await import("../src/client/components/top-bar.tsx");

const roots: { unmount(): void }[] = [];

async function mount(element: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	roots.push(root);
	await act(async () => root.render(element));
	return {
		host,
		rerender: (next: React.ReactElement) => act(async () => root.render(next)),
	};
}

const sampleImage = (entryId: number): ChatImage => ({
	entryId,
	contentIndex: 0,
	name: "chart.png",
	mimeType: "image/png",
	width: 120,
	height: 80,
	bytes: 2048,
});

beforeEach(() => {
	document.body.innerHTML = "";
	dom.window.localStorage.clear();
	appearanceStore().reset();
});

afterEach(async () => {
	for (const root of roots.splice(0)) {
		await act(async () => root.unmount());
	}
});

describe("MessageList light/raw transcript modes", () => {
	it("defaults to light mode, folds intermediate steps, strips thinking from final bubble, and toggles via TopBar", async () => {
		const view: ChatView = chatView({
			items: [
				{ type: "user", key: "u1", id: 1, text: "那能演示vllm部署吗" },
				{
					type: "assistant",
					key: "a1",
					id: 2,
					thinking: "先搜索官方文档",
					text: "我先查阅文档。",
					stopReason: "toolUse",
					errorMessage: null,
					note: null,
				},
				{
					type: "tool",
					key: "t1",
					callId: "c1",
					name: "codemode",
					summary: "web_search vllm",
					detail: null,
					phase: "done",
					isError: false,
					output: null,
					result: "found docs",
					durationMs: 2400,
					note: null,
					diff: null,
					diffAdded: null,
					diffRemoved: null,
				},
				{
					type: "assistant",
					key: "a2",
					id: 3,
					thinking: "整理部署命令",
					text: "可以通过 `vllm serve` 启动部署。",
					stopReason: "stop",
					errorMessage: null,
					note: null,
				},
			],
		});

		const mounted = await mount(
			React.createElement(
				React.Fragment,
				null,
				React.createElement(TopBar, { conn: "ready", onToggleSessions: () => {} }),
				React.createElement(MessageList, { sessionId: "s1", view, busy: false }),
			),
		);

		// Default is light mode
		expect(mounted.host.querySelector('[data-transcript-mode="light"]')).not.toBeNull();
		expect(mounted.host.querySelector('[data-process-card="collapsed"]')).not.toBeNull();
		expect(mounted.host.textContent).toContain("那能演示vllm部署吗");
		expect(mounted.host.textContent).toContain("可以通过 vllm serve 启动部署。");
		// Intermediate preamble and raw tool card are folded
		expect(mounted.host.textContent).not.toContain("我先查阅文档。");
		expect(mounted.host.textContent).not.toContain("web_search vllm");
		// Final assistant bubble has no nested thinking block
		const finalBubble = mounted.host.querySelector(".bubble-assistant");
		expect(finalBubble?.textContent).not.toContain("思考过程");

		// Switch to raw via TopBar
		const rawBtn = mounted.host.querySelector<HTMLButtonElement>('[data-transcript-mode-btn="raw"]')!;
		await act(async () => rawBtn.click());
		expect(mounted.host.querySelector('[data-transcript-mode="raw"]')).not.toBeNull();
		expect(mounted.host.querySelector("[data-process-card]")).toBeNull();
		expect(mounted.host.textContent).toContain("我先查阅文档。");
		expect(mounted.host.textContent).toContain("web_search vllm");

		// Switch back to light via compact mobile toggle
		const compactBtn = mounted.host.querySelector<HTMLButtonElement>("[data-transcript-mode-compact]")!;
		await act(async () => compactBtn.click());
		expect(mounted.host.querySelector('[data-transcript-mode="light"]')).not.toBeNull();
	});

	it("preserves manual expansion across live steps and convergence into final answer", async () => {
		const initialView: ChatView = {
			...chatView({
				busy: true,
				items: [
					{ type: "user", key: "u1", id: 1, text: "检查代码" },
					{
						type: "tool",
						key: "t1",
						callId: "c1",
						name: "read",
						summary: "src/index.ts",
						detail: null,
						phase: "done",
						isError: false,
						output: null,
						result: "ok",
						durationMs: 300,
						note: null,
						diff: null,
						diffAdded: null,
						diffRemoved: null,
					},
				],
			}),
			streaming: {
				thinking: "分析中",
				text: "",
				toolCalls: [],
			},
		};

		const mounted = await mount(React.createElement(MessageList, { sessionId: "s1", view: initialView, busy: true }));
		expect(mounted.host.querySelector('[data-process-card="live"]')).not.toBeNull();

		// User manually expands while live
		const expandBtn = mounted.host.querySelector<HTMLButtonElement>('[data-process-card="live"] button')!;
		await act(async () => expandBtn.click());
		expect(mounted.host.querySelector('[data-process-card="live-expanded"]')).not.toBeNull();
		expect(mounted.host.querySelector("[data-process-expanded-body]")?.textContent).toContain("src/index.ts");

		// Turn completes with final answer -> stays expanded!
		const completedView: ChatView = chatView({
			busy: false,
			items: [
				...initialView.items,
				{
					type: "assistant",
					key: "a1",
					id: 2,
					thinking: "",
					text: "代码没有问题。",
					stopReason: "stop",
					errorMessage: null,
					note: null,
				},
			],
		});
		await mounted.rerender(React.createElement(MessageList, { sessionId: "s1", view: completedView, busy: false }));
		expect(mounted.host.querySelector('[data-process-card="expanded"]')).not.toBeNull();
		expect(mounted.host.querySelector("[data-process-expanded-body]")?.textContent).toContain("src/index.ts");
		expect(mounted.host.textContent).toContain("代码没有问题。");
	});

	it("surfaces non-CUA tool images outside the capsule without duplicating them when expanded", async () => {
		const view: ChatView = chatView({
			items: [
				{ type: "user", key: "u1", id: 1, text: "生成图表" },
				{
					type: "tool",
					key: "t1",
					callId: "c1",
					name: "generate_image",
					summary: "chart.png",
					detail: null,
					phase: "done",
					isError: false,
					output: null,
					result: "generated",
					durationMs: 900,
					note: null,
					diff: null,
					diffAdded: null,
					diffRemoved: null,
					images: [sampleImage(50)],
				},
				{
					type: "assistant",
					key: "a1",
					id: 2,
					thinking: "",
					text: "图表已生成。",
					stopReason: "stop",
					errorMessage: null,
					note: null,
				},
			],
		});

		const mounted = await mount(React.createElement(MessageList, { sessionId: "s1", view, busy: false }));
		// Surfaced gallery visible even while process capsule is collapsed
		expect(mounted.host.querySelector("[data-surfaced-tool-images] [data-image-gallery]")).not.toBeNull();
		expect(mounted.host.querySelectorAll("[data-image-gallery]")).toHaveLength(1);

		// Expanding the process capsule does not duplicate the image gallery
		const toggleBtn = mounted.host.querySelector<HTMLButtonElement>('[data-process-card="collapsed"] button')!;
		await act(async () => toggleBtn.click());
		expect(mounted.host.querySelectorAll("[data-image-gallery]")).toHaveLength(1);
	});
});
