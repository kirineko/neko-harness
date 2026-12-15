import type { ChatItem } from "@neko-harness/core";
import { JSDOM } from "jsdom";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chatView } from "./support/interaction-fixtures.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
const writeText = vi.fn(async (_text: string) => {});

Object.assign(dom.window.HTMLElement.prototype, { scrollTo: () => {} });

Object.assign(dom.window.navigator, { clipboard: { writeText } });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { MessageList } = await import("../src/client/components/message-list.tsx");
const { languageStore } = await import("../src/client/lib/language.ts");
const { translator } = await import("../src/client/lib/i18n/index.ts");

const host = document.createElement("div");

let root: ReturnType<typeof createRoot>;

beforeEach(() => {
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => root.unmount());
	host.remove();
	languageStore().set("zh");
	writeText.mockClear();
});

function item(id: number, compactionSummary?: string): ChatItem {
	return { type: "system", key: `e${id}`, id, text: "[context compacted]", compactionSummary };
}

async function render(items: ChatItem[], sessionId = "a") {
	await act(async () => {
		root.render(
			<MessageList
				sessionId={sessionId}
				view={chatView({ items })}
				busy={false}
				fork={{ onFork: vi.fn(), disabled: false }}
			/>,
		);
	});
}

function header(index = 0) {
	const button = host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")[index];
	if (!button) throw new Error("Missing compaction button");
	return button;
}

it("renders only the localized system row when no summary is available", async () => {
	await render([item(1), item(2, " \n ")]);
	expect(host.textContent).toBe(translator("zh")("core.row.compacted").repeat(2));
	expect(host.querySelector("button")).toBeNull();
});

it("shows one localized disclosure per summary, never a user bubble, fork or preview", async () => {
	const summary = `## First\n\n${"paragraph\n\n".repeat(350)}${"x".repeat(500)}\n\n**Last**\n`;
	await render([item(1, summary), item(2, "Second")]);
	expect(host.querySelectorAll(".chat-row")).toHaveLength(2);
	expect(host.querySelectorAll("button")).toHaveLength(2);
	expect(host.querySelector(".bubble-user, .md")).toBeNull();
	expect(host.textContent).not.toContain("First");
	expect(header().textContent).toContain(translator("zh")("message.compacted"));
	expect(header().getAttribute("aria-expanded")).toBe("false");

	await act(async () => header().click());
	expect(header().getAttribute("aria-expanded")).toBe("true");
	expect(header(1).getAttribute("aria-expanded")).toBe("false");
	expect(host.querySelector(".md h2")?.textContent).toBe("First");
	expect(host.querySelector(".md strong")?.textContent).toBe("Last");
	expect(host.textContent).not.toContain("Second");
	const copy = host.querySelector<HTMLButtonElement>(".copy-btn");
	expect(copy?.getAttribute("aria-label")).toBe(translator("zh")("message.copySummary"));
	await act(async () => languageStore().set("en"));
	expect(header().textContent).toContain("Context compacted");
	expect(copy?.getAttribute("aria-label")).toBe("Copy summary");
	await act(async () => copy?.click());
	expect(writeText).toHaveBeenCalledExactlyOnceWith(summary);
	expect(header().getAttribute("aria-expanded")).toBe("true");

	await act(async () => header().click());
	expect(header().getAttribute("aria-expanded")).toBe("false");
	expect(host.querySelector(".md, .copy-btn")).toBeNull();
});

it("keeps native keyboard activation and per-entry state across snapshots, not across sessions", async () => {
	await render([item(1, "First")]);
	const toggle = header();
	toggle.focus();
	expect(document.activeElement).toBe(toggle);
	expect(toggle.tabIndex).toBe(0);
	// jsdom does not synthesize the native button click for Enter/Space. Keyboard clicks have detail 0.
	await act(async () => {
		toggle.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, detail: 0 }));
	});
	await render([item(1, "First"), item(2, "Second")]);
	expect(header().getAttribute("aria-expanded")).toBe("true");
	expect(header(1).getAttribute("aria-expanded")).toBe("false");
	await render([item(1, "Other")], "b");
	expect(header().getAttribute("aria-expanded")).toBe("false");
	await render([item(1, "First")]);
	expect(header().getAttribute("aria-expanded")).toBe("false");
	expect(host.querySelector(".md")).toBeNull();
});
