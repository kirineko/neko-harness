import type { ModelLoginId } from "./credential-providers.ts";
import type { ModelAuth } from "./model-auth.ts";
import { QUOTA_LIMITS, QUOTA_PLANS, QUOTA_SPANS, type QuotaFailure } from "./model-quota-limits.ts";
import { installedNetworkDispatcher } from "./network-dispatcher.ts";
import { classifyNetworkError } from "./network-proxy-error.ts";
import { routeFor } from "./network-proxy-plan.ts";

export type QuotaWindow = { durationMs: number | null; remainingPercent: number; resetAt?: number };

export type ModelQuota =
	| { kind: "subscription"; windows: QuotaWindow[]; plan?: string }
	| { kind: "usd"; limit: number | null; remaining: number | null; used?: number };

type Authorization = NonNullable<Awaited<ReturnType<ModelAuth["quotaAuthorization"]>>>;
export type Parser = (body: unknown) => ModelQuota | undefined;

export type QuotaResult =
	| { status: "ok"; quota: ModelQuota }
	| { status: "disabled" | "invalid" | "obsolete" }
	| { status: "unavailable"; reason: QuotaFailure }
	| { status: "limited"; retryAfterMs?: number };

function record(value: unknown): Record<string, unknown> | undefined {
	if (typeof value === "object" && value !== null && !Array.isArray(value)) return value as Record<string, unknown>;
}

function amount(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

function windowOf(durationMs: number | null, remainingPercent: number, resetAt?: number): QuotaWindow | undefined {
	if (
		durationMs !== null &&
		(!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > QUOTA_LIMITS.maxWindowMs)
	)
		return;
	if (!amount(remainingPercent) || remainingPercent > 100) return;
	const window: QuotaWindow = { durationMs, remainingPercent };
	if (resetAt !== undefined) {
		if (!Number.isSafeInteger(resetAt) || resetAt < QUOTA_LIMITS.minResetAt || resetAt > QUOTA_LIMITS.maxResetAt)
			return;
		window.resetAt = resetAt;
	}
	return window;
}

export function parseChatGPTQuota(body: unknown): ModelQuota | undefined {
	const data = record(body);
	const limits = record(data?.rate_limit);
	if (!limits) return;
	const windows: QuotaWindow[] = [];
	for (const raw of [limits.primary_window, limits.secondary_window]) {
		const w = record(raw);
		if (!w || !amount(w.used_percent) || !amount(w.limit_window_seconds)) continue;
		if (w.reset_at != null && !amount(w.reset_at)) continue;
		const window = windowOf(
			w.limit_window_seconds * 1000,
			100 - w.used_percent,
			w.reset_at == null ? undefined : w.reset_at * 1000,
		);
		if (window) windows.push(window);
	}
	if (!windows.length) return;
	const plan = data?.plan_type;
	const quota: ModelQuota = { kind: "subscription", windows };
	if (typeof plan === "string" && (QUOTA_PLANS as readonly string[]).includes(plan)) quota.plan = plan;
	return quota;
}

function numeric(value: unknown) {
	const n = typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
	return amount(n) ? n : undefined;
}

const kimiUnits = new Map([
	["TIME_UNIT_SECOND", 1000],
	["TIME_UNIT_MINUTE", 60000],
	["TIME_UNIT_HOUR", 3600000],
	["TIME_UNIT_DAY", 86400000],
]);

function timestamp(value: unknown) {
	const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
	return Number.isSafeInteger(at) && at >= QUOTA_LIMITS.minResetAt && at <= QUOTA_LIMITS.maxResetAt ? at : undefined;
}

/** The share left of a Kimi `{ limit, remaining | used }` count, in percent. */
function remainingShare(detail: Record<string, unknown> | undefined) {
	const limit = numeric(detail?.limit);
	if (!limit) return;
	const remaining = numeric(detail?.remaining);
	if (remaining !== undefined) return remaining <= limit ? (remaining * 100) / limit : undefined;
	const used = numeric(detail?.used);
	if (used !== undefined) return (Math.max(0, limit - used) * 100) / limit;
}

const kimiResetAt = (detail: Record<string, unknown> | undefined) =>
	timestamp(detail?.resetTime ?? detail?.reset_time ?? detail?.resetAt ?? detail?.reset_at);

/**
 * Kimi reports the same window in up to three places, and which of them an account gets has changed over time:
 * `limits[]` (the 5 hour burst, absolute counts), `usage` (the weekly count of older plans) and the `usages` map
 * (rounded used ratios per window, including the monthly pools). Exact counts win; the map fills what they lack.
 */
export function parseKimiQuota(body: unknown): ModelQuota | undefined {
	const data = record(body);
	const found = new Map<number, QuotaWindow>();
	function add(durationMs: number, percent: number | undefined, resetAt: number | undefined) {
		if (percent === undefined || found.has(durationMs)) return;
		const window = windowOf(durationMs, percent, resetAt);
		if (window) found.set(durationMs, window);
	}
	if (Array.isArray(data?.limits)) {
		for (const item of data.limits.slice(0, QUOTA_LIMITS.maxWindows)) {
			const row = record(item);
			const span = record(row?.window);
			const unit = typeof span?.timeUnit === "string" ? kimiUnits.get(span.timeUnit) : undefined;
			const duration = numeric(span?.duration);
			const detail = record(row?.detail) ?? row;
			if (unit && duration)
				add(duration * unit, remainingShare(detail), kimiResetAt(detail) ?? timestamp(span?.resetTime));
		}
	}
	const weekly = record(data?.usage);
	add(QUOTA_SPANS.week, remainingShare(weekly), kimiResetAt(weekly));
	let month: { percent: number; resetAt: number | undefined } | undefined;
	for (const [key, raw] of Object.entries(record(data?.usages) ?? {}).slice(0, 2 * QUOTA_LIMITS.maxWindows)) {
		const pool = record(raw);
		const ratio = numeric(pool?.used_ratio);
		if (ratio === undefined || ratio > 1) continue;
		const percent = Math.round((1 - ratio) * 1e6) / 1e4;
		const resetAt = timestamp(pool?.reset_time);
		const span = /^limit_(\d+)([hd])$/.exec(key);
		if (span) add(Number(span[1]) * (span[2] === "h" ? 3_600_000 : 86_400_000), percent, resetAt);
		// The total and the Code pool both gate requests, so the month shows whichever is closer to empty.
		else if ((key === "limit_month_total" || key === "limit_month_code") && (!month || percent < month.percent))
			month = { percent, resetAt };
	}
	if (month) add(QUOTA_SPANS.month, month.percent, month.resetAt);
	const windows = [...found.values()].sort((a, b) => (a.durationMs ?? Infinity) - (b.durationMs ?? Infinity));
	if (windows.length) return { kind: "subscription", windows: windows.slice(0, QUOTA_LIMITS.maxWindows) };
}

export function parseOpenRouterQuota(body: unknown): ModelQuota | undefined {
	const data = record(record(body)?.data);
	if (!data) return;
	const { limit, limit_remaining: remaining, usage } = data;
	const used = amount(usage) ? { used: usage } : {};
	if (limit === null && remaining === null) return { kind: "usd", limit, remaining, ...used };
	if (!amount(limit) || !amount(remaining) || remaining > limit) return;
	return { kind: "usd", limit, remaining, ...used };
}

const endpoints: Record<ModelLoginId, string> = {
	openai: "https://chatgpt.com/backend-api/wham/usage",
	"kimi-coding": "https://api.kimi.com/coding/v1/usages",
	openrouter: "https://openrouter.ai/api/v1/key",
};

// Allow-list of queried providers. All three were enabled before their per-provider billing check
// (docs/dev/model-login.md) was finished; delete an entry to switch that provider off.
export const verified: Partial<Record<ModelLoginId, Parser>> = {
	openai: parseChatGPTQuota,
	"kimi-coding": parseKimiQuota,
	openrouter: parseOpenRouterQuota,
};

async function boundedJson(response: Response): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) return;
	const bytes = new Uint8Array(64 * 1024);
	let offset = 0;
	try {
		for (;;) {
			const chunk = await reader.read();
			if (chunk.done) break;
			if (chunk.value.length > bytes.length - offset) {
				await reader.cancel();
				return;
			}
			bytes.set(chunk.value, offset);
			offset += chunk.value.length;
		}
	} finally {
		reader.releaseLock();
	}
	return JSON.parse(new TextDecoder().decode(bytes.subarray(0, offset)));
}

