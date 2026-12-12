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

const calls = { open: [] as string[], create: [] as (string | undefined)[], legacy: [] as string[] };
vi.doMock("../src/client/lib/bootstrap", () => ({
	appActions: {
		createSession: async (path?: string) => {
			calls.create.push(path);
		},
		openSession: async (id: string) => {
			calls.open.push(id);
		},
		selectSession: async (id: string) => {
			calls.legacy.push(id);
		},
		selectWorkspace: async (path: string) => {
			calls.legacy.push(path);
		},
		addWorkspace: async () => {},
		archiveSession: async () => {},
		renameSession: async () => {},
		removeWorkspace: async () => {},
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
const { PANEL_PREVIEW } = await import("../src/client/components/workspace-section.tsx");
const { WORKSPACE_FILTER_KEY, workspaceFilterStore } = await import("../src/client/lib/workspace-filter.ts");

const zh = translator("zh");
const store = languageStore();
const mounted: { unmount(): void }[] = [];
const NOW = Date.now();
const MINUTE = 60 * 1000;
const DAY = 24 * 60;

type Session = ReturnType<typeof summary>;
const summary = (
	id: string,
	workspaceRoot: string,
	over: { title?: string; ageMinutes?: number; status?: "idle" | "running"; awaitingAnswer?: boolean } = {},
) => {
	const time = NOW - (over.ageMinutes ?? 1) * MINUTE;
	return {
		id,
		workspaceRoot,
		title: over.title ?? id,
		firstPromptPreview: "",
		createdAt: time,
		lastUsedAt: time,
		lastMessageAt: time,
		model: null,
		status: over.status ?? ("idle" as const),
		...(over.awaitingAnswer ? { awaitingAnswer: true } : {}),
	};
};

// The open/closed choices live in a module-level store shared by every test of this file, so each test gets its own
// workspace paths instead of resetting it.
let scope = 0;
const root = (name: string) => `/scope${scope}/${name}`;

async function setup(options: {
	workspaces: string[];
	current: string;
	sessions?: Session[];
	currentSessionId?: string;
	/** When each workspace was added; a workspace missing here was added long ago. */
	added?: Record<string, number>;
}) {
	act(() => {
		storeActions.setPhase("ready");
		storeActions.setSession(options.currentSessionId ?? "none");
		storeActions.setView(chatView());
		storeActions.setWorkspaces(options.workspaces.map((path) => ({ path, createdAt: options.added?.[path] ?? 1 })));
		storeActions.setWorkspace(options.current);
		storeActions.setDirectory((options.sessions ?? []) as never);
	});
	const rootRoute = createRootRoute({
		component: () => React.createElement(SessionList, { open: true, onClose: () => {} }),
	});
	const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/"] }) });
	const host = document.createElement("div");
	document.body.append(host);
	const rootElement = createRoot(host);
	mounted.push(rootElement);
	await act(async () => rootElement.render(React.createElement(RouterProvider, { router })));
}

const panels = () => [...document.querySelectorAll<HTMLElement>("section.ws-panel")];
const panel = (path: string) => document.querySelector<HTMLElement>(`section.ws-panel[data-workspace="${path}"]`)!;
const toggle = (path: string) => panel(path).querySelector<HTMLButtonElement>(".ws-toggle")!;
const rowsIn = (path: string) => [...panel(path).querySelectorAll<HTMLButtonElement>(".session-select")];
const names = () => panels().map((p) => p.querySelector(".ws-name")!.textContent);
const click = (element: Element | null | undefined) => act(async () => (element as HTMLElement).click());
const type = (input: HTMLInputElement, value: string) =>
	act(async () => {
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
const searchInput = () => document.querySelector<HTMLInputElement>(`input[aria-label="${zh("sessions.searchAria")}"]`)!;
const funnel = () => document.querySelector<HTMLButtonElement>(".ws-filter")!;
const filterMenu = () => document.querySelector<HTMLElement>("[role=dialog].popover");
const filterChoices = () => [...document.querySelectorAll<HTMLButtonElement>("[role=radio]")];
const filterChoice = (key: "sessions.filterAll" | "sessions.filterRecent" | "sessions.filterCurrent") =>
	filterChoices().find((choice) => choice.textContent?.includes(zh(key)))!;
const hiddenNote = () => document.querySelector<HTMLElement>(".ws-filter-note");
const storedFilter = () => dom.window.localStorage.getItem(WORKSPACE_FILTER_KEY);
const keydown = (key: string) =>
	act(async () => {
		document.activeElement!.dispatchEvent(
			new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
		);
	});

beforeEach(() => {
	scope++;
	document.body.innerHTML = "";
	calls.open = [];
	calls.create = [];
	calls.legacy = [];
	act(() => {
		store.reset();
		workspaceFilterStore().set("all");
	});
});
afterEach(async () => {
	for (const mountedRoot of mounted.splice(0)) await act(async () => mountedRoot.unmount());
	act(() => {
		storeActions.setDirectory([]);
		storeActions.setWorkspaces([]);
	});
	dom.window.localStorage.clear();
});

it("lists a panel per workspace, newest activity first, with only the current one open", async () => {
	const [alpha, beta, gamma] = [root("alpha"), root("beta"), root("gamma")] as [string, string, string];
	await setup({
		workspaces: [alpha, beta, gamma],
		current: alpha,
		sessions: [
			summary("a1", alpha, { ageMinutes: 60 }),
			summary("a2", alpha, { ageMinutes: 90 }),
			summary("b1", beta, { ageMinutes: 1 }),
		],
		currentSessionId: "a1",
	});
	expect(names()).toEqual(["beta", "alpha", "gamma"]);
	expect(panels().map((p) => p.querySelector(".ws-toggle")!.getAttribute("aria-expanded"))).toEqual([
		"false",
		"true",
		"false",
	]);
	expect(rowsIn(alpha).map((r) => r.querySelector(".session-name")!.textContent)).toEqual(["a1", "a2"]);
	expect(rowsIn(beta)).toHaveLength(0);
	expect(panel(alpha).classList.contains("is-current")).toBe(true);
	expect(panel(alpha).querySelector(".ws-count")!.textContent).toContain(zh("sessions.count", { count: 2 }));
	expect(panel(beta).querySelector(".ws-count")!.textContent).toContain(zh("sessions.count", { count: 1 }));
	expect(rowsIn(alpha)[0]!.getAttribute("aria-current")).toBe("page");
	expect(toggle(alpha).title).toBe(alpha);
});

it("tells same-named workspaces apart by their parent folder and leaves unique names plain", async () => {
	const [client, server, solo] = [`${root("client")}/app`, `${root("server")}/app`, root("solo")] as [
		string,
		string,
		string,
	];
	await setup({
		workspaces: [client, server, solo],
		current: solo,
		sessions: [summary("s1", solo)],
		currentSessionId: "s1",
	});
	const hint = (path: string) => panel(path).querySelector(".ws-hint")?.textContent ?? null;
	expect(hint(client)).toBe(`scope${scope}/client`);
	expect(hint(server)).toBe(`scope${scope}/server`);
	expect(hint(solo)).toBeNull();
	// The full path stays reachable from the header.
	expect(toggle(client).title).toBe(client);
});

it("expands and collapses a panel in place and remembers the choice", async () => {
	const [alpha, beta] = [root("alpha"), root("beta")] as [string, string];
	await setup({
		workspaces: [alpha, beta],
		current: alpha,
		sessions: [summary("a1", alpha), summary("b1", beta, { ageMinutes: 5 }), summary("b2", beta, { ageMinutes: 6 })],
		currentSessionId: "a1",
	});
	const body = toggle(beta).getAttribute("aria-controls");
	expect(body).not.toBeNull();
	expect(document.getElementById(body!)).toBeNull();
	await click(toggle(beta));
	expect(toggle(beta).getAttribute("aria-expanded")).toBe("true");
	expect(document.getElementById(toggle(beta).getAttribute("aria-controls")!)).not.toBeNull();
	expect(rowsIn(beta)).toHaveLength(2);
	// The other panel keeps its own state.
	expect(rowsIn(alpha)).toHaveLength(1);
	expect(JSON.parse(dom.window.localStorage.getItem("neko.sidebarWorkspaces")!)).toMatchObject({ [beta]: true });
	await click(toggle(beta));
	expect(toggle(beta).getAttribute("aria-expanded")).toBe("false");
	expect(rowsIn(beta)).toHaveLength(0);
	expect(JSON.parse(dom.window.localStorage.getItem("neko.sidebarWorkspaces")!)).toMatchObject({ [beta]: false });
	// Collapsing the current workspace works as well.
	await click(toggle(alpha));
	expect(rowsIn(alpha)).toHaveLength(0);
});

it("opens a session of another workspace with one click and never uses the old selection actions", async () => {
	const [alpha, beta] = [root("alpha"), root("beta")] as [string, string];
	await setup({
		workspaces: [alpha, beta],
		current: alpha,
		sessions: [summary("a1", alpha), summary("b1", beta, { title: "Fix login", ageMinutes: 5 })],
		currentSessionId: "a1",
	});
	await click(toggle(beta));
	const row = rowsIn(beta)[0]!;
	expect(row.querySelector(".session-name")!.textContent).toBe("Fix login");
	await click(row);
	expect(calls.open).toEqual(["b1"]);
	expect(calls.legacy).toEqual([]);
});

it("creates a session from the top button in the current workspace and from a panel in that workspace", async () => {
	const [alpha, beta] = [root("alpha"), root("beta")] as [string, string];
	await setup({ workspaces: [alpha, beta], current: alpha, sessions: [summary("a1", alpha)], currentSessionId: "a1" });
	await click(document.querySelector(".sidebar-new-btn"));
	await click(panel(beta).querySelector(".ws-new"));
	expect(calls.create).toEqual([undefined, beta]);
	const label = zh("sessions.newInWorkspace", { name: "beta" });
	expect(panel(beta).querySelector(".ws-new")!.getAttribute("aria-label")).toBe(label);
});

it("searches every workspace, shows only the panels with matches opened, and restores the tree on clear", async () => {
	const [alpha, beta, gamma] = [root("alpha"), root("beta"), root("gamma")] as [string, string, string];
	await setup({
		workspaces: [alpha, beta, gamma],
		current: alpha,
		sessions: [
			summary("a1", alpha, { title: "Plain work" }),
			summary("b1", beta, { title: "Needle in beta", ageMinutes: 5 }),
			summary("b2", beta, { title: "Other", ageMinutes: 6 }),
			summary("g1", gamma, { title: "needle in gamma", ageMinutes: 7 }),
		],
		currentSessionId: "a1",
	});
	await type(searchInput(), "needle");
	expect(names()).toEqual(["beta", "gamma"]);
	expect(panels().every((p) => p.querySelector(".ws-toggle")!.getAttribute("aria-expanded") === "true")).toBe(true);
	expect(rowsIn(beta).map((r) => r.querySelector(".session-name")!.textContent)).toEqual(["Needle in beta"]);
	expect(rowsIn(gamma)).toHaveLength(1);
	expect(document.querySelector(".ws-section-label .section-count")!.textContent).toBe("2");
	await click(rowsIn(gamma)[0]);
	expect(calls.open).toEqual(["g1"]);

	await type(searchInput(), "no such session");
	expect(panels()).toHaveLength(0);
	expect(document.querySelector(".empty-text")!.textContent).toBe(zh("sessions.noMatch"));

	await click(document.querySelector(`button[aria-label="${zh("sessions.searchClear")}"]`));
	expect(names()).toEqual(["alpha", "beta", "gamma"]);
	expect(toggle(alpha).getAttribute("aria-expanded")).toBe("true");
	expect(toggle(beta).getAttribute("aria-expanded")).toBe("false");
});

it("folds long lists to a preview that still includes the open session, and expands on demand", async () => {
	const alpha = root("alpha");
	const sessions = Array.from({ length: PANEL_PREVIEW + 3 }, (_, i) =>
		summary(`a${i + 1}`, alpha, { ageMinutes: i + 1 }),
	);
	await setup({ workspaces: [alpha], current: alpha, sessions, currentSessionId: "a1" });
	const fold = () => panel(alpha).querySelector<HTMLButtonElement>(".ws-fold");
	expect(rowsIn(alpha)).toHaveLength(PANEL_PREVIEW);
	expect(fold()!.textContent).toBe(zh("sessions.showMore", { count: 3 }));
	await click(fold());
	expect(rowsIn(alpha)).toHaveLength(PANEL_PREVIEW + 3);
	expect(fold()!.textContent).toBe(zh("sessions.showLess"));
	await click(fold());
	expect(rowsIn(alpha)).toHaveLength(PANEL_PREVIEW);

	// A session beyond the preview is never folded away from under the user.
	act(() => storeActions.setSession(`a${PANEL_PREVIEW + 2}`));
	expect(rowsIn(alpha)).toHaveLength(PANEL_PREVIEW + 2);
	expect(rowsIn(alpha).at(-1)!.getAttribute("aria-current")).toBe("page");
	expect(fold()!.textContent).toBe(zh("sessions.showMore", { count: 1 }));
	// Short lists have nothing to fold.
	act(() => storeActions.setDirectory(sessions.slice(0, PANEL_PREVIEW) as never));
	expect(fold()).toBeNull();
});

it("flags a collapsed workspace that holds a waiting or running session", async () => {
	const [alpha, beta, gamma, delta] = [root("alpha"), root("beta"), root("gamma"), root("delta")] as [
		string,
		string,
		string,
		string,
	];
	await setup({
		workspaces: [alpha, beta, gamma, delta],
		current: alpha,
		sessions: [
			summary("a1", alpha),
			summary("b1", beta, { status: "running", ageMinutes: 2 }),
			summary("g1", gamma, { awaitingAnswer: true, ageMinutes: 3 }),
			summary("d1", delta, { ageMinutes: 4 }),
		],
		currentSessionId: "a1",
	});
	const dot = (path: string) => panel(path).querySelector<HTMLElement>(".ws-meta .session-dot");
	expect(dot(beta)!.classList.contains("is-running")).toBe(true);
	expect(dot(beta)!.getAttribute("aria-label")).toBe(zh("sessions.workspaceRunning"));
	expect(dot(gamma)!.classList.contains("is-waiting")).toBe(true);
	expect(dot(gamma)!.getAttribute("aria-label")).toBe(zh("sessions.workspaceWaiting"));
	expect(dot(alpha)).toBeNull();
	expect(dot(delta)).toBeNull();
});

it("offers a way to start the first session in an empty workspace", async () => {
	const [alpha, beta] = [root("alpha"), root("beta")] as [string, string];
	await setup({ workspaces: [alpha, beta], current: alpha, sessions: [summary("a1", alpha)], currentSessionId: "a1" });
	await click(toggle(beta));
	const empty = panel(beta).querySelector(".ws-empty")!;
	expect(empty.textContent).toContain(zh("sessions.empty"));
	await click(empty.querySelector(".ws-empty-new"));
	expect(calls.create).toEqual([beta]);
});

it("opens the workspace that becomes current and leaves the one it came from open", async () => {
	const [alpha, beta] = [root("alpha"), root("beta")] as [string, string];
	await setup({
		workspaces: [alpha, beta],
		current: alpha,
		sessions: [summary("a1", alpha), summary("b1", beta, { ageMinutes: 5 })],
		currentSessionId: "a1",
	});
	expect(toggle(beta).getAttribute("aria-expanded")).toBe("false");
	act(() => {
		storeActions.setWorkspace(beta);
		storeActions.setSession("b1");
	});
	expect(toggle(beta).getAttribute("aria-expanded")).toBe("true");
	expect(toggle(alpha).getAttribute("aria-expanded")).toBe("true");
	expect(panel(beta).classList.contains("is-current")).toBe(true);
	expect(panel(alpha).classList.contains("is-current")).toBe(false);
});

it("filters the workspace list from the funnel, says how many are hidden and remembers the choice", async () => {
	const [alpha, beta, gamma, delta] = [root("alpha"), root("beta"), root("gamma"), root("delta")] as [
		string,
		string,
		string,
		string,
	];
	await setup({
		workspaces: [alpha, beta, gamma, delta],
		current: alpha,
		sessions: [
			summary("a1", alpha, { ageMinutes: 30 * DAY }),
			summary("b1", beta, { ageMinutes: DAY }),
			summary("g1", gamma, { ageMinutes: 20 * DAY }),
			summary("d1", delta, { ageMinutes: 5 }),
		],
		currentSessionId: "a1",
	});
	const count = () => document.querySelector(".ws-section-label .section-count")!.textContent;

	// Nothing is filtered at first: the funnel sits next to the add button and no note is shown.
	expect(names()).toEqual(["delta", "beta", "gamma", "alpha"]);
	expect(funnel().getAttribute("aria-label")).toBe(zh("sessions.filter"));
	expect(funnel().getAttribute("aria-haspopup")).toBe("dialog");
	expect(funnel().getAttribute("aria-expanded")).toBe("false");
	expect(funnel().classList.contains("is-filtered")).toBe(false);
	expect([...document.querySelectorAll(".ws-section-actions button")].map((b) => b.getAttribute("aria-label"))).toEqual(
		[zh("sessions.filter"), zh("sessions.addWorkspace")],
	);
	expect(hiddenNote()).toBeNull();
	expect(count()).toBe("4");

	await click(funnel());
	expect(funnel().getAttribute("aria-expanded")).toBe("true");
	expect(filterMenu()!.getAttribute("aria-label")).toBe(zh("sessions.filter"));
	expect(filterChoices().map((choice) => choice.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
	expect(filterChoices().map((choice) => choice.textContent)).toEqual([
		zh("sessions.filterAll"),
		`${zh("sessions.filterRecent")}${zh("sessions.filterRecentHint")}`,
		zh("sessions.filterCurrent"),
	]);
	expect(
		document.getElementById(document.querySelector("[role=radiogroup]")!.getAttribute("aria-labelledby")!)!.textContent,
	).toBe(zh("sessions.filter"));
	// Focus starts on the current choice.
	expect(document.activeElement).toBe(filterChoice("sessions.filterAll"));

	// Recent: busy in the last 7 days, plus the workspace in use however old it is.
	await click(filterChoice("sessions.filterRecent"));
	expect(filterMenu()).toBeNull();
	expect(document.activeElement).toBe(funnel());
	expect(names()).toEqual(["delta", "beta", "alpha"]);
	expect(count()).toBe("3");
	expect(funnel().classList.contains("is-filtered")).toBe(true);
	expect(funnel().getAttribute("aria-label")).toBe(zh("sessions.filterTitle", { name: zh("sessions.filterRecent") }));
	expect(hiddenNote()!.textContent).toContain(zh("sessions.filterHidden", { count: 1 }));
	expect(storedFilter()).toBe("recent");

	await click(funnel());
	expect(filterChoices().map((choice) => choice.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
	expect(document.activeElement).toBe(filterChoice("sessions.filterRecent"));
	await click(filterChoice("sessions.filterCurrent"));
	expect(names()).toEqual(["alpha"]);
	expect(count()).toBe("1");
	expect(hiddenNote()!.textContent).toContain(zh("sessions.filterHidden", { count: 3 }));
	expect(storedFilter()).toBe("current");
	// The workspace in use keeps its sessions and its open state.
	expect(rowsIn(alpha).map((r) => r.querySelector(".session-name")!.textContent)).toEqual(["a1"]);

	// The note brings everything back in one click and forgets the choice.
	await click(hiddenNote()!.querySelector("button"));
	expect(names()).toEqual(["delta", "beta", "gamma", "alpha"]);
	expect(hiddenNote()).toBeNull();
	expect(funnel().classList.contains("is-filtered")).toBe(false);
	expect(funnel().getAttribute("aria-label")).toBe(zh("sessions.filter"));
	expect(storedFilter()).toBeNull();
});

it("counts a freshly added workspace as recent even before it has any session", async () => {
	const [alpha, beta, gamma] = [root("alpha"), root("beta"), root("gamma")] as [string, string, string];
	await setup({
		workspaces: [alpha, beta, gamma],
		current: alpha,
		sessions: [summary("a1", alpha), summary("b1", beta, { ageMinutes: 40 * DAY })],
		currentSessionId: "a1",
		added: { [gamma]: NOW - 2 * DAY * MINUTE },
	});
	act(() => workspaceFilterStore().set("recent"));
	expect(names()).toEqual(["alpha", "gamma"]);
	expect(hiddenNote()!.textContent).toContain(zh("sessions.filterHidden", { count: 1 }));
});

it("keeps the filter when the sidebar is mounted again and picks up a change made while it was gone", async () => {
	const [alpha, beta, gamma] = [root("alpha"), root("beta"), root("gamma")] as [string, string, string];
	const options = {
		workspaces: [alpha, beta, gamma],
		current: alpha,
		sessions: [
			summary("a1", alpha),
			summary("b1", beta, { ageMinutes: 2 * DAY }),
			summary("g1", gamma, { ageMinutes: 30 * DAY }),
		],
		currentSessionId: "a1",
	};
	await setup(options);
	await click(funnel());
	await click(filterChoice("sessions.filterCurrent"));
	expect(names()).toEqual(["alpha"]);

	await act(async () => mounted.pop()!.unmount());
	document.body.innerHTML = "";
	await setup(options);
	expect(names()).toEqual(["alpha"]);
	expect(funnel().classList.contains("is-filtered")).toBe(true);

	// Another tab chose something else while no sidebar was listening.
	await act(async () => mounted.pop()!.unmount());
	document.body.innerHTML = "";
	dom.window.localStorage.setItem(WORKSPACE_FILTER_KEY, "recent");
	await setup(options);
	expect(names()).toEqual(["alpha", "beta"]);
	expect(filterMenu()).toBeNull();
	await click(funnel());
	expect(filterChoice("sessions.filterRecent").getAttribute("aria-checked")).toBe("true");
});

it("follows the current workspace when only the current one is shown", async () => {
	const [alpha, beta] = [root("alpha"), root("beta")] as [string, string];
	await setup({
		workspaces: [alpha, beta],
		current: alpha,
		sessions: [summary("a1", alpha), summary("b1", beta, { ageMinutes: 5 })],
		currentSessionId: "a1",
	});
	act(() => workspaceFilterStore().set("current"));
	expect(names()).toEqual(["alpha"]);
	act(() => {
		storeActions.setWorkspace(beta);
		storeActions.setSession("b1");
	});
	expect(names()).toEqual(["beta"]);
	expect(toggle(beta).getAttribute("aria-expanded")).toBe("true");
	expect(hiddenNote()!.textContent).toContain(zh("sessions.filterHidden", { count: 1 }));
});

it("searches inside the filtered list and offers to widen it when nothing matches", async () => {
	const [alpha, beta] = [root("alpha"), root("beta")] as [string, string];
	await setup({
		workspaces: [alpha, beta],
		current: alpha,
		sessions: [
			summary("a1", alpha, { title: "Plain work" }),
			summary("b1", beta, { title: "Needle in beta", ageMinutes: 5 }),
		],
		currentSessionId: "a1",
	});
	act(() => workspaceFilterStore().set("current"));
	await type(searchInput(), "needle");
	expect(panels()).toHaveLength(0);
	expect(document.querySelector(".empty-text")!.textContent).toBe(zh("sessions.noMatch"));
	expect(hiddenNote()!.textContent).toContain(zh("sessions.filterHidden", { count: 1 }));

	await click(hiddenNote()!.querySelector("button"));
	expect(names()).toEqual(["beta"]);
	expect(rowsIn(beta).map((r) => r.querySelector(".session-name")!.textContent)).toEqual(["Needle in beta"]);
	expect(document.querySelector(".empty-text")).toBeNull();
});

it("closes the filter menu with Escape without changing anything, and moves between choices with the arrow keys", async () => {
	const [alpha, beta] = [root("alpha"), root("beta")] as [string, string];
	await setup({
		workspaces: [alpha, beta],
		current: alpha,
		sessions: [summary("a1", alpha), summary("b1", beta, { ageMinutes: 30 * DAY })],
		currentSessionId: "a1",
	});
	await click(funnel());
	await keydown("ArrowDown");
	expect(document.activeElement).toBe(filterChoice("sessions.filterRecent"));
	await keydown("ArrowDown");
	expect(document.activeElement).toBe(filterChoice("sessions.filterCurrent"));
	await keydown("Escape");
	expect(filterMenu()).toBeNull();
	expect(document.activeElement).toBe(funnel());
	expect(names()).toEqual(["alpha", "beta"]);
	expect(storedFilter()).toBeNull();

	// The funnel toggles its own menu.
	await click(funnel());
	expect(filterMenu()).not.toBeNull();
	await click(funnel());
	expect(filterMenu()).toBeNull();
});
