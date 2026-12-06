import { expect, it } from "vitest";
import { sortWorkspacesByRecency } from "../src/client/lib/gateway.ts";
import { groupSessionsByRecency } from "../src/client/lib/session-groups.ts";

const local = (year: number, month: number, day: number, hour = 12, minute = 0) =>
	new Date(year, month - 1, day, hour, minute, 0, 0).getTime();

it("groups sessions into today, last 7 days, and earlier by local calendar day", () => {
	const now = local(2026, 6, 15, 18, 30);
	const items = [
		{ id: "future", at: local(2026, 6, 15, 20, 0) },
		{ id: "today-am", at: local(2026, 6, 15, 0, 0) },
		{ id: "yesterday", at: local(2026, 6, 14, 23, 59) },
		{ id: "six-days-ago", at: local(2026, 6, 9, 0, 0) },
		{ id: "seven-days-ago", at: local(2026, 6, 8, 23, 59) },
		{ id: "old", at: local(2026, 5, 1, 9, 0) },
	];

	const groups = groupSessionsByRecency(items, (s) => s.at, now);
	expect(groups.map((g) => [g.key, g.items.map((i) => i.id)])).toEqual([
		["today", ["future", "today-am"]],
		["week", ["yesterday", "six-days-ago"]],
		["earlier", ["seven-days-ago", "old"]],
	]);
});

it("omits empty groups and preserves input ordering within each group", () => {
	const now = local(2026, 6, 15, 10, 0);
	const onlyToday = [
		{ id: "b", at: local(2026, 6, 15, 9, 0) },
		{ id: "a", at: local(2026, 6, 15, 8, 0) },
	];
	expect(groupSessionsByRecency(onlyToday, (s) => s.at, now)).toEqual([{ key: "today", items: onlyToday }]);

	const onlyEarlier = [{ id: "old", at: local(2026, 1, 1, 10, 0) }];
	expect(groupSessionsByRecency(onlyEarlier, (s) => s.at, now)).toEqual([{ key: "earlier", items: onlyEarlier }]);

	expect(groupSessionsByRecency([], () => 0, now)).toEqual([]);
});

it("sorts workspaces descending by latest session activity or workspace creation time", () => {
	const workspaces = [
		{ path: "/old-active", createdAt: 100 },
		{ path: "/old-idle", createdAt: 200 },
		{ path: "/newly-added", createdAt: 500 },
		{ path: "/same-time-b", createdAt: 300 },
		{ path: "/same-time-a", createdAt: 300 },
	];
	const sessions = [
		{ workspaceRoot: "/old-active", createdAt: 100, updatedAt: 600, lastMessageAt: 600 },
		{ workspaceRoot: "/old-idle", createdAt: 200, updatedAt: 250, lastMessageAt: 250 },
	] as never;

	const sorted = sortWorkspacesByRecency(workspaces, sessions);
	expect(sorted.map((w) => w.path)).toEqual([
		"/old-active",
		"/newly-added",
		"/same-time-a",
		"/same-time-b",
		"/old-idle",
	]);
});
