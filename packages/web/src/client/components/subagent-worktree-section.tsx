import type { SubagentWorktreeView, WorktreeOutcome } from "@neko-harness/core/worktree-types";
import type { WireGitFileStatusCode } from "@neko-harness/gateway/contract";
import { useState } from "react";
import { appActions } from "../lib/bootstrap";
import { localizeCoreError } from "../lib/i18n/core-text.ts";
import { useT } from "../lib/i18n/index.ts";
import { useResource } from "../lib/use-resource.ts";
import { splitPath } from "../lib/workspace.ts";
import { DiffView } from "./diff-view";
import { Icon } from "./primitives";
import { WorktreeBadge } from "./subagent-cards";

function badgeClass(status: WireGitFileStatusCode): string {
	return `git-badge git-badge-${status === "?" ? "Q" : status}`;
}

export function SubagentWorktreeSection(props: {
	sessionId: string;
	agentId: string;
	worktree: SubagentWorktreeView;
	active: boolean;
	running: boolean;
	interactive: boolean;
	planMode: boolean;
	reloadKey: string | number;
}) {
	const t = useT();
	const { sessionId, agentId, worktree, active, running, interactive, planMode, reloadKey } = props;
	const [selectedPath, setSelectedPath] = useState<string | null>(null);
	const [busy, setBusy] = useState<"apply" | "discard" | null>(null);
	const [confirmDiscard, setConfirmDiscard] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [localOutcome, setLocalOutcome] = useState<WorktreeOutcome | null>(null);
	const [localConflicts, setLocalConflicts] = useState<readonly string[] | null>(null);
	const [localBranchMismatch, setLocalBranchMismatch] = useState<{
		current: string | null;
		base: string | null;
	} | null>(null);

	// Reset local overrides when the server projection advances to a new outcome or agent.
	const resetKey = `${agentId}:${worktree.outcome}:${worktree.status ?? ""}:${reloadKey}`;
	const [prevResetKey, setPrevResetKey] = useState(resetKey);
	if (prevResetKey !== resetKey) {
		setPrevResetKey(resetKey);
		setLocalOutcome(null);
		setLocalConflicts(null);
		setLocalBranchMismatch(null);
		setError(null);
		setConfirmDiscard(false);
	}

	const effectiveOutcome = localOutcome ?? worktree.outcome;
	const isActiveWorktree =
		worktree.status === "active" &&
		effectiveOutcome !== "auto_merged" &&
		effectiveOutcome !== "no_changes_cleaned" &&
		effectiveOutcome !== "discarded";

	const statusResource = useResource(
		`wt-status:${sessionId}:${agentId}`,
		active && interactive && isActiveWorktree,
		(signal) => appActions.workspace(sessionId).subagentWorktreeStatus(agentId, signal),
		`${reloadKey}:${worktree.outcome}:${worktree.status}`,
	);

	const diffResource = useResource(
		`wt-diff:${sessionId}:${agentId}:${selectedPath ?? ""}`,
		active && interactive && isActiveWorktree && selectedPath !== null,
		(signal) => appActions.workspace(sessionId).subagentWorktreeDiff(agentId, selectedPath!, signal),
		`${reloadKey}:${worktree.outcome}:${worktree.status}`,
	);

	// Fallback-to-shared notice when Git worktree could not be created.
	if (worktree.outcome === "fallback_shared") {
		return (
			<section
				data-testid="subagent-worktree-fallback"
				className="shrink-0 border-b border-sakura-100 bg-sakura-50/60 px-4 py-2 text-xs text-ink-700"
			>
				<WorktreeBadge worktree={worktree} showStats={false} />
			</section>
		);
	}

	// Non-active worktree: show a brief notice only if an in-panel action just completed.
	if (!isActiveWorktree) {
		if (!notice) return null;
		return (
			<output
				data-testid="subagent-worktree-notice"
				className="block shrink-0 border-b border-tianyi-200 bg-tianyi-50 px-4 py-2 text-xs text-tianyi-900"
			>
				{notice}
			</output>
		);
	}

	const statusData = statusResource.data;
	const files = statusData?.files ?? [];
	const totalFiles = statusData ? statusData.files.length : (worktree.files ?? 0);
	const totalAdded = statusData ? statusData.added : (worktree.added ?? 0);
	const totalRemoved = statusData ? statusData.removed : (worktree.removed ?? 0);
	const conflictFiles = localConflicts ?? worktree.conflictFiles ?? [];
	const branchChanged = effectiveOutcome === "branch_changed";
	const currentBranch = localBranchMismatch ? localBranchMismatch.current : (worktree.currentParentBranch ?? null);
	const baseBranch = localBranchMismatch ? localBranchMismatch.base : (worktree.baseBranch ?? null);

	const handleApply = async () => {
		if (busy) return;
		setBusy("apply");
		setError(null);
		setNotice(null);
		try {
			const res = await appActions.workspace(sessionId).subagentWorktreeApply(agentId);
			if (res.applied) {
				setSelectedPath(null);
				setLocalConflicts(null);
				setLocalBranchMismatch(null);
				setLocalOutcome(res.outcome);
				setNotice(t("subagent.worktree.applied"));
			} else {
				setLocalOutcome(res.outcome);
				setLocalConflicts(res.conflictFiles.length > 0 ? res.conflictFiles : null);
				if (res.outcome === "branch_changed") {
					setLocalBranchMismatch({
						current: res.currentBranch ?? null,
						base: res.baseBranch ?? worktree.baseBranch ?? null,
					});
				}
			}
		} catch (err) {
			const raw = err instanceof Error ? err.message : String(err);
			setError(localizeCoreError(raw, t));
		} finally {
			setBusy(null);
		}
	};

	const handleDiscard = async () => {
		if (busy) return;
		setBusy("discard");
		setError(null);
		setNotice(null);
		setConfirmDiscard(false);
		try {
			await appActions.workspace(sessionId).subagentWorktreeDiscard(agentId, { force: true });
			setSelectedPath(null);
			setLocalOutcome("discarded");
			setNotice(t("subagent.worktree.discarded"));
		} catch (err) {
			const raw = err instanceof Error ? err.message : String(err);
			setError(localizeCoreError(raw, t));
		} finally {
			setBusy(null);
		}
	};

	const displayWorktree: SubagentWorktreeView = {
		...worktree,
		outcome: effectiveOutcome,
		files: totalFiles,
		added: totalAdded,
		removed: totalRemoved,
	};

	const diffData = diffResource.data;
	const selectedSplit = selectedPath ? splitPath(selectedPath) : null;

	return (
		<section
			data-testid="subagent-worktree-section"
			aria-label={t("subagent.worktree.sectionTitle")}
			className="flex max-h-[50vh] shrink-0 flex-col border-b border-sakura-200 bg-surface text-xs"
		>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-sakura-100 bg-ink-50/60 px-4 py-2">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<span className="font-semibold text-ink-800">{t("subagent.worktree.sectionTitle")}</span>
					<WorktreeBadge worktree={displayWorktree} />
				</div>
				{interactive && !running && (
					<div className="flex shrink-0 flex-wrap items-center gap-1.5">
						<button
							type="button"
							disabled={busy !== null}
							onClick={() => void handleApply()}
							className="btn-primary focus-neko inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium disabled:opacity-50"
						>
							{busy === "apply" ? t("subagent.worktree.applying") : t("subagent.worktree.apply")}
						</button>
						<button
							type="button"
							disabled={busy !== null}
							onClick={() => setConfirmDiscard(true)}
							className="focus-neko inline-flex items-center gap-1 rounded-lg border border-sakura-300 bg-surface px-2.5 py-1 text-xs font-medium text-sakura-800 hover:bg-sakura-50 disabled:opacity-50"
						>
							{busy === "discard" ? t("subagent.worktree.discarding") : t("subagent.worktree.discard")}
						</button>
					</div>
				)}
			</div>

			{running && (
				<p className="border-b border-sakura-100 px-4 py-1.5 text-ink-500">{t("subagent.worktree.runningHint")}</p>
			)}

			{!running && planMode && (
				<p className="border-b border-sakura-100 bg-sakura-50/70 px-4 py-1.5 text-sakura-900">
					{t("core.error.worktreePlanBlocked")}
				</p>
			)}

			{confirmDiscard && (
				<div role="alertdialog" className="border-b border-sakura-200 bg-sakura-50 px-4 py-2.5">
					<p className="font-semibold text-ink-900">{t("subagent.worktree.discardConfirmTitle")}</p>
					<p className="mt-1 text-ink-700">{t("subagent.worktree.discardConfirmBody")}</p>
					<div className="mt-2 flex justify-end gap-2">
						<button
							type="button"
							className="focus-neko rounded-lg border border-ink-200 bg-surface px-2.5 py-1 text-xs text-ink-700"
							onClick={() => setConfirmDiscard(false)}
						>
							{t("git.confirm.cancel")}
						</button>
						<button
							type="button"
							className="btn-danger focus-neko rounded-lg px-2.5 py-1 text-xs"
							onClick={() => void handleDiscard()}
						>
							{t("git.confirm.confirm")}
						</button>
					</div>
				</div>
			)}

			{branchChanged && (
				<div role="alert" className="border-b border-sakura-200 bg-sakura-50 px-4 py-2 text-sakura-900">
					{t("subagent.worktree.branchChanged", {
						current: currentBranch ?? t("subagent.worktree.detached"),
						base: baseBranch ?? t("subagent.worktree.detached"),
					})}
				</div>
			)}

			{conflictFiles.length > 0 && (
				<div role="alert" className="border-b border-sakura-200 bg-sakura-50 px-4 py-2 text-sakura-900">
					<p className="font-semibold">{t("subagent.worktree.conflictTitle")}</p>
					<ul className="mt-1 space-y-0.5 font-mono text-[11px]">
						{conflictFiles.map((file) => (
							<li key={file} className="break-all">
								{file}
							</li>
						))}
					</ul>
				</div>
			)}

			{error && (
				<div role="alert" className="border-b border-sakura-200 bg-sakura-50 px-4 py-2 text-diff-del">
					{error}
				</div>
			)}

			{selectedPath !== null ? (
				<div className="flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="worktree-diff-detail">
					<div className="flex shrink-0 items-center gap-2 border-b border-sakura-100 bg-surface px-3 py-1.5">
						<button
							type="button"
							className="focus-neko shrink-0 rounded-lg border border-sakura-300 px-2 py-0.5 text-sakura-800 hover:bg-sakura-50"
							onClick={() => setSelectedPath(null)}
						>
							{t("git.action.backToList")}
						</button>
						<strong className="min-w-0 flex-1 truncate text-ink-800" title={selectedPath}>
							{selectedSplit?.name ?? selectedPath}
						</strong>
						{diffData?.kind === "diff" && (
							<span className="shrink-0 font-mono tabular-nums">
								<span className="text-diff-add">+{diffData.added}</span>{" "}
								<span className="text-diff-del">-{diffData.removed}</span>
							</span>
						)}
					</div>
					<div className="flex min-h-0 flex-1 flex-col overflow-auto bg-surface">
						{diffResource.status === "error" && (
							<div role="alert" className="flex flex-wrap items-center gap-2 p-3 text-diff-del">
								<span className="min-w-0 break-words">
									{t("git.diffFailed", { error: localizeCoreError(diffResource.error ?? "", t) })}
								</span>
								<button
									type="button"
									className="focus-neko rounded-md border border-sakura-300 px-2 py-0.5 text-ink-800"
									onClick={diffResource.reload}
								>
									{t("common.retry")}
								</button>
							</div>
						)}
						{!diffData && diffResource.status === "loading" && (
							<output className="block p-3 text-ink-500">{t("common.loadingEllipsis")}</output>
						)}
						{diffData?.kind === "protected" && (
							<div
								data-testid="worktree-diff-protected"
								className="flex flex-col items-center gap-2 px-4 py-6 text-center text-ink-600"
							>
								<span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-ink-100 text-ink-500">
									<Icon name="shield" size={16} />
								</span>
								<p>{t("git.diff.protected")}</p>
							</div>
						)}
						{diffData?.kind === "binary" && (
							<div data-testid="worktree-diff-binary" className="p-4 text-center text-ink-600">
								{t("git.diff.binary")}
							</div>
						)}
						{diffData?.kind === "empty" && <p className="p-4 text-center text-ink-600">{t("git.diff.empty")}</p>}
						{diffData?.kind === "diff" && (
							<>
								{diffData.truncated && (
									<p role="note" className="shrink-0 border-b border-sakura-100 bg-sakura-50 px-3 py-1 text-diff-del">
										{t("git.truncatedDiff")}
									</p>
								)}
								<DiffView
									diff={diffData.diff}
									path={selectedPath}
									format="git"
									className="min-h-0 flex-1 overflow-auto py-1 font-mono text-xs text-ink-800"
								/>
							</>
						)}
					</div>
				</div>
			) : (
				<div className="min-h-0 flex-1 overflow-auto px-3 py-1.5">
					{statusResource.status === "error" && (
						<div role="alert" className="flex flex-wrap items-center gap-2 py-2 text-diff-del">
							<span className="min-w-0 break-words">
								{t("subagent.worktree.loadFailed", { error: localizeCoreError(statusResource.error ?? "", t) })}
							</span>
							<button
								type="button"
								className="focus-neko rounded-md border border-sakura-300 px-2 py-0.5 text-ink-800"
								onClick={statusResource.reload}
							>
								{t("common.retry")}
							</button>
						</div>
					)}
					{!statusData && statusResource.status === "loading" && (
						<output className="block py-2 text-ink-500">{t("common.loadingEllipsis")}</output>
					)}
					{statusData && files.length === 0 && <p className="py-2 text-ink-500">{t("subagent.worktree.noChanges")}</p>}
					{statusData?.truncated && (
						<p role="note" className="mb-1 rounded-md bg-sakura-50 px-2 py-1 text-diff-del">
							{t("subagent.worktree.truncated")}
						</p>
					)}
					{files.length > 0 && (
						<ul className="space-y-0.5" data-testid="worktree-file-list">
							{files.map((file) => {
								const { name, dir } = splitPath(file.path);
								return (
									<li key={file.path}>
										<button
											type="button"
											title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
											onClick={() => setSelectedPath(file.path)}
											className="focus-neko flex w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-left hover:bg-sakura-50/80"
										>
											<span className={badgeClass(file.status)} aria-hidden="true">
												{file.status}
											</span>
											<span className="min-w-0 flex-1 truncate font-medium text-ink-800">{name}</span>
											{dir !== "" && (
												<span
													className="hidden min-w-0 max-w-[40%] truncate text-[11px] text-ink-500 sm:inline"
													dir="ltr"
												>
													{dir}
												</span>
											)}
											{file.protected && (
												<span
													className="inline-flex shrink-0 items-center text-ink-400"
													title={t("git.diff.protected")}
												>
													<Icon name="shield" size={12} />
												</span>
											)}
											{file.added !== null && file.removed !== null && (
												<span className="shrink-0 font-mono text-[11px] tabular-nums">
													{file.added > 0 && <span className="text-diff-add">+{file.added}</span>}
													{file.added > 0 && file.removed > 0 && " "}
													{file.removed > 0 && <span className="text-diff-del">-{file.removed}</span>}
												</span>
											)}
										</button>
									</li>
								);
							})}
						</ul>
					)}
				</div>
			)}
		</section>
	);
}
