import { messageTime, sessionName } from "@neko-harness/core/session-display";
import { useEffect, useId, useRef } from "react";
import type { NekoSessionSummary } from "../lib/gateway";
import { formatDateTime } from "../lib/i18n/format.ts";
import { type PlainKey, useT } from "../lib/i18n/index.ts";
import { WORKSPACE_FILTERS, type WorkspaceFilter } from "../lib/workspace-filter.ts";
import { folderName, Icon, Popover } from "./primitives";

export const WORKSPACE_FILTER_LABELS = {
	all: "sessions.filterAll",
	recent: "sessions.filterRecent",
	current: "sessions.filterCurrent",
} as const satisfies Record<WorkspaceFilter, PlainKey>;

export function SessionMenu({
	anchor,
	session,
	onRename,
	onArchive,
	onClose,
}: {
	anchor: HTMLElement;
	session: NekoSessionSummary | undefined;
	onRename: () => void;
	onArchive: () => void;
	onClose: () => void;
}) {
	const t = useT();
	return (
		<Popover anchor={anchor} label={t("sessions.actions")} onClose={onClose}>
			{session && (
				<div className="session-details">
					<strong>{sessionName(session, t("common.newSession"))}</strong>
					<small>{formatDateTime(messageTime(session))}</small>
				</div>
			)}
			<button type="button" className="chrome-row" onClick={onRename}>
				<Icon name="pencil" />
				{t("sessions.rename")}
			</button>
			<button type="button" className="chrome-row" onClick={onArchive}>
				<Icon name="archive" />
				{t("sessions.archive")}
			</button>
		</Popover>
	);
}

/** A choice applies at once and closes the menu; focus starts on the current choice, like a native select. */
export function WorkspaceFilterMenu({
	anchor,
	value,
	onSelect,
	onClose,
}: {
	anchor: HTMLElement;
	value: WorkspaceFilter;
	onSelect: (filter: WorkspaceFilter) => void;
	onClose: () => void;
}) {
	const t = useT();
	const headingId = useId();
	const group = useRef<HTMLDivElement>(null);
	// Runs after the popover has focused its first item.
	useEffect(() => {
		group.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
	}, []);
	return (
		<Popover anchor={anchor} label={t("sessions.filter")} onClose={onClose}>
			<div className="section-label" id={headingId}>
				{t("sessions.filter")}
			</div>
			<div role="radiogroup" aria-labelledby={headingId} ref={group}>
				{WORKSPACE_FILTERS.map((option) => (
					// biome-ignore lint/a11y/useSemanticElements: The popover moves arrow-key focus between buttons, so the radios stay buttons.
					<button
						type="button"
						role="radio"
						key={option}
						aria-checked={option === value}
						className="chrome-row filter-option"
						onClick={() => onSelect(option)}
					>
						<span className="filter-check" aria-hidden="true">
							{option === value && <Icon name="check" size={14} />}
						</span>
						<span className="filter-label">{t(WORKSPACE_FILTER_LABELS[option])}</span>
						{option === "recent" && <span className="filter-hint">{t("sessions.filterRecentHint")}</span>}
					</button>
				))}
			</div>
		</Popover>
	);
}

/**
 * The remove item stays focusable when it is refused (`aria-disabled`), so the popover always has something to focus
 * and the reason is read out and shown instead of hiding behind a tooltip.
 */
export function WorkspaceMenu({
	anchor,
	path,
	reason,
	disabled,
	onRemove,
	onClose,
}: {
	anchor: HTMLElement;
	path: string;
	/** Why the workspace cannot be removed, or null when it can. */
	reason: string | null;
	disabled: boolean;
	onRemove: () => void;
	onClose: () => void;
}) {
	const t = useT();
	const reasonId = useId();
	const blocked = disabled || reason !== null;
	return (
		<Popover anchor={anchor} label={t("sessions.workspaceMenu")} onClose={onClose}>
			<div className="session-details">
				<strong>{folderName(path)}</strong>
				<small className="path-text">{path}</small>
			</div>
			<button
				type="button"
				className="chrome-row menu-danger"
				data-workspace-remove={path}
				aria-disabled={blocked}
				aria-describedby={reason ? reasonId : undefined}
				aria-label={t("sessions.removeWorkspaceAria", { name: folderName(path) })}
				onClick={() => {
					if (!blocked) onRemove();
				}}
			>
				<Icon name="trash" />
				{t("sessions.removeWorkspace")}
			</button>
			{reason && (
				<p className="menu-note" id={reasonId}>
					{reason}
				</p>
			)}
		</Popover>
	);
}
