import { relativeTime } from "@neko-harness/core/session-display";
import { quotaCountdown, quotaDuration, quotaSpan } from "@neko-harness/gateway/client-session";
import { getLanguage, type Language } from "../language.ts";

/** zh → zh-CN, en → en-GB; every date shown in the UI goes through these helpers so locales never mix. */
export const LOCALES: Record<Language, string> = { zh: "zh-CN", en: "en-GB" };

/** Minute precision, rounded up so a pending reset never reads as zero: `3小时28分钟`, `3h 28m`. */
export function formatCountdown(ms: number, language: Language = getLanguage()): string {
	return quotaDuration(quotaCountdown(ms), LOCALES[language]);
}

/** A window length such as `5小时` / `5h`. */
export function formatSpan(ms: number, language: Language = getLanguage()): string {
	return quotaDuration([quotaSpan(ms)], LOCALES[language]);
}

/** The time of day for today, month, day and time for any other day. */
export function formatUpdated(ms: number, now: number = Date.now(), language: Language = getLanguage()): string {
	const date = new Date(ms);
	const locale = LOCALES[language];
	return date.toDateString() === new Date(now).toDateString()
		? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
		: date.toLocaleString(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function formatDateTime(ms: number, language: Language = getLanguage()): string {
	return new Date(ms).toLocaleString(LOCALES[language]);
}

export function formatDate(ms: number, language: Language = getLanguage()): string {
	return new Date(ms).toLocaleDateString(LOCALES[language]);
}

/** Relative time such as `5m` / `5 分钟前`; older than 30 days falls back to the absolute date. */
export function formatRelative(at: number, now: number, language: Language = getLanguage()): string {
	return relativeTime(at, now, language);
}
