import { expect, it } from "vitest";
import { groupSessionsByRecency, weekStart } from "../src/client/lib/session-groups.ts";
import {
	applyWorkspaceFilter,
	createWorkspaceFilterStore,
	DEFAULT_WORKSPACE_FILTER,
	parseWorkspaceFilter,
	WORKSPACE_FILTER_KEY,
	WORKSPACE_FILTERS,
	workspaceActivity,
} from "../src/client/lib/workspace-filter.ts";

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

const local = (year: number, month: number, day: number, hour = 12, minute = 0) =>
	new Date(year, month - 1, day, hour, minute, 0, 0).getTime();

const session = (workspaceRoot: string, at: number | null, createdAt = 1) => ({
	workspaceRoot,
	createdAt,
	lastMessageAt: at,
});

it("accepts only the three known filters and falls back to showing everything", () => {
	expect(WORKSPACE_FILTERS).toEqual(["all", "recent", "current"]);
	expect(DEFAULT_WORKSPACE_FILTER).toBe("all");
	for (const filter of WORKSPACE_FILTERS) expect(parseWorkspaceFilter(filter)).toBe(filter);
	for (const raw of [null, undefined, "", "RECENT", " recent", "starred", "{}", 1, true, {}, ["recent"]])
		expect(parseWorkspaceFilter(raw)).toBe("all");
});

it("measures a workspace by its newest session message or by when it was added", () => {
	const workspaces = [
		{ path: "/busy", createdAt: 100 },
		{ path: "/fresh", createdAt: 900 },
		{ path: "/empty", createdAt: 50 },
		{ path: "/unrecorded", createdAt: 70 },
	];
	const activity = workspaceActivity(workspaces, [
		session("/busy", 500),
		session("/busy", 800),
		// Without a message the session's own creation time counts.
		session("/fresh", null, 300),
		session("/elsewhere", 9_999),
	]);
	expect(Object.fromEntries(activity)).toEqual({ "/busy": 800, "/fresh": 900, "/empty": 50, "/unrecorded": 70 });
});

it("shows every workspace, untouched and in order, when nothing is filtered", () => {
	const workspaces = [
		{ path: "/b", createdAt: 1 },
		{ path: "/a", createdAt: 2 },
	];
	expect(applyWorkspaceFilter(workspaces, [], "all", "/a", Date.now())).toEqual(workspaces);
});

it("keeps only the current workspace, and everything when the current one is not known yet", () => {
	const workspaces = [
		{ path: "/a", createdAt: 1 },
		{ path: "/b", createdAt: 2 },
		{ path: "/c", createdAt: 3 },
	];
	expect(applyWorkspaceFilter(workspaces, [], "current", "/b", Date.now())).toEqual([{ path: "/b", createdAt: 2 }]);
	expect(applyWorkspaceFilter(workspaces, [], "current", "", Date.now())).toEqual(workspaces);
});

it("treats a workspace as recent when it has had activity in the last 7 days, using the session-group boundary", () => {
	const now = local(2026, 6, 15, 18, 30);
	const workspaces = [
		{ path: "/today", createdAt: 1 },
		{ path: "/edge-in", createdAt: 1 },
		{ path: "/edge-out", createdAt: 1 },
		{ path: "/old", createdAt: 1 },
		{ path: "/added-lately", createdAt: local(2026, 6, 10) },
		{ path: "/added-long-ago", createdAt: local(2026, 5, 1) },
		{ path: "/clock-skew", createdAt: 1 },
	];
	const sessions = [
		session("/today", local(2026, 6, 15, 9)),
		// The window opens at local midnight six days back, the same cut that separates "last 7 days" from "earlier".
		session("/edge-in", local(2026, 6, 9, 0, 0)),
		session("/edge-out", local(2026, 6, 8, 23, 59)),
		session("/old", local(2026, 5, 1)),
		session("/clock-skew", local(2026, 6, 16, 3)),
	];
	const recent = applyWorkspaceFilter(workspaces, sessions, "recent", "/elsewhere", now).map((w) => w.path);
	expect(recent).toEqual(["/today", "/edge-in", "/added-lately", "/clock-skew"]);
	expect(weekStart(now)).toBe(local(2026, 6, 9, 0, 0));
});

