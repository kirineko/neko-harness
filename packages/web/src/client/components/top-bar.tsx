import { sessionName } from "@neko-harness/core/session-display";
import { appearanceStore, type TranscriptMode, useAppearance } from "../lib/appearance.ts";
import { getDesktopPlatform } from "../lib/desktop-bridge.ts";
import { type PlainKey, useT } from "../lib/i18n/index.ts";
import type { ConnPhase } from "../lib/store";
import { useNekoState } from "../lib/store";
import { ExportMenu } from "./export-menu";
import { OpenWorkspaceMenu } from "./open-workspace-menu";
import { folderName, Icon, useMobile } from "./primitives";
import { TodoButton } from "./todo-panel";
import { UpdateNotice } from "./update-notice";

const PHASE_KEYS: Record<ConnPhase, PlainKey> = {
	ready: "common.connected",
	connecting: "common.connecting",
	reconnecting: "common.reconnecting",
	error: "common.connectionFailed",
};

export function TopBar(props: {
	conn: ConnPhase;
	onToggleSessions: () => void;
	sidebarOpen?: boolean;
	rightPanelOpen?: boolean;
	onToggleJobs?: () => void;
	jobsOpen?: boolean;
	subagents?: { open: boolean; count: number; running: number; approvals: number; onToggle: () => void };
	todos?: { open: boolean; onToggle: () => void; panelId: string };
	/** Present only on a gateway with the workspace browser; `count` is the number of files the agent changed. */
	workspace?: { open: boolean; count: number; onToggle: () => void };
}) {
	const t = useT();
	const mobile = useMobile();
	const { workspaceRoot, currentSessionId, operating, sessions, view } = useNekoState();
	const { transcriptMode } = useAppearance();
	const setTranscriptMode = (mode: TranscriptMode) => appearanceStore().set({ transcriptMode: mode });
	const modeLabel = t(transcriptMode === "light" ? "appearance.transcript.light" : "appearance.transcript.raw");
	// `jobs` is absent on a gateway without background jobs, so the entry stays hidden there.
	const jobs = view?.jobs;
	const running = jobs?.filter((job) => job.status === "running").length ?? 0;
	const current = sessions.find((session) => session.id === currentSessionId);
	const desktopSidebarOpen = !mobile && props.sidebarOpen === true;
	const hideDesktopToggle = getDesktopPlatform() !== null && desktopSidebarOpen;
	return (
		<>
			<header
				className="chrome topbar"
				data-sidebar-open={desktopSidebarOpen ? "true" : "false"}
				data-right-panel-open={props.rightPanelOpen ? "true" : "false"}
			>
				{!hideDesktopToggle && (
					<button
						type="button"
						className="icon-btn"
						aria-label={t("topbar.toggleSidebar")}
						title={t("topbar.toggleSidebar")}
						aria-expanded={props.sidebarOpen}
						onClick={props.onToggleSessions}
					>
						<Icon name="panel" />
					</button>
				)}
				<div className="topbar-title">
					<span className="topbar-path" title={workspaceRoot}>
						<Icon name="folder" size={16} />
						<span className="truncate min-w-0">{folderName(workspaceRoot) || t("common.workspace")}</span>
					</span>
					<span className="topbar-sep" aria-hidden="true">
						/
					</span>
					<span
						className="topbar-session truncate"
						title={current ? sessionName(current, t("common.newSession")) : undefined}
					>
						{current ? sessionName(current, t("common.newSession")) : t("common.newSession")}
					</span>
				</div>
				<div className="topbar-actions">
					<output
						className={`conn-status ${props.conn === "ready" ? "is-connected" : props.conn === "error" ? "is-error" : ""}`}
						title={operating ? t("topbar.switching") : t(PHASE_KEYS[props.conn])}
					>
						<span className={props.conn === "ready" && !operating ? "sr-only" : undefined}>
							{operating ? t("topbar.switching") : t(PHASE_KEYS[props.conn])}
						</span>
					</output>
					{props.todos && (
						<TodoButton open={props.todos.open} onToggle={props.todos.onToggle} panelId={props.todos.panelId} />
					)}
					{props.subagents && props.subagents.count > 0 && (
						<button
							type="button"
							data-subagents-entry
							className={`focus-neko topbar-pill${props.subagents.approvals > 0 ? " is-alert" : ""}`}
							aria-expanded={props.subagents.open}
							title={t("subagent.title")}
							onClick={props.subagents.onToggle}
						>
							{t("chat.subagents", { count: props.subagents.count })}
							{props.subagents.approvals > 0 ? t("chat.subagentsApproval", { count: props.subagents.approvals }) : ""}
							{props.subagents.running > 0 ? t("chat.subagentsRunning", { count: props.subagents.running }) : ""}
						</button>
					)}
					{jobs !== undefined && jobs.length > 0 && props.onToggleJobs && (
						<button
							type="button"
							className="focus-neko topbar-pill"
							aria-expanded={props.jobsOpen}
							title={t("job.panel")}
							onClick={props.onToggleJobs}
						>
							{t("topbar.jobs", {
								state:
									running > 0
										? t("topbar.jobsRunning", { count: running })
										: t("topbar.jobsCount", { count: jobs.length }),
							})}
						</button>
					)}
					<fieldset className="topbar-mode-switch" aria-label={t("topbar.transcriptGroup")}>
						<button
							type="button"
							className="focus-neko topbar-mode-option"
							data-transcript-mode-btn="light"
							aria-pressed={transcriptMode === "light"}
							onClick={() => setTranscriptMode("light")}
						>
							{t("appearance.transcript.light")}
						</button>
						<button
							type="button"
							className="focus-neko topbar-mode-option"
							data-transcript-mode-btn="raw"
							aria-pressed={transcriptMode === "raw"}
							onClick={() => setTranscriptMode("raw")}
						>
							{t("appearance.transcript.raw")}
						</button>
					</fieldset>
					<button
						type="button"
						className="focus-neko topbar-mode-compact"
						data-transcript-mode-compact
						aria-label={t("topbar.transcriptSwitch", { mode: modeLabel })}
						title={t("topbar.transcriptSwitch", { mode: modeLabel })}
						onClick={() => setTranscriptMode(transcriptMode === "light" ? "raw" : "light")}
					>
						<Icon name="layers" size={13} />
						<span>{modeLabel}</span>
					</button>
					<span className="topbar-divider" aria-hidden="true" />
					<OpenWorkspaceMenu ready={props.conn === "ready" && !operating} />
					{props.workspace && (
						<button
							type="button"
							data-workspace-entry
							className="icon-btn workspace-entry"
							aria-expanded={props.workspace.open}
							aria-label={
								props.workspace.count > 0
									? t("topbar.workspaceAria", { count: props.workspace.count })
									: t("common.workspace")
							}
							title={t("topbar.workspaceTitle")}
							onClick={props.workspace.onToggle}
						>
							<Icon name="panel-right" />
							{props.workspace.count > 0 && (
								<span className="workspace-badge" aria-hidden="true">
									{props.workspace.count > 99 ? "99+" : props.workspace.count}
								</span>
							)}
						</button>
					)}
					<ExportMenu />
				</div>
			</header>
			<UpdateNotice />
		</>
	);
}
