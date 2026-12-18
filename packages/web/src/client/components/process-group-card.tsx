import { type ReactNode, useEffect, useRef, useState } from "react";
import { localizeCoreText } from "../lib/i18n/core-text.ts";
import { type Translate, useT } from "../lib/i18n/index.ts";
import {
	type ProcessActivityRow,
	type ProcessSegment,
	type ProcessStepDot,
	responsiveTimelineCap,
	sliceStepTimeline,
} from "../lib/transcript-view.ts";
import { Icon } from "./primitives";

function formatElapsed(ms: number): string {
	const seconds = Math.max(0, ms) / 1000;
	if (seconds < 60) return `${seconds.toFixed(1)}s`;
	const minutes = Math.floor(seconds / 60);
	const rem = Math.floor(seconds % 60);
	return `${minutes}m ${rem}s`;
}

/** 独立叶子计时器：每 250ms 递增展示运行耗时，避免触发外层 MessageList 重渲染；起始时间戳由外层卡片持有以在展开/收起间不断档。 */
function ElapsedTimer({
	live,
	baseDurationMs,
	startedAt,
}: {
	live: boolean;
	baseDurationMs: number;
	startedAt: number | null;
}) {
	const compute = () =>
		live && startedAt !== null ? Math.max(baseDurationMs, Date.now() - startedAt) : baseDurationMs;
	const [elapsedMs, setElapsedMs] = useState(compute);

	useEffect(() => {
		if (!live || startedAt === null) {
			setElapsedMs(baseDurationMs);
			return;
		}
		const update = () => setElapsedMs(Math.max(baseDurationMs, Date.now() - startedAt));
		update();
		const timer = window.setInterval(update, 250);
		return () => window.clearInterval(timer);
	}, [live, baseDurationMs, startedAt]);

	if (!live && elapsedMs <= 0) return null;
	return (
		<span aria-live="off" className="shrink-0 font-mono text-xs tabular-nums text-ink-500" data-process-elapsed>
			{formatElapsed(elapsedMs)}
		</span>
	);
}

function phaseHeadline(segment: ProcessSegment, t: Translate): string {
	if (segment.live) {
		if (segment.phase === "waiting") return t("process.status.waiting");
		if (segment.statusText && segment.statusText.trim() !== "") {
			return localizeCoreText(segment.statusText, t).replace(/(\.\.\.|…)$/, "");
		}
		if (segment.phase === "tool" && segment.activeToolName) {
			return t("process.status.runningTool", { tool: segment.activeToolName });
		}
		if (segment.phase === "tool") return t("process.status.running");
		if (segment.phase === "thinking") return t("process.status.thinking");
		return t("process.status.connecting");
	}
	if (segment.stats.errorCount > 0) return t("process.status.doneWithErrors");
	if (segment.stats.toolCount === 0 && segment.stats.thinkingCount > 0) return t("process.status.doneThinking");
	return t("process.status.done");
}

function TickerRow({ row }: { row: ProcessActivityRow }) {
	const t = useT();
	const isRunning = row.status === "running";
	const isError = row.status === "error";
	return (
		<div
			className={`process-ticker-item flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-xs ${
				isRunning
					? "bg-tianyi-100/70 text-tianyi-900 font-medium"
					: isError
						? "bg-sakura-100/70 text-sakura-900"
						: "text-ink-600"
			}`}
			data-step-status={row.status}
		>
			<span
				className={`inline-flex shrink-0 items-center ${
					isRunning ? "text-tianyi-700" : isError ? "text-sakura-800" : "text-ink-500"
				}`}
				role="img"
				aria-label={t(isRunning ? "process.step.running" : isError ? "process.step.error" : "process.step.done")}
			>
				<Icon
					name={isRunning ? "spinner" : isError ? "close" : "check"}
					size={12}
					className={isRunning ? "animate-spin" : undefined}
				/>
			</span>
			<span className="shrink-0 font-mono font-semibold text-ink-800">{row.name}</span>
			{row.summary !== "" && <span className="min-w-0 flex-1 truncate font-mono text-ink-600">{row.summary}</span>}
			<span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-ink-500">
				{isRunning ? t("process.step.running") : row.durationMs !== null ? formatElapsed(row.durationMs) : ""}
			</span>
		</div>
	);
}

function StepDot({ dot }: { dot: ProcessStepDot }) {
	const t = useT();
	const dotName = dot.kind === "thinking" ? t("process.step.thinking") : dot.label;
	const label = `${dotName} (${t(
		dot.status === "running"
			? "process.step.running"
			: dot.status === "error"
				? "process.step.error"
				: "process.step.done",
	)})`;
	if (dot.status === "error") {
		return (
			<span
				role="img"
				title={label}
				aria-label={label}
				data-timeline-dot="error"
				className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border border-sakura-500 bg-sakura-100 text-sakura-800"
			>
				<Icon name="close" size={9} />
			</span>
		);
	}
	if (dot.status === "running") {
		return (
			<span
				role="img"
				title={label}
				aria-label={label}
				data-timeline-dot="running"
				className="process-dot-active inline-flex h-2.5 w-2.5 shrink-0 rounded-full border-2 border-tianyi-500 bg-tianyi-200"
			/>
		);
	}
	return (
		<span
			role="img"
			title={label}
			aria-label={label}
			data-timeline-dot="ok"
			className={`inline-block h-2 w-2 shrink-0 rounded-full ${
				dot.kind === "thinking" ? "bg-sakura-400" : "bg-tianyi-500"
			}`}
		/>
	);
}

