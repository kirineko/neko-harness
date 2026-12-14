import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chatView } from "./support/interaction-fixtures.ts";

const dom = new JSDOM("<!doctype html><html lang='zh-CN'><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
	HTMLElement: dom.window.HTMLElement,
	scrollTo: () => {},
	IS_REACT_ACT_ENVIRONMENT: true,
});

dom.window.matchMedia ??= (() => ({
	matches: false,
	addEventListener() {},
	removeEventListener() {},
})) as unknown as typeof dom.window.matchMedia;

const dialog = dom.window.HTMLDialogElement.prototype as unknown as { showModal?: () => void; close?: () => void };

dialog.showModal ??= function (this: HTMLDialogElement) {
	this.setAttribute("open", "");
};

dialog.close ??= function (this: HTMLDialogElement) {
	this.removeAttribute("open");
};

const calls = { rename: [] as [string, string][], select: [] as string[] };
let renameImpl: (id: string, title: string) => Promise<void> = async () => {};

vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		createSession: async () => {},
		selectSession: async (id: string) => {
			calls.select.push(id);
		},
		selectWorkspace: async () => {},
		addWorkspace: async () => {},
		archiveSession: async () => {},
		removeWorkspace: async () => {},
		renameSession: (id: string, title: string) => {
			calls.rename.push([id, title]);
			return renameImpl(id, title);
		},
	},
	reportError: () => {},
}));

const { createRoot } = await import("react-dom/client");
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import("@tanstack/react-router");
const { act } = React;
const { translator } = await import("../src/client/lib/i18n/index.ts");
const { languageStore } = await import("../src/client/lib/language.ts");
const { getState, storeActions } = await import("../src/client/lib/store.ts");
const { SessionList } = await import("../src/client/components/session-list.tsx");

const zh = translator("zh");
const store = languageStore();
const mounted: { unmount(): void }[] = [];

const summary = (id: string, title: string, lastMessageAt: number, extra: Record<string, unknown> = {}) => ({
	id,
	workspaceRoot: "/w",
	title,
	firstPromptPreview: "",
	createdAt: 1,
	lastUsedAt: 1,
	lastMessageAt,
	model: null,
	status: "idle" as const,
	...extra,
});

async function setup() {
	act(() => {
		storeActions.setPhase("ready");
		storeActions.setSession("s1");
		storeActions.setView(chatView());
		storeActions.setWorkspaces([{ path: "/w", createdAt: 1 }]);
		storeActions.setWorkspace("/w");
		storeActions.setDirectory([
			summary("s1", "Alpha", 400),
			summary("s2", "Beta", 300, { forkedFrom: { sessionId: "s1", entryId: 5 } }),
			summary("s3", "Gamma", 200, { forkedFrom: { sessionId: "s-archived", entryId: 9 } }),
			summary("s4", "", 100, { firstPromptPreview: "my first prompt" }),
		]);
	});
	const rootRoute = createRootRoute({
		component: () => React.createElement(SessionList, { open: true, onClose: () => {} }),
	});
	const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/"] }) });
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	mounted.push(root);
	await act(async () => root.render(React.createElement(RouterProvider, { router })));
}

const click = (element: Element) => act(async () => (element as HTMLElement).click());

const moreButton = (name: string) =>
	document.querySelector<HTMLButtonElement>(`.row-more[aria-label="${zh("sessions.actionsFor", { name })}"]`)!;

const rowNames = () =>
	[...document.querySelectorAll(".session-row .session-copy > .truncate")].map((el) => el.textContent);

async function openRename(name: string) {
	const more = moreButton(name);
	act(() => more.focus());
	await click(more);
	const item = [...document.querySelectorAll<HTMLButtonElement>(".popover button")].find(
		(b) => b.textContent === zh("sessions.rename"),
	)!;
	await click(item);
	return more;
}

const input = () => document.querySelector<HTMLInputElement>("dialog input")!;
const form = () => document.querySelector<HTMLFormElement>("dialog form")!;
const alertText = () => document.querySelector("dialog [role=alert]")?.textContent;

const typeInto = async (value: string) =>
	act(async () => {
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
		setter.call(input(), value);
		input().dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});

const submit = () => act(async () => form().requestSubmit());

beforeEach(() => {
	document.body.innerHTML = "";
	calls.rename = [];
	calls.select = [];
	renameImpl = async () => {};
	act(() => store.reset());
});

afterEach(async () => {
	for (const root of mounted.splice(0)) await act(async () => root.unmount());
	act(() => storeActions.setDirectory([]));
	dom.window.localStorage.clear();
});

