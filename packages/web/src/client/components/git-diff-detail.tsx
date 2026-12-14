import type { WireGitScope, WireGitStatus } from "@neko-harness/gateway/contract";
import { useState } from "react";
import { localizeCoreError } from "../lib/i18n/core-text.ts";
import { useT } from "../lib/i18n/index.ts";
import { useResource } from "../lib/use-resource.ts";
import { splitPath } from "../lib/workspace.ts";
import { DiffView } from "./diff-view";
import type { WorkspaceGitApi } from "./git-changes-panel";
import { Icon } from "./primitives";

export function GitDiffDetail(props: {
	api: WorkspaceGitApi;
	path: string;
	scope: WireGitScope;
	statusData: WireGitStatus | undefined;
	active: boolean;
	revision: number;
	onScopeChange(next: WireGitScope): void;
	onStatusUpdate(next: WireGitStatus): void;
	onBack(): void;
	onView(path: string): void;
}) {
	const t = useT();
	const [busy, setBusy] = useState(false);
	const [actionError, setActionError] = useState<string | null>(null);
	const [confirmAction, setConfirmAction] = useState<"delete" | "discard" | null>(null);

	const detail = useResource(
		`git-diff:${props.scope}:${props.path}`,
		props.active,
		(signal) => props.api().gitDiff(props.path, props.scope, signal),
		props.revision,
	);

	const hasStaged = props.statusData?.stagedFiles.some((f) => f.path === props.path) ?? false;
	const hasUnstaged = props.statusData?.unstagedFiles.some((f) => f.path === props.path) ?? false;
	const showScopeToggle = hasStaged && hasUnstaged;
	const entry =
		props.scope === "staged"
			? props.statusData?.stagedFiles.find((f) => f.path === props.path)
			: props.scope === "unstaged"
				? props.statusData?.unstagedFiles.find((f) => f.path === props.path)
				: props.statusData?.untrackedFiles.find((f) => f.path === props.path);
	const isDeleted = entry?.status === "D";
	const { name, dir } = splitPath(props.path);
	const data = detail.data;

	const runOp = async (work: () => Promise<WireGitStatus>, preferredScopes: readonly WireGitScope[]) => {
		setBusy(true);
		setActionError(null);
		try {
			const next = await work();
			props.onStatusUpdate(next);
			const hasInScope = (sc: WireGitScope) =>
				sc === "staged"
					? next.stagedFiles.some((f) => f.path === props.path)
					: sc === "unstaged"
						? next.unstagedFiles.some((f) => f.path === props.path)
						: next.untrackedFiles.some((f) => f.path === props.path);
			const surviving = preferredScopes.find(hasInScope);
			if (!surviving) {
				props.onBack();
			} else if (surviving !== props.scope) {
				props.onScopeChange(surviving);
			} else {
				detail.reload();
			}
		} catch (error) {
			const raw = error instanceof Error ? error.message : String(error);
			setActionError(localizeCoreError(raw, t));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="git-diff-detail">
			<div className="flex shrink-0 flex-col gap-1.5 border-b border-sakura-100 bg-surface px-3 py-2 text-xs">
				<div className="flex min-w-0 items-center gap-2">
					<button
						type="button"
						className="focus-neko shrink-0 rounded-lg border border-sakura-300 px-2 py-0.5 text-sakura-800 hover:bg-sakura-50"
						onClick={props.onBack}
					>
						{t("git.action.backToList")}
					</button>
					<strong className="min-w-0 flex-1 truncate text-sm text-ink-800" title={props.path}>
						{name}
					</strong>
					{data && data.kind === "diff" && (
						<span className="shrink-0 font-mono text-xs tabular-nums">
							<span className="text-diff-add">+{data.added}</span>{" "}
							<span className="text-diff-del">-{data.removed}</span>
						</span>
					)}
				</div>

				<div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-ink-500">
					<span className="min-w-0 truncate" title={props.path} dir="ltr">
						{dir === "" ? t("viewer.workspaceRoot") : dir}
					</span>
					<div className="flex shrink-0 flex-wrap items-center gap-1">
						{showScopeToggle && (
							<fieldset
								aria-label={t("git.scope.switch")}
								className="inline-flex rounded-lg border border-ink-200 bg-base p-0.5"
							>
								{(["staged", "unstaged"] as const).map((sc) => (
									<button
										key={sc}
										type="button"
										aria-pressed={props.scope === sc}
										className={`focus-neko rounded-md px-2 py-0.5 text-[11px] font-medium ${
											props.scope === sc ? "bg-surface text-sakura-800 shadow-xs" : "text-ink-600 hover:text-ink-900"
										}`}
										onClick={() => props.onScopeChange(sc)}
									>
										{t(sc === "staged" ? "git.scope.staged" : "git.scope.unstaged")}
									</button>
								))}
							</fieldset>
						)}
						{props.scope === "staged" ? (
							<button
								type="button"
								disabled={busy}
								className="focus-neko rounded-lg border border-ink-200 bg-base px-2 py-0.5 text-[11px] font-medium text-ink-700 hover:bg-sakura-50 disabled:opacity-45"
								onClick={() =>
									void runOp(() => props.api().gitUnstage({ paths: [props.path] }), ["unstaged", "untracked", "staged"])
								}
							>
								{t("git.action.unstage")}
							</button>
						) : (
							<button
								type="button"
								disabled={busy}
								className="focus-neko rounded-lg border border-ink-200 bg-base px-2 py-0.5 text-[11px] font-medium text-ink-700 hover:bg-sakura-50 disabled:opacity-45"
								onClick={() =>
									void runOp(() => props.api().gitStage({ paths: [props.path] }), ["staged", "unstaged", "untracked"])
								}
							>
								{t("git.action.stage")}
							</button>
						)}
						<button
							type="button"
							disabled={busy}
							className="focus-neko rounded-lg border border-ink-200 bg-base px-2 py-0.5 text-[11px] font-medium text-diff-del hover:bg-sakura-50 disabled:opacity-45"
							onClick={() => setConfirmAction(props.scope === "untracked" ? "delete" : "discard")}
						>
							{t(props.scope === "untracked" ? "git.action.delete" : "git.action.discard")}
						</button>
						{!isDeleted && data?.kind !== "protected" && (
							<button
								type="button"
								className="focus-neko rounded-lg border border-sakura-300 px-2 py-0.5 text-[11px] font-medium text-sakura-800 hover:bg-sakura-50"
								onClick={() => props.onView(props.path)}
							>
								{t("changes.viewCurrent")}
							</button>
						)}
					</div>
				</div>
			</div>

			{confirmAction && (
				<div role="alertdialog" className="shrink-0 border-b border-sakura-200 bg-sakura-50 px-3 py-2 text-xs">
					<p className="font-semibold text-ink-900">
						{t(confirmAction === "delete" ? "git.confirm.deleteTitle" : "git.confirm.discardTitle")}
					</p>
					<p className="mt-1 break-words text-ink-700">
						{t(confirmAction === "delete" ? "git.confirm.deleteBody" : "git.confirm.discardBody", {
							path: props.path,
						})}
					</p>
					<div className="mt-2 flex justify-end gap-2">
						<button
							type="button"
							className="focus-neko rounded-lg border border-ink-200 bg-surface px-2.5 py-1 text-xs text-ink-700"
							onClick={() => setConfirmAction(null)}
						>
							{t("git.confirm.cancel")}
						</button>
						<button
							type="button"
							className="btn-danger focus-neko rounded-lg text-xs"
							onClick={() => {
								const act = confirmAction;
								setConfirmAction(null);
								void runOp(
									() =>
										props.api().gitDiscard({
											path: props.path,
											scope: props.scope,
											...(act === "delete" ? { confirmUntracked: true } : {}),
										}),
									[],
								);
							}}
						>
							{t("git.confirm.confirm")}
						</button>
					</div>
				</div>
			)}

			{actionError && (
				<div
					role="alert"
					className="shrink-0 border-b border-sakura-200 bg-sakura-50 px-3 py-1.5 text-xs text-diff-del"
				>
					{actionError}
				</div>
			)}

			<div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
				{detail.status === "error" && (
					<div role="alert" className="flex flex-wrap items-center gap-2 p-3 text-xs text-diff-del">
						<span className="min-w-0 break-words">
							{t("git.diffFailed", { error: localizeCoreError(detail.error ?? "", t) })}
						</span>
						<button
							type="button"
							className="focus-neko rounded-md border border-sakura-300 px-2 py-0.5 text-ink-800"
							onClick={detail.reload}
						>
							{t("common.retry")}
						</button>
					</div>
				)}
				{!data && detail.status === "loading" && (
					<output className="block p-3 text-xs text-ink-500">{t("common.loadingEllipsis")}</output>
				)}
				{data?.kind === "protected" && (
					<div
						data-testid="git-diff-protected"
						className="flex flex-col items-center gap-2 px-4 py-8 text-center text-xs text-ink-600"
					>
						<span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-ink-100 text-ink-500">
							<Icon name="shield" size={18} />
						</span>
						<p>{t("git.diff.protected")}</p>
					</div>
				)}
				{data?.kind === "binary" && (
					<div data-testid="git-diff-binary" className="p-4 text-center text-xs text-ink-600">
						{t("git.diff.binary")}
					</div>
				)}
				{data?.kind === "empty" && <p className="p-4 text-center text-xs text-ink-600">{t("git.diff.empty")}</p>}
				{data?.kind === "diff" && (
					<>
						{data.truncated && (
							<p
								role="note"
								className="shrink-0 border-b border-sakura-100 bg-sakura-50 px-3 py-1.5 text-xs text-diff-del"
							>
								{t("git.truncatedDiff")}
							</p>
						)}
						<DiffView
							diff={data.diff}
							path={props.path}
							format="git"
							className="min-h-0 flex-1 overflow-auto py-1 font-mono text-xs text-ink-800"
						/>
					</>
				)}
			</div>
		</div>
	);
}
