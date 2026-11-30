import { expect, it } from "vitest";
import {
	DEFAULT_UPGRADE_DRAFT_TTL_MS,
	readUpgradeDraft,
	removeUpgradeDraft,
	saveUpgradeDraft,
} from "../src/client/lib/upgrade-draft.ts";

function makeMemoryStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		},
		removeItem: (key: string) => {
			map.delete(key);
		},
	};
}

it("validates scoped text-only recovery and fails when storage cannot save", () => {
	let value: string | null = null;
	const storage = {
		getItem: () => value,
		setItem: (_key: string, next: string) => {
			value = next;
		},
	};
	const draft = {
		version: 1 as const,
		serverId: "server",
		workspace: "workspace",
		session: "1",
		text: "draft",
		requestId: "request",
	};
	saveUpgradeDraft(draft, storage);
	expect(readUpgradeDraft(storage)).toEqual(draft);
	value = '{"version":1,"text":"bad"}';
	expect(readUpgradeDraft(storage)).toBeNull();
	value = "invalid";
	expect(readUpgradeDraft(storage)).toBeNull();
	expect(() => saveUpgradeDraft(draft, { getItem: () => null, setItem: () => {} })).toThrow("Draft not saved");
});

it("supports persistent localStorage recovery with short TTL and explicit removal", () => {
	const storage = makeMemoryStorage();
	const now = 1_000_000;
	const draft = {
		version: 1 as const,
		serverId: "srv",
		workspace: "/work",
		session: "42",
		text: "unsent desktop draft",
		requestId: "req-1",
		savedAt: now,
	};
	saveUpgradeDraft(draft, storage);

	// Within TTL: readable
	expect(readUpgradeDraft(storage, { ttlMs: DEFAULT_UPGRADE_DRAFT_TTL_MS, now: now + 60_000 })).toEqual(draft);

	// Explicit removal clears the key
	removeUpgradeDraft(storage);
	expect(readUpgradeDraft(storage, { ttlMs: DEFAULT_UPGRADE_DRAFT_TTL_MS, now: now + 60_000 })).toBeNull();

	// Expired draft returns null and removes stale storage entry
	saveUpgradeDraft(draft, storage);
	expect(
		readUpgradeDraft(storage, { ttlMs: DEFAULT_UPGRADE_DRAFT_TTL_MS, now: now + DEFAULT_UPGRADE_DRAFT_TTL_MS + 1 }),
	).toBeNull();
	expect(readUpgradeDraft(storage)).toBeNull();
});
