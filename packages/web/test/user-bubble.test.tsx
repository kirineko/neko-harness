import type { ChatView } from "@neko-harness/core";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, expect, it } from "vitest";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

dom.window.HTMLElement.prototype.scrollTo = () => {};

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	HTMLElement: dom.window.HTMLElement,
	IntersectionObserver: class {
		observe() {}
		disconnect() {}
	},
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { MessageList } = await import("../src/client/components/message-list.tsx");
const { ImageGallery } = await import("../src/client/components/image-gallery.tsx");

const roots: { unmount(): void }[] = [];

afterEach(() => {
	act(() => {
		for (const root of roots.splice(0)) root.unmount();
	});
	document.body.replaceChildren();
});

function render(node: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	roots.push(root);
	act(() => root.render(node));
	return host;
}

function makeView(items: ChatView["items"]): ChatView {
	return {
		items,
		streaming: null,
		busy: false,
		status: "idle",
		agent: { model: null, thinkingLevel: "medium" },
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		contextUsage: { tokens: 0, window: 0 },
		compaction: { active: [], latest: null, failure: null },
		queued: [],
		approvals: [],
	} as unknown as ChatView;
}

it("returns null from ImageGallery when images is empty", () => {
	const host = render(React.createElement(ImageGallery, { images: [] }));
	expect(host.innerHTML).toBe("");
});

it("does not render an empty image gallery inside text-only user bubbles or image-less tool rows", () => {
	const view = makeView([
		{ type: "user", key: "u1", id: 1, text: "糯糯", images: [] },
		{
			type: "tool",
			key: "t1",
			callId: "c1",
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
		},
	]);
	const host = render(React.createElement(MessageList, { view, busy: false }));
	const bubble = host.querySelector<HTMLElement>(".bubble-user")!;
	expect(bubble).not.toBeNull();
	expect(bubble.textContent).toBe("糯糯");
	expect(bubble.querySelector("[data-image-gallery]")).toBeNull();
	expect(bubble.children).toHaveLength(0);
	expect(host.querySelector("[data-image-gallery]")).toBeNull();
});

it("renders ImageGallery with balanced top spacing when images are attached", () => {
	const image = {
		entryId: 2,
		contentIndex: 1,
		name: "shot.png",
		mimeType: "image/png",
		width: 100,
		height: 100,
		bytes: 1024,
	};
	const view = makeView([
		{ type: "user", key: "u2", id: 2, text: "看这张图", images: [image] },
		{ type: "user", key: "u3", id: 3, text: "", images: [{ ...image, entryId: 3 }] },
	]);
	const host = render(React.createElement(MessageList, { view, busy: false }));
	const bubbles = [...host.querySelectorAll<HTMLElement>(".bubble-user")];
	expect(bubbles).toHaveLength(2);
	const withText = bubbles[0]!.querySelector<HTMLElement>("[data-image-gallery]")!;
	expect(withText).not.toBeNull();
	expect(withText.className).toContain("mt-2");
	expect(withText.className).not.toContain("my-2");

	const imageOnly = bubbles[1]!.querySelector<HTMLElement>("[data-image-gallery]")!;
	expect(imageOnly).not.toBeNull();
	expect(imageOnly.className).not.toContain("mt-2");
	expect(imageOnly.className).not.toContain("my-2");
});
