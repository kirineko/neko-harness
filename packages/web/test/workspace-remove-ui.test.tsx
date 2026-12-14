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

const calls = { remove: [] as string[], open: [] as string[], create: [] as (string | undefined)[] };
let removeImpl: (path: string) => Promise<void> = async () => {};

vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		createSession: async (path?: string) => {
			calls.create.push(path);
		},
		openSession: async (id: string) => {
			calls.open.push(id);
		},
		selectSession: async () => {},
		selectWorkspace: async (path: string) => {
			storeActions.setWorkspace(path);
		},
		addWorkspace: async () => {},
		archiveSession: async () => {},
		renameSession: async () => {},
		removeWorkspace: (path: string) => {
			calls.remove.push(path);
			return removeImpl(path);
		},
	},
	reportError: () => {},
}));

const { createRoot } = await import("react-dom/client");
const { createMemoryHistory, createRootRoute, createRouter, RouterProvider } = await import("@tanstack/react-router");
const { act } = React;
const { translator } = await import("../src/client/lib/i18n/index.ts");
const { languageStore } = await import("../src/client/lib/language.ts");
const { storeActions } = await import("../src/client/lib/store.ts");
const { SessionList } = await import("../src/client/components/session-list.tsx");

const zh = translator("zh");
const store = languageStore();
const mounted: { unmount(): void }[] = [];

const summary = (id: string, workspaceRoot: string) => ({
	id,
	workspaceRoot,
	title: id,
	firstPromptPreview: "",
	createdAt: 1,
	lastUsedAt: 1,
	lastMessageAt: 1,
	model: null,
	status: "idle" as const,
});

async function setup(workspaces: string[], current: string, launchRoot: string) {
	act(() => {
		storeActions.setPhase("ready");
		storeActions.setSession("s1");
		storeActions.setView(chatView());
		storeActions.setWebInfo({
			webVersion: "1",
			installedVersion: null,
			serverId: "x",
			gatewaySpawned: false,
			launchRoot,
		});
		storeActions.setWorkspaces(workspaces.map((path) => ({ path, createdAt: 1 })));
		storeActions.setWorkspace(current);
		storeActions.setDirectory([summary("s-b1", "/b"), summary("s-c1", "/c"), summary("s-c2", "/c")]);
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

const panels = () => [...document.querySelectorAll<HTMLElement>("section.ws-panel")];

const menuButton = (name: string) =>
	document.querySelector<HTMLButtonElement>(
		`button[data-workspace-menu][aria-label="${zh("sessions.workspaceActions", { name })}"]`,
	)!;

const click = (element: HTMLElement) => act(async () => element.click());

/** Opens the actions menu of a workspace and returns its remove item. */
async function removeItem(name: string) {
	await click(menuButton(name));
	return document.querySelector<HTMLButtonElement>("[data-workspace-remove]")!;
}

const pressEscape = () =>
	act(async () => {
		document
			.querySelector("[role=dialog].popover")!
			.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
	});

beforeEach(() => {
	document.body.innerHTML = "";
	calls.remove = [];
	calls.open = [];
	calls.create = [];
	removeImpl = async () => {};
	act(() => store.reset());
});

afterEach(async () => {
	for (const root of mounted.splice(0)) await act(async () => root.unmount());
	act(() => {
		storeActions.setDirectory([]);
		storeActions.setWorkspaces([]);
	});
	dom.window.localStorage.clear();
});

it("keeps removal in each workspace's menu, refuses the launch directory with a visible reason and does not navigate", async () => {
	await setup(["/a", "/b", "/c"], "/b", "/a");
	expect(panels()).toHaveLength(3);
	expect(document.querySelector("[data-workspace-remove]")).toBeNull();

	const launch = await removeItem("a");
	expect(launch.getAttribute("aria-disabled")).toBe("true");
	const reason = document.getElementById(launch.getAttribute("aria-describedby")!);
	expect(reason?.textContent).toBe(zh("sessions.removeWorkspaceLaunch"));
	await click(launch);
	expect(document.querySelector("dialog")).toBeNull();
	await pressEscape();
	expect(document.querySelector("[data-workspace-remove]")).toBeNull();

	const other = await removeItem("c");
	expect(other.getAttribute("aria-disabled")).toBe("false");
	expect(other.hasAttribute("aria-describedby")).toBe(false);
	expect(calls.open).toEqual([]);
	expect(calls.create).toEqual([]);
	expect(calls.remove).toEqual([]);
});

it("refuses the only remaining workspace and says why", async () => {
	await setup(["/only"], "/only", "/elsewhere");
	const item = await removeItem("only");
	expect(item.getAttribute("aria-disabled")).toBe("true");
	expect(document.getElementById(item.getAttribute("aria-describedby")!)?.textContent).toBe(
		zh("sessions.removeWorkspaceLast"),
	);
	await click(item);
	expect(document.querySelector("dialog")).toBeNull();
	expect(calls.remove).toEqual([]);
});

it("confirms with the path and hidden session count, then removes once and forgets its panel state", async () => {
	await setup(["/a", "/b", "/c"], "/b", "/a");
	await click(document.querySelector<HTMLButtonElement>('[data-workspace="/c"] .ws-disclose')!);
	expect(JSON.parse(dom.window.localStorage.getItem("neko.sidebarWorkspaces")!)).toMatchObject({ "/c": true });

	await click(await removeItem("c"));
	const dialogElement = document.querySelector("dialog")!;
	expect(dialogElement.textContent).toContain("/c");
	expect(dialogElement.textContent).toContain(zh("sessions.removeWorkspaceNoFiles"));
	expect(dialogElement.textContent).toContain(zh("sessions.removeWorkspaceHidden", { count: 2 }));
	expect(dialogElement.textContent).toContain(zh("sessions.removeWorkspaceRestore"));
	expect(calls.remove).toEqual([]);

	let release = () => {};
	removeImpl = () =>
		new Promise<void>((resolve) => {
			release = resolve;
		});
	const confirm = dialogElement.querySelector<HTMLButtonElement>(".btn-danger")!;
	await click(confirm);
	await click(confirm);
	expect(calls.remove).toEqual(["/c"]);
	expect(confirm.disabled).toBe(true);
	await act(async () => release());
	expect(document.querySelector("dialog")).toBeNull();
	expect(JSON.parse(dom.window.localStorage.getItem("neko.sidebarWorkspaces") ?? "{}")).not.toHaveProperty("/c");
});

it("shows the localized server rejection inside the dialog and keeps it open", async () => {
	await setup(["/a", "/b", "/c"], "/b", "/a");
	removeImpl = async () => {
		throw new Error("WORKSPACE_BUSY: Stop or finish the running sessions of this workspace first.");
	};
	await click(await removeItem("c"));
	await click(document.querySelector<HTMLButtonElement>("dialog .btn-danger")!);
	const alert = document.querySelector("dialog [role=alert]")!;
	expect(alert.textContent).toBe(zh("core.error.workspaceBusy"));
	expect(document.querySelector("dialog")).not.toBeNull();
	expect(document.querySelector<HTMLButtonElement>("dialog .btn-danger")!.disabled).toBe(false);
});

it("cancel closes the dialog without removing anything", async () => {
	await setup(["/a", "/b", "/c"], "/b", "/a");
	await click(await removeItem("c"));
	await click(document.querySelector<HTMLButtonElement>("dialog .btn-outline")!);
	expect(document.querySelector("dialog")).toBeNull();
	expect(calls.remove).toEqual([]);
});
