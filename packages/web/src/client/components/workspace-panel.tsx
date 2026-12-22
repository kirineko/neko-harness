import type { WireChangeSummary, WireGitScope, WireGitStatus, WireGitSummary } from "@neko-harness/gateway/contract";
import {
	type CSSProperties,
	type KeyboardEvent,
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { appActions } from "../lib/bootstrap";
import type { FileLinkTarget } from "../lib/file-link.ts";
import { useT } from "../lib/i18n/index.ts";
import { usePanelWidth } from "../lib/panel-width.ts";
import { useResource } from "../lib/use-resource.ts";
import { ancestorDirs } from "../lib/workspace.ts";
import { ChangeDetail, ChangesList } from "./changes-list";
import { FileTree } from "./file-tree";
import { FileViewer } from "./file-viewer";
import { GitChangesList } from "./git-changes-panel";
import { GitDiffDetail } from "./git-diff-detail";
import { Icon } from "./primitives";
import { ResizeHandle } from "./resize-handle";

type Tab = "files" | "changes";
type ChangesMode = "git" | "session";

/**
 * Right-hand workspace panel. The component stays mounted while closed (and is keyed by session by
 * the page), so tab, expanded directories and the open file survive close/reopen and reset on a session switch.
 * Closing aborts every in-flight request.
 */
export function WorkspacePanel({
	sessionId,
	open,
	onClose,
	changes,
	gitChanges,
	reveal,
	onRevealed,
}: {
	sessionId: string;
	open: boolean;
	onClose: () => void;
	changes: WireChangeSummary | undefined;
	gitChanges?: WireGitSummary | undefined;
	/** A file or folder to show, taken once: `onRevealed` clears it. */
	reveal?: FileLinkTarget | undefined;
	onRevealed?: () => void;
}) {
	const t = useT();
	const panelWidth = usePanelWidth();
	const api = useCallback(() => appActions.workspace(sessionId), [sessionId]);
	const [tab, setTab] = useState<Tab>("files");
	const [changesMode, setChangesMode] = useState<ChangesMode>("git");
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
	const [openFile, setOpenFile] = useState<string | null>(null);
	const [changeFile, setChangeFile] = useState<string | null>(null);
	const [gitSelected, setGitSelected] = useState<{ path: string; scope: WireGitScope } | null>(null);
	const [gitOverride, setGitOverride] = useState<WireGitStatus | undefined>(undefined);
	const [commitMessage, setCommitMessage] = useState("");
	const [refresh, setRefresh] = useState(0);
	const [gitRefresh, setGitRefresh] = useState(0);

	const revision = changes?.revision ?? 0;
	const gitAvailable = gitChanges?.available === true;
	const gitRevision = gitChanges?.revision ?? 0;
	const effectiveMode: ChangesMode = gitAvailable ? changesMode : "session";

	const ids = useId();
	const tabId = (name: Tab) => `${ids}-tab-${name}`;
	const panelId = `${ids}-panel`;

	const treeVisible = open && tab === "files" && openFile === null;
	const viewerVisible = open && tab === "files" && openFile !== null;
	const gitActive = open && tab === "changes" && effectiveMode === "git";
	const gitListVisible = gitActive && gitSelected === null;
	const gitDetailVisible = gitActive && gitSelected !== null;
	const sessionListVisible = open && tab === "changes" && effectiveMode === "session" && changeFile === null;
	const sessionDetailVisible = open && tab === "changes" && effectiveMode === "session" && changeFile !== null;

	// Session edit/write change list is fetched when shown, when viewing a file, or when overlaying agent badges on Git rows.
	const list = useResource(
		"changes",
		sessionListVisible || viewerVisible || (gitListVisible && (changes?.files ?? 0) > 0),
		() => api().changes(),
		revision,
	);

	const gitStatusVersion = `${gitRefresh}:${gitRevision}`;
	const gitStatus = useResource("git-status", gitActive, (signal) => api().gitStatus(signal), gitStatusVersion);

	// Clear optimistic override whenever a newer server snapshot arrives.
	const lastLoadedRef = useRef<WireGitStatus | undefined>(undefined);
	useEffect(() => {
		if (gitStatus.data !== lastLoadedRef.current) {
			lastLoadedRef.current = gitStatus.data;
			setGitOverride(undefined);
		}
	}, [gitStatus.data]);

	const activeGitStatus = gitOverride ?? gitStatus.data;

	const agentByPath = useMemo(() => {
		const map = new Map<string, readonly string[]>();
		for (const file of list.data?.files ?? []) {
			if (!file.outside && file.agents.length > 0) map.set(file.path, file.agents);
		}
		return map;
	}, [list.data]);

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

	// Back from the viewer lands on the tree row of the file that was open.
	const restoreFocus = useRef<string | null>(null);
	useEffect(() => {
		const path = restoreFocus.current;
		if (path === null || openFile !== null || tab !== "files") return;
		restoreFocus.current = null;
		[...(panel.current?.querySelectorAll<HTMLElement>("[role=treeitem][data-path]") ?? [])]
			.find((row) => row.dataset.path === path)
			?.focus();
	}, [openFile, tab]);

	const toggle = (path: string) =>
		setExpanded((previous) => {
			const next = new Set(previous);
			if (!next.delete(path)) next.add(path);
			return next;
		});
	const viewCurrent = (path: string) => {
		setExpanded((previous) => new Set([...previous, ...ancestorDirs(path)]));
		setOpenFile(path);
		setTab("files");
	};
	const showFolder = (path: string) => {
		const folders = path === "" ? [] : [...ancestorDirs(path), path];
		setExpanded((previous) => new Set([...previous, ...folders]));
		setOpenFile(null);
		setTab("files");
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: Only a new request moves the panel.
	useEffect(() => {
		if (!reveal) return;
		if (reveal.directory) showFolder(reveal.path);
		else viewCurrent(reveal.path);
		onRevealed?.();
	}, [reveal]);
	const selectTab = (next: Tab) => {
		setTab(next);
		document.getElementById(tabId(next))?.focus();
	};
	const onTabKey = (event: KeyboardEvent) => {
		if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
		event.preventDefault();
		selectTab(event.key === "ArrowLeft" || event.key === "Home" ? "files" : "changes");
	};

	const gitFileCount = activeGitStatus?.available ? activeGitStatus.files : (gitChanges?.files ?? 0);
	const sessionFileCount = changes?.files ?? 0;
	const fileCount = gitAvailable ? gitFileCount : sessionFileCount;

	const branchLabel = (() => {
		const src = activeGitStatus ?? gitChanges;
		if (!src?.available) return "";
		if (src.branch) return src.branch;
		if (src.detached)
			return src.headOid ? `${t("git.branch.detached")} (${src.headOid.slice(0, 7)})` : t("git.branch.detached");
		if (src.unborn) return t("git.branch.unborn");
		return t("git.branch.detached");
	})();
	const ahead = (activeGitStatus ?? gitChanges)?.ahead ?? 0;
	const behind = (activeGitStatus ?? gitChanges)?.behind ?? 0;

	const tabClass = (name: Tab) =>
		`focus-neko rounded-t-lg border-b-2 px-3 py-1.5 text-sm ${
			tab === name
				? "border-sakura-500 font-medium text-sakura-900"
				: "border-transparent text-ink-600 hover:bg-sakura-50"
		}`;
	return (
		// biome-ignore lint/a11y/useAriaPropsSupportedByRole: Narrow screens explicitly use the dialog role with aria-modal.
		<aside
			ref={panel}
			role={narrow ? "dialog" : "complementary"}
			aria-modal={narrow && open ? true : undefined}
			aria-label={t("common.workspace")}
			data-workspace-panel
			style={{ "--panel-w": `${panelWidth.width}px` } as CSSProperties}
			className={`${open ? "flex" : "hidden"} fixed inset-0 z-30 min-w-0 flex-col border-l border-sakura-200 bg-base lg:relative lg:z-auto lg:w-[var(--panel-w)] lg:max-w-[60vw] lg:shrink-0`}
			onKeyDown={(e) => {
				if (!e.currentTarget.contains(e.target as Node)) return;
				if (e.key === "Tab" && window.innerWidth < 1024) {
					const controls = [
						...e.currentTarget.querySelectorAll<HTMLElement>(
							"button:not([disabled]),a[href],summary,[tabindex='0'],[role=treeitem][tabindex='0'],textarea:not([disabled])",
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
				<strong className="text-sm text-ink-800">{t("common.workspace")}</strong>
				<button
					ref={closeButton}
					type="button"
					className="focus-neko rounded-lg px-2 py-1 text-sm text-ink-600 hover:bg-sakura-50"
					aria-label={t("wspanel.close")}
					onClick={onClose}
				>
					{t("common.close")}
				</button>
			</div>
			<div
				role="tablist"
				aria-label={t("wspanel.views")}
				className="flex shrink-0 gap-1 border-b border-sakura-100 px-2 pt-1"
			>
				<button
					type="button"
					role="tab"
					id={tabId("files")}
					aria-selected={tab === "files"}
					aria-controls={panelId}
					tabIndex={tab === "files" ? 0 : -1}
					className={tabClass("files")}
					onClick={() => setTab("files")}
					onKeyDown={onTabKey}
				>
					{t("wspanel.files")}
				</button>
				<button
					type="button"
					role="tab"
					id={tabId("changes")}
					aria-selected={tab === "changes"}
					aria-controls={panelId}
					tabIndex={tab === "changes" ? 0 : -1}
					className={tabClass("changes")}
					onClick={() => setTab("changes")}
					onKeyDown={onTabKey}
				>
					{t("wspanel.changes", { count: fileCount })}
				</button>
			</div>
			<div role="tabpanel" id={panelId} aria-labelledby={tabId(tab)} className="flex min-h-0 min-w-0 flex-1 flex-col">
				<div className={`${tab === "files" && openFile === null ? "flex" : "hidden"} min-h-0 flex-1 flex-col`}>
					<FileTree
						api={api}
						active={treeVisible}
						version={`${refresh}:${revision}`}
						expanded={expanded}
						selected={openFile}
						onToggle={toggle}
						onOpen={setOpenFile}
						onRefresh={() => setRefresh((value) => value + 1)}
					/>
				</div>
				{tab === "files" && openFile !== null && (
					<FileViewer
						key={openFile}
						api={api}
						path={openFile}
						active={viewerVisible}
						changes={list.data}
						backLabel={t("wspanel.backToTree")}
						onDirectory={() => showFolder(openFile)}
						onBack={() => {
							restoreFocus.current = openFile;
							setOpenFile(null);
						}}
					/>
				)}

				{tab === "changes" && gitAvailable && gitSelected === null && changeFile === null && (
					<div
						data-testid="git-changes-toolbar"
						className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-sakura-100 bg-surface px-2.5 py-1.5 text-xs"
					>
						<div className="flex min-w-0 items-center gap-1.5 text-ink-700">
							<span className="inline-flex shrink-0 text-ink-500" aria-hidden="true">
								<Icon name="fork" size={13} />
							</span>
							<span className="min-w-0 truncate font-mono font-medium" title={branchLabel}>
								{branchLabel}
							</span>
							{ahead > 0 && (
								<span
									className="shrink-0 rounded-full bg-ink-100 px-1.5 py-px font-mono text-[10px] text-diff-add tabular-nums"
									title={t("git.branch.ahead", { count: ahead })}
								>
									↑{ahead}
								</span>
							)}
							{behind > 0 && (
								<span
									className="shrink-0 rounded-full bg-ink-100 px-1.5 py-px font-mono text-[10px] text-diff-del tabular-nums"
									title={t("git.branch.behind", { count: behind })}
								>
									↓{behind}
								</span>
							)}
							{effectiveMode === "git" && (
								<button
									type="button"
									className="focus-neko inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-ink-500 hover:bg-sakura-50 hover:text-ink-800"
									aria-label={t("git.refresh")}
									title={t("git.refresh")}
									onClick={() => {
										setGitOverride(undefined);
										setGitRefresh((v) => v + 1);
									}}
								>
									<Icon name="reset" size={12} />
								</button>
							)}
						</div>
						<fieldset
							aria-label={t("git.view.label")}
							className="inline-flex shrink-0 rounded-lg border border-ink-200 bg-base p-0.5"
						>
							<button
								type="button"
								aria-pressed={effectiveMode === "git"}
								data-changes-mode="git"
								className={`focus-neko rounded-md px-2 py-0.5 text-[11px] font-medium ${
									effectiveMode === "git" ? "bg-surface text-sakura-800 shadow-xs" : "text-ink-600 hover:text-ink-900"
								}`}
								onClick={() => setChangesMode("git")}
							>
								{t("git.view.git")}
								<span className="ml-1 font-mono text-[10px] opacity-75 tabular-nums">{gitFileCount}</span>
							</button>
							<button
								type="button"
								aria-pressed={effectiveMode === "session"}
								data-changes-mode="session"
								className={`focus-neko rounded-md px-2 py-0.5 text-[11px] font-medium ${
									effectiveMode === "session"
										? "bg-surface text-sakura-800 shadow-xs"
										: "text-ink-600 hover:text-ink-900"
								}`}
								onClick={() => setChangesMode("session")}
							>
								{t("git.view.session")}
								<span className="ml-1 font-mono text-[10px] opacity-75 tabular-nums">{sessionFileCount}</span>
							</button>
						</fieldset>
					</div>
				)}

				{tab === "changes" && effectiveMode === "git" && gitSelected === null && (
					<GitChangesList
						api={api}
						statusData={activeGitStatus}
						loadStatus={gitStatus.status}
						loadError={gitStatus.error}
						agentByPath={agentByPath}
						commitMessage={commitMessage}
						onCommitMessageChange={setCommitMessage}
						onRetry={gitStatus.reload}
						onStatusUpdate={setGitOverride}
						onSelect={(path, scope) => setGitSelected({ path, scope })}
					/>
				)}
				{tab === "changes" && effectiveMode === "git" && gitSelected !== null && (
					<GitDiffDetail
						key={`${gitSelected.scope}:${gitSelected.path}`}
						api={api}
						path={gitSelected.path}
						scope={gitSelected.scope}
						statusData={activeGitStatus}
						active={gitDetailVisible}
						revision={gitRevision + gitRefresh}
						onScopeChange={(scope) => setGitSelected({ path: gitSelected.path, scope })}
						onStatusUpdate={setGitOverride}
						onBack={() => setGitSelected(null)}
						onView={viewCurrent}
					/>
				)}

				{tab === "changes" && effectiveMode === "session" && changeFile === null && (
					<>
						{gitChanges !== undefined && !gitChanges.available && gitChanges.reason === "not_repo" && (
							<p
								data-testid="git-not-repo-note"
								className="shrink-0 border-b border-sakura-100 bg-surface px-3 py-1.5 text-[11px] text-ink-500"
							>
								{t("git.notRepoNote")}
							</p>
						)}
						<ChangesList
							list={list.data}
							status={list.status}
							error={list.error}
							onRetry={list.reload}
							onSelect={setChangeFile}
						/>
					</>
				)}
				{tab === "changes" && effectiveMode === "session" && changeFile !== null && (
					<ChangeDetail
						key={changeFile}
						api={api}
						path={changeFile}
						active={sessionDetailVisible}
						revision={revision}
						outside={list.data?.files.some((file) => file.path === changeFile && file.outside)}
						onBack={() => setChangeFile(null)}
						onView={viewCurrent}
					/>
				)}
			</div>
		</aside>
	);
}
