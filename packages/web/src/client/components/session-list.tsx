import { matchesSession, sessionName } from "@neko-harness/core/session-display";
import { Link } from "@tanstack/react-router";
import { type CSSProperties, useEffect, useMemo, useState } from "react";
import { appActions, reportError } from "../lib/bootstrap";
import { getDesktopPlatform } from "../lib/desktop-bridge.ts";
import { sortWorkspacesByRecency, workspaceSessions } from "../lib/gateway";
import { useT } from "../lib/i18n/index.ts";
import { useSidebarWidth } from "../lib/panel-width.ts";
import { useSessionTime } from "../lib/session-time";
import { isWorkspaceOpen, useSidebarState } from "../lib/sidebar-state.ts";
import { useNekoState } from "../lib/store";
import { applyWorkspaceFilter, useWorkspaceFilter } from "../lib/workspace-filter.ts";
import { folderName, Icon, Modal, parentHint, useMobile } from "./primitives";
import { RenameDialog } from "./rename-dialog";
import { ResizeHandle } from "./resize-handle";
import { ArchiveDialog, RemoveWorkspaceDialog } from "./session-dialogs";
import { SessionMenu, WORKSPACE_FILTER_LABELS, WorkspaceFilterMenu, WorkspaceMenu } from "./sidebar-menus";
import { WorkspacePicker } from "./workspace-picker";
import { WorkspaceSection } from "./workspace-section";

type Menu =
	| { anchor: HTMLElement; kind: "session"; id: string }
	| { anchor: HTMLElement; kind: "workspace"; path: string }
	| { anchor: HTMLElement; kind: "filter" };

type Dialog = { kind: "rename" | "archive"; id: string } | { kind: "remove"; path: string };

/**
 * The left sidebar: one collapsible panel per registered workspace with that workspace's sessions inside, so any
 * session of any workspace is one click away. Opening a session of another workspace makes that workspace current.
 */
