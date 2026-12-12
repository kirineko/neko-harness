export type SessionGroupKey = "today" | "week" | "earlier";

export type SessionGroup<T> = {
	readonly key: SessionGroupKey;
	readonly items: readonly T[];
};

const ORDER: readonly SessionGroupKey[] = ["today", "week", "earlier"];

/**
 * 「近 7 天」的起点：本地今天往前 6 天的 0 点（含今天共 7 个日历日）。
 * 会话分组与侧栏的「近期工作区」筛选共用这条边界，两处的「近 7 天」因此始终一致。
 */
export function weekStart(now: number): number {
	const current = new Date(now);
	return new Date(current.getFullYear(), current.getMonth(), current.getDate() - 6).getTime();
}

/**
 * 按用户本地日历日将会话划分为精简 3 组：今天 / 近 7 天 / 更早。
 * 保持每组内原有顺序，省略空分组；未来时间戳（时钟偏差）归入今天。
 */
export function groupSessionsByRecency<T>(
	items: readonly T[],
	getTime: (item: T) => number,
	now: number = Date.now(),
): SessionGroup<T>[] {
	const current = new Date(now);
	const todayStart = new Date(current.getFullYear(), current.getMonth(), current.getDate()).getTime();
	const recentStart = weekStart(now);

	const buckets: Record<SessionGroupKey, T[]> = { today: [], week: [], earlier: [] };
	for (const item of items) {
		const timestamp = getTime(item);
		if (timestamp >= todayStart) buckets.today.push(item);
		else if (timestamp >= recentStart) buckets.week.push(item);
		else buckets.earlier.push(item);
	}

	return ORDER.flatMap((key) => (buckets[key].length > 0 ? [{ key, items: buckets[key] }] : []));
}
