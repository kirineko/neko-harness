import { useSyncExternalStore } from "react";
import { clampSidebarWidth, clampSidePanelWidth, SIDE_PANEL_WIDTH, SIDEBAR_WIDTH } from "./layout.ts";

/**
 * 右侧面板（工作区 / 后台任务 / 子 agent）共用宽度偏好：只存浏览器本地（localStorage `neko.panelWidth`），
 * 不经 gateway。拖拽过程中只改内存（`set`），调整结束才写盘（`commit`）。
 */
export const PANEL_WIDTH_KEY = "neko.panelWidth";

/** 左侧会话栏桌面宽度偏好：只存浏览器本地（localStorage `neko.sidebarWidth`）。 */
export const SIDEBAR_WIDTH_KEY = "neko.sidebarWidth";

type WidthBounds = { readonly min: number; readonly max: number; readonly initial: number };

function parseWidth(raw: string | null | undefined, bounds: WidthBounds, clamp: (width: number) => number): number {
	if (raw === null || raw === undefined || raw.trim() === "") return bounds.initial;
	const value = Number(raw);
	return Number.isFinite(value) ? clamp(value) : bounds.initial;
}

/** 缺失、非数字或非有限值回落默认；越界值夹到最近的合法边界。 */
export const parsePanelWidth = (raw: string | null | undefined): number =>
	parseWidth(raw, SIDE_PANEL_WIDTH, clampSidePanelWidth);

export const parseSidebarWidth = (raw: string | null | undefined): number =>
	parseWidth(raw, SIDEBAR_WIDTH, clampSidebarWidth);

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Listener = () => void;

type StoreOptions = {
	storage?: StorageLike;
	target?: Pick<EventTarget, "addEventListener" | "removeEventListener">;
};

function browserStorage(): StorageLike | undefined {
	try {
		return localStorage;
	} catch {
		// 浏览器禁用存储时访问 localStorage 本身就会抛错。
		return undefined;
	}
}

export function createWidthStore(
	config: {
		key: string;
		bounds: WidthBounds;
		clamp: (width: number) => number;
	},
	options: StoreOptions = {},
) {
	const { key, bounds, clamp } = config;
	const storage = options.storage ?? browserStorage();
	const read = (): number => {
		try {
			return parseWidth(storage?.getItem(key), bounds, clamp);
		} catch {
			return bounds.initial;
		}
	};
	let current = read();
	const listeners = new Set<Listener>();
	const notify = (next: number): void => {
		if (next === current) return;
		current = next;
		for (const listener of listeners) listener();
	};
	const write = (): void => {
		try {
			if (current === bounds.initial) storage?.removeItem(key);
			else storage?.setItem(key, String(current));
		} catch {
			// 存储不可用时只在当前页面内生效。
		}
	};
	const onStorage = (event: Event): void => {
		const changed = (event as StorageEvent).key;
		// key 为 null 表示整个存储被清空。
		if (changed === null || changed === key) notify(read());
	};
	const target = options.target ?? (typeof window === "undefined" ? undefined : window);
	return {
		get: (): number => current,
		/** 只更新内存并通知（拖拽中）。 */
		set(width: number): void {
			notify(clamp(width));
		},
		/** 把当前宽度写入存储（调整结束）。 */
		commit(): void {
			write();
		},
		/** 恢复默认宽度并写入存储。 */
		reset(): void {
			notify(bounds.initial);
			write();
		},
		subscribe(listener: Listener): () => void {
			if (listeners.size === 0) target?.addEventListener("storage", onStorage);
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
				if (listeners.size === 0) target?.removeEventListener("storage", onStorage);
			};
		},
	};
}

export const createPanelWidthStore = (options: StoreOptions = {}) =>
	createWidthStore({ key: PANEL_WIDTH_KEY, bounds: SIDE_PANEL_WIDTH, clamp: clampSidePanelWidth }, options);

export const createSidebarWidthStore = (options: StoreOptions = {}) =>
	createWidthStore({ key: SIDEBAR_WIDTH_KEY, bounds: SIDEBAR_WIDTH, clamp: clampSidebarWidth }, options);

export type PanelWidthStore = ReturnType<typeof createPanelWidthStore>;

let sharedPanel: PanelWidthStore | undefined;
let sharedSidebar: PanelWidthStore | undefined;

export function panelWidthStore(): PanelWidthStore {
	sharedPanel ??= createPanelWidthStore();
	return sharedPanel;
}

export function sidebarWidthStore(): PanelWidthStore {
	sharedSidebar ??= createSidebarWidthStore();
	return sharedSidebar;
}

export function usePanelWidth(store: PanelWidthStore = panelWidthStore()) {
	const width = useSyncExternalStore(store.subscribe, store.get, () => SIDE_PANEL_WIDTH.initial);
	return { width, set: store.set, commit: store.commit, reset: store.reset };
}

export function useSidebarWidth(store: PanelWidthStore = sidebarWidthStore()) {
	const width = useSyncExternalStore(store.subscribe, store.get, () => SIDEBAR_WIDTH.initial);
	return { width, set: store.set, commit: store.commit, reset: store.reset };
}
