/**
 * 子智能体面板里可折叠区域的偏好：只存浏览器本地（localStorage `neko.subagentCollapsed`），不经 gateway。
 * 对所有子智能体共用，折叠一次后切换到别的子智能体也保持折叠。
 */
export const SUBAGENT_COLLAPSED_KEY = "neko.subagentCollapsed";

export const COLLAPSIBLE_AREAS = ["status", "notes", "jobs"] as const;

export type CollapsibleArea = (typeof COLLAPSIBLE_AREAS)[number];
export type Collapsed = Readonly<Record<CollapsibleArea, boolean>>;

export const NOTHING_COLLAPSED: Collapsed = { status: false, notes: false, jobs: false };

function browserStorage(): Storage | undefined {
	try {
		return localStorage;
	} catch {
		// 浏览器禁用存储时访问 localStorage 本身就会抛错。
		return undefined;
	}
}

/** 逐项回落：整体不是 JSON 对象时全部展开；值不是布尔的区域按展开处理。 */
export function parseCollapsed(raw: string | null | undefined): Collapsed {
	if (!raw) return NOTHING_COLLAPSED;
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return NOTHING_COLLAPSED;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) return NOTHING_COLLAPSED;
	const source = value as Record<string, unknown>;
	return Object.fromEntries(COLLAPSIBLE_AREAS.map((area) => [area, source[area] === true])) as Collapsed;
}

export function readCollapsed(storage: Pick<Storage, "getItem"> | undefined = browserStorage()): Collapsed {
	try {
		return parseCollapsed(storage?.getItem(SUBAGENT_COLLAPSED_KEY));
	} catch {
		return NOTHING_COLLAPSED;
	}
}

export function writeCollapsed(
	value: Collapsed,
	storage: Pick<Storage, "setItem"> | undefined = browserStorage(),
): void {
	try {
		storage?.setItem(SUBAGENT_COLLAPSED_KEY, JSON.stringify(value));
	} catch {
		// 写入失败（配额或隐私模式）只影响下次打开时的默认状态。
	}
}