export function SessionList({
	open,
	onClose,
	reserveWidth = 0,
}: {
	open: boolean;
	onClose: () => void;
	reserveWidth?: number;
}) {
	const t = useT();
	const state = useNekoState();
	const now = useSessionTime();
	const mobile = useMobile();
	const sidebarWidth = useSidebarWidth();
	const { open: openMap, toggle, follow } = useSidebarState();
	const { filter, setFilter } = useWorkspaceFilter();
	const macDesktop = !mobile && getDesktopPlatform() === "darwin";
	const [menu, setMenu] = useState<Menu | null>(null);
	const [dialog, setDialog] = useState<Dialog | null>(null);
	const [picker, setPicker] = useState(false);
	const [query, setQuery] = useState("");
	const disabled = state.phase !== "ready" || state.operating;
	const current = state.workspaceRoot;
	const searching = query.trim() !== "";

	// The workspace in use must be visible in the tree, so its panel opens whenever it becomes the current one.
	useEffect(() => follow(current), [current, follow]);

	const workspaces = useMemo(() => {
		const known = state.workspaces;
		const list =
			current === "" || known.some((w) => w.path === current) ? known : [...known, { path: current, createdAt: 0 }];
		return sortWorkspacesByRecency(list, state.sessions);
	}, [state.workspaces, state.sessions, current]);
	const visible = applyWorkspaceFilter(workspaces, state.sessions, filter, current, now);
	const hidden = workspaces.length - visible.length;
	const panels = visible
		.map((w) => ({
			path: w.path,
			sessions: workspaceSessions(state.sessions, w.path).filter((s) => matchesSession(s, query)),
		}))
		.filter((panel) => !searching || panel.sessions.length > 0);
	const sharedNames = new Set<string>();
	const seenNames = new Set<string>();
	for (const w of workspaces) {
		const name = folderName(w.path);
		if (seenNames.has(name)) sharedNames.add(name);
		seenNames.add(name);
	}
	const matched = panels.reduce((total, panel) => total + panel.sessions.length, 0);

	const act = (operation: Promise<void>) => {
		void operation
			.then(() => {
				if (mobile) onClose();
			})
			.catch(reportError);
	};
	// A click on the name makes another workspace the current one (it opens, with its latest session); only the current
	// one folds. While the gateway is busy the switch cannot run, so the click falls back to folding. The arrow beside
	// it always just folds, which is how a workspace is looked at without leaving the current one.
	const onHeader = (path: string) => {
		if (path === current || disabled) toggle(path, current);
		else void appActions.selectWorkspace(path).catch(reportError);
	};
	const launchRoot = state.webInfo?.launchRoot;
	const removeReason = (path: string): string | null =>
		path === launchRoot
			? t("sessions.removeWorkspaceLaunch")
			: state.workspaces.length <= 1
				? t("sessions.removeWorkspaceLast")
				: null;
	const filterLabel =
		filter === "all" ? t("sessions.filter") : t("sessions.filterTitle", { name: t(WORKSPACE_FILTER_LABELS[filter]) });
	const menuSession = menu?.kind === "session" ? state.sessions.find((s) => s.id === menu.id) : undefined;
	if (!open) return null;

	const collapse = (
		<button
			type="button"
			className="icon-btn sidebar-collapse-inline"
			aria-label={t("sessions.collapse")}
			title={t("sessions.collapse")}
			onClick={onClose}
		>
			<Icon name="panel" />
		</button>
	);
	const content = (
		<>
			{macDesktop && (
				<div className="sidebar-chrome-bar" data-sidebar-chrome-bar>
					{collapse}
				</div>
			)}
			<div className="sidebar-top">
				<div className="sidebar-heading">
					<div className="search-box">
						<Icon name="search" size={15} />
						<input
							aria-label={t("sessions.searchAria")}
							placeholder={t("sessions.searchPlaceholder")}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
						{query !== "" && (
							<button
								type="button"
								className="search-clear"
								aria-label={t("sessions.searchClear")}
								title={t("sessions.searchClear")}
								onClick={() => setQuery("")}
							>
								<Icon name="close" size={14} />
							</button>
						)}
					</div>
					{!mobile && !macDesktop && collapse}
				</div>
			</div>
			<div className="ws-section-label">
				<span>
					{t("sessions.workspaces")} <span className="section-count">{panels.length}</span>
				</span>
				<span className="ws-section-actions">
					<button
						type="button"
						className={`icon-btn ws-filter${filter === "all" ? "" : " is-filtered"}`}
						aria-label={filterLabel}
						aria-haspopup="dialog"
						aria-expanded={menu?.kind === "filter"}
						title={filterLabel}
						onClick={(e) => setMenu(menu?.kind === "filter" ? null : { anchor: e.currentTarget, kind: "filter" })}
					>
						<Icon name="filter" size={16} />
					</button>
					<button
						type="button"
						className="icon-btn"
						disabled={state.phase !== "ready"}
						aria-label={t("sessions.addWorkspace")}
						title={t("sessions.addWorkspace")}
						onClick={() => setPicker(true)}
					>
						<Icon name="folder-plus" size={16} />
					</button>
				</span>
			</div>
			{hidden > 0 && (
				<div className="ws-filter-note">
					<span>{t("sessions.filterHidden", { count: hidden })}</span>
					<button type="button" className="chrome-row ws-filter-reset" onClick={() => setFilter("all")}>
						{t("sessions.filterShowAll")}
					</button>
				</div>
			)}
			<div className="session-scroll">
				{panels.map((panel) => (
					<WorkspaceSection
						key={panel.path}
						path={panel.path}
						name={folderName(panel.path) || t("common.workspace")}
						hint={sharedNames.has(folderName(panel.path)) ? parentHint(panel.path) : ""}
						sessions={panel.sessions}
						directory={state.sessions}
						current={panel.path === current}
						open={searching || isWorkspaceOpen(openMap, panel.path, current)}
						searching={searching}
						currentSessionId={state.currentSessionId}
						disabled={disabled}
						now={now}
						menuAnchor={menu?.anchor ?? null}
						onHeader={() => onHeader(panel.path)}
						onFold={() => toggle(panel.path, current)}
						onNewSession={() => act(appActions.createSession(panel.path))}
						onOpenSession={(id) => act(appActions.openSession(id))}
						onSessionMenu={(anchor, id) => setMenu({ anchor, kind: "session", id })}
						onWorkspaceMenu={(anchor) => setMenu({ anchor, kind: "workspace", path: panel.path })}
					/>
				))}
				{(searching ? matched === 0 : panels.length === 0) && (
					<div className="empty-text">
						{state.phase !== "ready"
							? t("sessions.waitingGateway")
							: searching
								? t("sessions.noMatch")
								: t("sessions.empty")}
					</div>
				)}
			</div>
			<div className="sidebar-bottom">
				<Link
					to="/skills"
					className="chrome-row"
					onClick={() => {
						if (mobile) onClose();
					}}
				>
					<Icon name="store" />
					{t("sessions.market")}
				</Link>
				<Link
					to="/settings"
					className="chrome-row"
					onClick={() => {
						if (mobile) onClose();
					}}
				>
					<Icon name="settings" />
					{t("sessions.settings")}
				</Link>
			</div>
		</>
	);
	return (
		<>
			{mobile ? (
				<Modal title={t("sessions.drawer")} drawer onClose={onClose}>
					{content}
				</Modal>
			) : (
				<aside
					className="chrome sidebar"
					aria-label={t("sessions.drawer")}
					style={{ "--sidebar-width": `${sidebarWidth.width}px` } as CSSProperties}
				>
					{content}
					<ResizeHandle
						side="left"
						width={sidebarWidth.width}
						reserveWidth={reserveWidth}
						onChange={sidebarWidth.set}
						onCommit={sidebarWidth.commit}
						onReset={sidebarWidth.reset}
					/>
				</aside>
			)}
			{menu?.kind === "session" && (
				<SessionMenu
					anchor={menu.anchor}
					session={menuSession}
					onRename={() => {
						setDialog({ kind: "rename", id: menu.id });
						setMenu(null);
					}}
					onArchive={() => {
						setDialog({ kind: "archive", id: menu.id });
						setMenu(null);
					}}
					onClose={() => setMenu(null)}
				/>
			)}
			{menu?.kind === "workspace" && (
				<WorkspaceMenu
					anchor={menu.anchor}
					path={menu.path}
					reason={removeReason(menu.path)}
					disabled={disabled}
					onRemove={() => {
						setDialog({ kind: "remove", path: menu.path });
						setMenu(null);
					}}
					onClose={() => setMenu(null)}
				/>
			)}
			{menu?.kind === "filter" && (
				<WorkspaceFilterMenu
					anchor={menu.anchor}
					value={filter}
					onSelect={(next) => {
						setFilter(next);
						setMenu(null);
					}}
					onClose={() => setMenu(null)}
				/>
			)}
			{picker && <WorkspacePicker initialPath={current} onClose={() => setPicker(false)} />}
			{dialog?.kind === "remove" && <RemoveWorkspaceDialog path={dialog.path} onClose={() => setDialog(null)} />}
			{dialog?.kind === "archive" && <ArchiveDialog sessionId={dialog.id} onClose={() => setDialog(null)} />}
			{dialog?.kind === "rename" && (
				<RenameDialog
					initial={sessionName(
						state.sessions.find((s) => s.id === dialog.id) ?? { title: "", firstPromptPreview: "" },
						"",
					)}
					onSubmit={(title) => appActions.renameSession(dialog.id, title)}
					onClose={() => setDialog(null)}
				/>
			)}
		</>
	);
}
