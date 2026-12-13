import type { ChatView, CredentialStatus, QuotaEntry } from "@neko-harness/core";
import { QUOTA_USAGE_URLS } from "@neko-harness/core/model-quota-limits";
import { type QuotaRow, quotaDisplay } from "@neko-harness/gateway/client-session";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { appActions } from "../lib/bootstrap";
import { formatCountdown, formatSpan, formatUpdated } from "../lib/i18n/format.ts";
import { type Translate, useT } from "../lib/i18n/index.ts";
import { getState, useNekoState } from "../lib/store.ts";
import { sourceButton } from "./credential-source-card.tsx";

function authorized(status?: CredentialStatus) {
	return status?.mode === "oauth" && status.oauthConfigured && status.source === "oauth";
}

export function requestQuota(provider?: string, manual = false) {
	const { phase, credentials } = getState();
	if (
		provider &&
		phase === "ready" &&
		document.visibilityState === "visible" &&
		authorized(credentials?.statuses[provider])
	) {
		appActions.requestQuota(provider, manual);
	}
}

/**
 * Only a new panel or a change of target is a hint, never a search, auth push or clock tick. A panel can mount before
 * the connection is ready or while the page is hidden, so that hint waits for it instead of being spent.
 */
export function usePanelQuota(provider: string | null) {
	const { phase } = useNekoState();
	const hinted = useRef<string | null>(null);
	useEffect(() => {
		if (!provider) {
			hinted.current = null;
			return;
		}
		if (hinted.current === provider || phase !== "ready") return;
		const hint = () => {
			hinted.current = provider;
			requestQuota(provider);
		};
		if (document.visibilityState === "visible") {
			hint();
			return;
		}
		const onVisible = () => {
			if (document.visibilityState !== "visible") return;
			document.removeEventListener("visibilitychange", onVisible);
			hint();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => document.removeEventListener("visibilitychange", onVisible);
	}, [provider, phase]);
}

/** Mounted by the foreground session only. The first snapshot (including reconnect) is a baseline. */
export function useTurnQuota(view: ChatView | null) {
	const provider = view?.agent.model?.provider;
	const busy = view?.busy;
	const previous = useRef({ provider, busy });
	useEffect(() => {
		const before = previous.current;
		previous.current = { provider, busy };
		if (before.provider && (before.provider !== provider || (before.busy && !busy))) requestQuota(provider);
	}, [provider, busy]);
}

function useQuota(provider?: string) {
	const { credentials, quota } = useNekoState();
	const entry = provider && authorized(credentials?.statuses[provider]) ? quota?.items[provider] : undefined;
	const [, tick] = useState(0);
	const timed = !!entry?.quota;
	useEffect(() => {
		if (!timed) return;
		const timer = setInterval(() => tick((n) => n + 1), 1000);
		return () => clearInterval(timer);
	}, [timed]);
	const now = Date.now();
	return { entry, now, display: entry && quotaDisplay(entry, now) };
}

type Snapshot = ReturnType<typeof useQuota>;

function rowName(row: QuotaRow, t: Translate) {
	switch (row.scope) {
		case "week":
			return t("quota.window.week");
		case "month":
			return t("quota.window.month");
		case "usd":
		case "unlimited":
			return t("quota.window.usd");
		default:
			return row.durationMs === null ? t("quota.window.total") : formatSpan(row.durationMs);
	}
}

const rowValue = (row: QuotaRow, t: Translate) => (row.scope === "unlimited" ? t("quota.unlimited") : row.value);
const isLow = (row: QuotaRow) => row.percent !== null && row.percent < 20;

function rowReset(row: QuotaRow, now: number, t: Translate) {
	if (row.resetAt === undefined) return "";
	return row.resetAt > now ? t("quota.reset", { time: formatCountdown(row.resetAt - now) }) : t("quota.passed");
}

function failure(entry: QuotaEntry, t: Translate) {
	if (entry.busy) return t("quota.busy");
	if (!entry.failed) return "";
	return entry.reason ? t(`quota.failed.${entry.reason}`) : t("quota.failed");
}

function QuotaRowItem({ row, side, now, t }: { row: QuotaRow; side: string; now: number; t: Translate }) {
	const low = isLow(row);
	const reset = side || rowReset(row, now, t);
	return (
		<li className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
			<span className="w-16 shrink-0 text-ink-600">{rowName(row, t)}</span>
			{row.percent !== null && (
				<span aria-hidden className="h-1.5 min-w-16 flex-1 basis-24 overflow-hidden rounded-full bg-tianyi-200/70">
					<span
						className={`block h-full rounded-full ${low ? "bg-sakura-600" : "bg-tianyi-500"}`}
						style={{ width: `${Math.min(100, Math.max(0, row.percent))}%` }}
					/>
				</span>
			)}
			<span className={`min-w-10 text-right font-semibold tabular-nums ${low ? "text-sakura-800" : "text-ink-800"}`}>
				{rowValue(row, t)}
			</span>
			{reset && <span className="ml-auto tabular-nums text-ink-500">{reset}</span>}
		</li>
	);
}

export function QuotaCard({ provider }: { provider: string }) {
	const { entry, now, display } = useQuota(provider);
	const t = useT();
	if (!entry) return null;
	const refreshing = !!entry.refreshing;
	const note = failure(entry, t);
	const refresh = (
		<button
			type="button"
			className={`ml-auto ${sourceButton}`}
			aria-busy={refreshing}
			disabled={refreshing}
			aria-label={refreshing ? t("quota.refreshing") : t("quota.refresh")}
			onClick={() => requestQuota(provider, true)}
		>
			{t("quota.refresh")}
		</button>
	);
	if (!display) {
		const usageUrl = entry.reason === "unsupported" ? QUOTA_USAGE_URLS[provider] : undefined;
		return (
			<div className="flex flex-wrap items-center gap-2 border-t border-tianyi-200 pt-2 text-xs text-ink-700">
				<output className="block min-w-0 [overflow-wrap:anywhere]">
					{note || (refreshing ? t("quota.refreshing") : "")}
				</output>
				{usageUrl ? (
					<a
						href={usageUrl}
						target="_blank"
						rel="noreferrer"
						className="focus-neko ml-auto inline-block rounded text-sakura-700"
					>
						{t("quota.usageLink")}
					</a>
				) : (
					refresh
				)}
			</div>
		);
	}
	const used = entry.quota?.kind === "usd" ? entry.quota.used : undefined;
	return (
		<section aria-label={t("quota.title")} className="border-t border-tianyi-200 pt-2.5 text-xs text-ink-700">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<span className="font-semibold text-ink-800">{t("quota.title")}</span>
				{display.plan && (
					<span className="rounded-full bg-tianyi-100 px-2 py-0.5 font-medium capitalize text-tianyi-800">
						{display.plan}
					</span>
				)}
				{display.stale && (
					<span className="rounded-full bg-sakura-100 px-2 py-0.5 text-sakura-800">{t("quota.stale")}</span>
				)}
				{refresh}
			</div>
			<ul className={`mt-2 grid gap-1.5 ${display.stale ? "opacity-70" : ""}`}>
				{display.rows.map((row) => (
					<QuotaRowItem
						key={`${row.scope}:${row.durationMs}`}
						row={row}
						side={row.scope === "usd" && used !== undefined ? t("quota.used", { value: `$${used.toFixed(2)}` }) : ""}
						now={now}
						t={t}
					/>
				))}
			</ul>
			{(entry.updatedAt !== undefined || note) && (
				<p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink-500">
					{entry.updatedAt !== undefined && (
						<span>{t("quota.updated", { time: formatUpdated(entry.updatedAt, now) })}</span>
					)}
					{note && <output className="text-sakura-800">{note}</output>}
				</p>
			)}
		</section>
	);
}

function summary({ display }: Snapshot, t: Translate) {
	if (!display || display.stale) return "";
	if (display.rows[0]?.scope === "unlimited") return t("quota.unlimited");
	const row = display.lowest;
	if (!row) return "";
	return row.scope === "usd"
		? t("quota.keyLeft", { value: row.short })
		: t("quota.leftOf", { name: rowName(row, t), value: row.short });
}

/** Zero intrinsic width: only use space the name, actions and status did not need. */
export function SpareSummary({ text, className = "" }: { text: string; className?: string }) {
	const ref = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		const node = ref.current;
		if (!text || !node || typeof ResizeObserver === "undefined") return;
		const content = node.firstElementChild as HTMLElement;
		const observer = new ResizeObserver(() => {
			node.style.visibility = content.offsetWidth <= node.clientWidth ? "visible" : "hidden";
		});
		observer.observe(node);
		observer.observe(content);
		return () => observer.disconnect();
	}, [text]);
	return text ? (
		<span
			className={`invisible flex [contain:inline-size] min-w-0 flex-1 justify-end overflow-hidden text-xs ${className}`}
			ref={ref}
		>
			<span className="shrink-0 whitespace-nowrap px-1">{text}</span>
		</span>
	) : null;
}

/** One compact line per window for the chat usage popup: failures and update times belong to the settings card. */
export function useUsageQuota(provider?: string) {
	const snapshot = useQuota(provider);
	const t = useT();
	const { display, now } = snapshot;
	const detail = display && (
		<span className="grid grid-cols-[auto_auto_auto] justify-start gap-x-2.5 gap-y-0.5 tabular-nums">
			{display.rows.map((row) => (
				<Fragment key={`${row.scope}:${row.durationMs}`}>
					<span className="text-ink-500">{rowName(row, t)}</span>{" "}
					<span className={`text-right font-semibold ${isLow(row) ? "text-sakura-800" : "text-ink-800"}`}>
						{rowValue(row, t)}
					</span>{" "}
					<span className="text-ink-500">
						{row.resetAt !== undefined && row.resetAt > now ? rowReset(row, now, t) : ""}
					</span>{" "}
				</Fragment>
			))}
			{display.stale && <span className="col-span-3 text-ink-500">{t("quota.stale")}</span>}
		</span>
	);
	return { detail: detail || null, warning: display?.low ? summary(snapshot, t) : "" };
}
