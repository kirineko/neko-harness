import type { ChatImage, ComputerUseToolView } from "@neko-harness/core";
import { cuaDriverToolName } from "@neko-harness/core/computer-use";
import { useEffect, useState } from "react";
import { localizeCoreText } from "../lib/i18n/core-text.ts";
import { useT } from "../lib/i18n/index.ts";
import { fetchOpenSession, type OpenSession, openWorkspace } from "../lib/open-workspace.ts";
import { ImageGallery } from "./image-gallery";
import { Icon } from "./primitives";
import { type ToolCardProps, toolStatus } from "./tool-card";

export type ComputerCardProps = ToolCardProps & {
	cua?: ComputerUseToolView | undefined;
	images?: readonly ChatImage[] | undefined;
	onOpenRecordingDir?: (dir: string) => Promise<void>;
};

export function ComputerCard(props: ComputerCardProps) {
	const t = useT();
	const [expanded, setExpanded] = useState(false);
	const [openSession, setOpenSession] = useState<OpenSession | null>(null);
	const [openError, setOpenError] = useState("");
	const [openingDir, setOpeningDir] = useState(false);

	const recordingDir = props.cua?.recordingDir;
	useEffect(() => {
		if (!recordingDir || props.onOpenRecordingDir) return;
		let cancelled = false;
		void fetchOpenSession().then((session) => {
			if (!cancelled) setOpenSession(session);
		});
		return () => {
			cancelled = true;
		};
	}, [recordingDir, props.onOpenRecordingDir]);

	const effect = props.cua?.effect;
	const isUnverifiable = props.phase === "done" && !props.isError && effect === "unverifiable";
	const isSuspectedNoop = props.phase === "done" && !props.isError && effect === "suspected_noop";
	const baseStatus = toolStatus(props.phase, props.isError);
	const statusBadge = isUnverifiable
		? {
				label: t("cua.card.unverified"),
				icon: "alert" as const,
				spin: false,
				className: "border-sakura-300 bg-sakura-50 text-sakura-800 font-medium",
			}
		: isSuspectedNoop
			? {
					label: t("cua.card.suspectedNoop"),
					icon: "alert" as const,
					spin: false,
					className: "border-sakura-400 bg-sakura-100 text-sakura-900 font-semibold",
				}
			: {
					label: t(baseStatus.label),
					icon: baseStatus.icon,
					spin: baseStatus.spin,
					className: baseStatus.className,
				};

	const duration =
		props.phase === "done" && props.durationMs !== undefined && props.durationMs !== null
			? ` · ${(props.durationMs / 1000).toFixed(1)}s`
			: "";

	const actionName = props.cua?.tool ?? cuaDriverToolName(props.name) ?? props.name;
	const targetPrefix = props.cua?.appName ? `${props.cua.appName}` : "";
	const displaySummary = props.summary || targetPrefix;

	const hasSteps = (props.cua?.steps?.length ?? 0) > 0;
	const hasCalls = (props.cua?.calls?.length ?? 0) > 0;
	const hasImages = (props.images?.length ?? 0) > 0;
	const canOpenRecording =
		Boolean(recordingDir) &&
		(props.onOpenRecordingDir !== undefined ||
			Boolean(openSession?.targets.some((target) => target.id === "file-manager" && target.available)));

	const hasBody =
		props.detail !== null ||
		props.output != null ||
		props.result != null ||
		props.note != null ||
		hasSteps ||
		hasCalls ||
		hasImages ||
		canOpenRecording;

	const handleOpenRecording = async () => {
		if (!recordingDir || openingDir) return;
		setOpeningDir(true);
		setOpenError("");
		try {
			if (props.onOpenRecordingDir) {
				await props.onOpenRecordingDir(recordingDir);
			} else if (openSession) {
				await openWorkspace(openSession.csrf, "file-manager", recordingDir);
			}
		} catch (e) {
			setOpenError(t("cua.card.openRecordingFailed", { error: e instanceof Error ? e.message : String(e) }));
		} finally {
			setOpeningDir(false);
		}
	};

	return (
		<div
			data-computer-card={actionName}
			className="overflow-hidden rounded-card border border-tianyi-200 bg-surface shadow-soft"
		>
			<button
				type="button"
				aria-expanded={hasBody ? expanded : undefined}
				onClick={() => {
					if (hasBody) setExpanded(!expanded);
				}}
				className="focus-neko flex w-full items-center gap-2 px-3 py-2 text-left"
			>
				<span className="text-tianyi-500">
					<Icon name="monitor" size={14} />
				</span>
				<span className="shrink-0 rounded-full bg-tianyi-50 px-1.5 py-0.5 text-[10px] font-semibold text-tianyi-800">
					{t("cua.card.badge")}
				</span>
				<span className="shrink-0 font-mono text-sm font-semibold text-tianyi-800">{actionName}</span>
				<span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-600">{displaySummary}</span>
				<span
					data-cua-status={isUnverifiable ? "unverifiable" : isSuspectedNoop ? "suspected_noop" : props.phase}
					className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${statusBadge.className}`}
				>
					<Icon name={statusBadge.icon} size={12} className={statusBadge.spin ? "animate-spin" : undefined} />
					{statusBadge.label}
					{duration}
				</span>
				{hasBody && (
					<span aria-hidden className="shrink-0 text-ink-400">
						{expanded ? "▾" : "▸"}
					</span>
				)}
			</button>
			{expanded && (
				<div className="space-y-2.5 border-t border-tianyi-100 px-3 py-2.5">
					{hasImages && props.images && <ImageGallery images={props.images} className="mt-0" />}

					{canOpenRecording && recordingDir && (
						<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-tianyi-100 bg-tianyi-50/50 px-2.5 py-1.5 text-xs">
							<span className="min-w-0 flex-1 break-all font-mono text-[11px] text-ink-700">{recordingDir}</span>
							<button
								type="button"
								disabled={openingDir}
								onClick={() => void handleOpenRecording()}
								className="focus-neko inline-flex shrink-0 items-center gap-1 rounded-full border border-sakura-200 bg-surface px-2.5 py-1 text-xs font-medium text-ink-700 hover:bg-sakura-50 disabled:opacity-50"
							>
								<Icon name="folder" size={13} />
								{t("cua.card.openRecording")}
							</button>
						</div>
					)}
					{openError && (
						<p role="alert" className="text-xs text-sakura-800">
							{openError}
						</p>
					)}

					{hasSteps && props.cua?.steps && (
						<div>
							<div className="mb-1 text-xs font-medium text-tianyi-700">
								{t("cua.card.steps", { count: props.cua.steps.length })}
							</div>
							<ol className="space-y-1">
								{props.cua.steps.map((step, idx) => {
									const failed = step.status === "error" || step.status === "failed" || Boolean(step.error);
									return (
										<li
											key={`${step.step ?? idx}:${step.tool ?? idx}`}
											className={`flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1 text-xs ${
												failed
													? "border-sakura-300 bg-sakura-50 text-sakura-900"
													: "border-ink-100 bg-ink-50 text-ink-700"
											}`}
										>
											<span className="font-mono text-[11px] text-ink-500">#{step.step ?? idx + 1}</span>
											<span className="font-mono font-semibold">{step.tool ?? "-"}</span>
											{step.status && (
												<span className="rounded-full bg-surface px-1.5 py-0.5 text-[10px] font-medium">
													{step.status}
												</span>
											)}
											{step.error && <span className="min-w-0 flex-1 break-words text-sakura-800">{step.error}</span>}
										</li>
									);
								})}
							</ol>
						</div>
					)}

					{hasCalls && props.cua?.calls && (
						<div>
							<div className="mb-1 text-xs font-medium text-tianyi-700">
								{t("cua.card.calls", { count: props.cua.calls.length })}
							</div>
							<ol className="space-y-1">
								{props.cua.calls.map((call, idx) => {
									const failed = call.ok === false;
									return (
										<li
											key={`${call.call ?? idx}:${call.op ?? idx}`}
											className={`flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1 text-xs ${
												failed
													? "border-sakura-300 bg-sakura-50 text-sakura-900"
													: "border-ink-100 bg-ink-50 text-ink-700"
											}`}
										>
											<span className="font-mono text-[11px] text-ink-500">#{call.call ?? idx + 1}</span>
											<span className="font-mono font-semibold">{call.op ?? "-"}</span>
											<span className="rounded-full bg-surface px-1.5 py-0.5 text-[10px] font-medium">
												{failed ? t("codemode.call.error") : t("codemode.call.ok")}
											</span>
											{call.detail && <span className="min-w-0 flex-1 break-words text-ink-600">{call.detail}</span>}
										</li>
									);
								})}
							</ol>
						</div>
					)}

					{props.detail !== null && (
						<div>
							<div className="mb-1 text-xs font-medium text-ink-600">{t("cua.card.params")}</div>
							<pre className="max-h-48 overflow-auto rounded-lg bg-ink-50 p-2 font-mono text-xs text-ink-700">
								{props.detail}
							</pre>
						</div>
					)}

					{props.output != null && props.output !== "" && (
						<div>
							<div className="mb-1 text-xs font-medium text-tianyi-700">{t("tool.output")}</div>
							<pre className="max-h-48 overflow-auto rounded-lg bg-tianyi-50 p-2 font-mono text-xs text-ink-700">
								{props.output}
							</pre>
						</div>
					)}

					{props.result != null && props.result !== "" && (
						<div>
							<div className={`mb-1 text-xs font-medium ${props.isError ? "text-sakura-800" : "text-ink-600"}`}>
								{props.isError ? t("tool.errorOutput") : t("tool.result")}
							</div>
							<pre
								className={`max-h-48 overflow-auto rounded-lg p-2 font-mono text-xs ${
									props.isError ? "bg-sakura-50 text-sakura-900" : "bg-ink-50 text-ink-700"
								}`}
							>
								{props.result}
							</pre>
						</div>
					)}

					{props.note != null && <div className="text-xs italic text-ink-500">{localizeCoreText(props.note, t)}</div>}
				</div>
			)}
		</div>
	);
}
