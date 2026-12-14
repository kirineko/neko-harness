import { JSDOM } from "jsdom";
import * as React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { chatView } from "./support/interaction-fixtures.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
	HTMLElement: dom.window.HTMLElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Element: dom.window.Element,
	Node: dom.window.Node,
	ShadowRoot: dom.window.ShadowRoot,
	getComputedStyle: dom.window.getComputedStyle,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const submits: unknown[][] = [];
const modes: unknown[][] = [];

vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		submit: async (...args: unknown[]) => void submits.push(args),
		setSessionPermissionMode: async (...args: unknown[]) => {
			modes.push(args);
			return { view: { mode: args[1], source: "session", sessionRules: [] }, cascadedCount: 0 };
		},
		clearSessionPermissionRules: async () => ({}),
		planMode: async () => ({}),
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
const { Composer } = await import("../src/client/components/composer.tsx");
const { storeActions } = await import("../src/client/lib/store.ts");

let sessions = 0;

async function mount(withPermissions = true) {
	storeActions.setPhase("ready");
	storeActions.setSession(`perm-menu-${++sessions}`);
	storeActions.setView(
		chatView(withPermissions ? { permissions: { mode: "yolo", source: "default", sessionRules: [] } as never } : {}),
	);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(React.createElement(Composer, { busy: false, status: null })));
	return { host, root };
}

const type = async (host: HTMLElement, text: string) => {
	const area = host.querySelector("textarea")!;
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
		setter.call(area, text);
		area.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	return area;
};

const key = (area: HTMLTextAreaElement, k: string) =>
	act(async () => void area.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true })));

const options = () => [...document.body.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? "");

beforeEach(() => {
	submits.length = 0;
	modes.length = 0;
	document.body.innerHTML = "";
});

it("continues from /permission into the mode choices and applies the chosen mode", async () => {
	const { host, root } = await mount();
	const area = await type(host, "/per");
	expect(options().join("|")).toContain("/permission");

	// Accepting the command name keeps the menu open on the three modes.
	await key(area, "Enter");
	expect(area.value).toBe("/permission ");
	expect(options()).toHaveLength(3);
	expect(options().map((o) => o.startsWith("/permission "))).toEqual([true, true, true]);
	for (const mode of ["ask", "auto-edit", "yolo"]) {
		expect(options().some((o) => o.startsWith(`/permission ${mode}`))).toBe(true);
	}

	await type(host, "/permission au");
	expect(options()).toHaveLength(1);
	// Tab completes into the input box without executing.
	await key(area, "Tab");
	expect(area.value).toBe("/permission auto-edit ");
	expect(options()).toHaveLength(0);
	expect(modes).toEqual([]);

	// Enter on a highlighted mode executes immediately and clears the slash draft.
	await type(host, "/permission edit");
	expect(options()).toHaveLength(1);
	await key(area, "Enter");
	expect(modes).toEqual([[expect.stringContaining("perm-menu-"), "auto-edit"]]);
	expect(area.value).toBe("");
	expect(submits).toEqual([]);
	await act(async () => root.unmount());
});

it("does not send a mistyped mode to the model but sends multi-word text", async () => {
	const { host, root } = await mount();
	// Fuzzy matching suggests `ask` for `ak`, while dismissing the menu keeps the mistyped mode from reaching the model.
	const area = await type(host, "/permission ak");
	expect(options().some((o) => o.startsWith("/permission ask"))).toBe(true);
	await key(area, "Escape");
	expect(options()).toHaveLength(0);
	await key(area, "Enter");
	expect(modes).toEqual([]);
	expect(submits).toEqual([]);
	expect(area.value).toBe("/permission ak");

	await type(host, "/permission zzz");
	expect(options()).toHaveLength(0);
	await key(area, "Enter");
	expect(modes).toEqual([]);
	expect(submits).toEqual([]);
	expect(area.value).toBe("/permission zzz");

	await type(host, "/permission denied when I run foo");
	await key(area, "Enter");
	expect(submits).toHaveLength(1);
	expect(submits[0]?.[0]).toBe("/permission denied when I run foo");
	await act(async () => root.unmount());
});

it("hides /permission on a gateway without permission support", async () => {
	const { host, root } = await mount(false);
	await type(host, "/");
	expect(options().some((o) => o.includes("/permission"))).toBe(false);
	await act(async () => root.unmount());
});
