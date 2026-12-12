import { messageTime } from "@neko-harness/core/session-display";
import { useId, useState } from "react";
import type { NekoSessionSummary } from "../lib/gateway";
import { useT } from "../lib/i18n/index.ts";
import { groupSessionsByRecency, type SessionGroupKey } from "../lib/session-groups.ts";
import { Icon } from "./primitives";
import { SessionRow } from "./session-row";

/** How many sessions a workspace panel lists before offering "show more"; the open session is always included. */
export const PANEL_PREVIEW = 6;

const GROUP_KEYS = {
	today: "sessions.group.today",
	week: "sessions.group.week",
	earlier: "sessions.group.earlier",
} as const satisfies Record<SessionGroupKey, string>;

export function WorkspaceSection({
	path,
	name,
	hint,
	sessions,
	directory,
	current,
	open,
	searching,
	currentSessionId,
	disabled,
	now,
	menuAnchor,
	onHeader,
	onFold,
	onNewSession,
	onOpenSession,
	onSessionMenu,
	onWorkspaceMenu,
}: {
	path: string;
	name: string;
	/** Where the folder lives, only set when another workspace has the same name; empty otherwise. */
	hint: string;
	/** Sessions of this workspace that match the search, newest first. */
	sessions: readonly NekoSessionSummary[];
	/** The whole session directory, only used to resolve fork sources. */
	directory: readonly NekoSessionSummary[];
	current: boolean;
	open: boolean;
	searching: boolean;
	currentSessionId: string | null;
	disabled: boolean;
	now: number;
	/** The element a popover is currently anchored to, so its trigger stays visible while it is open. */
	menuAnchor: HTMLElement | null;
	/** The name area: switches to this workspace, or folds it when it already is the current one. */
	onHeader: () => void;
	/** The arrow: only folds or unfolds, so a workspace can be looked at without becoming the current one. */
	onFold: () => void;
	onNewSession: () => void;
	onOpenSession: (sessionId: string) => void;
	onSessionMenu: (anchor: HTMLElement, sessionId: string) => void;
	onWorkspaceMenu: (anchor: HTMLElement) => void;
}) {
	const t = useT();
	const bodyId = useId();
	const [showAll, setShowAll] = useState(false);
	const waiting = sessions.some(
		(s) => s.awaitingAnswer === true || s.awaitingApproval === true || s.awaitingPlan === true,
	);
	const running = !waiting && sessions.some((s) => s.status === "running");
	const activeIndex = sessions.findIndex((s) => s.id === currentSessionId);
	const folded = Math.max(PANEL_PREVIEW, activeIndex + 1);
	const foldable = !searching && sessions.length > folded;
	const shown = foldable && !showAll ? sessions.slice(0, folded) : sessions;
	const groups = groupSessionsByRecency(shown, messageTime, now);
	const count = t("sessions.count", { count: sessions.length });
	const workspaceMenuOpen = menuAnchor?.dataset.workspaceMenu === path;
	return (
		<section className={`ws-panel${current ? " is-current" : ""}${open ? " is-open" : ""}`} data-workspace={path}>
			<div className="ws-header">
				<button
					type="button"
					className="icon-btn ws-disclose"
					aria-expanded={open}
					aria-controls={bodyId}
					aria-label={t("sessions.toggleWorkspace", { name })}
					title={t("sessions.toggleWorkspace", { name })}
					onClick={onFold}
				>
					<Icon name="chevron" size={14} className="ws-chevron" />
				</button>
				<button type="button" className="chrome-row ws-toggle" title={path} onClick={onHeader}>
					<span className="ws-mark">
						<Icon name="folder" size={15} />
					</span>
					<span className="ws-name truncate min-w-0">
						{name}
						{hint !== "" && <span className="ws-hint">{hint}</span>}
					</span>
					<span className="ws-meta">
						{(waiting || running) && (
							<span
								className={`session-dot ${waiting ? "is-waiting" : "is-running"}`}
								role="img"
								aria-label={waiting ? t("sessions.workspaceWaiting") : t("sessions.workspaceRunning")}
							/>
						)}
						<span className="ws-count" title={count}>
							<span aria-hidden="true">{sessions.length}</span>
							<span className="sr-only">{count}</span>
						</span>
					</span>
				</button>
				<div className={`ws-actions${workspaceMenuOpen ? " is-pinned" : ""}`}>
					<button
						type="button"
						className="icon-btn ws-new"
						disabled={disabled}
						aria-label={t("sessions.newInWorkspace", { name })}
						title={t("sessions.newInWorkspace", { name })}
						onClick={onNewSession}
					>
						<Icon name="plus" size={16} />
					</button>
					<button
						type="button"
						className="icon-btn ws-more"
						data-workspace-menu={path}
						disabled={disabled}
						aria-label={t("sessions.workspaceActions", { name })}
						aria-haspopup="dialog"
						aria-expanded={workspaceMenuOpen}
						title={t("sessions.workspaceMenu")}
						onClick={(e) => onWorkspaceMenu(e.currentTarget)}
					>
						<Icon name="more" />
					</button>
				</div>
			</div>
			{open && (
				<div className="ws-body" id={bodyId}>
					{current && !searching && (
						<button
							type="button"
							className="chrome-row ws-new-row"
							disabled={disabled}
							aria-label={t("sessions.newInWorkspace", { name })}
							title={t("sessions.newInWorkspace", { name })}
							onClick={onNewSession}
						>
							<Icon name="plus" size={14} />
							{t("sessions.new")}
						</button>
					)}
					{groups.map((group) => (
						<div key={group.key} className="session-group" data-session-group={group.key}>
							<div className="session-group-label">{t(GROUP_KEYS[group.key])}</div>
							<ul className="session-list">
								{group.items.map((session) => (
									<SessionRow
										key={session.id}
										session={session}
										sessions={directory}
										active={session.id === currentSessionId}
										disabled={disabled}
										now={now}
										menuOpen={menuAnchor?.dataset.sessionMenu === session.id}
										onOpen={() => onOpenSession(session.id)}
										onMenu={(anchor) => onSessionMenu(anchor, session.id)}
									/>
								))}
							</ul>
						</div>
					))}
					{foldable && (
						<button type="button" className="chrome-row ws-fold" onClick={() => setShowAll(!showAll)}>
							{showAll ? t("sessions.showLess") : t("sessions.showMore", { count: sessions.length - shown.length })}
						</button>
					)}
					{sessions.length === 0 && <div className="ws-empty">{t("sessions.empty")}</div>}
				</div>
			)}
		</section>
	);
}
