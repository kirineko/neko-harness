import { useSyncExternalStore } from "react";

/**
 * 斜杠命令/技能的最近使用（MRU）记录：只存浏览器本地（localStorage `neko.commandHistory`），不经 gateway。
 * 仅保存命令或技能的 key（如 `compact`、`plan`、`permission:auto-edit`、`skill:pdf`），绝不保存参数或正文。
 */
export const COMMAND_HISTORY_KEY = "neko.commandHistory";
export const COMMAND_HISTORY_LIMIT = 20;

const MAX_KEY_LENGTH = 160;
const EMPTY: readonly string[] = Object.freeze([]);

/** Strip unsafe values so arguments or control characters can never enter persistent storage. */
export function normalizeCommandKey(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const key = raw.trim();
	if (key.length === 0 || key.length > MAX_KEY_LENGTH) return null;
	if (/[\s\p{Cc}]/u.test(key)) return null;
	return key;
}

export function parseCommandHistory(raw: unknown): readonly string[] {
	if (typeof raw !== "string" || raw.trim() === "") return EMPTY;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return EMPTY;
	}
	if (!Array.isArray(parsed)) return EMPTY;
	const unique: string[] = [];
	const seen = new Set<string>();
	for (const entry of parsed) {
		const key = normalizeCommandKey(entry);
		if (!key || seen.has(key)) continue;
		seen.add(key);
		unique.push(key);
		if (unique.length >= COMMAND_HISTORY_LIMIT) break;
	}
	return unique.length === 0 ? EMPTY : Object.freeze(unique);
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type StoreOptions = {
	storage?: StorageLike;
	target?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
};

function browserStorage(): StorageLike | undefined {
	try {
		return localStorage;
	} catch {
		return undefined;
	}
}

export function createCommandHistoryStore(options: StoreOptions = {}) {
	const storage = options.storage ?? browserStorage();
	const read = (): readonly string[] => {
		try {
			return parseCommandHistory(storage?.getItem(COMMAND_HISTORY_KEY));
		} catch {
			return EMPTY;
		}
	};
	let current: readonly string[] = read();
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const listener of listeners) listener();
	};
	const onStorage = (event: Event): void => {
		const changed = (event as StorageEvent).key;
		if (changed !== null && changed !== COMMAND_HISTORY_KEY) return;
		const next = read();
		if (sameList(next, current)) return;
		current = next;
		notify();
	};
	const target = options.target ?? (typeof window === "undefined" ? undefined : window);
	return {
		get: (): readonly string[] => current,
		record(rawKey: string): void {
			const key = normalizeCommandKey(rawKey);
			if (!key) return;
			const next = Object.freeze([key, ...current.filter((item) => item !== key)].slice(0, COMMAND_HISTORY_LIMIT));
			if (sameList(next, current)) return;
			current = next;
			try {
				storage?.setItem(COMMAND_HISTORY_KEY, JSON.stringify(next));
			} catch {
				// 存储不可用时只在当前页面内存生效。
			}
			notify();
		},
		clear(): void {
			if (current.length === 0) return;
			current = EMPTY;
			try {
				storage?.removeItem(COMMAND_HISTORY_KEY);
			} catch {
				// 静默降级。
			}
			notify();
		},
		subscribe(listener: () => void): () => void {
			if (listeners.size === 0) {
				const latest = read();
				if (!sameList(latest, current)) current = latest;
				target?.addEventListener("storage", onStorage);
			}
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
				if (listeners.size === 0) target?.removeEventListener("storage", onStorage);
			};
		},
	};
}

export type CommandHistoryStore = ReturnType<typeof createCommandHistoryStore>;

let shared: CommandHistoryStore | undefined;

export function commandHistoryStore(): CommandHistoryStore {
	shared ??= createCommandHistoryStore();
	return shared;
}

export function useCommandHistory(store: CommandHistoryStore = commandHistoryStore()): readonly string[] {
	return useSyncExternalStore(store.subscribe, store.get, () => EMPTY);
}
