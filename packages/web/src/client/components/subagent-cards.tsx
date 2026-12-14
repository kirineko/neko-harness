import type { Delegation, SubagentReport } from "@neko-harness/core";
import type { SubagentWorktreeView, WorktreeOutcome } from "@neko-harness/core/worktree-types";
import { type ComponentProps, useState } from "react";
import { useT } from "../lib/i18n/index.ts";
import { Markdown } from "./markdown";
import { Icon } from "./primitives";

type IconName = ComponentProps<typeof Icon>["name"];
type Tone = { icon: IconName; spin?: boolean; className: string };

const QUIET = "border-ink-200 bg-ink-50 text-ink-600";

const ROUND_TONE: Record<Delegation["status"] | "idle", Tone> = {
	idle: { icon: "check", className: QUIET },
	queued: { icon: "clock", className: QUIET },
	running: { icon: "spinner", spin: true, className: "border-tianyi-300 bg-tianyi-100 text-tianyi-900" },
	completed: { icon: "check", className: "border-tianyi-300 bg-tianyi-50 text-tianyi-800" },
	failed: { icon: "close", className: "border-sakura-400 bg-sakura-100 text-sakura-900 font-semibold" },
	cancelled: { icon: "minus", className: QUIET },
};

const NOTE_TONE: Record<"progress" | "blocked", Tone> = {
	progress: { icon: "spinner", className: "border-tianyi-300 bg-tianyi-100 text-tianyi-900" },
	blocked: { icon: "alert", className: "border-sakura-400 bg-sakura-100 text-sakura-900 font-semibold" },
};

function Pill({ tone, children }: { tone: Tone; children: string }) {
	return (
		<span
			className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${tone.className}`}
		>
			<Icon name={tone.icon} size={12} className={tone.spin ? "animate-spin" : undefined} />
			{children}
		</span>
	);
}

/** The round's lifecycle state, as a badge that never relies on colour alone. */
export function RoundStatusPill({ status }: { status: Delegation["status"] | "idle" }) {
	const t = useT();
	return <Pill tone={ROUND_TONE[status]}>{t(`task.status.${status}`)}</Pill>;
}

/** Which role a sub-agent runs as: the custom role when it has one, else its base role. */
export function RoleBadge({ label }: { label: string }) {
	return (
		<span className="shrink-0 rounded-full bg-tianyi-50 px-2 py-0.5 text-xs font-semibold text-tianyi-800">
			{label}
		</span>
	);
}

const WORKTREE_OUTCOME_TONE: Record<WorktreeOutcome, Tone> = {
	active: { icon: "fork", className: "border-tianyi-300 bg-tianyi-50 text-tianyi-800" },
	auto_merged: { icon: "check", className: "border-tianyi-300 bg-tianyi-50 text-tianyi-800" },
	no_changes_cleaned: { icon: "minus", className: QUIET },
	awaiting_review: { icon: "eye", className: "border-tianyi-300 bg-tianyi-100 text-tianyi-900" },
	conflict: { icon: "alert", className: "border-sakura-400 bg-sakura-100 text-sakura-900 font-semibold" },
	branch_changed: { icon: "alert", className: "border-sakura-400 bg-sakura-100 text-sakura-900 font-semibold" },
	discarded: { icon: "trash", className: QUIET },
	fallback_shared: { icon: "info", className: "border-sakura-300 bg-sakura-50 text-sakura-900" },
};

export function worktreeTooltip(worktree: SubagentWorktreeView, t: ReturnType<typeof useT>): string | undefined {
	if (!worktree.branch || !worktree.baseCommit) return undefined;
	return t("subagent.worktree.detailsTooltip", {
		branch: worktree.branch,
		commit: worktree.baseCommit.slice(0, 7),
	});
}

/** Isolated-copy badge and plain-language outcome pill with technical details tucked into the hover tooltip. */
export function WorktreeBadge({ worktree, showStats = true }: { worktree: SubagentWorktreeView; showStats?: boolean }) {
	const t = useT();
	const tooltip = worktreeTooltip(worktree, t);
	const tone = WORKTREE_OUTCOME_TONE[worktree.outcome];
	const fallbackDetail =
		worktree.outcome === "fallback_shared" && worktree.fallbackReason
			? t(`subagent.worktree.fallback.${worktree.fallbackReason}`)
			: undefined;
	return (
		<span className="inline-flex flex-wrap items-center gap-1.5" data-worktree-outcome={worktree.outcome}>
			<span
				title={tooltip}
				className="inline-flex shrink-0 items-center gap-1 rounded-full border border-tianyi-200 bg-surface px-2 py-0.5 text-[11px] font-medium text-tianyi-800"
			>
				<Icon name="fork" size={11} />
				{t("subagent.worktree.badge")}
			</span>
			<span
				title={fallbackDetail ?? tooltip}
				className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${tone.className}`}
			>
				<Icon name={tone.icon} size={11} />
				{t(`subagent.worktree.outcome.${worktree.outcome}`)}
			</span>
			{fallbackDetail && <span className="text-[11px] text-ink-500">{fallbackDetail}</span>}
			{showStats && (worktree.files ?? 0) > 0 && (
				<span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums text-ink-500">
					<span>{t("subagent.worktree.filesCount", { count: worktree.files ?? 0 })}</span>
					{(worktree.added ?? 0) > 0 && <span className="text-diff-add">+{worktree.added}</span>}
					{(worktree.removed ?? 0) > 0 && <span className="text-diff-del">-{worktree.removed}</span>}
				</span>
			)}
		</span>
	);
}

