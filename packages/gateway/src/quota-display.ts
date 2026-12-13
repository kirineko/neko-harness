import type { QuotaEntry } from "@neko-harness/core";
import { QUOTA_LIMITS, QUOTA_SPANS } from "@neko-harness/core/model-quota-limits";

const DAY = 86_400_000;

/** How a row is named: a window with a known name, one that is only a length, a Key budget, or no limit at all. */
export type QuotaScope = "total" | "week" | "month" | "span" | "usd" | "unlimited";

export type QuotaRow = {
	scope: QuotaScope;
	/** Length of a `span` row; the client formats it in its own language. */
	durationMs: number | null;
	/** What is left in percent, for a bar. `null` when there is no limit to measure against. */
	percent: number | null;
	/** What to print, e.g. `72%` or `$15.00 / $20.00`. */
	value: string;
	/** The same without the limit: `72%` or `$15.00`. */
	short: string;
	resetAt?: number;
};

function scopeOf(durationMs: number | null): QuotaScope {
	if (durationMs === null) return "total";
	if (durationMs === QUOTA_SPANS.week) return "week";
	return durationMs >= 28 * DAY && durationMs <= 31 * DAY ? "month" : "span";
}

function percentText(percent: number) {
	return percent > 0 && percent < 0.1 ? "<0.1%" : `${Number(percent.toFixed(1))}%`;
}

/** Display-only projection. Age or reset boundaries never schedule a request. */
export function quotaDisplay(entry: QuotaEntry | undefined, now: number) {
	if (!entry?.quota) return;
	const { quota, updatedAt } = entry;
	let stale = !!entry.failed || updatedAt === undefined || now - updatedAt >= QUOTA_LIMITS.autoIntervalMs;
	const rows: QuotaRow[] = [];
	if (quota.kind === "usd") {
		if (quota.limit === null || quota.remaining === null) {
			rows.push({ scope: "unlimited", durationMs: null, percent: null, value: "", short: "" });
		} else {
			const left = `$${quota.remaining.toFixed(2)}`;
			const percent = quota.limit === 0 ? 0 : (quota.remaining / quota.limit) * 100;
			rows.push({
				scope: "usd",
				durationMs: null,
				percent,
				value: `${left} / $${quota.limit.toFixed(2)}`,
				short: left,
			});
		}
	} else {
		for (const { durationMs, remainingPercent, resetAt } of quota.windows) {
			const value = percentText(remainingPercent);
			rows.push({
				scope: scopeOf(durationMs),
				durationMs,
				percent: remainingPercent,
				value,
				short: value,
				...(resetAt === undefined ? {} : { resetAt }),
			});
			if (resetAt !== undefined && resetAt <= now) stale = true;
		}
	}
	let lowest: QuotaRow | undefined;
	for (const row of rows) if (row.percent !== null && (!lowest || row.percent < lowest.percent!)) lowest = row;
	return {
		rows,
		lowest,
		stale,
		low: !stale && lowest !== undefined && lowest.percent! < 20,
		plan: quota.kind === "subscription" ? quota.plan : undefined,
	};
}

export type QuotaUnit = "day" | "hour" | "minute" | "second";

/** The largest unit that divides a window length exactly: 18 000 000 ms is `[5, "hour"]`. */
export function quotaSpan(ms: number): [number, QuotaUnit] {
	for (const [size, unit] of [
		[DAY, "day"],
		[3_600_000, "hour"],
		[60_000, "minute"],
		[1000, "second"],
	] as const) {
		if (ms % size === 0) return [ms / size, unit];
	}
	return [Math.ceil(ms / 1000), "second"];
}

/** Days, hours and minutes left, at minute precision and rounded up so a pending reset never reads as zero. */
export function quotaCountdown(ms: number): Array<[number, "day" | "hour" | "minute"]> {
	const minutes = Math.ceil(ms / 60_000);
	return (
		[
			[Math.floor(minutes / 1440), "day"],
			[Math.floor(minutes / 60) % 24, "hour"],
			[minutes % 60, "minute"],
		] as const
	).filter(([value]) => value) as Array<[number, "day" | "hour" | "minute"]>;
}

/** Narrow, locale-aware text for the parts of `quotaSpan` / `quotaCountdown`: `1天3小时28分钟`, `1d 3h 28m`. */
export function quotaDuration(parts: ReadonlyArray<readonly [number, QuotaUnit]>, locale: string): string {
	const numbers = parts.map(([value, unit]) =>
		new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "narrow" }).format(value),
	);
	return new Intl.ListFormat(locale, { type: "unit", style: "narrow" }).format(numbers);
}
