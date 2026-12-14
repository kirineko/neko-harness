import { afterEach, expect, it, vi } from "vitest";
import {
	createQuotaReader,
	parseChatGPTQuota,
	parseKimiQuota,
	parseOpenRouterQuota,
	verified,
} from "../src/model-quota.ts";

afterEach(() => {
	vi.restoreAllMocks();
});

it("projects only known ChatGPT plans and converts window and reset seconds to milliseconds", () => {
	const primary = { used_percent: 28, limit_window_seconds: 18000, reset_at: 1800000000 };
	const rate_limit = { primary_window: primary, secondary_window: { used_percent: 100, limit_window_seconds: 604800 } };
	const quota = parseChatGPTQuota({ plan_type: "plus", rate_limit });
	expect(quota).toEqual({
		kind: "subscription",
		plan: "plus",
		windows: [
			{ durationMs: 18000000, remainingPercent: 72, resetAt: 1800000000000 },
			{ durationMs: 604800000, remainingPercent: 0 },
		],
	});
	expect(parseChatGPTQuota({ plan_type: "private", rate_limit })).not.toHaveProperty("plan");
	for (const invalid of [{ used_percent: 101 }, { limit_window_seconds: 0 }, { reset_at: 1800000000000 }]) {
		expect(parseChatGPTQuota({ rate_limit: { primary_window: { ...primary, ...invalid } } })).toBeUndefined();
	}
	expect(parseChatGPTQuota({})).toBeUndefined();
});

const kimiLimit = {
	window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" },
	detail: { limit: "100", remaining: "43", resetTime: "2026-07-18T05:43:35Z" },
};

const fiveHours = { durationMs: 18_000_000, remainingPercent: 43, resetAt: Date.parse("2026-07-18T05:43:35Z") };

const windowsOf = (quota: ReturnType<typeof parseKimiQuota>) =>
	quota?.kind === "subscription" ? quota.windows : undefined;

const week = 604_800_000;
const month = 2_592_000_000;

it("reads the Kimi burst window from limits[] and the weekly count of older plans from usage", () => {
	expect(parseKimiQuota({ limits: [kimiLimit] })).toEqual({ kind: "subscription", windows: [fiveHours] });
	const usage = { limit: "100", used: "26", remaining: "74", resetTime: "2026-08-11T15:53:05.519605Z" };
	expect(parseKimiQuota({ limits: [kimiLimit], usage })).toEqual({
		kind: "subscription",
		windows: [fiveHours, { durationMs: week, remainingPercent: 74, resetAt: Date.parse(usage.resetTime) }],
	});
	// Either count works, an overrun is empty rather than invalid, and a limit without a nested detail is read as one.
	const only = (detail: object) => windowsOf(parseKimiQuota({ usage: detail }))?.[0]?.remainingPercent;
	expect(only({ limit: 200, used: 50 })).toBe(75);
	expect(only({ limit: 100, used: 130 })).toBe(0);
	expect(only({ limit: 100, used: 5, remaining: 90 })).toBe(90);
	expect(windowsOf(parseKimiQuota({ limits: [{ window: kimiLimit.window, ...kimiLimit.detail }] }))).toEqual([
		fiveHours,
	]);
	expect(
		parseKimiQuota({ limits: [{ ...kimiLimit, detail: { remaining: 1 } }], usage: { limit: "0", remaining: "0" } }),
	).toBe(undefined);
	expect(only({ limit: 100, remaining: 101 })).toBeUndefined();
});

