import { afterEach, expect, it } from "vitest";
import {
	formatCountdown,
	formatDate,
	formatDateTime,
	formatRelative,
	formatSpan,
	formatUpdated,
	LOCALES,
} from "../src/client/lib/i18n/format.ts";
import { languageStore } from "../src/client/lib/language.ts";

afterEach(() => languageStore().reset());

const AT = Date.UTC(2025, 2, 4, 15, 30, 0);

it("uses zh-CN for Chinese and en-GB for English", () => {
	expect(LOCALES).toEqual({ zh: "zh-CN", en: "en-GB" });
	expect(formatDateTime(AT, "zh")).toBe(new Date(AT).toLocaleString("zh-CN"));
	expect(formatDateTime(AT, "en")).toBe(new Date(AT).toLocaleString("en-GB"));
	expect(formatDate(AT, "zh")).toBe(new Date(AT).toLocaleDateString("zh-CN"));
	expect(formatDate(AT, "en")).toBe(new Date(AT).toLocaleDateString("en-GB"));
});

it("never mixes locales: the two languages render differently and en-GB is day first", () => {
	const noon = new Date(2025, 2, 4, 12, 0, 0).getTime();
	expect(formatDate(noon, "zh")).not.toBe(formatDate(noon, "en"));
	expect(formatDate(noon, "en")).toBe("04/03/2025");
	expect(formatDate(noon, "zh")).toMatch(/^2025\/3\/4$/);
	expect(formatDateTime(noon, "zh")).not.toMatch(/[ap]m/i);
});

it("follows the current language when none is passed", () => {
	expect(formatDate(AT)).toBe(formatDate(AT, "zh"));
	languageStore().set("en");
	expect(formatDate(AT)).toBe(formatDate(AT, "en"));
	expect(formatDateTime(AT)).toBe(formatDateTime(AT, "en"));
});

it("renders a countdown in the language's own units, rounding up to the minute", () => {
	const minute = 60_000;
	expect(formatCountdown(1, "zh")).toBe("1分钟");
	expect(formatCountdown(1, "en")).toBe("1m");
	expect(formatCountdown(61 * minute, "zh")).toBe("1小时1分钟");
	expect(formatCountdown(61 * minute, "en")).toBe("1h 1m");
	expect(formatCountdown((26 * 60 + 5) * minute, "zh")).toBe("1天2小时5分钟");
	expect(formatCountdown((26 * 60 + 5) * minute, "en")).toBe("1d 2h 5m");
	expect(formatCountdown(24 * 60 * minute, "en")).toBe("1d");
	languageStore().set("en");
	expect(formatCountdown(5 * minute)).toBe("5m");
});

it("formats a window length and the update time in the language's own style", () => {
	expect(formatSpan(5 * 3_600_000, "zh")).toBe("5小时");
	expect(formatSpan(5 * 3_600_000, "en")).toBe("5h");
	expect(formatSpan(3 * 86_400_000, "zh")).toBe("3天");
	const noon = new Date(2025, 2, 4, 12, 5, 0).getTime();
	const sameDay = new Date(2025, 2, 4, 23, 59, 0).getTime();
	expect(formatUpdated(noon, sameDay, "en")).toBe("12:05");
	expect(formatUpdated(noon, sameDay, "zh")).toBe("12:05");
	expect(formatUpdated(noon, sameDay + 60_000, "en")).toBe("04/03, 12:05");
	expect(formatUpdated(noon, sameDay + 60_000, "zh")).toBe("3/4 12:05");
});

it("renders relative time per language and falls back to an absolute date after 30 days", () => {
	const now = Date.UTC(2025, 5, 1, 12, 0, 0);
	const minute = 60_000;
	expect(formatRelative(now - 10_000, now, "zh")).toBe("刚刚");
	expect(formatRelative(now - 10_000, now, "en")).toBe("now");
	expect(formatRelative(now - 5 * minute, now, "zh")).toBe("5 分钟前");
	expect(formatRelative(now - 5 * minute, now, "en")).toBe("5m");
	expect(formatRelative(now - 3 * 60 * minute, now, "zh")).toBe("3 小时前");
	expect(formatRelative(now - 3 * 60 * minute, now, "en")).toBe("3h");
	expect(formatRelative(now - 2 * 24 * 60 * minute, now, "zh")).toBe("2 天前");
	expect(formatRelative(now - 2 * 24 * 60 * minute, now, "en")).toBe("2d");
	const old = now - 40 * 24 * 60 * minute;
	expect(formatRelative(old, now, "zh")).toBe(formatDate(old, "zh"));
	expect(formatRelative(old, now, "en")).toBe(formatDate(old, "en"));
	languageStore().set("en");
	expect(formatRelative(now - 5 * minute, now)).toBe("5m");
});