it("marks forked sessions with their source name, or only as forked when the source is archived", async () => {
	await setup();
	const markers = [...document.querySelectorAll<HTMLElement>("[data-session-fork]")];
	expect(markers.map((m) => m.title)).toEqual([zh("sessions.forkedFrom", { name: "Alpha" }), zh("sessions.forked")]);
	// Only the rows of Beta and Gamma carry it, the order is the usual one, and no internal id is shown.
	const rows = [...document.querySelectorAll(".session-row")];
	expect(rows.map((r) => r.querySelector("[data-session-fork]") !== null)).toEqual([false, true, true, false]);
	expect(rowNames()).toEqual(["Alpha", "Beta", "Gamma", "my first prompt"]);
	for (const marker of markers) expect(marker.title).not.toMatch(/s-archived|\bs[1-4]\b/);
	// The name a screen reader gets for the row carries the same sentence.
	const described = document.getElementById(
		rows[1]!.querySelector(".session-select")!.getAttribute("aria-describedby")!,
	);
	expect(described?.textContent).toContain(zh("sessions.forkedFrom", { name: "Alpha" }));
});

it("renames from the row menu without switching session, keeping focus on the menu button afterwards", async () => {
	await setup();
	const more = await openRename("Beta");
	expect(document.querySelector("dialog")).not.toBeNull();
	expect(input().value).toBe("Beta");
	expect(document.querySelector("dialog")!.textContent).toContain(zh("sessions.renameLimit", { max: 80 }));
	expect(document.querySelector("dialog")!.textContent).toContain(zh("sessions.renameCount", { count: 4, max: 80 }));
	expect(document.activeElement).toBe(input());

	let release = () => {};
	renameImpl = () =>
		new Promise<void>((resolve) => {
			release = resolve;
		});
	await typeInto("  Beta 2  ");
	await submit();
	await submit();
	expect(calls.rename).toEqual([["s2", "Beta 2"]]);
	// Locked while the request runs.
	expect(input().disabled).toBe(true);
	expect(document.querySelector<HTMLButtonElement>("dialog button[type=submit]")!.disabled).toBe(true);
	await act(async () => release());
	expect(document.querySelector("dialog")).toBeNull();
	expect(calls.select).toEqual([]);
	expect(getState().currentSessionId).toBe("s1");
	expect(document.activeElement).toBe(more);
});

it("refuses an empty or too long name inside the dialog without calling the server", async () => {
	await setup();
	await openRename("Beta");
	await typeInto("   ");
	await submit();
	expect(alertText()).toBe(zh("sessions.renameEmpty"));
	await typeInto("猫".repeat(81));
	await submit();
	expect(alertText()).toBe(zh("sessions.renameTooLong", { max: 80 }));
	expect(calls.rename).toEqual([]);
	// Exactly 80 characters (code points) is accepted.
	await typeInto("😺".repeat(80));
	await submit();
	expect(calls.rename).toEqual([["s2", "😺".repeat(80)]]);
});

it("counts and sends the name the server will store, so whitespace runs do not count against the limit", async () => {
	await setup();
	await openRename("Beta");
	// 139 typed characters, 80 once whitespace runs collapse: the same name the server counts.
	await typeInto(`${"a".repeat(40)}${" ".repeat(60)}${"b".repeat(39)}`);
	expect(document.querySelector("dialog")!.textContent).toContain(zh("sessions.renameCount", { count: 80, max: 80 }));
	await submit();
	expect(alertText()).toBeUndefined();
	expect(calls.rename).toEqual([["s2", `${"a".repeat(40)} ${"b".repeat(39)}`]]);
});

it("Esc cancels, changes nothing and returns focus to the menu button", async () => {
	await setup();
	const more = await openRename("Gamma");
	const cancel = new dom.window.Event("cancel", { cancelable: true });
	await act(async () => void document.querySelector("dialog")!.dispatchEvent(cancel));
	expect(cancel.defaultPrevented).toBe(true);
	expect(document.querySelector("dialog")).toBeNull();
	expect(calls.rename).toEqual([]);
	expect(document.activeElement).toBe(more);
});

it("shows the server's refusal in the dialog, keeps what was typed and lets the name be fixed", async () => {
	await setup();
	await openRename("Beta");
	renameImpl = async () => {
		throw new Error("RENAME_INVALID: The title must be 1 to 80 characters.");
	};
	await typeInto("Refused");
	await submit();
	expect(alertText()).toBe(zh("core.error.renameInvalid", { max: 80 }));
	expect(document.querySelector("dialog")).not.toBeNull();
	expect(input().disabled).toBe(false);
	expect(input().value).toBe("Refused");
	renameImpl = async () => {};
	await typeInto("Fixed");
	expect(alertText()).toBeUndefined();
	await submit();
	expect(calls.rename.at(-1)).toEqual(["s2", "Fixed"]);
	expect(document.querySelector("dialog")).toBeNull();
});
