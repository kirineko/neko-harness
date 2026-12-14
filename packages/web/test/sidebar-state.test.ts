import { expect, it } from "vitest";
import {
	createSidebarStateStore,
	followWorkspace,
	isWorkspaceOpen,
	MAX_REMEMBERED_WORKSPACES,
	parseOpenMap,
	SIDEBAR_WORKSPACES_KEY,
	toggleWorkspace,
} from "../src/client/lib/sidebar-state.ts";

class MemoryStorage {
	readonly map = new Map<string, string>();

	getItem(key: string) {
		return this.map.get(key) ?? null;
	}

	setItem(key: string, value: string) {
		this.map.set(key, value);
	}

	removeItem(key: string) {
		this.map.delete(key);
	}
}

function fakeTarget() {
	const handlers = new Set<(event: Event) => void>();
	return {
		handlers,
		addEventListener: (_type: string, handler: EventListenerOrEventListenerObject) =>
			handlers.add(handler as (event: Event) => void),
		removeEventListener: (_type: string, handler: EventListenerOrEventListenerObject) =>
			handlers.delete(handler as (event: Event) => void),
		emit: (key: string | null) => {
			for (const handler of handlers) handler({ key } as unknown as Event);
		},
	};
}

const stored = (storage: MemoryStorage) => JSON.parse(storage.getItem(SIDEBAR_WORKSPACES_KEY) ?? "null");

it("parses leniently: bad JSON and non-objects are empty, non-boolean entries are dropped", () => {
	expect(parseOpenMap(null)).toEqual({});
	expect(parseOpenMap(undefined)).toEqual({});
	expect(parseOpenMap("")).toEqual({});
	expect(parseOpenMap("{nope")).toEqual({});
	expect(parseOpenMap("[true]")).toEqual({});
	expect(parseOpenMap('"open"')).toEqual({});
	expect(parseOpenMap("null")).toEqual({});
	expect(parseOpenMap('{"/a":true,"/b":"yes","/c":false,"/d":1}')).toEqual({ "/a": true, "/c": false });
});

it("keeps only the most recent entries of an oversized map", () => {
	const raw = JSON.stringify(
		Object.fromEntries(Array.from({ length: MAX_REMEMBERED_WORKSPACES + 5 }, (_, i) => [`/w${i}`, true])),
	);
	const parsed = parseOpenMap(raw);
	expect(Object.keys(parsed)).toHaveLength(MAX_REMEMBERED_WORKSPACES);
	expect(parsed["/w0"]).toBeUndefined();
	expect(parsed[`/w${MAX_REMEMBERED_WORKSPACES + 4}`]).toBe(true);
});

it("opens the current workspace by default and lets an explicit choice win either way", () => {
	expect(isWorkspaceOpen({}, "/a", "/a")).toBe(true);
	expect(isWorkspaceOpen({}, "/b", "/a")).toBe(false);
	expect(isWorkspaceOpen({ "/a": false }, "/a", "/a")).toBe(false);
	expect(isWorkspaceOpen({ "/b": true }, "/b", "/a")).toBe(true);
	// Toggling a default-open panel records the collapse, toggling a closed one records the expand.
	expect(toggleWorkspace({}, "/a", "/a")).toEqual({ "/a": false });
	expect(toggleWorkspace({}, "/b", "/a")).toEqual({ "/b": true });
	expect(toggleWorkspace({ "/b": true }, "/b", "/a")).toEqual({ "/b": false });
});

it("follows the current workspace: opens it and pins the one that was only open by default", () => {
	expect(followWorkspace({}, null, "")).toEqual({});
	expect(followWorkspace({}, null, "/a")).toEqual({ "/a": true });
	// The workspace being left stays open instead of collapsing under the user.
	expect(followWorkspace({ "/a": true }, "/a", "/b")).toEqual({ "/a": true, "/b": true });
	expect(followWorkspace({}, "/a", "/b")).toEqual({ "/a": true, "/b": true });
	// An explicit collapse of the workspace being left is respected; the new one is forced open.
	expect(followWorkspace({ "/a": false, "/b": false }, "/a", "/b")).toEqual({ "/a": false, "/b": true });
});

