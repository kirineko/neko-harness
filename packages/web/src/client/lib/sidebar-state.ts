import { useSyncExternalStore } from "react";

/**
 * 左侧栏里每个工作区面板的展开状态：只存浏览器本地（localStorage `neko.sidebarWorkspaces`），不经 gateway。
 * 记录的是用户「明确」的开合；没有记录的工作区按默认处理——当前工作区展开，其余收起。
 */
export const SIDEBAR_WORKSPACES_KEY = "neko.sidebarWorkspaces";

/** 最多保留的记录数，防止被删除的工作区把存储越撑越大。 */
export const MAX_REMEMBERED_WORKSPACES = 200;

export type OpenMap = Readonly<Record<string, boolean>>;

/** 逐项回落：整体不是 JSON 对象时为空；值不是布尔的条目被丢弃，其余照常保留。 */
export function parseOpenMap(raw: string | null | undefined): OpenMap {
	if (raw === null || raw === undefined || raw === "") return {};
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return {};
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
	const entries = Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean");
	return Object.fromEntries(entries.slice(-MAX_REMEMBERED_WORKSPACES));
}

export const isWorkspaceOpen = (map: OpenMap, path: string, current: string): boolean => map[path] ?? path === current;

export function toggleWorkspace(map: OpenMap, path: string, current: string): OpenMap {
	return limitWorkspaces({ ...map, [path]: !isWorkspaceOpen(map, path, current) });
}

/**
 * 当前工作区变化时：新的当前工作区必须展开（里面有正在看的会话）；离开的那个若只是「默认展开」，
 * 就固定为展开，免得用户点一下会话，原来看着的列表突然收起。
 */
export function followWorkspace(map: OpenMap, previous: string | null, current: string): OpenMap {
	if (current === "") return map;
	const next: Record<string, boolean> = { ...map };
	if (previous !== null && previous !== "" && previous !== current && next[previous] === undefined)
		next[previous] = true;
	next[current] = true;
	return limitWorkspaces(next);
}

function limitWorkspaces(next: Record<string, boolean>): OpenMap {
	const keys = Object.keys(next);
	if (keys.length > MAX_REMEMBERED_WORKSPACES)
		for (const key of keys.slice(0, keys.length - MAX_REMEMBERED_WORKSPACES)) delete next[key];
	return next;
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

const sameMap = (a: OpenMap, b: OpenMap): boolean => {
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

export function createSidebarStateStore(options: StoreOptions = {}) {
	const storage = options.storage ?? browserStorage();
	const read = (): OpenMap | undefined => {
		if (!storage) return undefined;
		try {
			return parseOpenMap(storage.getItem(SIDEBAR_WORKSPACES_KEY));
		} catch {
			return undefined;
		}
	};
	let current = read() ?? {};
	let unsaved = false;
	let previousWorkspace: string | null = null;
	const listeners = new Set<() => void>();
	const set = (next: OpenMap): void => {
		if (sameMap(next, current)) return;
		current = next;
		try {
			if (Object.keys(next).length === 0) storage?.removeItem(SIDEBAR_WORKSPACES_KEY);
			else storage?.setItem(SIDEBAR_WORKSPACES_KEY, JSON.stringify(next));
			unsaved = false;
		} catch {
			unsaved = true;
		}
		for (const listener of listeners) listener();
	};
	const onStorage = (event: Event): void => {
		const changed = (event as StorageEvent).key;
		if (changed !== null && changed !== SIDEBAR_WORKSPACES_KEY) return;
		const next = read();
		if (!next || sameMap(next, current)) return;
		unsaved = false;
		current = next;
		for (const listener of listeners) listener();
	};
	const target = options.target ?? (typeof window === "undefined" ? undefined : window);
	return {
		get: (): OpenMap => current,
		toggle(path: string, currentWorkspace: string): void {
			set(toggleWorkspace(current, path, currentWorkspace));
		},
		/** 当前工作区变化时调用；重复传入同一个工作区不会有任何效果。 */
		follow(currentWorkspace: string): void {
			if (currentWorkspace === "" || currentWorkspace === previousWorkspace) return;
			const previous = previousWorkspace;
			previousWorkspace = currentWorkspace;
			set(followWorkspace(current, previous, currentWorkspace));
		},
		/** 工作区被移除后丢弃它的记录。 */
		forget(path: string): void {
			if (current[path] === undefined) return;
			const { [path]: _removed, ...rest } = current;
			set(rest);
		},
		subscribe(listener: () => void): () => void {
			if (listeners.size === 0) {
				// 补读无人订阅期间其他标签页的修改；写入失败时保留页面内的选择。
				if (!unsaved) current = read() ?? current;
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

export type SidebarStateStore = ReturnType<typeof createSidebarStateStore>;

let shared: SidebarStateStore | undefined;

export function sidebarStateStore(): SidebarStateStore {
	shared ??= createSidebarStateStore();
	return shared;
}

const NOTHING_OPEN: OpenMap = {};

export function useSidebarState(store: SidebarStateStore = sidebarStateStore()) {
	const open = useSyncExternalStore(store.subscribe, store.get, () => NOTHING_OPEN);
	return { open, toggle: store.toggle, follow: store.follow, forget: store.forget };
}
