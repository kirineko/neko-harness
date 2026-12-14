/** Browser-safe limits shared by the quota parsers, the gateway contract and the clients. */
export const QUOTA_PLANS = ["free", "plus", "pro", "team", "business", "enterprise", "edu"] as const;

/** Why the newest query produced no data. A closed set: nothing from the upstream response or the error text is kept. */
export const QUOTA_FAILURES = [
	"auth",
	"denied",
	"limited",
	"server",
	"proxy",
	"network",
	"timeout",
	"format",
	"expired",
	"unsupported",
] as const;

export type QuotaFailure = (typeof QUOTA_FAILURES)[number];

/** Where a user reads quota that this app cannot, for a login whose service has no usage API for it. */
export const QUOTA_USAGE_URLS: Readonly<Record<string, string>> = { openai: "https://chatgpt.com/settings/usage" };

/** Nominal lengths of the windows that clients give a name; a month is 28 to 31 days upstream. */
export const QUOTA_SPANS = { week: 7 * 86_400_000, month: 30 * 86_400_000 } as const;

export const QUOTA_LIMITS = {
	maxWindows: 8,
	maxWindowMs: 366 * 86_400_000,
	minResetAt: Date.UTC(2020, 0),
	maxResetAt: Date.UTC(2100, 0) - 1,
	requestTimeoutMs: 5_000,
	autoIntervalMs: 300_000,
	manualIntervalMs: 15_000,
};