function httpFailure(status: number): QuotaFailure {
	if (status === 401) return "auth";
	return status >= 500 ? "server" : "denied";
}

function failureOf(error: unknown, url: string): QuotaFailure {
	if (error instanceof SyntaxError) return "format";
	if (error instanceof Error && error.name === "AbortError") return "timeout";
	const plan = installedNetworkDispatcher()?.plan;
	const { code, proxy } = classifyNetworkError(error, !!plan && routeFor(url, plan).route === "proxy");
	if (proxy) return "proxy";
	return code === "timeout" ? "timeout" : "network";
}

function retryAfter(value: string | null) {
	if (!value) return;
	const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
	return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined;
}

export function createQuotaReader(parsers: Partial<Record<ModelLoginId, Parser>> = verified) {
	return async (auth: Authorization, signal: AbortSignal): Promise<QuotaResult> => {
		const parse = parsers[auth.id];
		if (auth.id === "kimi-coding" && (process.env.KIMI_CODE_OAUTH_HOST || process.env.KIMI_OAUTH_HOST))
			return { status: "disabled" };
		if (!Object.hasOwn(endpoints, auth.id) || !parse) return { status: "disabled" };
		const url = endpoints[auth.id];
		// "Sign in with ChatGPT" tokens are issued for api.openai.com/v1 and carry no account id. wham/usage answers them
		// with 401 no_matching_rule however they are sent, so asking would only mislead the user into signing in again.
		if (auth.id === "openai" && !auth.accountId) return { status: "unavailable", reason: "unsupported" };
		try {
			if (!(await auth.isCurrent())) return { status: "obsolete" };
			const headers = new Headers({ Authorization: `Bearer ${auth.access}`, Accept: "application/json" });
			if (auth.id === "openai" && auth.accountId) headers.set("ChatGPT-Account-Id", auth.accountId);
			const response = await fetch(url, {
				method: "GET",
				headers,
				redirect: "error",
				signal: AbortSignal.any([signal, AbortSignal.timeout(QUOTA_LIMITS.requestTimeoutMs)]),
			});
			if (!response.ok) {
				await response.body?.cancel();
				const retryAfterMs = retryAfter(response.headers.get("retry-after"));
				if (response.status === 429 || retryAfterMs) return { status: "limited", retryAfterMs };
				return { status: "unavailable", reason: httpFailure(response.status) };
			}
			const body = await boundedJson(response);
			if (body === undefined) return { status: "invalid" };
			const quota = parse(body);
			if (!(await auth.isCurrent())) return { status: "obsolete" };
			return quota ? { status: "ok", quota } : { status: "invalid" };
		} catch (error) {
			return { status: "unavailable", reason: failureOf(error, url) };
		}
	};
}