it("persists changes, ignores no-ops and removes the key once nothing is remembered", () => {
	const storage = new MemoryStorage();
	const store = createSidebarStateStore({ storage, target: fakeTarget() });
	let notified = 0;
	store.subscribe(() => notified++);
	store.toggle("/b", "/a");
	expect(stored(storage)).toEqual({ "/b": true });
	expect(notified).toBe(1);
	store.follow("/a");
	expect(stored(storage)).toEqual({ "/b": true, "/a": true });
	expect(notified).toBe(2);
	// The same workspace again, or none yet, changes nothing.
	store.follow("/a");
	store.follow("");
	expect(notified).toBe(2);
	store.forget("/missing");
	expect(notified).toBe(2);
	store.forget("/b");
	store.forget("/a");
	expect(store.get()).toEqual({});
	expect(storage.map.has(SIDEBAR_WORKSPACES_KEY)).toBe(false);
});

it("restores the stored choice and follows another tab through storage events", () => {
	const storage = new MemoryStorage();
	storage.setItem(SIDEBAR_WORKSPACES_KEY, JSON.stringify({ "/a": false }));
	const target = fakeTarget();
	const store = createSidebarStateStore({ storage, target });
	expect(store.get()).toEqual({ "/a": false });
	let notified = 0;
	const unsubscribe = store.subscribe(() => notified++);
	expect(target.handlers.size).toBe(1);
	storage.setItem(SIDEBAR_WORKSPACES_KEY, JSON.stringify({ "/b": true }));
	target.emit("neko.other");
	expect(store.get()).toEqual({ "/a": false });
	target.emit(SIDEBAR_WORKSPACES_KEY);
	expect(store.get()).toEqual({ "/b": true });
	target.emit(SIDEBAR_WORKSPACES_KEY);
	expect(notified).toBe(1);
	storage.map.clear();
	target.emit(null);
	expect(store.get()).toEqual({});
	expect(notified).toBe(2);
	unsubscribe();
	expect(target.handlers.size).toBe(0);
});

it("keeps working in memory when storage throws", () => {
	const broken = {
		getItem() {
			throw new Error("denied");
		},
		setItem() {
			throw new Error("denied");
		},
		removeItem() {
			throw new Error("denied");
		},
	};
	const store = createSidebarStateStore({ storage: broken, target: fakeTarget() });
	expect(store.get()).toEqual({});
	expect(() => store.toggle("/b", "/a")).not.toThrow();
	expect(store.get()).toEqual({ "/b": true });
	expect(() => store.forget("/b")).not.toThrow();
	expect(store.get()).toEqual({});
});

it("bounds both memory and storage when toggling without changing workspace", () => {
	const storage = new MemoryStorage();
	const store = createSidebarStateStore({ storage });
	for (let i = 0; i <= MAX_REMEMBERED_WORKSPACES; i++) store.toggle(`/w${i}`, "/current");
	expect(Object.keys(store.get())).toHaveLength(MAX_REMEMBERED_WORKSPACES);
	expect(store.get()["/w0"]).toBeUndefined();
	expect(store.get()[`/w${MAX_REMEMBERED_WORKSPACES}`]).toBe(true);
	expect(stored(storage)).toEqual(store.get());
});

it("picks up changes from another tab while unsubscribed and preserves failed writes", () => {
	const storage = new MemoryStorage();
	const store = createSidebarStateStore({ storage, target: fakeTarget() });
	store.subscribe(() => {})();
	storage.setItem(SIDEBAR_WORKSPACES_KEY, JSON.stringify({ "/other": true }));
	store.subscribe(() => {})();
	expect(store.get()).toEqual({ "/other": true });
	storage.setItem = () => {
		throw Error("quota");
	};
	store.toggle("/local", "/current");
	store.subscribe(() => {})();
	expect(store.get()).toEqual({ "/other": true, "/local": true });
});
