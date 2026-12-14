import { expect, it } from "vitest";
import {
	NOTHING_COLLAPSED,
	parseCollapsed,
	readCollapsed,
	SUBAGENT_COLLAPSED_KEY,
	writeCollapsed,
} from "../src/client/lib/subagent-layout.ts";

it("expands everything unless a stored area is explicitly collapsed", () => {
	expect(parseCollapsed(null)).toEqual(NOTHING_COLLAPSED);
	expect(parseCollapsed("not json")).toEqual(NOTHING_COLLAPSED);
	expect(parseCollapsed("[true]")).toEqual(NOTHING_COLLAPSED);
	expect(parseCollapsed('{"status":true,"jobs":"yes","extra":true}')).toEqual({
		status: true,
		notes: false,
		jobs: false,
	});
});

it("round-trips through storage and survives storage that throws", () => {
	const data = new Map<string, string>();
	const storage = {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, v: string) => void data.set(key, v),
	};
	writeCollapsed({ status: false, notes: true, jobs: true }, storage);
	expect(data.has(SUBAGENT_COLLAPSED_KEY)).toBe(true);
	expect(readCollapsed(storage)).toEqual({ status: false, notes: true, jobs: true });
	const broken = {
		getItem: () => {
			throw new Error("denied");
		},
		setItem: () => {
			throw new Error("denied");
		},
	};
	expect(readCollapsed(broken)).toEqual(NOTHING_COLLAPSED);
	expect(() => writeCollapsed(NOTHING_COLLAPSED, broken)).not.toThrow();
});