it("adds the monthly pool and any missing window from the ratio-based usages map", () => {
	const usages = {
		limit_5h: { used_ratio: 0.4372, reset_time: "2026-09-23T06:47:08Z" },
		limit_month_total: { used_ratio: 0.7877, reset_time: "2026-10-17T00:00:00Z" },
		limit_month_code: { used_ratio: 0.7877, reset_time: "2026-10-17T00:00:00Z" },
	};
	const limits = [
		{ ...kimiLimit, detail: { limit: "100", used: "44", remaining: "56", resetTime: "2026-09-23T06:47:09.122865Z" } },
	];
	const quota = parseKimiQuota({ limits, usages });
	expect(quota?.kind === "subscription" && quota.windows.map((w) => w.durationMs)).toEqual([18_000_000, month]);
	expect(quota?.kind === "subscription" && quota.windows[0]).toMatchObject({ remainingPercent: 56 });
	expect(quota?.kind === "subscription" && quota.windows[1]?.remainingPercent).toBeCloseTo(21.23, 2);
	expect(quota?.kind === "subscription" && quota.windows[1]?.resetAt).toBe(Date.parse("2026-10-17T00:00:00Z"));

	// Ratios stand in only for windows with no exact count, and the month shows the pool closer to empty.
	const weekly = { limit: "100", remaining: "74", resetTime: "2026-11-09T00:35:36Z" };
	const mixed = parseKimiQuota({
		usage: weekly,
		usages: {
			limit_5h: usages.limit_5h,
			limit_7d: { used_ratio: 0.5, reset_time: "2026-11-09T00:35:36Z" },
			limit_month_total: { used_ratio: 0.0795, reset_time: "2026-10-22T00:00:00Z" },
			limit_month_code: { used_ratio: 0.9, reset_time: "2026-10-23T00:00:00Z" },
		},
	});
	expect(
		mixed?.kind === "subscription" && mixed.windows.map((w) => [w.durationMs, Math.round(w.remainingPercent)]),
	).toEqual([
		[18_000_000, 56],
		[week, 74],
		[month, 10],
	]);
	expect(mixed?.kind === "subscription" && mixed.windows[2]?.resetAt).toBe(Date.parse("2026-10-23T00:00:00Z"));

	for (const used_ratio of [1.5, -1, "x", null]) {
		expect(parseKimiQuota({ usages: { limit_5h: { used_ratio }, limit_month_total: { used_ratio } } })).toBeUndefined();
	}
	expect(parseKimiQuota({ usages: { limit_year: { used_ratio: 0.1 }, booster: { used_ratio: 0.1 } } })).toBeUndefined();
	// A reset time outside the accepted range loses only the reset, not the window.
	expect(parseKimiQuota({ usages: { limit_5h: { used_ratio: 0.25, reset_time: "1999-01-01T00:00:00Z" } } })).toEqual({
		kind: "subscription",
		windows: [{ durationMs: 18_000_000, remainingPercent: 75 }],
	});
});

it("never retries Kimi across regions and skips an overridden OAuth host", async () => {
	const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("region mismatch", { status: 403 }));
	const read = createQuotaReader({ "kimi-coding": parseKimiQuota });
	const kimi = { ...auth, id: "kimi-coding" as const };
	try {
		vi.stubEnv("KIMI_OAUTH_HOST", undefined);
		vi.stubEnv("KIMI_CODE_OAUTH_HOST", undefined);
		expect(await read(kimi, signal)).toEqual({ status: "unavailable", reason: "denied" });
		vi.stubEnv("KIMI_CODE_OAUTH_HOST", "https://other.invalid");
		expect(await read(kimi, signal)).toEqual({ status: "disabled" });
		expect(request).toHaveBeenCalledTimes(1);
		expect(request.mock.calls[0]?.[0]).toBe("https://api.kimi.com/coding/v1/usages");
	} finally {
		vi.unstubAllEnvs();
	}
});

it("keeps OpenRouter key budgets separate from account credits and labels", () => {
	const data = { limit: 20, limit_remaining: 15, usage: 5, label: "private", credits: 999 };
	expect(parseOpenRouterQuota({ data })).toEqual({ kind: "usd", limit: 20, remaining: 15, used: 5 });
	expect(parseOpenRouterQuota({ data: { ...data, limit_remaining: 0 } })).toMatchObject({ remaining: 0 });
	expect(parseOpenRouterQuota({ data: { limit: null, limit_remaining: null } })).toEqual({
		kind: "usd",
		limit: null,
		remaining: null,
	});
	for (const invalid of [{ limit: 20 }, { limit: null }, { limit: 10, limit_remaining: 11 }, { usage: 5 }]) {
		expect(parseOpenRouterQuota({ data: invalid })).toBeUndefined();
	}
});

const auth = {
	id: "openai",
	access: "fixture",
	accountId: "fixture-account",
	isCurrent: async () => true,
} as const;

const signal = new AbortController().signal;

