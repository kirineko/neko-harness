import { JSDOM } from "jsdom";
import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	Element: dom.window.Element,
	Node: dom.window.Node,
	ShadowRoot: dom.window.ShadowRoot,
	getComputedStyle: dom.window.getComputedStyle,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { ComposerSuggestions } = await import("../src/client/components/composer-suggestions.tsx");

beforeEach(() => {
	document.body.innerHTML = "";
});

describe("ComposerSuggestions", () => {
	it("renders matched character highlights and non-focusable group headers with contiguous option ids", async () => {
		const anchorEl = document.createElement("div");
		document.body.append(anchorEl);
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		await act(async () =>
			root.render(
				React.createElement(ComposerSuggestions, {
					anchor: { current: anchorEl },
					id: "cmd-list",
					title: "Commands",
					selected: 1,
					onSelect: () => {},
					onAccept: () => {},
					groupLabels: { recent: "最近使用", commands: "命令", skills: "技能" },
					items: [
						{
							key: "skill:openspec-explore",
							label: "/skill:openspec-explore",
							description: "Explore ideas",
							group: "recent",
							labelMatches: [7, 16],
						},
						{
							key: "compact",
							label: "/compact",
							description: "压缩上下文",
							group: "commands",
							descriptionMatches: [0, 1],
						},
						{
							key: "skill:beta",
							label: "/skill:beta",
							description: "Second",
							group: "skills",
						},
					],
				}),
			),
		);

		const headers = [...document.body.querySelectorAll('[role="presentation"]')];
		expect(headers.map((h) => h.textContent)).toEqual(["最近使用", "命令", "技能"]);

		const options = [...document.body.querySelectorAll('[role="option"]')];
		expect(options.map((o) => o.id)).toEqual(["cmd-list-0", "cmd-list-1", "cmd-list-2"]);
		expect(options[1]?.getAttribute("aria-selected")).toBe("true");

		const firstMarks = [...options[0]!.querySelectorAll("mark")].map((m) => m.textContent);
		expect(firstMarks).toEqual(["o", "e"]);

		const secondMarks = [...options[1]!.querySelectorAll("mark")].map((m) => m.textContent);
		expect(secondMarks).toEqual(["压缩"]);

		await act(async () => root.unmount());
	});

	it("renders an auto-focused inline search combobox when search props are provided and closes on outside pointerdown", async () => {
		const anchorEl = document.createElement("div");
		const outsideEl = document.createElement("div");
		document.body.append(anchorEl, outsideEl);
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		const onChange = vi.fn();
		const onKeyDown = vi.fn();
		const onClose = vi.fn();

		await act(async () =>
			root.render(
				React.createElement(ComposerSuggestions, {
					anchor: { current: anchorEl },
					id: "btn-cmd-list",
					title: "Commands",
					selected: 0,
					onSelect: () => {},
					onAccept: () => {},
					items: [{ key: "compact", label: "/compact", description: "Compact" }],
					search: {
						value: "co",
						label: "搜索命令或技能",
						placeholder: "搜索命令、技能名或关键词…",
						onChange,
						onKeyDown,
						onClose,
					},
				}),
			),
		);

		const input = document.body.querySelector<HTMLInputElement>('input[role="combobox"]')!;
		expect(input).not.toBeNull();
		expect(document.activeElement).toBe(input);
		expect(input.getAttribute("aria-controls")).toBe("btn-cmd-list");
		expect(input.getAttribute("aria-activedescendant")).toBe("btn-cmd-list-0");

		await act(async () => {
			outsideEl.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
		});
		expect(onClose).toHaveBeenCalledTimes(1);

		await act(async () => root.unmount());
	});
});
