import { expect, it } from "vitest";
import { type QuotaEntry, quotaCountdown, quotaDisplay, quotaDuration, quotaSpan } from "../src/client-session.ts";

it("uses unrounded remaining fractions and suppresses stale warnings", () => {
	const entry: QuotaEntry = {
		updatedAt: 0,
		quota: { kind: "subscription", windows: [{ durationMs: 18000000, remainingPercent: 20 }] },
	};
	expect(quotaDisplay(undefined, 0)).toBeUndefined();
	expect(quotaDisplay(entry, 0)).toMatchObject({
		low: false,
		lowest: { scope: "span", durationMs: 18000000, short: "20%" },
	});
	const low: QuotaEntry = {
		updatedAt: 0,
		quota: { kind: "subscription", windows: [{ durationMs: null, remainingPercent: 19.999, resetAt: 1000 }] },
	};
	expect(quotaDisplay(low, 999)?.low).toBe(true);
	expect(quotaDisplay(low, 1000)).toMatchObject({ low: false, stale: true });
	expect(quotaDisplay({ ...low, failed: true }, 0)?.low).toBe(false);
	expect(quotaDisplay(entry, 300000)?.stale).toBe(true);
});

it("names the weekly and monthly windows and keeps any other length as a span", () => {
	const day = 86_400_000;
	const entry: QuotaEntry = {
		updatedAt: 0,
		quota: {
			kind: "subscription",
			windows: [
				{ durationMs: 18_000_000, remainingPercent: 56 },
				{ durationMs: 7 * day, remainingPercent: 74.04, resetAt: 5 },
				{ durationMs: 30 * day, remainingPercent: 0.04 },
				{ durationMs: 28 * day, remainingPercent: 100 },
				{ durationMs: 31 * day, remainingPercent: 100 },
				{ durationMs: 3 * day, remainingPercent: 100 },
				{ durationMs: null, remainingPercent: 100 },
			],
		},
	};
	const display = quotaDisplay(entry, 0);
	expect(display?.rows.map((row) => row.scope)).toEqual(["span", "week", "month", "month", "month", "span", "total"]);
	expect(display?.rows.map((row) => row.value)).toEqual(["56%", "74%", "<0.1%", "100%", "100%", "100%", "100%"]);
	expect(display?.rows[1]).toMatchObject({ percent: 74.04, resetAt: 5 });
	expect(display?.lowest).toMatchObject({ scope: "month", value: "<0.1%" });
});

it("distinguishes a zero budget from no key limit", () => {
	const budget = (limit: number | null, remaining: number | null) =>
		quotaDisplay({ updatedAt: 0, quota: { kind: "usd", limit, remaining } }, 0);
	expect(budget(20, 0)).toMatchObject({ low: true, lowest: { scope: "usd", short: "$0.00", percent: 0 } });
	expect(budget(20, 4)).toMatchObject({ low: false, lowest: { short: "$4.00", value: "$4.00 / $20.00", percent: 20 } });
	expect(budget(0, 0)?.lowest?.percent).toBe(0);
	expect(budget(null, null)).toMatchObject({
		low: false,
		lowest: undefined,
		rows: [{ scope: "unlimited", percent: null }],
	});
});

it("splits window lengths and countdowns into units each client formats in its own language", () => {
	expect(quotaSpan(18_000_000)).toEqual([5, "hour"]);
	expect(quotaSpan(7 * 86_400_000)).toEqual([7, "day"]);
	expect(quotaSpan(90 * 60_000)).toEqual([90, "minute"]);
	expect(quotaSpan(1500)).toEqual([2, "second"]);
	expect(quotaCountdown(0)).toEqual([]);
	expect(quotaCountdown(1)).toEqual([[1, "minute"]]);
	expect(quotaCountdown(86_400_000 + 3 * 3_600_000 + 28 * 60_000 - 1)).toEqual([
		[1, "day"],
		[3, "hour"],
		[28, "minute"],
	]);
	const parts = quotaCountdown(86_400_000 + 3 * 3_600_000 + 28 * 60_000);
	expect(quotaDuration(parts, "zh-CN")).toBe("1天3小时28分钟");
	expect(quotaDuration(parts, "en-GB")).toBe("1d 3h 28m");
	expect(quotaDuration([[5, "hour"]], "zh-CN")).toBe("5小时");
});
