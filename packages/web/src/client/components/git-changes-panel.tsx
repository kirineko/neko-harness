import type { WorkspaceClient } from "@neko-harness/gateway/client-session";
import type {
	WireGitFileEntry,
	WireGitFileStatusCode,
	WireGitScope,
	WireGitStatus,
} from "@neko-harness/gateway/contract";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { localizeCoreError } from "../lib/i18n/core-text.ts";
import { useT } from "../lib/i18n/index.ts";
import { agentLabel, splitPath } from "../lib/workspace.ts";
import { Icon } from "./primitives";

export type WorkspaceGitApi = () => Pick<
	WorkspaceClient,
	"gitStatus" | "gitDiff" | "gitStage" | "gitUnstage" | "gitDiscard" | "gitCommit" | "gitGenerateCommitMessage"
>;

type GroupKey = "conflicts" | "staged" | "unstaged" | "untracked";

type PendingConfirm =
	| { kind: "delete"; path: string }
	| { kind: "discard"; path: string; scope: WireGitScope }
	| { kind: "discardAll"; paths: readonly string[] };

function badgeClass(status: WireGitFileStatusCode): string {
	return `git-badge git-badge-${status === "?" ? "Q" : status}`;
}

function errorMessage(error: unknown, t: ReturnType<typeof useT>): string {
	const raw = error instanceof Error ? error.message : String(error);
	return localizeCoreError(raw, t);
}

const ACTION_BTN =
	"focus-neko inline-flex h-6 items-center gap-1 rounded-md border border-transparent px-1.5 text-[11px] font-medium text-ink-600 hover:border-ink-200 hover:bg-surface hover:text-ink-900 disabled:opacity-45";

function GitFileRow(props: {
	file: WireGitFileEntry;
	scope: WireGitScope | "conflict";
	agents: readonly string[] | undefined;
	busy: boolean;
	onSelect(): void;
	onStage?: () => void;
	onUnstage?: () => void;
	onDiscard?: () => void;
}) {
	const t = useT();
	const { file, scope } = props;
	const { name, dir } = splitPath(file.path);
	return (
		<div
			className="group flex items-start gap-1 rounded-lg px-1.5 py-1 hover:bg-sakura-50/80 focus-within:bg-sakura-50/80"
			data-git-row={file.path}
			data-git-scope={scope}
		>
			<button
				type="button"
				title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
				className="focus-neko flex min-w-0 flex-1 flex-col gap-0.5 rounded-md px-1 py-0.5 text-left"
				onClick={props.onSelect}
			>
				<span className="flex min-w-0 items-center gap-1.5 text-sm text-ink-800">
					<span className={badgeClass(file.status)} aria-hidden="true">
						{file.status}
					</span>
					<span className="min-w-0 flex-1 truncate font-medium">{name}</span>
					{file.protected && (
						<span className="inline-flex shrink-0 items-center text-ink-400" title={t("git.diff.protected")}>
							<Icon name="shield" size={12} />
						</span>
					)}
					{file.added !== null && file.removed !== null && (
						<span className="shrink-0 font-mono text-[11px] tabular-nums">
							{file.added > 0 && <span className="text-diff-add">+{file.added}</span>}
							{file.added > 0 && file.removed > 0 && " "}
							{file.removed > 0 && <span className="text-diff-del">-{file.removed}</span>}
							{file.added === 0 && file.removed === 0 && <span className="text-ink-400">0</span>}
						</span>
					)}
				</span>
				<span className="flex min-w-0 flex-wrap items-center gap-1 pl-6 text-[11px] text-ink-500">
					<span className="min-w-0 max-w-full truncate" dir="ltr">
						{dir === "" ? t("changes.root") : dir}
					</span>
					{props.agents?.map((agent) => (
						<span
							key={agent}
							className="shrink-0 rounded-full border border-tianyi-200 bg-tianyi-50 px-1.5 py-px text-[10px] leading-4 text-tianyi-900"
						>
							{agentLabel(agent)}
						</span>
					))}
				</span>
			</button>
			<span className="flex shrink-0 items-center gap-0.5 pt-0.5 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100">
				{props.onStage && (
					<button
						type="button"
						className={ACTION_BTN}
						disabled={props.busy}
						aria-label={`${t("git.action.stage")} ${file.path}`}
						title={t("git.action.stage")}
						onClick={props.onStage}
					>
						<Icon name="plus" size={13} />
					</button>
				)}
				{props.onUnstage && (
					<button
						type="button"
						className={ACTION_BTN}
						disabled={props.busy}
						aria-label={`${t("git.action.unstage")} ${file.path}`}
						title={t("git.action.unstage")}
						onClick={props.onUnstage}
					>
						<Icon name="minus" size={13} />
					</button>
				)}
				{props.onDiscard && (
					<button
						type="button"
						className={`${ACTION_BTN} hover:text-diff-del`}
						disabled={props.busy}
						aria-label={`${t(scope === "untracked" ? "git.action.delete" : "git.action.discard")} ${file.path}`}
						title={t(scope === "untracked" ? "git.action.delete" : "git.action.discard")}
						onClick={props.onDiscard}
					>
						<Icon name={scope === "untracked" ? "trash" : "reset"} size={13} />
					</button>
				)}
			</span>
		</div>
	);
}

