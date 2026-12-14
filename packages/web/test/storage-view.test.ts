import { expect, it } from "vitest";
import {
	gatewayOffset,
	lastPageStart,
	sharePercent,
	splitPath,
	storageTotals,
	storageUsage,
} from "../src/client/lib/storage-view.ts";

it.for(["/work/app", "/work/app/", "C:\\work\\app", "/", "relative", "/work"])(
	"splits %s without losing characters",
	(path) => {
		const { dir, name } = splitPath(path);
		expect(dir + name).toBe(path);
	},
);

it("emphasises the last path segment", () => {
	expect(splitPath("/Users/me/neko")).toEqual({ dir: "/Users/me/", name: "neko" });
	expect(splitPath("C:\\code\\neko")).toEqual({ dir: "C:\\code\\", name: "neko" });
	expect(splitPath("/Users/me/neko/")).toEqual({ dir: "/Users/me/", name: "neko/" });
	expect(splitPath("/")).toEqual({ dir: "", name: "/" });
});

it("carves reusable pages out of the main file and clamps bogus values", () => {
	const files = { main: 1000, wal: 30, shm: 20, journal: 10 };
	expect(storageUsage(files, 400)).toEqual({ total: 1060, live: 600, reusable: 400, logs: 60 });
	expect(storageUsage(files, 5000)).toEqual({ total: 1060, live: 0, reusable: 1000, logs: 60 });
	expect(storageUsage(files, -1)).toEqual({ total: 1060, live: 1000, reusable: 0, logs: 60 });
});

it("sums workspaces, sessions, archived sessions and estimated bytes", () => {
	const g = { path: "/a", archived: 1, count: 2, bytes: 10, removed: false, missing: false };
	expect(storageTotals([g, { ...g, path: "/b", archived: 0, count: 5, bytes: 30 }])).toEqual({
		workspaces: 2,
		sessions: 7,
		archived: 1,
		bytes: 40,
	});
	expect(storageTotals([])).toEqual({ workspaces: 0, sessions: 0, archived: 0, bytes: 0 });
});

it("rounds shares but never shows a non-empty workspace as zero", () => {
	expect(sharePercent(50, 200)).toBe(25);
	expect(sharePercent(1, 100000)).toBe(1);
	expect(sharePercent(0, 100)).toBe(0);
	expect(sharePercent(10, 0)).toBe(0);
	expect(sharePercent(300, 200)).toBe(100);
});

it("maps a view offset to the start of the 50-row gateway chunk that holds it", () => {
	expect([0, 10, 40, 49].map(gatewayOffset)).toEqual([0, 0, 0, 0]);
	expect([50, 90, 100, 140].map(gatewayOffset)).toEqual([50, 50, 100, 100]);
});

it("finds the last page start so a shrinking list never strands the view", () => {
	expect(lastPageStart(0, 10)).toBe(0);
	expect(lastPageStart(-3, 10)).toBe(0);
	expect(lastPageStart(10, 10)).toBe(0);
	expect(lastPageStart(11, 10)).toBe(10);
	expect(lastPageStart(120, 10)).toBe(110);
	expect(lastPageStart(121, 10)).toBe(120);
});