it("agrees with the session grouping about what counts as the last 7 days", () => {
	const now = local(2026, 3, 29, 1, 15);
	const stamps = Array.from({ length: 30 }, (_, i) => now - i * 6 * 60 * 60 * 1000);
	const grouped = groupSessionsByRecency(stamps, (stamp) => stamp, now);
	const recentByGroup = grouped.filter((g) => g.key !== "earlier").flatMap((g) => g.items);
	const workspaces = stamps.map((stamp) => ({ path: String(stamp), createdAt: 1 }));
	const recentByFilter = applyWorkspaceFilter(
		workspaces,
		stamps.map((stamp) => session(String(stamp), stamp)),
		"recent",
		"",
		now,
	).map((w) => Number(w.path));
	expect(recentByFilter).toEqual(recentByGroup);
	expect(recentByFilter.length).toBeGreaterThan(0);
	expect(recentByFilter.length).toBeLessThan(stamps.length);
});

it("always keeps the current workspace under the recent filter, however old it is, and keeps the input order", () => {
	const now = local(2026, 6, 15);
	const workspaces = [
		{ path: "/fresh", createdAt: 1 },
		{ path: "/stale", createdAt: 1 },
		{ path: "/old-current", createdAt: 1 },
	];
	const sessions = [session("/fresh", now - 1000), session("/stale", local(2026, 1, 1)), session("/old-current", 5)];
	expect(applyWorkspaceFilter(workspaces, sessions, "recent", "/old-current", now).map((w) => w.path)).toEqual([
		"/fresh",
		"/old-current",
	]);
});

it("restores the stored choice and falls back for anything it does not know", () => {
	const storage = new MemoryStorage();
	storage.setItem(WORKSPACE_FILTER_KEY, "recent");
	expect(createWorkspaceFilterStore({ storage, target: fakeTarget() }).get()).toBe("recent");
	storage.setItem(WORKSPACE_FILTER_KEY, "someday");
	expect(createWorkspaceFilterStore({ storage, target: fakeTarget() }).get()).toBe("all");
	storage.map.clear();
	expect(createWorkspaceFilterStore({ storage, target: fakeTarget() }).get()).toBe("all");
});

it("persists a choice, drops the key for the default and ignores a repeated choice", () => {
	const storage = new MemoryStorage();
	const store = createWorkspaceFilterStore({ storage, target: fakeTarget() });
	let notified = 0;
	store.subscribe(() => notified++);
	store.set("current");
	expect(store.get()).toBe("current");
	expect(storage.getItem(WORKSPACE_FILTER_KEY)).toBe("current");
	expect(notified).toBe(1);
	store.set("current");
	expect(notified).toBe(1);
	store.set("recent");
	expect(storage.getItem(WORKSPACE_FILTER_KEY)).toBe("recent");
	store.set("all");
	expect(storage.map.has(WORKSPACE_FILTER_KEY)).toBe(false);
	expect(notified).toBe(3);
	// An unknown value never gets in.
	store.set("everything" as never);
	expect(store.get()).toBe("all");
	expect(notified).toBe(3);
});

it("follows another tab through storage events and only for its own key", () => {
	const storage = new MemoryStorage();
	const target = fakeTarget();
	const store = createWorkspaceFilterStore({ storage, target });
	let notified = 0;
	const unsubscribe = store.subscribe(() => notified++);
	expect(target.handlers.size).toBe(1);
	storage.setItem(WORKSPACE_FILTER_KEY, "current");
	target.emit("neko.other");
	expect(store.get()).toBe("all");
	target.emit(WORKSPACE_FILTER_KEY);
	expect(store.get()).toBe("current");
	target.emit(WORKSPACE_FILTER_KEY);
	expect(notified).toBe(1);
	// The key removed elsewhere, or the whole storage cleared, means the default again.
	storage.map.clear();
	target.emit(null);
	expect(store.get()).toBe("all");
	expect(notified).toBe(2);
	unsubscribe();
	expect(target.handlers.size).toBe(0);
});

it("catches up on changes it could not hear while nobody was subscribed", () => {
	const storage = new MemoryStorage();
	const store = createWorkspaceFilterStore({ storage, target: fakeTarget() });
	const first = store.subscribe(() => {});
	first();
	storage.setItem(WORKSPACE_FILTER_KEY, "recent");
	expect(store.get()).toBe("all");
	store.subscribe(() => {});
	expect(store.get()).toBe("recent");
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
	const store = createWorkspaceFilterStore({ storage: broken, target: fakeTarget() });
	expect(store.get()).toBe("all");
	expect(() => store.set("recent")).not.toThrow();
	expect(store.get()).toBe("recent");
	expect(() => store.set("all")).not.toThrow();
	expect(store.get()).toBe("all");
	expect(() => store.subscribe(() => {})).not.toThrow();
});