function StepTimelineStrip({ steps }: { steps: readonly ProcessStepDot[] }) {
	const t = useT();
	const containerRef = useRef<HTMLFieldSetElement>(null);
	const [cap, setCap] = useState<number>(8);

	useEffect(() => {
		const el = containerRef.current;
		if (!el) return;
		const measure = (width: number) => setCap(responsiveTimelineCap(width));
		measure(el.clientWidth);
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver((entries) => {
			const width = entries[0]?.contentRect.width ?? el.clientWidth;
			measure(width);
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	if (steps.length === 0) return <fieldset ref={containerRef} className="m-0 min-w-0 flex-1 border-0 p-0" />;

	const { omittedCount, omittedErrors, visibleSteps } = sliceStepTimeline(steps, cap);
	const omittedTitle =
		omittedErrors > 0
			? t("process.timelineOmittedErrorsTitle", { count: omittedCount, errors: omittedErrors })
			: t("process.timelineOmittedTitle", { count: omittedCount });

	return (
		<fieldset
			ref={containerRef}
			className="m-0 flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-hidden border-0 p-0"
			aria-label={t("process.timelineAria", { total: steps.length })}
			data-step-timeline
		>
			{omittedCount > 0 && (
				<span
					title={omittedTitle}
					data-timeline-omitted
					className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 font-mono text-[11px] leading-none font-semibold ${
						omittedErrors > 0
							? "border-sakura-400 bg-sakura-100 text-sakura-900"
							: "border-ink-200 bg-ink-100 text-ink-600"
					}`}
				>
					<span>{t("process.timelineOmitted", { count: omittedCount })}</span>
					{omittedErrors > 0 && (
						<span className="inline-flex items-center gap-0.5 text-sakura-800" data-timeline-omitted-errors>
							<Icon name="alert" size={10} />
							{omittedErrors}
						</span>
					)}
				</span>
			)}
			<div className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden">
				{visibleSteps.map((dot, idx) => (
					<span key={dot.key} className="inline-flex shrink-0 items-center gap-1.5">
						{idx > 0 && <span aria-hidden className="h-px w-2 bg-ink-200" />}
						<StepDot dot={dot} />
					</span>
				))}
			</div>
		</fieldset>
	);
}

function CountBadges({ segment }: { segment: ProcessSegment }) {
	const t = useT();
	const { thinkingCount, toolCount, errorCount } = segment.stats;
	return (
		<span className="inline-flex shrink-0 flex-wrap items-center gap-1.5 text-xs">
			{thinkingCount > 0 && (
				<span className="rounded-full bg-sakura-100/80 px-2 py-0.5 font-medium text-sakura-800">
					{t("process.count.thinking", { count: thinkingCount })}
				</span>
			)}
			{toolCount > 0 && (
				<span className="rounded-full bg-tianyi-100/80 px-2 py-0.5 font-medium text-tianyi-800">
					{t("process.count.tools", { count: toolCount })}
				</span>
			)}
			{errorCount > 0 && (
				<span className="inline-flex items-center gap-1 rounded-full border border-sakura-400 bg-sakura-100 px-2 py-0.5 font-semibold text-sakura-900">
					<Icon name="alert" size={11} />
					{t("process.count.errors", { count: errorCount })}
				</span>
			)}
		</span>
	);
}

/** 精简模式（Light）过程胶囊与进行中防假死活动卡片；支持随时原地展开查看完整原始条目。 */
export function ProcessGroupCard({
	segment,
	expanded,
	onToggle,
	children,
}: {
	segment: ProcessSegment;
	expanded: boolean;
	onToggle: () => void;
	children?: ReactNode;
}) {
	const t = useT();
	const headline = phaseHeadline(segment, t);
	const canExpand = segment.entries.length > 0;
	const [liveStartedAt, setLiveStartedAt] = useState<number | null>(() =>
		segment.live ? Date.now() - segment.stats.totalDurationMs : null,
	);

	useEffect(() => {
		if (segment.live) {
			setLiveStartedAt((prev) => prev ?? Date.now() - segment.stats.totalDurationMs);
		} else {
			setLiveStartedAt(null);
		}
	}, [segment.live, segment.stats.totalDurationMs]);

	// 安静态（已完成且未展开）：收敛为单行紧凑胶囊
	if (!segment.live && !expanded) {
		return (
			<div className="chat-row anim-other" data-process-card="collapsed" data-process-key={segment.key}>
				<div className="process-card">
					<button
						type="button"
						aria-expanded={false}
						onClick={onToggle}
						className="focus-neko flex min-h-9 w-full flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 text-left hover:bg-ink-50/70"
					>
						<span className="flex min-w-0 items-center gap-2">
							<span aria-hidden className="shrink-0 text-ink-500">
								<Icon
									name="chevron"
									size={14}
									className="-rotate-90 transition-transform motion-reduce:transition-none"
								/>
							</span>
							<span
								aria-hidden
								className={`shrink-0 ${segment.stats.errorCount > 0 ? "text-sakura-800" : "text-tianyi-700"}`}
							>
								<Icon name={segment.stats.errorCount > 0 ? "alert" : "check"} size={14} />
							</span>
							<span className="truncate text-xs font-medium text-ink-700">{headline}</span>
						</span>
						<CountBadges segment={segment} />
						<span className="ml-auto flex shrink-0 items-center gap-2">
							<ElapsedTimer live={false} baseDurationMs={segment.stats.totalDurationMs} startedAt={null} />
						</span>
					</button>
				</div>
			</div>
		);
	}

	// 展开态（无论运行中或已完成）：头部保留摘要与实时状态，下方原位展示完整原始条目
	if (expanded) {
		return (
			<div
				className="chat-row anim-other"
				data-process-card={segment.live ? "live-expanded" : "expanded"}
				data-process-key={segment.key}
			>
				<div className={`process-card ${segment.live ? "process-card-live" : ""}`} data-phase={segment.phase}>
					<button
						type="button"
						aria-expanded={true}
						onClick={onToggle}
						className="focus-neko flex min-h-9 w-full items-center gap-2 border-b border-ink-200/80 px-3 py-2 text-left hover:bg-ink-50/60"
					>
						<span aria-hidden className="shrink-0 text-ink-500">
							<Icon name="chevron" size={14} className="transition-transform motion-reduce:transition-none" />
						</span>
						{segment.live ? (
							<span className="process-pulse" aria-hidden />
						) : (
							<span
								aria-hidden
								className={`shrink-0 ${segment.stats.errorCount > 0 ? "text-sakura-800" : "text-tianyi-700"}`}
							>
								<Icon name={segment.stats.errorCount > 0 ? "alert" : "check"} size={14} />
							</span>
						)}
						<span
							role={segment.live ? "status" : undefined}
							aria-live={segment.live ? "polite" : undefined}
							className={`truncate text-xs font-semibold ${segment.live ? "process-shimmer-text" : "text-ink-800"}`}
						>
							{headline}
						</span>
						<CountBadges segment={segment} />
						<span className="ml-auto flex shrink-0 items-center gap-2">
							<ElapsedTimer
								live={segment.live}
								baseDurationMs={segment.stats.totalDurationMs}
								startedAt={liveStartedAt}
							/>
							<span className="text-xs text-ink-500">{t("process.collapse")}</span>
						</span>
					</button>
					<div className="flex flex-col gap-2.5 bg-base/40 p-3" data-process-expanded-body>
						{children}
					</div>
				</div>
			</div>
		);
	}

	// 进行中活力态（live && !expanded）：防假死多维动效卡片
	return (
		<div className="chat-row anim-other" data-process-card="live" data-process-key={segment.key}>
			<div className="process-card process-card-live" data-phase={segment.phase}>
				<div className="flex flex-col gap-2 px-3.5 py-2.5">
					<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
						<span className="flex min-w-0 items-center gap-2">
							<span className="process-pulse" aria-hidden />
							<span role="status" aria-live="polite" className="process-shimmer-text truncate text-xs font-semibold">
								{headline}
							</span>
						</span>
						<CountBadges segment={segment} />
						<span className="ml-auto shrink-0">
							<ElapsedTimer live={true} baseDurationMs={segment.stats.totalDurationMs} startedAt={liveStartedAt} />
						</span>
					</div>

					{segment.recentSteps.length > 0 && (
						<div className="flex flex-col gap-1 border-t border-ink-100/80 pt-2" data-process-ticker>
							{segment.recentSteps.map((row) => (
								<TickerRow key={row.key} row={row} />
							))}
						</div>
					)}

					{segment.thinkingPreview !== null && (
						<div
							className="flex min-w-0 items-center gap-1.5 rounded-lg border border-dashed border-sakura-200 bg-sakura-50/60 px-2.5 py-1 text-xs text-ink-600 italic"
							data-process-thinking-preview
						>
							<span className="shrink-0 font-medium not-italic text-sakura-800">{t("process.thinkingPrefix")}:</span>
							<span className="process-thinking-preview min-w-0 flex-1 truncate">{segment.thinkingPreview}</span>
						</div>
					)}

					{(segment.timeline.length > 0 || canExpand) && (
						<div className="flex min-w-0 items-center gap-2 border-t border-ink-100/80 pt-2">
							<StepTimelineStrip steps={segment.timeline} />
							{canExpand && (
								<button
									type="button"
									aria-expanded={false}
									onClick={onToggle}
									className="focus-neko inline-flex shrink-0 items-center gap-1 rounded-full border border-ink-200 bg-surface px-2.5 py-0.5 text-xs font-medium text-ink-700 hover:bg-sakura-50 hover:text-sakura-800"
								>
									<span>{t("process.expand")}</span>
									<Icon name="chevron" size={12} />
								</button>
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