it("queries only the three allow-listed providers and keeps every other id offline", async () => {
	expect(verified).toEqual({
		openai: parseChatGPTQuota,
		"kimi-coding": parseKimiQuota,
		openrouter: parseOpenRouterQuota,
	});
	const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error());
	expect(await createQuotaReader()({ ...auth, id: "deepseek" as "openai" }, signal)).toEqual({ status: "disabled" });
	expect(request).not.toHaveBeenCalled();
});

it("does not query Kimi when a custom OAuth host is configured", async () => {
	vi.stubEnv("KIMI_CODE_OAUTH_HOST", "https://oauth.internal.invalid");
	const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error());
	expect(await createQuotaReader()({ ...auth, id: "kimi-coding" }, signal)).toEqual({ status: "disabled" });
	expect(request).not.toHaveBeenCalled();
	vi.unstubAllEnvs();
});

it("sends only a fixed statistics GET and rejects redirects and oversized bodies", async () => {
	const request = vi
		.spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(Response.redirect("https://other.invalid", 302))
		.mockResolvedValueOnce(new Response(`${" ".repeat(65536)}{}`));
	const parse = vi.fn(() => undefined);
	const read = createQuotaReader({ openai: parse });
	expect(await read(auth, signal)).toEqual({ status: "unavailable", reason: "denied" });
	expect(await read(auth, signal)).toEqual({ status: "invalid" });
	expect(request).toHaveBeenCalledTimes(2);
	for (const [url, init] of request.mock.calls) {
		expect(url).toBe("https://chatgpt.com/backend-api/wham/usage");
		expect(init).toMatchObject({ method: "GET", redirect: "error" });
		expect(init?.body).toBeUndefined();
	}
	expect(parse).not.toHaveBeenCalled();
});

it("does not ask ChatGPT about a Sign in with ChatGPT login, which has no account id and no usage API", async () => {
	const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
	const read = createQuotaReader({ openai: () => ({ kind: "usd", limit: null, remaining: null }) });
	expect(await read({ ...auth, accountId: undefined }, signal)).toEqual({
		status: "unavailable",
		reason: "unsupported",
	});
	expect(request).not.toHaveBeenCalled();
	await read(auth, signal);
	expect(new Headers(request.mock.calls[0]?.[1]?.headers).get("chatgpt-account-id")).toBe("fixture-account");
});

it("returns only the retry interval or a generic failure", async () => {
	vi.spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(new Response("private", { status: 429, headers: { "retry-after": "900" } }))
		.mockRejectedValueOnce(new Error("private"));
	const read = createQuotaReader({ openai: () => undefined });
	expect(await read(auth, signal)).toEqual({ status: "limited", retryAfterMs: 900000 });
	expect(await read(auth, signal)).toEqual({ status: "unavailable", reason: "network" });
});

it("tells apart a rejected login, a refusal, a server fault, a timeout and an unreadable body", async () => {
	const request = vi.spyOn(globalThis, "fetch");
	const read = createQuotaReader({ openai: () => ({ kind: "usd", limit: null, remaining: null }) });
	const outcomes: Array<[Response | Error, unknown]> = [
		[new Response("private", { status: 401 }), { status: "unavailable", reason: "auth" }],
		[new Response("private", { status: 403 }), { status: "unavailable", reason: "denied" }],
		[new Response("private", { status: 404 }), { status: "unavailable", reason: "denied" }],
		[new Response("private", { status: 503 }), { status: "unavailable", reason: "server" }],
		[new Response("<html>challenge</html>"), { status: "unavailable", reason: "format" }],
		[new DOMException("private", "TimeoutError"), { status: "unavailable", reason: "timeout" }],
		[new DOMException("private", "AbortError"), { status: "unavailable", reason: "timeout" }],
		[
			new TypeError("fetch failed", { cause: Object.assign(new Error("private"), { code: "ENOTFOUND" }) }),
			{ status: "unavailable", reason: "network" },
		],
		[new Response("{}"), { status: "ok", quota: { kind: "usd", limit: null, remaining: null } }],
	];
	for (const [response] of outcomes) {
		if (response instanceof Response) request.mockResolvedValueOnce(response);
		else request.mockRejectedValueOnce(response);
	}
	for (const [, expected] of outcomes) expect(await read(auth, signal)).toEqual(expected);
});
