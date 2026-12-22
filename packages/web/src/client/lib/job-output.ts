import type { JobLike } from "@neko-harness/core/job-summary";
import { formatDuration } from "@neko-harness/core/job-summary";
import { getT, type PlainKey } from "./i18n/index.ts";

const JOB_STATUS_KEYS: Record<JobLike["status"], PlainKey> = {
	running: "job.status.running",
	exited: "job.status.exited",
	failed: "job.status.failed",
	stopped: "job.status.stopped",
	lost: "job.status.lost",
};

/** `Running · 1m 5s`, `Failed · exit code 2`, `Failed · timed out`, `Lost · gateway restarted` (in the UI language). */
export function jobStatusText(job: JobLike, now: number): string {
	const t = getT();
	const status = t(JOB_STATUS_KEYS[job.status]);
	if (job.status === "running") return `${status} · ${formatDuration(now - job.startedAt)}`;
	if (job.reason === "timeout") return `${status} · ${t("job.reason.timeout")}`;
	if (job.reason === "spawn-error") return `${status} · ${t("job.reason.spawnError")}`;
	if (job.exitCode !== null) return `${status} · ${t("job.reason.exitCode", { code: job.exitCode })}`;
	if (job.reason === "restart") return `${status} · ${t("job.reason.restart")}`;
	if (job.reason === "connection-lost") return `${status} · ${t("job.reason.connectionLost")}`;
	return `${status} · ${formatDuration((job.endedAt ?? now) - job.startedAt)}`;
}

// CSI, OSC (BEL or ST terminated) and other two-character escapes.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escape sequences is the point
const ESCAPES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

// biome-ignore lint/suspicious/noControlCharactersInRegex: dropping C0 controls other than \n and \t
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** Job output as plain text: no colors or cursor codes, `\r` handled as a line break. */
export function sanitizeJobOutput(text: string): string {
	return text.replace(ESCAPES, "").replace(/\r\n?/g, "\n").replace(CONTROLS, "");
}

export const JOB_LONG_POLL_MS = 20_000;
export const JOB_FALLBACK_POLL_MS = 1_000;
export const JOB_POLL_BACKOFF_MS = [1_000, 2_000, 4_000, 10_000] as const;

export function nextPollBackoffMs(attempt: number, schedule: readonly number[] = JOB_POLL_BACKOFF_MS): number {
	const index = Math.max(0, Math.min(attempt, schedule.length - 1));
	return schedule[index] ?? 10_000;
}

/** Case-insensitive line filter for local job output viewing; never mutates the underlying buffer. */
export function filterJobOutputLines(
	text: string,
	query: string,
): { readonly text: string; readonly matched: number; readonly total: number; readonly active: boolean } {
	const needle = query.trim().toLowerCase();
	if (needle === "") {
		const total = text === "" ? 0 : text.split("\n").length;
		return { text, matched: total, total, active: false };
	}
	if (text === "") return { text: "", matched: 0, total: 0, active: true };
	const lines = text.split("\n");
	const kept = lines.filter((line) => line.toLowerCase().includes(needle));
	return { text: kept.join("\n"), matched: kept.length, total: lines.length, active: true };
}

/** True when a scroll position counts as "at the bottom" and follow mode should stay on. */
export function atBottom(
	el: { scrollTop: number; scrollHeight: number; clientHeight: number },
	threshold = 24,
): boolean {
	return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
}