/** The card a sub-agent call leaves in the chat; it opens that agent's panel. */
export function SubagentCallCard({ round, onOpen }: { round: Delegation; onOpen: () => void }) {
	const t = useT();
	const seconds = round.endedAt === null ? null : Math.max(0, Math.round((round.endedAt - round.createdAt) / 1000));
	return (
		<div className="chat-row anim-other">
			<button
				type="button"
				onClick={onOpen}
				className="focus-neko group flex w-full min-w-0 items-center gap-3 rounded-card border border-tianyi-200 bg-surface px-3 py-2.5 text-left shadow-soft transition-colors hover:border-tianyi-400"
			>
				<span className="grid size-8 shrink-0 place-items-center rounded-xl bg-tianyi-50 text-tianyi-700">
					<Icon name="layers" size={16} />
				</span>
				<span className="min-w-0 flex-1">
					<span className="flex min-w-0 items-center gap-2">
						<RoleBadge label={round.profileId ?? round.role} />
						<span className="min-w-0 truncate text-sm font-medium text-ink-900">{round.title}</span>
					</span>
					<span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-ink-500">
						<span>{round.agentId}</span>
						<span>{t(round.background ? "roles.background" : "roles.foreground")}</span>
						{seconds !== null && <span>{seconds}s</span>}
						{(round.approvalCount ?? 0) > 0 && (
							<span className="font-medium text-sakura-800">
								{t("subagent.approvals", { count: round.approvalCount ?? 0 })}
							</span>
						)}
					</span>
					{round.worktree && (
						<span className="mt-1 flex flex-wrap items-center gap-1.5">
							<WorktreeBadge worktree={round.worktree} />
						</span>
					)}
				</span>
				<RoundStatusPill status={round.status} />
				<span aria-hidden className="text-ink-400 group-hover:text-tianyi-700">
					›
				</span>
			</button>
		</div>
	);
}

function ReportEntry({ report, onOpen }: { report: SubagentReport; onOpen?: ((roundId: number) => void) | undefined }) {
	const t = useT();
	const long = report.report.length > 400 || report.report.split("\n").length > 8;
	// A blocker needs a decision, so it never starts folded.
	const [open, setOpen] = useState(report.kind === "blocked");
	const folded = long && !open;
	const outcome = report.status === "running" ? "failed" : report.status;
	const tone = report.kind === "final" ? ROUND_TONE[outcome] : NOTE_TONE[report.kind];
	const label = report.kind === "final" ? t(`task.status.${outcome}`) : t(`subagent.report.${report.kind}`);
	return (
		<section className="border-t border-tianyi-100 px-3 py-2.5 first:border-t-0" data-report-kind={report.kind}>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<RoleBadge label={report.profileId ?? report.role} />
				<h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-900">{report.title}</h3>
				<Pill tone={tone}>{label}</Pill>
			</div>
			<p className="mt-0.5 font-mono text-xs text-ink-500">
				{report.agentId} · #{report.roundId}
			</p>
			{report.worktree && (
				<div className="mt-1.5">
					<WorktreeBadge worktree={report.worktree} />
				</div>
			)}
			<div className={`relative mt-2 ${folded ? "max-h-36 overflow-hidden" : ""}`}>
				{report.report.trim() === "" ? (
					<p className="text-xs text-ink-500">{t("subagent.report.empty")}</p>
				) : (
					<Markdown text={report.report} />
				)}
				{folded && (
					<div
						aria-hidden
						className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-surface to-transparent"
					/>
				)}
			</div>
			{report.truncated && <p className="mt-1 text-xs text-ink-500">{t("subagent.report.truncated")}</p>}
			{(long || onOpen) && (
				<div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
					{long && (
						<button
							type="button"
							aria-expanded={open}
							onClick={() => setOpen(!open)}
							className="focus-neko rounded-md px-1.5 py-1 font-medium text-tianyi-800 hover:bg-tianyi-50"
						>
							{t(open ? "subagent.report.collapse" : "subagent.report.expand")}
						</button>
					)}
					{onOpen && (
						<button
							type="button"
							onClick={() => onOpen(report.roundId)}
							className="focus-neko rounded-md px-1.5 py-1 font-medium text-tianyi-800 hover:bg-tianyi-50"
						>
							{t("subagent.view")}
						</button>
					)}
				</div>
			)}
		</section>
	);
}

/** What sub-agents delivered to the main agent, in the order the main agent received it. */
export function SubagentReportCard({
	reports,
	onOpen,
}: {
	reports: readonly SubagentReport[];
	onOpen?: ((roundId: number) => void) | undefined;
}) {
	const t = useT();
	return (
		<div className="chat-row anim-other" data-subagent-report>
			<div className="overflow-hidden rounded-card border border-tianyi-200 bg-surface shadow-soft">
				<div className="flex items-center gap-2 border-b border-tianyi-100 bg-tianyi-50 px-3 py-1.5 text-xs font-medium text-tianyi-800">
					<Icon name="layers" size={14} />
					{reports.length > 1 ? t("subagent.report.many", { count: reports.length }) : t("subagent.report.one")}
				</div>
				{reports.map((report, index) => (
					<ReportEntry key={`${report.roundId}:${index}`} report={report} onOpen={onOpen} />
				))}
			</div>
		</div>
	);
}
