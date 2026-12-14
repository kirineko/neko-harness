import { ProcessTerminal } from "@earendil-works/pi-tui";
import type { ChatView } from "@neko-harness/core";
import { QUOTA_USAGE_URLS } from "@neko-harness/core/model-quota-limits";
import type { NekoCredentialState, NekoGatewayClient } from "@neko-harness/gateway";
import {
	type QuotaEntry,
	type QuotaRow,
	type QuotaState,
	quotaCountdown,
	quotaDisplay,
	quotaDuration,
	quotaSpan,
} from "@neko-harness/gateway/client-session";
import { dateLocale, formatDateTime } from "./i18n/format.ts";
import { getLanguage, t } from "./i18n/index.ts";
import { theme } from "./theme/index.ts";

// TuiAltScreen enables focus reports and consumes them before application input listeners.
export class FocusTerminal extends ProcessTerminal {
	foreground = true;

	override start(onInput: (data: string) => void, onResize: () => void) {
		super.start((data) => {
			if (data === "\x1b[O") this.foreground = false;
			if (data === "\x1b[I") this.foreground = true;
			onInput(data);
		}, onResize);
	}
}

type Activity = Pick<ChatView, "agent" | "busy">;

export class QuotaView {
	#items: QuotaState["items"] = {};
	readonly #client: NekoGatewayClient["modelQuota"];
	readonly #credentials: () => NekoCredentialState | undefined;
	readonly #visible: () => boolean;

	constructor(
		client: NekoGatewayClient["modelQuota"],
		credentials: () => NekoCredentialState | undefined,
		visible: () => boolean,
	) {
		this.#client = client;
		this.#credentials = credentials;
		this.#visible = visible;
	}

	subscribe(changed: () => void) {
		const stop = this.#client?.subscribe(({ items }) => {
			this.#items = items;
			changed();
		});
		return () => {
			stop?.();
			this.#items = {};
		};
	}

	#authorized(provider: string) {
		const status = this.#credentials()?.statuses[provider];
		return status?.mode === "oauth" && status.oauthConfigured;
	}

	entry(provider: string | undefined) {
		return provider && this.#authorized(provider) ? this.#items[provider] : undefined;
	}

	request(provider: string | undefined, manual = false) {
		if (!this.#client || !provider || !this.#visible() || !this.#authorized(provider)) return;
		const entry = this.#items[provider];
		const display = quotaDisplay(entry, Date.now());
		if (entry?.refreshing || (!manual && display && !display.stale)) return;
		this.#client.request(provider, manual);
	}

	// Only compare live snapshots of the attached main session, not synthetic redraws or disconnects.
	activity(previous: Activity, next: Activity) {
		const provider = next.agent.model?.provider;
		if (provider !== previous.agent.model?.provider || (previous.busy && !next.busy)) this.request(provider);
	}
}

function rowName(row: QuotaRow) {
	switch (row.scope) {
		case "week":
			return t("quota.week");
		case "month":
			return t("quota.month");
		case "usd":
		case "unlimited":
			return t("quota.usd");
		default:
			return row.durationMs === null
				? t("quota.total")
				: quotaDuration([quotaSpan(row.durationMs)], dateLocale(getLanguage()));
	}
}

export function quotaSummaries(entry: QuotaEntry | undefined) {
	const display = quotaDisplay(entry, Date.now());
	if (!display || display.stale) return [];
	const row = display.lowest;
	if (display.rows[0]?.scope === "unlimited") return [t("quota.unlimited")];
	if (!row) return [];
	if (row.scope === "usd") return [`${t("quota.usd")} · ${row.value}`, `${t("action.key")} ${row.value}`];
	const compact = `${rowName(row)} ${row.short}`;
	return [t("quota.leftOf", { name: rowName(row), value: row.short }), compact];
}

export function quotaDetails(entry: QuotaEntry, now: number, provider?: string) {
	const display = quotaDisplay(entry, now);
	const usageUrl = provider && entry.reason === "unsupported" ? QUOTA_USAGE_URLS[provider] : undefined;
	if (usageUrl) return [theme.muted(t("quota.failed.unsupported")), t("quota.usageLink", { url: usageUrl })];
	const status = entry.refreshing ? t("quota.refreshing") : entry.busy ? t("quota.busy") : "";
	const rows = [[t("quota.refresh"), status].filter(Boolean).join(" · ")];
	const failure = entry.failed ? (entry.reason ? t(`quota.failed.${entry.reason}`) : t("quota.unavailable")) : "";
	if (!display) {
		if (!status) rows.push(theme.muted(failure || t("quota.unavailable")));
		return rows;
	}
	const meta = [
		display.stale ? t("quota.stale") : "",
		display.plan,
		entry.updatedAt !== undefined ? t("quota.updated", { time: formatDateTime(entry.updatedAt) }) : "",
	];
	rows.push(theme.muted(meta.filter(Boolean).join(" · ")));
	if (failure) rows.push(theme.warning(failure));
	for (const row of display.rows) {
		if (row.scope === "unlimited") {
			rows.push(t("quota.unlimited"));
			continue;
		}
		const { resetAt } = row;
		const reset =
			resetAt === undefined
				? ""
				: resetAt <= now
					? t("quota.passed")
					: t("quota.reset", { time: quotaDuration(quotaCountdown(resetAt - now), dateLocale(getLanguage())) });
		rows.push([`${rowName(row)} · ${t("quota.left")} ${row.value}`, reset].filter(Boolean).join(" · "));
	}
	return rows;
}
