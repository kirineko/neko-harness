import { JobTail, summarizeJobs } from "@neko-harness/core/job-summary";
import type { WireJobSummary } from "@neko-harness/gateway/contract";
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { appActions } from "../lib/bootstrap";
import { writeClipboard } from "../lib/clipboard";
import { useT } from "../lib/i18n/index.ts";
import {
	atBottom,
	filterJobOutputLines,
	JOB_FALLBACK_POLL_MS,
	JOB_LONG_POLL_MS,
	jobStatusText,
	nextPollBackoffMs,
	sanitizeJobOutput,
} from "../lib/job-output";
import { usePanelWidth } from "../lib/panel-width.ts";
import { ResizeHandle } from "./resize-handle";

const CLOCK_MS = 1000;
const COPY_STATUS_MS = 1500;

const ACTION_BUTTON =
	"focus-neko rounded-lg border border-sakura-300 px-2 py-0.5 text-xs text-ink-700 hover:bg-sakura-50 disabled:opacity-50";

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function Detail({
	sessionId,
	job,
	onSelect,
}: {
	sessionId: string;
	job: WireJobSummary;
	onSelect: (jobId: string) => void;
}) {
	const t = useT();
	const jobId = job.jobId;
	const tail = useRef(new JobTail());
	const [, setVersion] = useState(0);
	const [error, setError] = useState("");
	const [follow, setFollow] = useState(true);
	const [stopping, setStopping] = useState(false);
	const [takingOver, setTakingOver] = useState(false);
	const [restarting, setRestarting] = useState(false);
	const [filter, setFilter] = useState("");
	const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
	const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const retryRef = useRef<(() => void) | null>(null);
	const followRef = useRef(true);
	const bodyRef = useRef<HTMLDivElement>(null);
	const running = job.status === "running";
	const runningRef = useRef(running);
	runningRef.current = running;
	const [now, setNow] = useState(Date.now);

	useEffect(() => () => clearTimeout(copyTimer.current), []);

	useEffect(() => {
		if (!running) return;
		const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
		return () => clearInterval(timer);
	}, [running]);

	const drainTerminalRef = useRef<(() => void) | null>(null);

	// Long-poll by offset while the job runs, with backoff auto-retry on transient errors.
	// Continue draining until `jobOutput` itself returns a terminal snapshot so a view update
	// racing with an in-flight `running` response never drops the final output chunk.
	useEffect(() => {
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let inFlight = false;
		let errorAttempt = 0;
		let lastReadRunning = runningRef.current;

		const schedule = (ms: number) => {
			clearTimeout(timer);
			timer = setTimeout(() => void poll(), ms);
		};

		const poll = async () => {
			if (cancelled || inFlight) return;
			inFlight = true;
			const offset = tail.current.offset;
			const useLongPoll = runningRef.current && offset !== undefined;
			const startedAt = Date.now();
			try {
				const read = await appActions.jobOutput(
					sessionId,
					jobId,
					offset,
					useLongPoll ? { waitMs: JOB_LONG_POLL_MS } : undefined,
				);
				if (cancelled) return;
				errorAttempt = 0;
				tail.current.apply(read, sanitizeJobOutput);
				setError("");
				setVersion((v) => v + 1);
				lastReadRunning = read.job.status === "running";
				if (lastReadRunning) {
					if (!runningRef.current) {
						schedule(0);
					} else {
						const elapsed = Date.now() - startedAt;
						const delay = useLongPoll && read.text === "" && elapsed < 250 ? JOB_FALLBACK_POLL_MS : 50;
						schedule(delay);
					}
				}
			} catch (e) {
				if (cancelled) return;
				setError(errorText(e));
				if (runningRef.current || lastReadRunning || tail.current.offset === undefined) {
					schedule(nextPollBackoffMs(errorAttempt++));
				}
			} finally {
				inFlight = false;
			}
		};

		retryRef.current = () => {
			clearTimeout(timer);
			timer = undefined;
			errorAttempt = 0;
			void poll();
		};

		drainTerminalRef.current = () => {
			if (cancelled || inFlight || !lastReadRunning) return;
			clearTimeout(timer);
			timer = undefined;
			void poll();
		};

		void poll();
		return () => {
			cancelled = true;
			retryRef.current = null;
			drainTerminalRef.current = null;
			clearTimeout(timer);
		};
	}, [sessionId, jobId]);

	useEffect(() => {
		if (!running) drainTerminalRef.current?.();
	}, [running]);

	useLayoutEffect(() => {
		const el = bodyRef.current;
		if (el && followRef.current) el.scrollTop = el.scrollHeight;
	});

	const toBottom = useCallback(() => {
		const el = bodyRef.current;
		if (!el) return;
		followRef.current = true;
		setFollow(true);
		el.scrollTop = el.scrollHeight;
	}, []);

	const stop = () => {
		if (stopping) return;
		setStopping(true);
		appActions
			.jobStop(sessionId, jobId)
			.catch((e) => setError(errorText(e)))
			.finally(() => setStopping(false));
	};

	const takeover = () => {
		if (takingOver || job.roundId === undefined) return;
		setTakingOver(true);
		appActions
			.roundAction(sessionId, job.roundId, { jobId })
			.then(() => setError(""))
			.catch((e) => setError(errorText(e)))
			.finally(() => setTakingOver(false));
	};

	const restart = () => {
		if (restarting) return;
		setRestarting(true);
		appActions
			.jobRestart(sessionId, jobId)
			.then((next) => {
				setError("");
				onSelect(next.jobId);
			})
			.catch((e) => setError(errorText(e)))
			.finally(() => setRestarting(false));
	};

	const rawText = tail.current.text;
	const filtered = filterJobOutputLines(rawText, filter);

	const copyOutput = () => {
		if (filtered.text === "") return;
		const mark = (next: "copied" | "failed") => {
			setCopyState(next);
			clearTimeout(copyTimer.current);
			copyTimer.current = setTimeout(() => setCopyState("idle"), COPY_STATUS_MS);
		};
		void writeClipboard(filtered.text).then(
			() => mark("copied"),
			() => mark("failed"),
		);
	};

	const copyLabel =
		copyState === "copied" ? t("job.copiedOutput") : copyState === "failed" ? t("job.copyFailed") : t("job.copyOutput");

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 flex-col gap-1.5 border-b border-sakura-100 p-3 text-xs">
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="font-medium text-ink-800">{jobStatusText(job, now)}</span>
					{job.roundId !== undefined && (
						<span className="rounded-full bg-tianyi-100 px-2 py-0.5 text-[11px] font-medium text-tianyi-800">
							{t("job.roundBadge", { id: job.roundId })}
						</span>
					)}
					{running && (
						<button type="button" disabled={stopping} className={ACTION_BUTTON} onClick={stop}>
							{stopping ? t("job.stopping") : t("job.stop")}
						</button>
					)}
					{running && job.roundId !== undefined && (
						<button type="button" disabled={takingOver} className={ACTION_BUTTON} onClick={takeover}>
							{takingOver ? t("job.takingOver") : t("roles.takeover")}
						</button>
					)}
					{!running && (
						<button type="button" disabled={restarting} className={ACTION_BUTTON} onClick={restart}>
							{restarting ? t("job.restarting") : t("job.restart")}
						</button>
					)}
					<button type="button" disabled={filtered.text === ""} className={ACTION_BUTTON} onClick={copyOutput}>
						{copyLabel}
					</button>
				</div>
				<code className="max-h-20 overflow-auto whitespace-pre-wrap break-all text-ink-700">{job.command}</code>
				<span className="break-all text-ink-500">{job.cwd}</span>
				<div className="flex min-w-0 items-center gap-2 pt-0.5">
					<input
						type="search"
						value={filter}
						onChange={(e) => setFilter(e.currentTarget.value)}
						placeholder={t("job.filterPlaceholder")}
						aria-label={t("job.filterPlaceholder")}
						className="focus-neko min-w-0 flex-1 rounded-lg border border-sakura-200 bg-surface px-2 py-1 text-xs text-ink-800 placeholder:text-ink-400"
					/>
					{filtered.active && (
						<span className="shrink-0 text-[11px] text-ink-500">
							{t("job.filterCount", { matched: filtered.matched, total: filtered.total })}
						</span>
					)}
				</div>
			</div>
			{error && (
				<div
					role="alert"
					className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-sakura-100 bg-sakura-50/70 px-3 py-2 text-xs text-sakura-800"
				>
					<span className="min-w-0 flex-1 break-words">{error}</span>
					<button
						type="button"
						className="focus-neko shrink-0 rounded-lg border border-sakura-300 bg-surface px-2 py-0.5 font-medium text-sakura-800 hover:bg-sakura-50"
						onClick={() => retryRef.current?.()}
					>
						{t("job.retry")}
					</button>
				</div>
			)}
			<div className="relative min-h-0 flex-1">
				<div
					ref={bodyRef}
					data-testid="job-output"
					className="h-full overflow-y-auto overflow-x-hidden p-3"
					onScroll={(e) => {
						const next = atBottom(e.currentTarget);
						followRef.current = next;
						setFollow(next);
					}}
				>
					{tail.current.dropped > 0 && (
						<p className="mb-2 text-xs text-sakura-800">{t("job.dropped", { count: tail.current.dropped })}</p>
					)}
					{rawText === "" ? (
						<p className="text-xs text-ink-500">
							{tail.current.offset === undefined ? t("job.reading") : t("job.noOutput")}
						</p>
					) : filtered.active && filtered.matched === 0 ? (
						<p className="text-xs text-ink-500">{t("job.filterEmpty")}</p>
					) : (
						<pre className="whitespace-pre-wrap break-words font-mono text-xs text-ink-800">{filtered.text}</pre>
					)}
				</div>
				{!follow && (
					<button
						type="button"
						onClick={toBottom}
						className="focus-neko discrete-in absolute right-3 bottom-3 rounded-full border border-sakura-300 bg-surface px-3.5 py-1 text-xs font-medium text-sakura-800 hover:bg-sakura-50"
					>
						{t("job.toBottom")}
					</button>
				)}
			</div>
		</div>
	);
}

