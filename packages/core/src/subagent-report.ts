import type { SubagentWorktreeView } from "./worktree-types.ts";

/** What a subagent sends its parent: a final delivery or an interim note. Stored beside the prompt so clients never parse the prompt text. */
export type SubagentReport = {
	kind: "final" | "progress" | "blocked";
	agentId: string;
	roundId: number;
	title: string;
	role: string;
	profileId?: string;
	/** The round's status when the report was written; interim reports come from a round that is still running. */
	status: "running" | "completed" | "failed" | "cancelled";
	report: string;
	/** The delivered text was cut; the full report stays available through the `result` action. */
	truncated?: boolean;
	/** Isolated copy (Git worktree) status and settlement summary when the subagent uses worktree isolation. */
	worktree?: SubagentWorktreeView;
};

export const SUBAGENT_REPORT_LIMIT = 4096;

export function formatWorktreeReportLine(wt: SubagentWorktreeView): string {
	const stats =
		wt.files !== undefined
			? `${wt.files} file${wt.files === 1 ? "" : "s"}${wt.added !== undefined && wt.removed !== undefined ? ` (+${wt.added}/-${wt.removed})` : ""}`
			: "";
	switch (wt.outcome) {
		case "auto_merged":
			return `[Changes automatically applied to main workspace (${stats || "updated"}).]`.replace(" ()", "").trim();
		case "no_changes_cleaned":
			return "[No file changes made.]";
		case "awaiting_review":
			return `[Isolated copy: awaiting user confirmation via UI "Apply to main" button (${stats || "changes"}). Do NOT copy or apply files manually from internal worktree paths via bash/write.]`;
		case "conflict":
			return `[Isolated copy conflict${wt.conflictFiles?.length ? ` on ${wt.conflictFiles.join(", ")}` : ""}; main workspace kept intact. Review the conflict diff and merge changes into the main workspace using edit/write, then call subagent with action "resolve" and this agentId to clean up the isolated copy. Do NOT run bash cp from internal worktree paths.]`;
		case "branch_changed":
			return `[Isolated copy: main workspace switched branch from ${wt.baseBranch ?? "(detached)"} to ${wt.currentParentBranch ?? "(detached)"}; awaiting user action in UI. Do NOT copy files manually via bash/write.]`;
		case "fallback_shared":
			return `[Isolated copy unavailable (${wt.fallbackReason ?? "not_repo"}): ran in shared workspace.]`;
		case "discarded":
			return "[Isolated copy: discarded.]";
		default:
			return "[Isolated copy: active.]";
	}
}

/** The model's view of reports, in the order they are given. One line of context per report keeps simultaneous deliveries distinguishable. */
export function subagentReportPrompt(reports: readonly SubagentReport[]): string {
	return reports
		.map((r) => {
			const head = `Subagent ${r.agentId} round ${r.roundId} ${r.kind === "final" ? r.status : r.kind}`;
			const wtLine = r.worktree ? `\n${formatWorktreeReportLine(r.worktree)}` : "";
			const tail = r.truncated
				? `\n[Truncated; call subagent result with roundId ${r.roundId} for the full report.]`
				: "";
			return `${head}: ${r.report}${wtLine}${tail}`;
		})
		.join("\n\n");
}

export function boundedReport(text: string): Pick<SubagentReport, "report" | "truncated"> {
	return text.length > SUBAGENT_REPORT_LIMIT
		? { report: text.slice(0, SUBAGENT_REPORT_LIMIT), truncated: true }
		: { report: text };
}
