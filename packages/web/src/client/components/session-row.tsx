import { forkSource, messageTime, sessionName } from "@neko-harness/core/session-display";
import type { NekoSessionSummary } from "../lib/gateway";
import { formatDateTime, formatRelative } from "../lib/i18n/format.ts";
import { useT } from "../lib/i18n/index.ts";
import { sessionStatusText } from "../lib/interactions";
import { Icon } from "./primitives";

/** The status suffix carries a leading " · " meant for running text; on its own it reads without it. */
const trimSuffix = (text: string): string => text.replace(/^[\s·]+/, "");

export function SessionRow({
	session,
	sessions,
	active,
	disabled,
	now,
	menuOpen,
	onOpen,
	onMenu,
}: {
	session: NekoSessionSummary;
	/** The whole directory, only used to resolve the name a fork came from. */
	sessions: readonly NekoSessionSummary[];
	active: boolean;
	disabled: boolean;
	now: number;
	menuOpen: boolean;
	onOpen: () => void;
	onMenu: (anchor: HTMLElement) => void;
}) {
	const t = useT();
	const newName = t("common.newSession");
	const name = sessionName(session, newName);
	const time = messageTime(session);
	const exactTime = formatDateTime(time);
	const waiting = session.awaitingAnswer === true || session.awaitingApproval === true || session.awaitingPlan === true;
	const running = !waiting && session.status === "running";
	const failed = !waiting && session.status === "error";
	const status = sessionStatusText(session);
	const source = forkSource(session, sessions, newName);
	const forkLabel = session.forkedFrom
		? source !== undefined
			? t("sessions.forkedFrom", { name: source })
			: t("sessions.forked")
		: null;
	const tipId = `session-tip-${session.id}`;
	return (
		<li className={`session-row${active ? " is-active" : ""}`}>
			<button
				type="button"
				className="chrome-row session-select"
				disabled={disabled}
				title={[`${name}${status}`, exactTime, forkLabel].filter(Boolean).join("\n")}
				aria-current={active ? "page" : undefined}
				aria-describedby={tipId}
				onClick={onOpen}
			>
				{(waiting || running) && (
					<span className={`session-dot ${waiting ? "is-waiting" : "is-running"}`} aria-hidden="true" />
				)}
				<span className="session-copy">
					<span className="session-name truncate min-w-0">{name}</span>
					<span
						className={`session-meta${waiting ? " is-waiting font-semibold text-tianyi-800" : ""}${failed ? " is-error" : ""}`}
					>
						{forkLabel && (
							<span className="session-fork" data-session-fork title={forkLabel}>
								<Icon name="fork" size={12} />
							</span>
						)}
						{status !== "" ? (
							<span>{trimSuffix(status)}</span>
						) : (
							<time dateTime={new Date(time).toISOString()}>{formatRelative(time, now)}</time>
						)}
					</span>
				</span>
			</button>
			<span className="sr-only" id={tipId}>
				{name}
				{status} · {exactTime}
				{forkLabel ? ` · ${forkLabel}` : ""}
			</span>
			<button
				type="button"
				className="icon-btn row-more"
				data-session-menu={session.id}
				disabled={disabled}
				aria-label={t("sessions.actionsFor", { name })}
				aria-haspopup="dialog"
				aria-expanded={menuOpen}
				title={t("sessions.actions")}
				onClick={(e) => onMenu(e.currentTarget)}
			>
				<Icon name="more" />
			</button>
		</li>
	);
}