function GitSection(props: {
	title: string;
	count: number;
	tone?: "danger" | "default";
	open: boolean;
	onToggle(): void;
	actions?: React.ReactNode;
	children: React.ReactNode;
}) {
	if (props.count === 0) return null;
	return (
		<section className="border-b border-sakura-100/80 last:border-b-0">
			<div className="flex items-center gap-1 px-2 py-1.5">
				<button
					type="button"
					className="focus-neko flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-0.5 text-left text-xs font-semibold text-ink-700 hover:text-ink-900"
					aria-expanded={props.open}
					onClick={props.onToggle}
				>
					<span className={`inline-flex transition-transform ${props.open ? "" : "-rotate-90"}`} aria-hidden="true">
						<Icon name="chevron" size={13} />
					</span>
					<span className={props.tone === "danger" ? "text-diff-del" : undefined}>{props.title}</span>
					<span className="rounded-full bg-ink-100 px-1.5 py-px font-mono text-[10px] font-medium text-ink-600 tabular-nums">
						{props.count}
					</span>
				</button>
				{props.actions && <div className="flex shrink-0 items-center gap-1">{props.actions}</div>}
			</div>
			{props.open && <div className="px-1 pb-1.5">{props.children}</div>}
		</section>
	);
}

export function GitChangesList(props: {
	api: WorkspaceGitApi;
	statusData: WireGitStatus | undefined;
	loadStatus: "loading" | "ready" | "error";
	loadError: string | undefined;
	agentByPath: ReadonlyMap<string, readonly string[]>;
	commitMessage?: string;
	onCommitMessageChange?(next: string): void;
	onRetry(): void;
	onStatusUpdate(next: WireGitStatus): void;
	onSelect(path: string, scope: WireGitScope): void;
}) {
	const t = useT();
	const [collapsed, setCollapsed] = useState<ReadonlySet<GroupKey>>(() => new Set());
	const [busy, setBusy] = useState(false);
	const [generating, setGenerating] = useState(false);
	const [localMessage, setLocalMessage] = useState("");
	const message = props.commitMessage ?? localMessage;
	const setMessage = props.onCommitMessageChange ?? setLocalMessage;
	const [actionError, setActionError] = useState<string | null>(null);
	const [commitNotice, setCommitNotice] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
	const commitInputId = useId();
	const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

	useEffect(
		() => () => {
			if (noticeTimer.current) clearTimeout(noticeTimer.current);
		},
		[],
	);

	const toggleGroup = (key: GroupKey) => {
		setCollapsed((prev) => {
			const next = new Set(prev);
			if (!next.delete(key)) next.add(key);
			return next;
		});
	};

	const runMutation = async (work: () => Promise<WireGitStatus>) => {
		setBusy(true);
		setActionError(null);
		setCommitNotice(null);
		try {
			const next = await work();
			props.onStatusUpdate(next);
		} catch (error) {
			setActionError(errorMessage(error, t));
		} finally {
			setBusy(false);
		}
	};

	const handleConfirm = async () => {
		const pending = confirm;
		if (!pending) return;
		setConfirm(null);
		if (pending.kind === "delete") {
			await runMutation(() =>
				props.api().gitDiscard({ path: pending.path, scope: "untracked", confirmUntracked: true }),
			);
		} else if (pending.kind === "discard") {
			await runMutation(() => props.api().gitDiscard({ path: pending.path, scope: pending.scope }));
		} else {
			await runMutation(() => props.api().gitDiscard({ paths: pending.paths, scope: "unstaged" }));
		}
	};

	const handleGenerate = async () => {
		setGenerating(true);
		setActionError(null);
		try {
			const res = await props.api().gitGenerateCommitMessage();
			setMessage(res.message);
		} catch (error) {
			setActionError(errorMessage(error, t));
		} finally {
			setGenerating(false);
		}
	};

	const handleCommit = async () => {
		const trimmed = message.trim();
		if (!trimmed || !props.statusData || props.statusData.staged === 0) return;
		setBusy(true);
		setActionError(null);
		setCommitNotice(null);
		try {
			const result = await props.api().gitCommit(trimmed);
			setMessage("");
			props.onStatusUpdate(result.status);
			setCommitNotice(t("git.commit.succeeded", { sha: result.sha, summary: result.summary }));
			if (noticeTimer.current) clearTimeout(noticeTimer.current);
			noticeTimer.current = setTimeout(() => setCommitNotice(null), 5000);
		} catch (error) {
			setActionError(errorMessage(error, t));
		} finally {
			setBusy(false);
		}
	};

	const onCommitKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
			event.preventDefault();
			void handleCommit();
		}
	};

	const data = props.statusData;
	const stagedCount = data?.staged ?? 0;
	const hasAnyChanges = (data?.files ?? 0) > 0;
	const canCommit = !busy && !generating && stagedCount > 0 && message.trim().length > 0;

	return (
		<div className="flex min-h-0 flex-1 flex-col" data-testid="git-changes-list">
			{confirm && (
				<div
					role="alertdialog"
					aria-modal="false"
					aria-label={
						confirm.kind === "delete"
							? t("git.confirm.deleteTitle")
							: confirm.kind === "discard"
								? t("git.confirm.discardTitle")
								: t("git.confirm.discardAllTitle")
					}
					data-testid="git-confirm-banner"
					className="shrink-0 border-b border-sakura-200 bg-sakura-50 px-3 py-2.5 text-xs"
				>
					<p className="font-semibold text-ink-900">
						{confirm.kind === "delete"
							? t("git.confirm.deleteTitle")
							: confirm.kind === "discard"
								? t("git.confirm.discardTitle")
								: t("git.confirm.discardAllTitle")}
					</p>
					<p className="mt-1 break-words text-ink-700">
						{confirm.kind === "delete"
							? t("git.confirm.deleteBody", { path: confirm.path })
							: confirm.kind === "discard"
								? t("git.confirm.discardBody", { path: confirm.path })
								: t("git.confirm.discardAllBody", { count: confirm.paths.length })}
					</p>
					<div className="mt-2 flex justify-end gap-2">
						<button
							type="button"
							className="focus-neko rounded-lg border border-ink-200 bg-surface px-2.5 py-1 text-xs font-medium text-ink-700 hover:bg-ink-50"
							onClick={() => setConfirm(null)}
						>
							{t("git.confirm.cancel")}
						</button>
						<button
							type="button"
							className="btn-danger focus-neko rounded-lg text-xs"
							onClick={() => void handleConfirm()}
						>
							{t("git.confirm.confirm")}
						</button>
					</div>
				</div>
			)}

			<div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
				{props.loadStatus === "error" && (
					<div role="alert" className="flex flex-wrap items-center gap-2 p-3 text-xs text-diff-del">
						<span className="min-w-0 break-words">
							{t("git.statusFailed", { error: localizeCoreError(props.loadError ?? "", t) })}
						</span>
						<button
							type="button"
							className="focus-neko rounded-md border border-sakura-300 px-2 py-0.5 text-ink-800"
							onClick={props.onRetry}
						>
							{t("common.retry")}
						</button>
					</div>
				)}

				{!data && props.loadStatus === "loading" && (
					<output className="block p-3 text-xs text-ink-500">{t("common.loadingEllipsis")}</output>
				)}

				{data && !hasAnyChanges && (
					<div data-testid="git-changes-empty" className="flex flex-col items-center gap-2 px-4 py-8 text-center">
						<span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-ink-100 text-diff-add">
							<Icon name="check" size={18} />
						</span>
						<p className="text-xs text-ink-600">{t("git.clean")}</p>
					</div>
				)}

				{data && hasAnyChanges && (
					<>
						<GitSection
							title={t("git.group.conflicts")}
							count={data.conflictFiles.length}
							tone="danger"
							open={!collapsed.has("conflicts")}
							onToggle={() => toggleGroup("conflicts")}
						>
							{data.conflictFiles.map((file) => (
								<GitFileRow
									key={`conflict:${file.path}`}
									file={file}
									scope="conflict"
									agents={props.agentByPath.get(file.path)}
									busy={busy}
									onSelect={() => props.onSelect(file.path, "unstaged")}
									onStage={() => void runMutation(() => props.api().gitStage({ paths: [file.path] }))}
								/>
							))}
						</GitSection>

						<GitSection
							title={t("git.group.staged")}
							count={data.stagedFiles.length}
							open={!collapsed.has("staged")}
							onToggle={() => toggleGroup("staged")}
							actions={
								<button
									type="button"
									className={ACTION_BTN}
									disabled={busy}
									onClick={() => void runMutation(() => props.api().gitUnstage({ all: true }))}
								>
									{t("git.action.unstageAll")}
								</button>
							}
						>
							{data.stagedFiles.map((file) => (
								<GitFileRow
									key={`staged:${file.path}`}
									file={file}
									scope="staged"
									agents={props.agentByPath.get(file.path)}
									busy={busy}
									onSelect={() => props.onSelect(file.path, "staged")}
									onUnstage={() => void runMutation(() => props.api().gitUnstage({ paths: [file.path] }))}
									onDiscard={() => setConfirm({ kind: "discard", path: file.path, scope: "staged" })}
								/>
							))}
						</GitSection>

						<GitSection
							title={t("git.group.unstaged")}
							count={data.unstagedFiles.length}
							open={!collapsed.has("unstaged")}
							onToggle={() => toggleGroup("unstaged")}
							actions={
								<>
									<button
										type="button"
										className={ACTION_BTN}
										disabled={busy}
										onClick={() =>
											void runMutation(() => props.api().gitStage({ paths: data.unstagedFiles.map((f) => f.path) }))
										}
									>
										{t("git.action.stageAll")}
									</button>
									<button
										type="button"
										className={`${ACTION_BTN} hover:text-diff-del`}
										disabled={busy}
										onClick={() => setConfirm({ kind: "discardAll", paths: data.unstagedFiles.map((f) => f.path) })}
									>
										{t("git.action.discardAll")}
									</button>
								</>
							}
						>
							{data.unstagedFiles.map((file) => (
								<GitFileRow
									key={`unstaged:${file.path}`}
									file={file}
									scope="unstaged"
									agents={props.agentByPath.get(file.path)}
									busy={busy}
									onSelect={() => props.onSelect(file.path, "unstaged")}
									onStage={() => void runMutation(() => props.api().gitStage({ paths: [file.path] }))}
									onDiscard={() => setConfirm({ kind: "discard", path: file.path, scope: "unstaged" })}
								/>
							))}
						</GitSection>

						<GitSection
							title={t("git.group.untracked")}
							count={data.untrackedFiles.length}
							open={!collapsed.has("untracked")}
							onToggle={() => toggleGroup("untracked")}
							actions={
								<button
									type="button"
									className={ACTION_BTN}
									disabled={busy}
									onClick={() =>
										void runMutation(() => props.api().gitStage({ paths: data.untrackedFiles.map((f) => f.path) }))
									}
								>
									{t("git.action.stageAll")}
								</button>
							}
						>
							{data.untrackedFiles.map((file) => (
								<GitFileRow
									key={`untracked:${file.path}`}
									file={file}
									scope="untracked"
									agents={props.agentByPath.get(file.path)}
									busy={busy}
									onSelect={() => props.onSelect(file.path, "untracked")}
									onStage={() => void runMutation(() => props.api().gitStage({ paths: [file.path] }))}
									onDiscard={() => setConfirm({ kind: "delete", path: file.path })}
								/>
							))}
						</GitSection>

						{data.truncated && (
							<p role="note" className="px-3 py-2 text-xs text-diff-del">
								{t("git.truncatedList")}
							</p>
						)}
					</>
				)}
			</div>

			{/* Sticky commit composer */}
			<div className="shrink-0 border-t border-sakura-200 bg-surface p-2.5" data-testid="git-commit-box">
				{actionError && (
					<div
						role="alert"
						data-testid="git-action-error"
						className="mb-2 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-sakura-200 bg-sakura-50 px-2.5 py-1.5 font-mono text-[11px] text-diff-del"
					>
						{actionError}
					</div>
				)}
				{commitNotice && (
					<output
						data-testid="git-commit-notice"
						className="mb-2 block truncate rounded-lg border border-tianyi-200 bg-tianyi-50 px-2.5 py-1 text-xs text-diff-add"
					>
						{commitNotice}
					</output>
				)}
				<textarea
					id={commitInputId}
					rows={2}
					value={message}
					disabled={busy || generating}
					aria-label={t("git.commit.aria")}
					placeholder={t("git.commit.placeholder")}
					className="focus-neko block w-full resize-none rounded-lg border border-ink-200 bg-base px-2.5 py-1.5 text-xs text-ink-900 placeholder:text-ink-400 disabled:opacity-60"
					onChange={(e) => setMessage(e.target.value)}
					onKeyDown={onCommitKeyDown}
				/>
				<div className="mt-2 flex items-center justify-between gap-2">
					<button
						type="button"
						className="focus-neko inline-flex items-center gap-1 rounded-lg border border-ink-200 bg-base px-2.5 py-1 text-xs font-medium text-ink-700 hover:bg-sakura-50 hover:text-sakura-800 disabled:opacity-45"
						disabled={busy || generating || !hasAnyChanges}
						onClick={() => void handleGenerate()}
					>
						<Icon
							name={generating ? "spinner" : "sparkles"}
							size={13}
							className={generating ? "animate-spin" : undefined}
						/>
						<span>{t(generating ? "git.commit.generating" : "git.commit.generate")}</span>
					</button>
					<button
						type="button"
						className="btn-primary focus-neko inline-flex items-center gap-1 rounded-lg px-3 py-1 text-xs font-medium disabled:opacity-45"
						disabled={!canCommit}
						onClick={() => void handleCommit()}
					>
						<span>
							{busy
								? t("git.commit.submitting")
								: stagedCount > 0
									? t("git.commit.submit", { count: stagedCount })
									: t("git.commit.submitEmpty")}
						</span>
					</button>
				</div>
			</div>
		</div>
	);
}
