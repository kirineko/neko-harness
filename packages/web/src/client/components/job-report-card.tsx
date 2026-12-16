import { type JobReportParts, splitJobReports } from "@neko-harness/core/job-summary";
import type { WireJobSummary } from "@neko-harness/gateway/contract";
import { useT } from "../lib/i18n/index.ts";
import { jobStatusText, sanitizeJobOutput } from "../lib/job-output";

const headJobId = (head: string): string | undefined => /^\[Background job (\S+)/.exec(head)?.[1];

function ReportBlock({
	part,
	id,
	liveJob,
	now,
}: {
	part: JobReportParts;
	id: string;
	liveJob?: WireJobSummary | undefined;
	now: number;
}) {
	const t = useT();
	const tail = part.output === undefined ? undefined : sanitizeJobOutput(part.output);
	const summary = (
		<>
			<span className="font-medium text-tianyi-700">{t("job.reportTitle", { id })}</span>
			<span className="min-w-0 break-words text-ink-700">{part.head.replace(/^\[|\]$/g, "")}</span>
			{liveJob && (
				<span className="rounded-full bg-ink-100 px-2 text-ink-600">
					{t("job.reportCurrent", { status: jobStatusText(liveJob, now) })}
				</span>
			)}
		</>
	);
	if (tail === undefined) {
		return <div className="flex flex-wrap items-center gap-x-2 gap-y-1">{summary}</div>;
	}
	return (
		<details>
			<summary className="focus-neko flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1">{summary}</summary>
			{part.command !== undefined && (
				<code className="mt-2 block whitespace-pre-wrap break-all text-ink-600">$ {part.command}</code>
			)}
			<pre className="mt-1 max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-ink-800">{tail}</pre>
		</details>
	);
}

/** System notice for a single or coalesced background job report; output tails are folded and statuses follow live jobs. */
export function JobReportCard({
	text,
	jobId,
	jobIds,
	job,
	jobs,
}: {
	text: string;
	jobId: string;
	jobIds?: readonly string[] | undefined;
	job?: WireJobSummary | undefined;
	jobs?: readonly WireJobSummary[] | undefined;
}) {
	const t = useT();
	const now = Date.now();
	const parts = splitJobReports(text);
	const resolveId = (part: JobReportParts, index: number): string =>
		jobIds?.[index] ?? (index === 0 ? jobId : headJobId(part.head)) ?? jobId;
	const resolveJob = (id: string, index: number): WireJobSummary | undefined =>
		jobs?.find((item) => item.jobId === id) ?? (index === 0 ? job : undefined);

	if (parts.length <= 1) {
		const part = parts[0]!;
		const id = resolveId(part, 0);
		return (
			<div className="chat-row anim-other" data-job-report={id}>
				<div className="min-w-0 rounded-xl border border-sakura-200 bg-surface px-3 py-2 text-xs">
					<ReportBlock part={part} id={id} liveJob={resolveJob(id, 0)} now={now} />
				</div>
			</div>
		);
	}

	const ids = parts.map((part, index) => resolveId(part, index));
	return (
		<div className="chat-row anim-other" data-job-report={ids.join(",")}>
			<div className="min-w-0 space-y-2 rounded-xl border border-sakura-200 bg-surface px-3 py-2 text-xs">
				<div className="font-medium text-ink-700">{t("job.reportBatchTitle", { count: parts.length })}</div>
				<div className="space-y-2 divide-y divide-sakura-100">
					{parts.map((part, index) => {
						const id = ids[index]!;
						return (
							<div key={`${id}-${index}`} className={index > 0 ? "pt-2" : undefined}>
								<ReportBlock part={part} id={id} liveJob={resolveJob(id, index)} now={now} />
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
}
