import { describe, expect, it, vi } from "vitest";
import {
	COMMAND_HISTORY_KEY,
	COMMAND_HISTORY_LIMIT,
	createCommandHistoryStore,
	normalizeCommandKey,
	parseCommandHistory,
} from "../src/client/lib/command-history.ts";

function memoryStorage(initial: Record<string, string> = {}) {
	const data = new Map(Object.entries(initial));
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => {
			data.set(key, value);
		},
		removeItem: (key: string) => {
			data.delete(key);
		},
		raw: data,
	};
}

describe("command-history", () => {
	it("records keys in MRU order, deduplicates, and caps at COMMAND_HISTORY_LIMIT", () => {
		const storage = memoryStorage();
		const store = createCommandHistoryStore({ storage });

		store.record("compact");
		store.record("skill:pdf");
		store.record("compact");
		expect(store.get()).toEqual(["compact", "skill:pdf"]);
		expect(JSON.parse(storage.raw.get(COMMAND_HISTORY_KEY) ?? "[]")).toEqual(["compact", "skill:pdf"]);

		for (let i = 0; i < COMMAND_HISTORY_LIMIT + 5; i++) store.record(`skill:s-${i}`);
		expect(store.get()).toHaveLength(COMMAND_HISTORY_LIMIT);
		expect(store.get()[0]).toBe(`skill:s-${COMMAND_HISTORY_LIMIT + 4}`);
	});

	it("rejects keys containing whitespace or arguments to preserve privacy", () => {
		expect(normalizeCommandKey("compact")).toBe("compact");
		expect(normalizeCommandKey("skill:openspec-explore")).toBe("skill:openspec-explore");
		expect(normalizeCommandKey("permission:auto-edit")).toBe("permission:auto-edit");
		expect(normalizeCommandKey("/compact secret args")).toBeNull();
		expect(normalizeCommandKey("compact\nsecret")).toBeNull();
		expect(normalizeCommandKey("   ")).toBeNull();

		const storage = memoryStorage();
		const store = createCommandHistoryStore({ storage });
		store.record("compact secret prompt");
		expect(store.get()).toEqual([]);
		expect(storage.raw.has(COMMAND_HISTORY_KEY)).toBe(false);
	});

	it("falls back cleanly on corrupted JSON or throwing storage", () => {
		expect(parseCommandHistory("{broken")).toEqual([]);
		expect(parseCommandHistory("123")).toEqual([]);
		expect(parseCommandHistory(JSON.stringify(["plan", "bad key", "plan", 42, "compact"]))).toEqual([
			"plan",
			"compact",
		]);

		const brokenStorage = {
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {
				throw new Error("quota");
			},
			removeItem: () => {
				throw new Error("denied");
			},
		};
		const store = createCommandHistoryStore({ storage: brokenStorage });
		expect(store.get()).toEqual([]);
		expect(() => store.record("plan")).not.toThrow();
		expect(store.get()).toEqual(["plan"]);
		expect(() => store.clear()).not.toThrow();
		expect(store.get()).toEqual([]);
	});

	it("syncs across tabs via storage events", () => {
		const storage = memoryStorage();
		const target = new EventTarget();
		const store = createCommandHistoryStore({ storage, target });
		const listener = vi.fn();
		const unsubscribe = store.subscribe(listener);

		storage.setItem(COMMAND_HISTORY_KEY, JSON.stringify(["skill:pdf", "plan"]));
		const event = new Event("storage");
		Object.defineProperty(event, "key", { value: COMMAND_HISTORY_KEY });
		target.dispatchEvent(event);

		expect(store.get()).toEqual(["skill:pdf", "plan"]);
		expect(listener).toHaveBeenCalledTimes(1);
		unsubscribe();
	});
});