export function JobPanel({
	sessionId,
	jobs,
	open,
	onClose,
}: {
	sessionId: string;
	jobs: readonly WireJobSummary[];
	open: boolean;
	onClose: () => void;
}) {
	const t = useT();
	const [selected, setSelected] = useState<string | null>(null);
	const [now, setNow] = useState(Date.now);
	const panelWidth = usePanelWidth();
	const closeButton = useRef<HTMLButtonElement>(null);
	const panel = useRef<HTMLElement>(null);
	const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 1023px)").matches);
	useEffect(() => {
		const query = window.matchMedia("(max-width: 1023px)");
		const update = () => setNarrow(query.matches);
		query.addEventListener("change", update);
		return () => query.removeEventListener("change", update);
	}, []);
	const summary = summarizeJobs(jobs, now);
	useEffect(() => {
		if (!open || summary.running === 0) return;
		const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
		return () => clearInterval(timer);
	}, [open, summary.running]);
	useEffect(() => {
		if (!open) return;
		const previous = document.activeElement as HTMLElement | null;
		const siblings =
			narrow && panel.current?.parentElement
				? [...panel.current.parentElement.children].filter(
						(node): node is HTMLElement => node instanceof HTMLElement && node !== panel.current,
					)
				: [];
		const inert = siblings.map((node) => node.inert);
		siblings.forEach((node) => {
			node.inert = true;
		});
		closeButton.current?.focus();
		return () => {
			siblings.forEach((node, index) => {
				node.inert = inert[index]!;
			});
			if (previous?.isConnected) previous.focus();
		};
	}, [open, narrow]);

	const current = summary.rows.find((row) => row.job.jobId === selected) ?? summary.rows[0];
	return (
		// biome-ignore lint/a11y/useAriaPropsSupportedByRole: Narrow screens explicitly use the dialog role with aria-modal.
		<aside
			ref={panel}
			role={narrow ? "dialog" : "complementary"}
			aria-modal={narrow && open ? true : undefined}
			aria-label={t("job.panel")}
			style={{ "--panel-w": `${panelWidth.width}px` } as CSSProperties}
			className={`${open ? "flex" : "hidden"} fixed inset-0 z-30 min-w-0 flex-col border-l border-sakura-200 bg-base lg:relative lg:z-auto lg:w-[var(--panel-w)] lg:max-w-[60vw] lg:shrink-0`}
			onKeyDown={(e) => {
				if (!e.currentTarget.contains(e.target as Node)) return;
				if (e.key === "Tab" && window.innerWidth < 1024) {
					const controls = [
						...e.currentTarget.querySelectorAll<HTMLElement>(
							"button:not([disabled]),input:not([disabled]),a[href],summary,[tabindex='0']",
						),
					].filter((element) => element.getClientRects().length > 0);
					const first = controls[0],
						last = controls.at(-1);
					if (e.shiftKey && document.activeElement === first) {
						e.preventDefault();
						last?.focus();
					} else if (!e.shiftKey && document.activeElement === last) {
						e.preventDefault();
						first?.focus();
					}
				}
				if (e.key === "Escape") {
					e.stopPropagation();
					onClose();
				}
			}}
		>
			<ResizeHandle
				width={panelWidth.width}
				onChange={panelWidth.set}
				onCommit={panelWidth.commit}
				onReset={panelWidth.reset}
			/>
			<div
				data-right-panel-header
				className="right-panel-header flex items-center justify-between border-b border-sakura-200 px-4 py-1.5"
			>
				<strong className="text-sm text-ink-800">{t("job.panel")}</strong>
				<button
					ref={closeButton}
					type="button"
					className="focus-neko rounded-lg px-2 py-1 text-sm text-ink-600 hover:bg-sakura-50"
					onClick={onClose}
				>
					{t("common.close")}
				</button>
			</div>
			{summary.rows.length === 0 ? (
				<p className="p-4 text-sm text-ink-500">{t("job.panelEmpty")}</p>
			) : (
				<>
					<div className="max-h-44 shrink-0 overflow-auto border-b border-sakura-100 p-2">
						{summary.rows.map((row) => (
							<button
								type="button"
								key={row.job.jobId}
								aria-pressed={current?.job.jobId === row.job.jobId}
								className={`focus-neko flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${current?.job.jobId === row.job.jobId ? "bg-tianyi-100" : "hover:bg-sakura-50"}`}
								onClick={() => setSelected(row.job.jobId)}
							>
								<span className="min-w-0 flex-1 truncate">
									<span className="text-tianyi-700">{row.job.jobId}</span> · {row.label}
								</span>
								{row.job.roundId !== undefined && (
									<span className="shrink-0 rounded-full bg-tianyi-50 px-1.5 py-0.5 text-[11px] font-medium text-tianyi-800">
										{t("job.roundBadge", { id: row.job.roundId })}
									</span>
								)}
								<span className="shrink-0 text-xs text-ink-500">{jobStatusText(row.job, now)}</span>
							</button>
						))}
					</div>
					{open && current && (
						<Detail
							key={`${sessionId}:${current.job.jobId}`}
							sessionId={sessionId}
							job={current.job}
							onSelect={setSelected}
						/>
					)}
				</>
			)}
		</aside>
	);
}
