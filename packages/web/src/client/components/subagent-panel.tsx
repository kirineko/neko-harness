import type { ChatView, SubagentSummary } from "@neko-harness/core";
import { downloadImage } from "@neko-harness/core/image-transfer";
import { JobTail } from "@neko-harness/core/job-summary";
import { mergeTranscriptItems } from "@neko-harness/core/transcript-items";
import type { WireJobSummary } from "@neko-harness/gateway/contract";
import {
	type CSSProperties,
	Fragment,
	type ReactNode,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { appActions } from "../lib/bootstrap";
import { useT } from "../lib/i18n/index.ts";
import {
	JOB_FALLBACK_POLL_MS,
	JOB_LONG_POLL_MS,
	jobStatusText,
	nextPollBackoffMs,
	sanitizeJobOutput,
} from "../lib/job-output";
import { usePanelWidth } from "../lib/panel-width.ts";
import { useNekoState } from "../lib/store";
import { type Collapsed, type CollapsibleArea, readCollapsed, writeCollapsed } from "../lib/subagent-layout.ts";
import { ImageReaderContext } from "./image-gallery";
import { MessageList } from "./message-list";
import { Icon } from "./primitives";
import { ResizeHandle } from "./resize-handle";
import { RoleBadge, RoundStatusPill, WorktreeBadge } from "./subagent-cards";
import { SubagentWorktreeSection } from "./subagent-worktree-section";

const MINI_BUTTON =
	"focus-neko rounded-lg border border-tianyi-200 bg-surface px-2 py-1 text-xs font-medium text-ink-700 hover:bg-tianyi-50 disabled:opacity-50";

const JOB_TONE: Record<WireJobSummary["status"], string> = {
	running: "bg-tianyi-100 text-tianyi-900",
	exited: "bg-ink-100 text-ink-700",
	stopped: "bg-ink-100 text-ink-700",
	failed: "bg-sakura-100 text-sakura-900",
	lost: "bg-sakura-100 text-sakura-900",
};

/** One background job of the round. Its output is read incrementally by offset and kept per job. */
function JobRow({
	sessionId,
	job,
	now,
	controllable,
	roundId,
	onError,
}: {
	sessionId: string;
	job: WireJobSummary;
	now: number;
	controllable: boolean;
	roundId: number;
	onError: (message: string) => void;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const tail = useRef(new JobTail());
	const tailKey = useRef(`${sessionId}:${job.jobId}`);
	const [, setVersion] = useState(0);
	const [readError, setReadError] = useState("");
	const retryRef = useRef<(() => void) | null>(null);
	const running = job.status === "running";
	const runningRef = useRef(running);
	runningRef.current = running;

	if (tailKey.current !== `${sessionId}:${job.jobId}`) {
		tailKey.current = `${sessionId}:${job.jobId}`;
		tail.current = new JobTail();
	}

	const drainTerminalRef = useRef<(() => void) | null>(null);

	useEffect(() => {
		if (!open) return;
		let stale = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let inFlight = false;
		let errorAttempt = 0;
		let lastReadRunning = runningRef.current;

		const schedule = (ms: number) => {
			clearTimeout(timer);
			timer = setTimeout(() => void read(), ms);
		};

		const read = async () => {
			if (stale || inFlight) return;
			inFlight = true;
			const offset = tail.current.offset;
			const useLongPoll = runningRef.current && offset !== undefined;
			const startedAt = Date.now();
			try {
				const data = await appActions.jobOutput(
					sessionId,
					job.jobId,
					offset,
					useLongPoll ? { waitMs: JOB_LONG_POLL_MS } : undefined,
				);
				if (stale) return;
				errorAttempt = 0;
				tail.current.apply(data, sanitizeJobOutput);
				setReadError("");
				setVersion((v) => v + 1);
				lastReadRunning = data.job.status === "running";
				if (lastReadRunning) {
					if (!runningRef.current) {
						schedule(0);
					} else {
						const elapsed = Date.now() - startedAt;
						const delay = useLongPoll && data.text === "" && elapsed < 250 ? JOB_FALLBACK_POLL_MS : 50;
						schedule(delay);
					}
				}
			} catch (e) {
				if (stale) return;
				setReadError(e instanceof Error ? e.message : String(e));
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
			void read();
		};

		drainTerminalRef.current = () => {
			if (stale || inFlight || !lastReadRunning) return;
			clearTimeout(timer);
			timer = undefined;
			void read();
		};

		void read();
		return () => {
			stale = true;
			retryRef.current = null;
			drainTerminalRef.current = null;
			clearTimeout(timer);
		};
	}, [open, sessionId, job.jobId]);

	useEffect(() => {
		if (!running) drainTerminalRef.current?.();
	}, [running]);

	const text = tail.current.text;
	return (
		<li className="rounded-xl border border-tianyi-100 bg-surface p-2.5">
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
				<span className="font-mono text-xs font-semibold text-tianyi-800">{job.jobId}</span>
				<span className={`rounded-full px-2 py-0.5 text-xs ${JOB_TONE[job.status]}`}>{jobStatusText(job, now)}</span>
				<span className="ml-auto flex flex-wrap gap-1.5">
					<button type="button" aria-expanded={open} className={MINI_BUTTON} onClick={() => setOpen(!open)}>
						{t(open ? "subagent.output.hide" : "roles.output")}
					</button>
					{running && controllable && (
						<>
							<button
								type="button"
								className={MINI_BUTTON}
								onClick={() => void appActions.jobStop(sessionId, job.jobId).catch((e) => onError(String(e)))}
							>
								{t("roles.stop")}
							</button>
							<button
								type="button"
								className={MINI_BUTTON}
								onClick={() =>
									void appActions.roundAction(sessionId, roundId, { jobId: job.jobId }).catch((e) => onError(String(e)))
								}
							>
								{t("roles.takeover")}
							</button>
						</>
					)}
				</span>
			</div>
			<code className="mt-1.5 block max-h-14 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-ink-600">
				{job.command}
			</code>
			{open && (
				<div className="mt-2 space-y-1.5">
					{readError && (
						<div
							role="alert"
							className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sakura-100 px-2 py-1 text-xs text-sakura-900"
						>
							<span className="min-w-0 flex-1 break-words">{readError}</span>
							<button
								type="button"
								className="focus-neko shrink-0 rounded border border-sakura-300 bg-surface px-1.5 py-0.5 font-medium"
								onClick={() => retryRef.current?.()}
							>
								{t("job.retry")}
							</button>
						</div>
					)}
					{tail.current.dropped > 0 && (
						<p className="text-xs text-sakura-800">{t("job.dropped", { count: tail.current.dropped })}</p>
					)}
					<pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-ink-50 p-2 font-mono text-xs text-ink-800">
						{tail.current.offset === undefined ? t("job.reading") : text === "" ? t("job.noOutput") : text}
					</pre>
				</div>
			)}
		</li>
	);
}

/** A titled block of the activity area that can fold down to its heading. */
function Collapsible({
	title,
	busy,
	collapsed,
	onToggle,
	children,
}: {
	title: string;
	busy?: boolean;
	collapsed: boolean;
	onToggle: () => void;
	children: ReactNode;
}) {
	const body = useId();
	return (
		<div>
			<h3>
				<button
					type="button"
					aria-expanded={!collapsed}
					aria-controls={body}
					className="focus-neko -ml-1 flex items-center gap-1.5 rounded-md px-1 py-0.5 font-semibold text-ink-700 hover:bg-sakura-50"
					onClick={onToggle}
				>
					<Icon name="chevron" size={12} className={collapsed ? "-rotate-90" : ""} />
					{title}
					{busy && <span aria-hidden className="size-1.5 animate-pulse-soft rounded-full bg-tianyi-500" />}
				</button>
			</h3>
			{!collapsed && (
				<div id={body} className="mt-1.5">
					{children}
				</div>
			)}
		</div>
	);
}

function Detail({
	entry,
	active,
	target,
	collapsed,
	onToggle,
}: {
	entry: SubagentSummary;
	active: boolean;
	target?: { taskId: number; nonce: number };
	collapsed: Collapsed;
	onToggle: (area: CollapsibleArea) => void;
}) {
	const t = useT();
	const statusId = useId();
	const statusCollapsed = collapsed.status;
	const { currentSessionId, phase, operating, view: parentView } = useNekoState();
	const [view, setView] = useState<ChatView | null>(null);
	const [error, setError] = useState("");
	const [older, setOlder] = useState<ChatView["items"]>([]);
	const [before, setBefore] = useState<number | null | undefined>();
	const [loading, setLoading] = useState(false);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (!active || entry.activeRoundId === null) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [active, entry.activeRoundId]);
	// A ready gateway can still be attaching a different session. Cached panels must
	// wait for that attachment and its first snapshot before acquiring child handles.
	const ready = phase === "ready" && !operating && parentView !== null;
	const service = useMemo(
		() => (ready && active ? appActions.subagent(entry.agentId) : null),
		[ready, active, entry.agentId],
	);
	const epoch = useRef(0);
	useEffect(() => {
		const generation = ++epoch.current;
		setLoading(false);
		setBefore(undefined);
		if (!service) return;
		const stop = service.view.subscribe((value) => {
			if (generation === epoch.current && service.error) setError(service.error);
			if (generation === epoch.current && value) {
				setView((previous) => {
					if (previous?.items.length && !value.items.some((item) => previous.items.some((old) => old.key === item.key)))
						setBefore(value.historyBefore);
					return { ...value, items: mergeTranscriptItems(previous?.items ?? [], value.items) };
				});
				setBefore((previous) => (previous === undefined ? value.historyBefore : previous));
				if (!service.error) setError("");
			}
		});
		return () => {
			epoch.current++;
			stop();
		};
	}, [service]);
	const imageReader = useMemo(
		() =>
			service
				? (entryId: number, contentIndex: number) =>
						downloadImage((offset) => service.getImage({ entryId, contentIndex, offset }))
				: null,
		[service],
	);
	const merged = useMemo(() => {
		if (!view) return null;
		return { ...view, items: mergeTranscriptItems(older, view.items) };
	}, [view, older]);
	const history = useCallback(async () => {
		if (!service || loading || before == null) return;
		const generation = epoch.current;
		setLoading(true);
		try {
			const result = await service.history(before == null ? {} : { before });
			if (generation !== epoch.current) return;
			setOlder((previous) => mergeTranscriptItems(previous, result.items));
			setBefore(result.next);
		} catch (e) {
			if (generation === epoch.current) setError(String(e));
		} finally {
			if (generation === epoch.current) setLoading(false);
		}
	}, [service, loading, before]);
	const targetEntry = target ? view?.rounds?.find((r) => r.taskId === target.taskId)?.inputEntryId : undefined;
	const currentRound = view?.rounds?.find((r) => r.taskId === (entry.activeRoundId ?? entry.lastRoundId));
	useEffect(() => {
		if (
			active &&
			targetEntry !== undefined &&
			merged &&
			!merged.items.some((i) => i.type === "user" && i.id === targetEntry) &&
			before != null &&
			!loading
		)
			void history();
	}, [active, targetEntry, merged, before, loading, history]);
	const live = entry.historyThrough === undefined && (entry.status === "running" || entry.status === "queued");
	const roundRunning = currentRound?.status === "running" && entry.activeRoundId === currentRound.taskId;
	const interactive = entry.historyThrough === undefined && currentSessionId !== null;
	const jobs = parentView?.jobs?.filter((job) => job.roundId === currentRound?.taskId) ?? [];
	const notes = currentRound?.progress ?? [];
	const undelivered = currentRound?.sent?.some((m) => m.state === "undelivered") ?? false;
	// A fork's history is a frozen read, so what was still waiting then is not waiting now.
	const waiting = entry.historyThrough === undefined ? (view?.queued ?? []) : [];
	const hasActivity = undelivered || notes.length > 0 || (interactive && jobs.length > 0);
	// One line, so the agent id gives way first when the panel is narrow.
	const statusParts: { key: string; node: ReactNode }[] = [
		{
			key: "id",
			node: <span className="min-w-0 truncate font-mono">{entry.agentId}</span>,
		},
		...(entry.historyThrough !== undefined
			? [
					{
						key: "history",
						node: <span className="shrink-0 rounded-full bg-ink-100 px-2 py-0.5">{t("subagent.historyBadge")}</span>,
					},
				]
			: []),
		...(currentRound
			? [
					{
						key: "mode",
						node: (
							<span className="shrink-0">{t(currentRound.background ? "roles.background" : "roles.foreground")}</span>
						),
					},
					{
						key: "round",
						node: <span className="shrink-0">{t("subagent.round", { n: currentRound.round ?? 1 })}</span>,
					},
				]
			: []),
		...(view
			? [
					{
						key: "usage",
						node: (
							<span className="min-w-0 truncate" title={t("subagent.usage")}>
								↑{view.usage.input} ↓{view.usage.output} · ${view.usage.cost.toFixed(4)}
							</span>
						),
					},
				]
			: []),
		...(currentRound
			? [
					{
						key: "duration",
						node: (
							<span className="shrink-0" title={t("subagent.duration")}>
								{Math.max(0, Math.round(((currentRound.endedAt ?? now) - currentRound.createdAt) / 1000))}s
							</span>
						),
					},
				]
			: []),
	];
	return (
		<div className={`${active ? "flex" : "hidden"} min-h-0 flex-1 flex-col`}>
			<header className="shrink-0 border-b border-sakura-100 px-4 py-2.5">
				<div className="flex items-center gap-2">
					<button
						type="button"
						aria-expanded={!statusCollapsed}
						aria-controls={statusId}
						aria-label={t(statusCollapsed ? "subagent.status.expand" : "subagent.status.collapse")}
						title={t(statusCollapsed ? "subagent.status.expand" : "subagent.status.collapse")}
						className="focus-neko -ml-1 shrink-0 rounded-md p-1 text-ink-500 hover:bg-sakura-50"
						onClick={() => onToggle("status")}
					>
						<Icon name="chevron" size={14} className={statusCollapsed ? "-rotate-90" : ""} />
					</button>
					<RoleBadge label={entry.profileId ?? entry.role} />
					<h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-ink-900">{entry.title}</h2>
					<RoundStatusPill status={currentRound?.status ?? entry.status} />
					{live && (
						<button
							type="button"
							className="focus-neko shrink-0 rounded-lg border border-sakura-300 px-2.5 py-0.5 text-xs font-medium text-sakura-800 hover:bg-sakura-50"
							onClick={() => {
								void service?.stop({ taskId: entry.activeRoundId! }).catch((e) => setError(String(e)));
							}}
						>
							{t("subagent.stop")}
						</button>
					)}
				</div>
				{!statusCollapsed && (
					<p
						id={statusId}
						className="mt-1 flex min-w-0 items-center gap-x-1.5 overflow-hidden whitespace-nowrap pl-6.5 text-xs text-ink-500"
					>
						{statusParts.map((part, index) => (
							<Fragment key={part.key}>
								{index > 0 && (
									<span aria-hidden className="shrink-0 text-ink-300">
										·
									</span>
								)}
								{part.node}
							</Fragment>
						))}
					</p>
				)}
				{!statusCollapsed &&
					entry.worktree &&
					entry.worktree.status !== "active" &&
					entry.worktree.outcome !== "fallback_shared" && (
						<div className="mt-1.5 pl-6.5">
							<WorktreeBadge worktree={entry.worktree} />
						</div>
					)}
			</header>
			{entry.worktree && currentSessionId && (
				<SubagentWorktreeSection
					sessionId={currentSessionId}
					agentId={entry.agentId}
					worktree={entry.worktree}
					active={active}
					running={entry.activeRoundId !== null}
					interactive={interactive}
					planMode={parentView?.plan?.mode === "plan"}
					reloadKey={`${entry.lastRoundId}:${entry.status}:${entry.roundCount}`}
				/>
			)}
			{hasActivity && currentRound && (
				<section className="max-h-[45vh] shrink-0 space-y-2.5 overflow-auto border-b border-sakura-100 bg-ink-50/60 px-4 py-2.5 text-xs">
					{undelivered && (
						<output className="block rounded-lg bg-sakura-100 px-2.5 py-1.5 text-sakura-900">
							{t("roles.undelivered")}
						</output>
					)}
					{notes.length > 0 && (
						<Collapsible title={t("subagent.notes")} collapsed={collapsed.notes} onToggle={() => onToggle("notes")}>
							<ol className="space-y-1.5 border-l-2 border-tianyi-200 pl-3">
								{notes.map((note) => (
									<li key={note.id} className="break-words text-ink-700">
										{note.text}
									</li>
								))}
							</ol>
						</Collapsible>
					)}
					{interactive && jobs.length > 0 && currentSessionId && (
						<Collapsible
							title={t("subagent.jobs", { count: jobs.length })}
							busy={jobs.some((job) => job.status === "running")}
							collapsed={collapsed.jobs}
							onToggle={() => onToggle("jobs")}
						>
							<ul className="space-y-2">
								{jobs.map((job) => (
									<JobRow
										key={job.jobId}
										sessionId={currentSessionId}
										job={job}
										now={now}
										controllable={roundRunning}
										roundId={currentRound.taskId}
										onError={setError}
									/>
								))}
							</ul>
						</Collapsible>
					)}
				</section>
			)}
			{error && (
				<p role="alert" className="mx-4 mt-3 shrink-0 rounded-lg bg-sakura-100 px-3 py-2 text-sm text-sakura-900">
					{error}
				</p>
			)}
			<ImageReaderContext.Provider value={imageReader}>
				<MessageList
					sessionId={active ? entry.agentId : null}
					view={merged}
					focusEntry={targetEntry !== undefined && target ? { id: targetEntry, nonce: target.nonce } : undefined}
					onLoadEarlier={active && before != null ? history : undefined}
					busy={view?.busy ?? false}
					emptyLabel={entry.status === "queued" ? t("subagent.queued") : t("subagent.noContent")}
				/>
			</ImageReaderContext.Provider>
			{waiting.length > 0 && (
				<section
					aria-label={t("subagent.pending.section")}
					className="shrink-0 border-t border-sakura-100 bg-ink-50/60 px-4 py-2 text-xs"
				>
					<p className="mb-1.5 flex min-w-0 items-center gap-1.5 text-ink-600">
						<span aria-hidden className="size-1.5 shrink-0 animate-pulse-soft rounded-full bg-tianyi-500" />
						<span className="shrink-0 font-semibold text-ink-700">
							{t("subagent.pending.title", { count: waiting.length })}
						</span>
						<span aria-hidden className="shrink-0 text-ink-300">
							·
						</span>
						<span className="min-w-0 truncate">{t("subagent.pending.hint")}</span>
					</p>
					<ul className="flex max-h-28 flex-col gap-1 overflow-y-auto">
						{waiting.map((item) => (
							<li
								key={item.id}
								className="flex min-w-0 items-start gap-2 rounded-xl border border-dashed border-tianyi-300 bg-surface px-2.5 py-1.5"
							>
								<span className="mt-px shrink-0 rounded-full bg-tianyi-100 px-2 py-0.5 text-tianyi-900">
									{t("subagent.pending.badge")}
								</span>
								<span className="line-clamp-2 min-w-0 flex-1 break-words text-sm text-ink-800" title={item.preview}>
									{item.preview || t("queue.imageOnly")}
								</span>
								{item.images > 0 && item.preview && (
									<span className="mt-0.5 shrink-0 text-ink-500">{t("queue.images", { count: item.images })}</span>
								)}
							</li>
						))}
					</ul>
				</section>
			)}
			{interactive && roundRunning && currentRound && currentSessionId && (
				<form
					key={currentRound.taskId}
					className="flex shrink-0 gap-2 border-t border-sakura-100 bg-base px-4 py-3"
					onSubmit={(e) => {
						e.preventDefault();
						const form = e.currentTarget;
						const message = String(new FormData(form).get("message") ?? "").trim();
						if (!message) return;
						// One key per draft: a retry after a failure is the same request, not a second message.
						const key = form.dataset.request ?? crypto.randomUUID();
						form.dataset.request = key;
						void appActions
							.roundAction(currentSessionId, currentRound.taskId, { message, key })
							.then(() => {
								// Typing since the send, or a newer send, replaced the key; that draft is not the one just delivered.
								if (form.dataset.request === key) {
									form.reset();
									delete form.dataset.request;
								}
								setError("");
							})
							.catch((e) => setError(String(e)));
					}}
				>
					<input
						name="message"
						className="focus-neko min-w-0 flex-1 rounded-xl border border-sakura-200 bg-surface px-3 py-2 text-sm"
						placeholder={t("roles.message")}
						aria-label={t("roles.message")}
						onChange={(e) => {
							delete e.currentTarget.form?.dataset.request;
						}}
						maxLength={8192}
					/>
					<button type="submit" className="btn-primary focus-neko rounded-xl px-3 py-2 text-sm">
						{t("roles.send")}
					</button>
				</form>
			)}
		</div>
	);
}

export function SubagentPanel({
	entries,
	selected,
	open,
	onSelect,
	onClose,
	approval,
	target,
}: {
	entries: SubagentSummary[];
	selected: string | null;
	open: boolean;
	onSelect: (id: string) => void;
	onClose: () => void;
	approval?: ReactNode;
	target?: { taskId: number; nonce: number };
}) {
	const t = useT();
	const panelWidth = usePanelWidth();
	const [visited, setVisited] = useState<string[]>([]);
	const [collapsed, setCollapsed] = useState<Collapsed>(readCollapsed);
	const toggle = (area: CollapsibleArea) => {
		const next = { ...collapsed, [area]: !collapsed[area] };
		setCollapsed(next);
		writeCollapsed(next);
	};
	const closeButton = useRef<HTMLButtonElement>(null);
	const panel = useRef<HTMLElement>(null);
	const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 1023px)").matches);
	useEffect(() => {
		const query = window.matchMedia("(max-width: 1023px)");
		const update = () => setNarrow(query.matches);
		query.addEventListener("change", update);
		return () => query.removeEventListener("change", update);
	}, []);
	useEffect(() => {
		if (selected !== null) setVisited((ids) => (ids.includes(selected) ? ids : [...ids, selected]));
	}, [selected]);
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
	return (
		// biome-ignore lint/a11y/useAriaPropsSupportedByRole: Narrow screens explicitly use the dialog role with aria-modal.
		<aside
			ref={panel}
			role={narrow ? "dialog" : "complementary"}
			aria-modal={narrow && open ? true : undefined}
			aria-label={t("subagent.title")}
			style={{ "--panel-w": `${panelWidth.width}px` } as CSSProperties}
			className={`${open ? "flex" : "hidden"} fixed inset-0 z-30 min-w-0 flex-col border-l border-sakura-200 bg-base lg:relative lg:z-auto lg:w-[var(--panel-w)] lg:max-w-[60vw] lg:shrink-0`}
			onKeyDown={(e) => {
				if (!e.currentTarget.contains(e.target as Node)) return;
				if (e.key === "Tab" && window.innerWidth < 1024) {
					const controls = [
						...e.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]),a[href],summary,[tabindex='0']"),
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
				<strong className="flex items-center gap-2 text-sm text-ink-800">
					{t("subagent.title")}
					<span className="rounded-full bg-tianyi-50 px-2 py-0.5 text-xs font-medium text-tianyi-800">
						{entries.length}
					</span>
				</strong>
				<button
					ref={closeButton}
					type="button"
					className="focus-neko rounded-lg px-2 py-1 text-sm text-ink-600 hover:bg-sakura-50"
					onClick={onClose}
				>
					{t("common.close")}
				</button>
			</div>
			<ul className="max-h-44 shrink-0 space-y-0.5 overflow-auto border-b border-sakura-100 p-2">
				{entries.map((entry) => (
					<li key={entry.agentId}>
						<button
							type="button"
							aria-pressed={selected === entry.agentId}
							className={`focus-neko flex w-full min-w-0 items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-sm ${selected === entry.agentId ? "bg-tianyi-100" : "hover:bg-sakura-50"}`}
							onClick={() => onSelect(entry.agentId)}
						>
							<span
								aria-hidden
								className={`size-2 shrink-0 rounded-full ${entry.status === "running" ? "animate-pulse-soft bg-tianyi-500" : entry.status === "queued" ? "bg-ink-300" : "border border-ink-300"}`}
							/>
							<span className="min-w-0 flex-1 truncate">
								<span className="font-medium text-tianyi-800">{entry.profileId ?? entry.role}</span>
								<span className="text-ink-400"> · </span>
								{entry.title}
							</span>
							{entry.worktree?.status === "active" && (
								<span
									className={`shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-medium ${
										entry.worktree.outcome === "conflict" || entry.worktree.outcome === "branch_changed"
											? "bg-sakura-100 text-sakura-900"
											: "bg-tianyi-50 text-tianyi-800"
									}`}
								>
									{t(`subagent.worktree.outcome.${entry.worktree.outcome}`)}
								</span>
							)}
							{entry.approvalCount > 0 && (
								<span className="shrink-0 rounded-full bg-sakura-100 px-1.5 text-xs font-medium text-sakura-900">
									{t("subagent.approvals", { count: entry.approvalCount })}
								</span>
							)}
							<span className="shrink-0 text-xs text-ink-500">{t("subagent.rounds", { count: entry.roundCount })}</span>
						</button>
					</li>
				))}
			</ul>
			{visited.map((id) => {
				const entry = entries.find((d) => d.agentId === id);
				return entry ? (
					<Detail
						key={id}
						entry={entry}
						active={open && id === selected}
						target={id === selected ? target : undefined}
						collapsed={collapsed}
						onToggle={toggle}
					/>
				) : null;
			})}
			{approval}
		</aside>
	);
}
