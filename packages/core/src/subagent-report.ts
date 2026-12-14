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
};

export const SUBAGENT_REPORT_LIMIT = 4096;

/** The model's view of reports, in the order they are given. One line of context per report keeps simultaneous deliveries distinguishable. */
export function subagentReportPrompt(reports: readonly SubagentReport[]): string {
	return reports
		.map((r) => {
			const head = `Subagent ${r.agentId} round ${r.roundId} ${r.kind === "final" ? r.status : r.kind}`;
			const tail = r.truncated
				? `\n[Truncated; call subagent result with roundId ${r.roundId} for the full report.]`
				: "";
			return `${head}: ${r.report}${tail}`;
		})
		.join("\n\n");
}

export function boundedReport(text: string): Pick<SubagentReport, "report" | "truncated"> {
	return text.length > SUBAGENT_REPORT_LIMIT
		? { report: text.slice(0, SUBAGENT_REPORT_LIMIT), truncated: true }
		: { report: text };
}
