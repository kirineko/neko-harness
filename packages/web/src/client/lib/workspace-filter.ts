import { messageTime, type SessionDisplay } from "@neko-harness/core/session-display";
import { useSyncExternalStore } from "react";
import { weekStart } from "./session-groups.ts";

/**
 * 左侧栏「工作区」的筛选偏好：只存浏览器本地（localStorage `neko.workspaceFilter`），不经 gateway，不影响 TUI 与移动端。
 * - all：全部工作区（默认）
 * - recent：近期工作区，即最近活跃时间落在「近 7 天」内的（见 `workspaceActivity`），当前工作区始终保留
 * - current：只显示当前工作区
 * 缺失、损坏或未知的取值一律回落为 all，所以不认识的旧值不会让侧栏变空。
 */
export const WORKSPACE_FILTER_KEY = "neko.workspaceFilter";

export const WORKSPACE_FILTERS = ["all", "recent", "current"] as const;

export type WorkspaceFilter = (typeof WORKSPACE_FILTERS)[number];

export const DEFAULT_WORKSPACE_FILTER: WorkspaceFilter = "all";

export function parseWorkspaceFilter(raw: unknown): WorkspaceFilter {
	return WORKSPACE_FILTERS.find((filter) => filter === raw) ?? DEFAULT_WORKSPACE_FILTER;
}

type WorkspaceLike = { readonly path: string; readonly createdAt: number };
type SessionLike = Pick<SessionDisplay, "workspaceRoot" | "createdAt" | "lastMessageAt">;

/**
 * 每个工作区的最近活跃时间：未归档会话的最新消息时间与工作区添加时间中的较大值。
 * 侧栏的排序与「近期」筛选都按它判断，所以列表的顺序和筛选结果不会各说各话。
 */
export function workspaceActivity(
	workspaces: readonly WorkspaceLike[],
	sessions: readonly SessionLike[],
): Map<string, number> {
	const latest = new Map<string, number>();
	for (const session of sessions) {
		const time = messageTime(session);
		if (time > (latest.get(session.workspaceRoot) ?? 0)) latest.set(session.workspaceRoot, time);
	}
	return new Map(workspaces.map((w) => [w.path, Math.max(latest.get(w.path) ?? 0, w.createdAt)]));
}

/**
 * 按筛选取出要显示的工作区，保持输入顺序。正在使用的工作区里有当前打开的会话，所以「近期」永远包含它；
 * 当前工作区未知（空串）时「仅当前」无从谈起，宁可全部显示也不把侧栏清空。
 */
export function applyWorkspaceFilter<T extends WorkspaceLike>(
	workspaces: readonly T[],
	sessions: readonly SessionLike[],
	filter: WorkspaceFilter,
	current: string,
	now: number,
): readonly T[] {
	if (filter === "all") return workspaces;
	if (filter === "current") return current === "" ? workspaces : workspaces.filter((w) => w.path === current);
	const since = weekStart(now);
	const activity = workspaceActivity(workspaces, sessions);
	return workspaces.filter((w) => w.path === current || (activity.get(w.path) ?? 0) >= since);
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

export function createWorkspaceFilterStore(options: StoreOptions = {}) {
	const storage = options.storage ?? browserStorage();
	const read = (): WorkspaceFilter => {
		try {
			return parseWorkspaceFilter(storage?.getItem(WORKSPACE_FILTER_KEY));
		} catch {
			return DEFAULT_WORKSPACE_FILTER;
		}
	};
	let current = read();
	const listeners = new Set<() => void>();
	const onStorage = (event: Event): void => {
		const changed = (event as StorageEvent).key;
		// key 为 null 表示整个存储被清空。
		if (changed !== null && changed !== WORKSPACE_FILTER_KEY) return;
		const next = read();
		if (next === current) return;
		current = next;
		for (const listener of listeners) listener();
	};
	const target = options.target ?? (typeof window === "undefined" ? undefined : window);
	return {
		get: (): WorkspaceFilter => current,
		set(filter: WorkspaceFilter): void {
			const next = parseWorkspaceFilter(filter);
			if (next === current) return;
			current = next;
			try {
				if (next === DEFAULT_WORKSPACE_FILTER) storage?.removeItem(WORKSPACE_FILTER_KEY);
				else storage?.setItem(WORKSPACE_FILTER_KEY, next);
			} catch {
				// 存储不可用时只在当前页面内生效。
			}
			for (const listener of listeners) listener();
		},
		subscribe(listener: () => void): () => void {
			if (listeners.size === 0) {
				// 没人订阅期间收不到其他标签页的 storage 事件，首个订阅者补读一次，React 随后会比对快照并重渲染。
				current = read();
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

export type WorkspaceFilterStore = ReturnType<typeof createWorkspaceFilterStore>;

let shared: WorkspaceFilterStore | undefined;

export function workspaceFilterStore(): WorkspaceFilterStore {
	shared ??= createWorkspaceFilterStore();
	return shared;
}

export function useWorkspaceFilter(store: WorkspaceFilterStore = workspaceFilterStore()) {
	const filter = useSyncExternalStore(store.subscribe, store.get, () => DEFAULT_WORKSPACE_FILTER);
	return { filter, setFilter: store.set };
}
