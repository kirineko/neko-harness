import { setTimeout as sleep } from "node:timers/promises";
import { JSDOM } from "jsdom";
import * as React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type { FileCandidates } from "../../core/src/file-mentions.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
	HTMLElement: dom.window.HTMLElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	Element: dom.window.Element,
	Node: dom.window.Node,
	ShadowRoot: dom.window.ShadowRoot,
	getComputedStyle: dom.window.getComputedStyle,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
});

const queries: string[] = [];

const listings: Record<string, string[]> = {
	"": ["my dir/", "src/"],
	"my dir/": ["my dir/a.ts", "my dir/shot.png"],
	"src/": ["src/a.ts"],
};

vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		searchFiles: async (query: string): Promise<FileCandidates> => {
			queries.push(query);
			return {
				entries: (listings[query] ?? []).map((path) => ({
					path: path.replace(/\/$/, ""),
					name: path.split("/").filter(Boolean).at(-1)!,
					kind: path.endsWith("/") ? "directory" : "file",
				})),
				limited: false,
				incomplete: false,
			};
		},
		workspaceImage: async () => ({ bytes: [1], name: "shot.png", mimeType: "image/png" }),
		listSkills: async () => [],
		submit: async () => {},
	},
}));

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { Composer } = await import("../src/client/components/composer.tsx");
const { storeActions } = await import("../src/client/lib/store.ts");

const setValue = (area: HTMLTextAreaElement, value: string, cursor: number) => {
	const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
	setter.call(area, value);
	area.setSelectionRange(cursor, cursor);
	area.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
};

// jsdom has no execCommand; this one edits the focused textarea the way a browser does, input event included.
document.execCommand = (_command: string, _ui?: boolean, text = "") => {
	const area = document.querySelector("textarea")!;
	const start = area.selectionStart;
	setValue(area, area.value.slice(0, start) + text + area.value.slice(area.selectionEnd), start + text.length);
	return true;
};

let session = 0;

async function mount() {
	storeActions.setPhase("ready");
	storeActions.setSession(`mentions-${++session}`);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(React.createElement(Composer, { busy: false, status: null })));
	const area = () => host.querySelector("textarea")!;
	const settle = () => act(async () => void (await sleep(180)));
	const type = async (value: string, cursor = value.length) => {
		await act(async () => setValue(area(), value, cursor));
		await settle();
	};
	const press = async (key: string) => {
		await act(async () => void area().dispatchEvent(new dom.window.KeyboardEvent("keydown", { key, bubbles: true })));
		await settle();
	};
	const click = async (cursor: number) => {
		area().setSelectionRange(cursor, cursor);
		await act(async () => void area().dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })));
		await settle();
	};
	const open = () => area().getAttribute("aria-activedescendant") !== null;
	return { root, area, type, press, click, open };
}

beforeEach(() => {
	queries.length = 0;
	document.body.innerHTML = "";
});

it("inserts plain paths and keeps completing inside a chosen directory", async () => {
	const composer = await mount();
	await composer.type("read @");
	await composer.press("ArrowDown");
	await composer.press("Enter");
	expect(composer.area().value).toBe("read src/");
	expect(queries).toEqual(["", "src/"]);
	expect(composer.open()).toBe(true);
	await composer.press("Enter");
	expect(composer.area().value).toBe("read src/a.ts ");
	expect(composer.open()).toBe(false);
});

it("keeps quoted directory paths continuing without doubling the closing quote", async () => {
	const composer = await mount();
	await composer.type("@");
	await composer.press("Enter");
	expect(composer.area().value).toBe('"my dir/"');
	expect(composer.area().selectionStart).toBe('"my dir/'.length);
	expect(composer.open()).toBe(true);
	await composer.press("Enter");
	expect(composer.area().value).toBe('"my dir/a.ts" ');
});

it("removes the whole quoted path when the continuation picks an image", async () => {
	const composer = await mount();
	await composer.type("see @");
	await composer.press("Enter");
	await composer.press("ArrowDown");
	await composer.press("Enter");
	expect(composer.area().value).toBe("see ");
});

it.each(["edited outside the path", "closed with Escape"])("stops completing after being %s", async (reason) => {
	const composer = await mount();
	await composer.type("@");
	await composer.press("ArrowDown");
	await composer.press("Enter");
	expect(composer.open()).toBe(true);
	if (reason === "closed with Escape") await composer.press("Escape");
	else await composer.type("x src/", 6);
	expect(composer.open()).toBe(false);
	queries.length = 0;
	await composer.click(composer.area().value.length);
	expect(composer.open()).toBe(false);
	expect(queries).toEqual([]);
});

it("does not reopen an inserted path after switching sessions", async () => {
	const composer = await mount();
	const first = session;
	await composer.type("@");
	await composer.press("ArrowDown");
	await composer.press("Enter");
	await act(async () => storeActions.setSession("mentions-other"));
	await act(async () => storeActions.setSession(`mentions-${first}`));
	expect(composer.area().value).toBe("src/");
	queries.length = 0;
	await composer.click(4);
	expect(composer.open()).toBe(false);
	expect(queries).toEqual([]);
});
