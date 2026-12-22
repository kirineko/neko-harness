import type { ChatView, NekoSkillInfo } from "@neko-harness/core";
import { replaceMention } from "@neko-harness/core/file-mentions";
import { compactInstructions, type ImageFile } from "@neko-harness/core/image-transfer";
import { promptHistory } from "@neko-harness/core/input-history";
import { PERMISSION_MODES, type PermissionMode } from "@neko-harness/core/permissions";
import type { NekoWithdrawnInputs, WireQueuedInput } from "@neko-harness/gateway/contract";
import { Link } from "@tanstack/react-router";
import {
	type KeyboardEvent,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { appActions } from "../lib/bootstrap";
import { commandHistoryStore, useCommandHistory } from "../lib/command-history.ts";
import {
	type CommandQueryToken,
	commandQueryAt,
	commandSuggestions,
	isCommandQuery,
	leadingCommandToken,
	replaceCommandToken,
} from "../lib/command-suggestions.ts";
import { fitHeight } from "../lib/composer-height";
import { desktopUpdateErrorText, getDesktopBridge, isDesktopHost } from "../lib/desktop-bridge.ts";
import { localizeCoreError, localizeCoreText } from "../lib/i18n/core-text.ts";
import { getT, type PlainKey, useT } from "../lib/i18n/index.ts";
import { type HistoryBrowse, stepHistory } from "../lib/input-history";
import { PERMISSION_MODE_TEXT, parsePermissionCommandMode, permissionCommandArgs } from "../lib/permission-ui";
import {
	isPlanBusy,
	planCommandArgs,
	planErrorText,
	planModeLabel,
	planState,
	planUnsupportedText,
} from "../lib/plan-ui";
import { missingCredentialLabel, providerIssue, providerName } from "../lib/providers";
import { filterPendingQuestions, questionUi, useQuestionUi } from "../lib/question-ui";
import { getState, storeActions, useNekoState } from "../lib/store";
import {
	DEFAULT_UPGRADE_DRAFT_TTL_MS,
	readUpgradeDraft,
	removeUpgradeDraft,
	saveUpgradeDraft,
} from "../lib/upgrade-draft";
import { ComposerSuggestions } from "./composer-suggestions";
import { ComputerUseBar } from "./computer-use-bar";
import { useFileMentions } from "./file-mentions";
import { ModelPicker } from "./model-picker";
import { SpareSummary, useTurnQuota, useUsageQuota } from "./model-quota.tsx";
import { Icon, Popover } from "./primitives";
import { QueueBar } from "./queue-bar";
import { RunFailureBar } from "./run-failure-bar";

type Attachment = { id: string; file: File; error?: PlainKey; processing?: boolean };
type Draft = { text: string; files: Attachment[]; requestId: string };

const drafts = new Map<string, Draft>();
const draftListeners = new Set<() => void>();
const submitting = new Set<string>();
const composingSessions = new Set<string>();
const skillCache = new Map<string, readonly NekoSkillInfo[]>();
const COMMAND_PAGE_STEP = 6;

/** The session whose input takes focus once it is enabled, set by a fork that handed text back. */
let focusRequest: string | null = null;

/**
 * Text a fork gives back goes into that session's draft, unless something is already written there, and the
 * input takes focus once the session opens. It is never sent.
 */
export function seedComposerDraft(sessionId: string, text: string): void {
	const draft = drafts.get(sessionId);
	if (draft && (draft.text.trim() !== "" || draft.files.length > 0)) return;
	drafts.set(sessionId, { text, files: draft?.files ?? [], requestId: crypto.randomUUID() });
	focusRequest = sessionId;
	for (const listener of draftListeners) listener();
}

/** Appends what a stop withdrew to the draft of the session it ran in, shown or not; images are not restored. */
function restoreStoppedInputs(stopped: NekoWithdrawnInputs | undefined): void {
	if (!stopped || stopped.items.length === 0) return;
	const id = stopped.conversationId;
	const text = stopped.items.flatMap((item) => (item.text ? [item.text] : [])).join("\n");
	if (text) {
		const draft = drafts.get(id);
		const base = draft?.text ?? "";
		drafts.set(id, {
			text: base.trim() ? `${base}\n${text}` : text,
			files: draft?.files ?? [],
			requestId: crypto.randomUUID(),
		});
		for (const listener of draftListeners) listener();
	}
	if (stopped.items.some((item) => item.images > 0))
		storeActions.notice({ level: "info", text: getT()("composer.queue.imagesNotRestored") });
}

export async function stopRun(): Promise<void> {
	restoreStoppedInputs(await appActions.abort());
}

/** Stops desktop control and its holder's run; the holder's queued messages return to its draft. */
export async function stopDesktopControl(): Promise<void> {
	restoreStoppedInputs((await appActions.stopComputerUseControl())?.withdrawn);
}

/** Whether the user is actively editing here (non-empty draft, attachments, or IME composition); a question card then stays folded. */
export function composerEngaged(sessionId: string): boolean {
	if (composingSessions.has(sessionId)) return true;
	const draft = drafts.get(sessionId);
	return Boolean(draft && (draft.text.trim() !== "" || draft.files.length > 0));
}

function saveDraftBeforeUpgrade(options: { readonly persistent: boolean; readonly requireWebInfo: boolean }): boolean {
	const t = getT();
	const state = getState(),
		session = state.currentSessionId,
		key = session ?? `none:${state.workspaceRoot}`;
	const draft = drafts.get(key);
	if (submitting.size || state.operating) {
		storeActions.notice({ level: "info", text: t("composer.upgrade.sending") });
		return false;
	}
	if ([...drafts.values()].some((d) => d.files.length)) {
		storeActions.notice({ level: "info", text: t("composer.upgrade.attachments") });
		return false;
	}
	if (options.requireWebInfo && !state.webInfo) {
		storeActions.notice({ level: "error", text: t("composer.upgrade.notReady") });
		return false;
	}
	// Preserve other sessions' drafts by asking the user to handle them first.
	if ([...drafts.entries()].some(([id, d]) => id !== key && d.text.trim())) {
		storeActions.notice({ level: "info", text: t("composer.upgrade.otherDrafts") });
		return false;
	}
	if (!state.webInfo) return true;
	const storage = options.persistent ? localStorage : sessionStorage;
	try {
		saveUpgradeDraft(
			{
				version: 1,
				serverId: state.webInfo.serverId,
				workspace: state.workspaceRoot,
				session,
				text: draft?.text ?? "",
				requestId: draft?.requestId ?? crypto.randomUUID(),
				...(options.persistent ? { savedAt: Date.now() } : {}),
			},
			storage,
		);
	} catch {
		storeActions.notice({ level: "error", text: t("composer.upgrade.saveFailed") });
		return false;
	}
	return true;
}

export function reloadForUpgrade(): void {
	if (!saveDraftBeforeUpgrade({ persistent: false, requireWebInfo: true })) return;
	window.location.reload();
}

export async function triggerDesktopUpdate(): Promise<void> {
	const bridge = getDesktopBridge();
	if (bridge === null) return;
	if (!saveDraftBeforeUpgrade({ persistent: true, requireWebInfo: false })) return;
	try {
		await bridge.startUpdate();
	} catch {
		// 没有重启，正文仍在输入框里；留着持久草稿会在之后某次启动时被误恢复。
		try {
			removeUpgradeDraft(localStorage);
		} catch {}
		// IPC 拒绝的消息带 Electron 前缀且不随界面语言，失败原因以主进程推送的错误码为准。
		const state = await bridge.getUpdateState().catch(() => null);
		const t = getT();
		storeActions.notice({
			level: "error",
			text: t("update.desktopFailed", { error: desktopUpdateErrorText(state, t) }),
		});
	}
}

/** 进入安装阶段时用当前正文刷新已保存的桌面草稿，使有效期从即将重启时起算。 */
export function refreshDesktopUpgradeDraft(): void {
	try {
		const saved = readUpgradeDraft(localStorage);
		if (saved === null) return;
		const text = drafts.get(saved.session ?? `none:${saved.workspace}`)?.text ?? saved.text;
		saveUpgradeDraft({ ...saved, text, savedAt: Date.now() }, localStorage);
	} catch {}
}

const subscribeDrafts = (listener: () => void) => {
	draftListeners.add(listener);
	return () => {
		draftListeners.delete(listener);
	};
};

type Props = { busy: boolean; status: string | null; disabled?: boolean };

function formatTokens(tokens: number): string {
	if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
	if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
	return String(tokens);
}

function formatCost(cost: number): string {
	return `$${cost.toFixed(cost >= 1 ? 2 : 4)}`;
}

function Telemetry({ usage, provider }: { usage: ChatView["usage"]; provider: string | undefined }) {
	const t = useT();
	const id = useId();
	const quota = useUsageQuota(provider);
	const [open, setOpen] = useState(false);
	const stats = { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cost: formatCost(usage.cost) };
	return (
		<>
			<SpareSummary text={quota.warning} className="-mr-1 text-sakura-800 @max-[32rem]:hidden" />
			<button
				type="button"
				className="telemetry focus-neko shrink-0 rounded-full px-1.5 py-1 font-mono text-xs text-ink-500"
				aria-label={t("composer.usage.aria", stats)}
				aria-describedby={quota.detail ? id : undefined}
				aria-expanded={open}
				onFocus={() => setOpen(true)}
				onBlur={() => setOpen(false)}
				onClick={(event) => {
					event.currentTarget.focus();
					setOpen(true);
				}}
				onKeyDown={(event) => {
					if (event.key === "Escape") setOpen(false);
				}}
			>
				↑{formatTokens(usage.input)} ↓{formatTokens(usage.output)}
				<span className="telemetry-detail">
					<span aria-hidden>{t("composer.usage.detail", stats)}</span>
					{quota.detail && (
						<span id={id} className="mt-1 block border-t border-sakura-200 pt-1">
							{quota.detail}
						</span>
					)}
				</span>
			</button>
		</>
	);
}

export function Composer(props: Props) {
	const { currentSessionId, workspaceRoot } = useNekoState();
	return (
		<SessionComposer
			key={currentSessionId ?? `none:${workspaceRoot}`}
			sessionId={currentSessionId ?? `none:${workspaceRoot}`}
			{...props}
		/>
	);
}

function Thumbnail({ file }: { file: File }) {
	const [url, setUrl] = useState("");
	useEffect(() => {
		const next = URL.createObjectURL(file);
		setUrl(next);
		return () => URL.revokeObjectURL(next);
	}, [file]);
	return <img src={url || undefined} alt={file.name} className="h-16 w-20 rounded-lg object-cover" />;
}

function SessionComposer(props: Props & { sessionId: string }) {
	const { credentials, customProviders, view, models, workspaceRoot, phase, operating } = useNekoState();
	const t = useT();
	useTurnQuota(view);
	const active = view?.compaction?.active ?? [];
	if (!drafts.has(props.sessionId))
		drafts.set(props.sessionId, { text: "", files: [], requestId: crypto.randomUUID() });
	useEffect(() => {
		const desktop = isDesktopHost();
		const storage = desktop ? localStorage : sessionStorage;
		const recovery = readUpgradeDraft(storage, desktop ? { ttlMs: DEFAULT_UPGRADE_DRAFT_TTL_MS } : undefined),
			state = getState();
		if (
			recovery &&
			recovery.serverId === state.webInfo?.serverId &&
			recovery.workspace === workspaceRoot &&
			(recovery.session ?? `none:${workspaceRoot}`) === props.sessionId
		) {
			drafts.set(props.sessionId, { text: recovery.text, files: [], requestId: recovery.requestId });
			removeUpgradeDraft(storage);
			for (const listener of draftListeners) listener();
		}
	}, [props.sessionId, workspaceRoot]);

	const draft = useSyncExternalStore(subscribeDrafts, () => drafts.get(props.sessionId)!);

	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");
	const [note, setNote] = useState("");
	const [withdrawing, setWithdrawing] = useState<number | null>(null);
	const [menuMode, setMenuMode] = useState<"closed" | "slash" | "button">("closed");
	const [menuFilter, setMenuFilter] = useState("");
	const [buttonSubMode, setButtonSubMode] = useState<"commands" | "permission-mode">("commands");
	const [chainedSlashRange, setChainedSlashRange] = useState<{ readonly start: number; readonly end: number } | null>(
		null,
	);
	const [menuOpenEpoch, setMenuOpenEpoch] = useState(0);
	const [commandCursor, setCommandCursor] = useState(draft.text.length);
	const [skills, setSkills] = useState<readonly NekoSkillInfo[]>(() => skillCache.get(props.sessionId) ?? []);
	const [skillsLoaded, setSkillsLoaded] = useState<boolean>(() => skillCache.has(props.sessionId));
	const [skillsLoading, setSkillsLoading] = useState(false);
	const [selectedCommandKey, setSelectedCommandKey] = useState<string | null>(null);
	const [skillStatus, setSkillStatus] = useState<PlainKey | "">("");
	const commandHistory = useCommandHistory();
	const commandId = useId();
	const [drag, setDrag] = useState(false);
	const [permMenuAnchor, setPermMenuAnchor] = useState<HTMLElement | null>(null);
	const [permBusy, setPermBusy] = useState(false);
	const permButton = useRef<HTMLButtonElement>(null);
	const menuButton = useRef<HTMLButtonElement>(null);
	const textarea = useRef<HTMLTextAreaElement>(null);
	const card = useRef<HTMLDivElement>(null);
	const picker = useRef<HTMLInputElement>(null);
	const current = useRef(draft);
	current.current = draft;
	const menuOpen = menuMode !== "closed";
	const openMenu = (next: "closed" | "slash" | "button") => {
		if (next !== "closed" && menuMode === "closed") setMenuOpenEpoch((n) => n + 1);
		if (next === "closed" || next === "button" || menuMode === "closed") {
			setMenuFilter("");
			setButtonSubMode("commands");
			setChainedSlashRange(null);
			setSelectedCommandKey(null);
		}
		setMenuMode(next);
	};
	// The input is disabled while the fork is still being opened, so focus waits until it is enabled.
	useEffect(() => {
		const el = textarea.current;
		if (props.disabled || focusRequest !== props.sessionId || !el) return;
		focusRequest = null;
		el.focus();
		el.setSelectionRange(el.value.length, el.value.length);
	}, [props.disabled, props.sessionId]);
	useEffect(
		() => () => {
			composingSessions.delete(props.sessionId);
		},
		[props.sessionId],
	);
	const locked = useRef(false);
	const history = useMemo(() => promptHistory(view?.items ?? []), [view?.items]);
	const browse = useRef<HistoryBrowse | null>(null);
	const recalled = useRef<"start" | "end" | null>(null);
	const pendingCursor = useRef<number | null>(null);
	useLayoutEffect(() => {
		const el = textarea.current;
		if (!el) return;
		if (pendingCursor.current !== null) {
			const at = Math.max(0, Math.min(pendingCursor.current, el.value.length));
			pendingCursor.current = null;
			el.setSelectionRange(at, at);
			return;
		}
		if (!recalled.current) return;
		const at = recalled.current === "start" ? 0 : el.value.length;
		recalled.current = null;
		el.setSelectionRange(at, at);
	});
	// 高度由草稿内容派生：任何清空/替换草稿的路径（发送、切会话、恢复、历史回填）都经此重算。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 高度只取决于文字内容、会话与宽度，这些值是重算触发条件而不在回调中读取。
	useLayoutEffect(() => {
		const el = textarea.current;
		if (el) fitHeight(el);
	}, [draft.text, props.sessionId]);
	useEffect(() => {
		const el = textarea.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		let width = el.clientWidth;
		const observer = new ResizeObserver(() => {
			if (el.clientWidth === width) return;
			width = el.clientWidth;
			fitHeight(el);
		});
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	const recallHistory = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		const el = e.currentTarget;
		const step = stepHistory(browse.current, history, e, el.value, { start: el.selectionStart, end: el.selectionEnd });
		if (!step) return false;
		browse.current = step.browse;
		recalled.current = step.caret;
		mentions.follow(null);
		openMenu("closed");
		edit({ text: step.text });
		return true;
	};
	const update = (next: Draft) => {
		current.current = next;
		drafts.set(props.sessionId, next);
		for (const listener of draftListeners) listener();
	};
	const edit = (next: Partial<Draft>) => update({ ...current.current, ...next, requestId: crypto.randomUUID() });
	const issue = providerIssue(credentials, view?.agent.model?.provider, customProviders, models);
	const currentProviderName = providerName(view?.agent.model?.provider ?? "", customProviders);
	const missingKey = issue !== null;
	const model = models.find(
		(m) => m.provider === view?.agent.model?.provider && m.modelId === view?.agent.model?.modelId,
	);
	const noVision = draft.files.length > 0 && model !== undefined && !model.input.includes("image");
	const add = (files: File[]) => {
		const next: Attachment[] = files.map((file) => ({
			id: crypto.randomUUID(),
			file,
			processing: true,
			error: !["image/png", "image/jpeg", "image/webp"].includes(file.type)
				? "composer.attach.type"
				: file.size > 20 * 1024 * 1024
					? "composer.attach.size"
					: undefined,
		}));
		edit({ files: [...current.current.files, ...next] });
		for (const attachment of next) void validate(attachment);
	};
	const validate = async (attachment: Attachment) => {
		let error = attachment.error;
		if (!error) {
			try {
				const bitmap = await createImageBitmap(attachment.file);
				bitmap.close();
			} catch {
				error = "composer.attach.decode";
			}
		}
		const saved = drafts.get(props.sessionId);
		if (!saved?.files.some((a) => a.id === attachment.id)) return;
		const next = {
			...saved,
			files: saved.files.map((a) => (a.id === attachment.id ? { ...a, error, processing: false } : a)),
		};
		update(next);
	};
	const imageRequest = useRef<AbortController | null>(null);
	const creating = useRef(false);
	useEffect(
		() => () => {
			if (!creating.current) imageRequest.current?.abort();
		},
		[],
	);
	// 会话级 SWR 技能缓存：就绪时预热，每次打开静默刷新以实时反映磁盘变更，期间保留既有列表不闪烁。
	// biome-ignore lint/correctness/useExhaustiveDependencies: menuOpenEpoch 专门用于在每次重新展开菜单时触发后台刷新。
	useEffect(() => {
		if (props.sessionId.startsWith("none:")) {
			setSkills([]);
			setSkillsLoaded(false);
			setSkillsLoading(false);
			setSkillStatus("composer.skills.newSession");
			return;
		}
		if (phase !== "ready" || operating) {
			if (!skillCache.has(props.sessionId)) setSkillStatus("composer.skills.waiting");
			return;
		}
		const cached = skillCache.get(props.sessionId);
		if (cached !== undefined) {
			setSkills(cached);
			setSkillsLoaded(true);
		}
		const shouldFetch = menuOpen || cached === undefined;
		if (!shouldFetch) return;

		const controller = new AbortController();
		setSkillsLoading(true);
		if (cached === undefined) setSkillStatus("composer.skills.loading");
		void appActions
			.listSkills(props.sessionId, controller.signal)
			.then((list) => {
				if (controller.signal.aborted) return;
				skillCache.set(props.sessionId, list);
				setSkills(list);
				setSkillsLoaded(true);
				setSkillsLoading(false);
				setSkillStatus(list.length ? "" : "composer.skills.empty");
			})
			.catch(() => {
				if (controller.signal.aborted) return;
				setSkillsLoading(false);
				setSkillStatus("composer.skills.failed");
			});
		return () => {
			controller.abort();
			setSkillsLoading(false);
		};
	}, [props.sessionId, phase, operating, menuOpen, menuOpenEpoch]);
	const mentions = useFileMentions(textarea, card, workspaceRoot, phase === "ready" && !operating, (item, token) => {
		const before = current.current;
		if (item.kind === "file" && /\.(png|jpe?g|webp)$/i.test(item.path)) {
			if (imageRequest.current) return;
			const controller = new AbortController();
			imageRequest.current = controller;
			setError(t("composer.image.reading"));
			void (async () => {
				let sessionId = props.sessionId;
				if (sessionId.startsWith("none:")) {
					creating.current = true;
					await appActions.createSession();
					const state = getState();
					if (state.workspaceRoot !== workspaceRoot || !state.currentSessionId)
						throw new Error(t("composer.workspaceChanged"));
					sessionId = state.currentSessionId;
					drafts.set(sessionId, before);
					for (const listener of draftListeners) listener();
				}
				const file = await appActions.workspaceImage(item.path, sessionId, controller.signal);
				if (
					controller.signal.aborted ||
					getState().currentSessionId !== sessionId ||
					getState().workspaceRoot !== workspaceRoot
				)
					return;
				const saved = drafts.get(sessionId) ?? before;
				const attachment = {
					id: crypto.randomUUID(),
					file: new File([new Uint8Array(file.bytes)], file.name, { type: file.mimeType }),
				};
				const { end } = replaceMention(before.text, token, item.path, false);
				const text =
					saved.text === before.text ? before.text.slice(0, token.start) + before.text.slice(end) : saved.text;
				drafts.set(sessionId, { ...saved, text, files: [...saved.files, attachment], requestId: crypto.randomUUID() });
				for (const listener of draftListeners) listener();
				setError("");
			})()
				.catch((error) => {
					if (!controller.signal.aborted) {
						const text = error instanceof Error ? error.message : t("composer.image.readFailed");
						setError(text);
						if (creating.current) storeActions.notice({ level: "error", text });
					}
				})
				.finally(() => {
					if (imageRequest.current === controller) imageRequest.current = null;
				});
			return;
		}
		const replacement = replaceMention(before.text, token, item.path, item.kind === "directory");
		const el = textarea.current;
		if (el) {
			el.focus();
			el.setSelectionRange(token.start, replacement.end);
			// Native insertion preserves the browser undo stack where supported.
			const value = replacement.text.slice(
				token.start,
				replacement.text.length - (before.text.length - replacement.end),
			);
			if (!document.execCommand("insertText", false, value)) edit({ text: replacement.text });
			else edit({ text: el.value });
			// After the insertion above, whose input event would otherwise drop the anchor.
			mentions.follow({ before: before.text.slice(0, token.start), inserted: replacement.inserted });
			requestAnimationFrame(() => {
				el.setSelectionRange(replacement.cursor, replacement.cursor);
				if (item.kind === "directory") mentions.refresh();
			});
		}
	});
	// 压缩相位（自原 status-bar 迁入）：瞬态相位（已压缩/失败等）只在短时间内展示，
	// expired 为渲染期读取的派生状态，定时器仅负责到期时翻转这个布尔值。
	const context = view?.contextUsage;
	const latest = view?.compaction?.latest;
	const transient = latest && !["summarizing", "waiting-to-apply"].includes(latest.phase);
	const expiresAt = transient ? latest.at + (latest.phase === "failed" ? 10000 : 5000) : null;
	const [expired, setExpired] = useState(expiresAt !== null && expiresAt <= Date.now());
	useEffect(() => {
		setExpired(expiresAt !== null && expiresAt <= Date.now());
		if (expiresAt === null || expiresAt <= Date.now()) return;
		const timer = setTimeout(() => setExpired(true), expiresAt - Date.now());
		return () => clearTimeout(timer);
	}, [expiresAt]);
	const compaction = active.length
		? active.some((c) => c.retry)
			? t("composer.compaction.retrying")
			: active.some((c) => c.blocking)
				? t("composer.compaction.waiting")
				: t("composer.compaction.running")
		: view?.compaction?.failure
			? t("composer.compaction.failure", { error: view.compaction.failure.error })
			: latest && !expired
				? t(
						(
							{
								applied: "composer.compaction.applied",
								nothing: "composer.compaction.nothing",
								skipped: "composer.compaction.skipped",
								cancelled: "composer.compaction.cancelled",
								failed: "composer.compaction.failed",
								summarizing: "composer.compaction.running",
								"waiting-to-apply": "composer.compaction.applying",
							} as const
						)[latest.phase],
					)
				: null;
	const compactionFailed = !active.length && (!!view?.compaction?.failure || latest?.phase === "failed");
	const usage = view?.taskUsage ?? view?.usage ?? null;
	const compact = async (instructions: string) => {
		if (locked.current || props.disabled) return;
		locked.current = true;
		setPending(true);
		submitting.add(props.sessionId);
		setError("");
		const before = current.current;
		drafts.set(props.sessionId, before);
		try {
			await appActions.compact(instructions, props.sessionId);
			commandHistoryStore().record("compact");
			if (
				current.current === before &&
				drafts.get(props.sessionId) === before &&
				compactInstructions(before.text) !== null
			)
				update({ ...before, text: "", requestId: crypto.randomUUID() });
			openMenu("closed");
		} catch (e) {
			setError(e instanceof Error ? localizeCoreError(e.message) : t("composer.compactFailed"));
		} finally {
			locked.current = false;
			setPending(false);
			submitting.delete(props.sessionId);
		}
	};
	const plan = planState({ view, phase, operating });
	// Handled before any busy queueing: the command is never a message, never history, never sent to the model.
	const togglePlan = async (args: string, clearMode: "command-match" | "always" | "never" = "command-match") => {
		if (locked.current || props.disabled) return;
		setError("");
		setNote("");
		if (args !== "") {
			setNote(t("composer.plan.noArgs"));
			return;
		}
		if (props.sessionId.startsWith("none:")) {
			setNote(t("composer.plan.needSession"));
			return;
		}
		if (plan === null) {
			setNote(planUnsupportedText());
			return;
		}
		if (props.busy) {
			setNote(t("composer.plan.busy"));
			return;
		}
		locked.current = true;
		setPending(true);
		const before = current.current;
		try {
			await appActions.planMode(props.sessionId, plan.mode === "plan" ? "normal" : "plan");
			commandHistoryStore().record("plan");
			const shouldClear =
				clearMode === "always" || (clearMode === "command-match" && planCommandArgs(before.text) !== null);
			if (shouldClear && current.current === before && drafts.get(props.sessionId) === before)
				update({ ...before, text: "", requestId: crypto.randomUUID() });
			openMenu("closed");
		} catch (e) {
			const text = planErrorText(e);
			(isPlanBusy(e) ? setNote : setError)(text);
		} finally {
			locked.current = false;
			setPending(false);
		}
	};
	const sessionPerm = view?.permissions;
	const currentPermMode: PermissionMode = sessionPerm?.mode ?? "yolo";
	const switchPermissionMode = async (
		mode: PermissionMode,
		draftCleanup: "none" | "clear" | { readonly start: number; readonly end: number } = "none",
	) => {
		if (permBusy || props.disabled) return;
		setError("");
		setNote("");
		if (props.sessionId.startsWith("none:")) {
			setNote(t("permission.command.needSession"));
			return;
		}
		setPermBusy(true);
		const before = current.current;
		try {
			const res = await appActions.setSessionPermissionMode(props.sessionId, mode);
			commandHistoryStore().record(`permission:${mode}`);
			setPermMenuAnchor(null);
			openMenu("closed");
			if (draftCleanup !== "none" && current.current === before && drafts.get(props.sessionId) === before) {
				if (draftCleanup === "clear") {
					update({ ...before, text: "", requestId: crypto.randomUUID() });
				} else {
					const after = before.text.slice(draftCleanup.end);
					const stripEnd = after[0] === " " || after[0] === "\t" ? draftCleanup.end + 1 : draftCleanup.end;
					const nextText = before.text.slice(0, draftCleanup.start) + before.text.slice(stripEnd);
					update({ ...before, text: nextText, requestId: crypto.randomUUID() });
				}
			}
			const modeText = t(PERMISSION_MODE_TEXT[res.view.mode].short);
			setNote(
				res.cascadedCount > 0
					? t("permission.pill.switchedCascaded", { mode: modeText, count: res.cascadedCount })
					: t("permission.pill.switched", { mode: modeText }),
			);
		} catch (e) {
			setError(e instanceof Error ? localizeCoreError(e.message) : t("settings.permissions.saveFailed"));
		} finally {
			setPermBusy(false);
		}
	};
	const clearSessionRules = async () => {
		if (permBusy || props.disabled || props.sessionId.startsWith("none:")) return;
		setPermBusy(true);
		setError("");
		setNote("");
		try {
			await appActions.clearSessionPermissionRules(props.sessionId);
			setNote(t("permission.pill.cleared"));
		} catch (e) {
			setError(e instanceof Error ? localizeCoreError(e.message) : t("settings.permissions.saveFailed"));
		} finally {
			setPermBusy(false);
		}
	};
	const handlePermissionCommand = async (args: string) => {
		setError("");
		setNote("");
		if (args === "") {
			const before = current.current;
			if (props.sessionId.startsWith("none:")) {
				setNote(t("permission.command.needSession"));
				return;
			}
			if (permButton.current) {
				setPermMenuAnchor(permButton.current);
				if (current.current === before && drafts.get(props.sessionId) === before) {
					update({ ...before, text: "", requestId: crypto.randomUUID() });
				}
				openMenu("closed");
				return;
			}
			setNote(t("permission.command.usage"));
			return;
		}
		const mode = parsePermissionCommandMode(args);
		if (!mode) {
			setNote(t("permission.command.usage"));
			return;
		}
		await switchPermissionMode(mode, "clear");
	};
	const submit = async () => {
		const instructions = compactInstructions(current.current.text);
		if (instructions !== null) {
			await compact(instructions);
			return;
		}
		const planArgs = planCommandArgs(current.current.text);
		if (planArgs !== null) {
			await togglePlan(planArgs);
			return;
		}
		const permArgs = permissionCommandArgs(current.current.text);
		if (permArgs !== null) {
			await handlePermissionCommand(permArgs);
			return;
		}
		const before = current.current;
		drafts.set(props.sessionId, before);
		if (locked.current || props.disabled || missingKey || noVision || (!before.text.trim() && !before.files.length))
			return;
		mentions.follow(null);
		if (before.files.length > 4 || before.files.reduce((n, a) => n + a.file.size, 0) > 40 * 1024 * 1024) {
			setError(t("composer.attach.limit"));
			return;
		}
		if (before.files.some((a) => a.processing)) return;
		if (before.files.some((a) => a.error)) {
			setError(t("composer.attach.removeUnsupported"));
			return;
		}
		locked.current = true;
		setPending(true);
		submitting.add(props.sessionId);
		setError("");
		setNote("");
		try {
			const files: ImageFile[] = [];
			for (const a of before.files)
				files.push({ name: a.file.name, mimeType: a.file.type, bytes: new Uint8Array(await a.file.arrayBuffer()) });
			let target = props.sessionId;
			if (target.startsWith("none:")) {
				await appActions.createSession();
				const state = getState();
				if (state.workspaceRoot !== workspaceRoot || !state.currentSessionId)
					throw new Error(t("composer.workspaceChangedDraft"));
				target = state.currentSessionId;
				drafts.set(target, before);
				for (const listener of draftListeners) listener();
			}
			const submittedText = before.text.trim();
			await appActions.submit(submittedText, files, before.requestId, target);
			if (files.length === 0) {
				const skillMatch = /^\/skill:([^\s]+)/.exec(submittedText);
				if (skillMatch?.[1]) commandHistoryStore().record(`skill:${skillMatch[1]}`);
			}
			questionUi.clearSessionNotice(target);
			if (target !== props.sessionId) {
				drafts.set(target, { text: "", files: [], requestId: crypto.randomUUID() });
				for (const listener of draftListeners) listener();
			}
			const saved = drafts.get(props.sessionId);
			if (saved)
				update({
					text: saved.text === before.text ? "" : saved.text,
					files: saved.files.filter((a) => !before.files.some((sent) => sent.id === a.id)),
					requestId: crypto.randomUUID(),
				});
		} catch (e) {
			const message = e instanceof Error ? localizeCoreError(e.message) : t("composer.sendFailed");
			setError(message);
			if (getState().currentSessionId !== props.sessionId) storeActions.notice({ level: "error", text: message });
		} finally {
			locked.current = false;
			setPending(false);
			submitting.delete(props.sessionId);
		}
	};
	const activeToken = useMemo(
		() => (menuMode === "slash" ? commandQueryAt(draft.text, commandCursor) : null),
		[menuMode, draft.text, commandCursor],
	);
	const menuItems = useMemo(
		() =>
			menuMode === "button"
				? commandSuggestions(draft.text, skills, {
						plan: plan !== null,
						permissions: view?.permissions !== undefined,
						rawQuery: menuFilter,
						mode: buttonSubMode,
						recentKeys: commandHistory,
					})
				: commandSuggestions(draft.text, skills, {
						plan: plan !== null,
						permissions: view?.permissions !== undefined,
						cursor: commandCursor,
						recentKeys: commandHistory,
					}),
		[menuMode, draft.text, skills, plan, view?.permissions, menuFilter, buttonSubMode, commandCursor, commandHistory],
	);
	const selectedCommand = useMemo(() => {
		if (menuItems.length === 0) return 0;
		if (selectedCommandKey !== null) {
			const idx = menuItems.findIndex((item) => item.key === selectedCommandKey);
			if (idx !== -1) return idx;
		}
		return 0;
	}, [menuItems, selectedCommandKey]);
	// Lock the implicit first highlighted item by key so background SWR skill refreshes do not shift selection.
	useEffect(() => {
		if (menuOpen && selectedCommandKey === null && menuItems.length > 0) {
			setSelectedCommandKey(menuItems[0]!.key);
		}
	}, [menuOpen, selectedCommandKey, menuItems]);
	const applyCommandText = (token: CommandQueryToken | null, label: string, options?: { trailingSpace?: boolean }) => {
		const before = current.current.text;
		const replacement = replaceCommandToken(before, token, label, options);
		const el = textarea.current;
		pendingCursor.current = replacement.cursor;
		setCommandCursor(replacement.cursor);
		if (el) {
			el.focus();
			el.setSelectionRange(replacement.replaceStart, replacement.replaceEnd);
			const usedNative =
				typeof document.execCommand === "function" && document.execCommand("insertText", false, replacement.inserted);
			if (usedNative && el.value === replacement.text) edit({ text: el.value });
			else edit({ text: replacement.text });
		} else {
			edit({ text: replacement.text });
		}
	};
	const acceptCommand = (index = selectedCommand, trigger: "enter" | "tab" | "click" = "enter") => {
		const item = menuItems[index];
		if (!item) return;
		const shouldExecute = trigger !== "tab" && item.action === "execute";
		if (shouldExecute) {
			const draftText = current.current.text;
			if (item.key === "plan") {
				if (menuMode === "slash") {
					const trailing = activeToken ? draftText.slice(activeToken.end).trim() : "";
					openMenu("closed");
					textarea.current?.focus();
					void togglePlan(trailing, trailing === "" ? "always" : "never");
					return;
				}
				const matchesPlanDraft = planCommandArgs(draftText) === "";
				openMenu("closed");
				textarea.current?.focus();
				void togglePlan("", matchesPlanDraft ? "always" : "never");
				return;
			}
			if (item.key.startsWith("permission:")) {
				const mode = parsePermissionCommandMode(item.key.slice("permission:".length));
				const stripRange = chainedSlashRange;
				let cleanup: "none" | "clear" | { readonly start: number; readonly end: number } = "none";
				if (menuMode === "slash") {
					const trailing = activeToken ? draftText.slice(activeToken.end).trim() : "";
					if (activeToken !== null && trailing === "") cleanup = "clear";
				} else if (stripRange !== null) {
					cleanup = stripRange;
				} else if (mode) {
					const permArgs = permissionCommandArgs(draftText);
					if (permArgs === "" || (permArgs !== null && parsePermissionCommandMode(permArgs) === mode)) {
						cleanup = "clear";
					}
				}
				openMenu("closed");
				textarea.current?.focus();
				if (mode) void switchPermissionMode(mode, cleanup);
				return;
			}
		}
		if (item.action === "chain") {
			const draftText = current.current.text;
			const hasSlashTrailingBody =
				menuMode === "slash" && activeToken !== null && draftText.slice(activeToken.end).trim() !== "";
			const canReplaceIntoSlash = draftText.trim() === "" || isCommandQuery(draftText);
			if ((menuMode === "button" && (trigger !== "tab" || !canReplaceIntoSlash)) || hasSlashTrailingBody) {
				setChainedSlashRange(
					hasSlashTrailingBody && activeToken ? { start: activeToken.start, end: activeToken.end } : null,
				);
				setMenuMode("button");
				setButtonSubMode("permission-mode");
				setMenuFilter("");
				setSelectedCommandKey(null);
				return;
			}
			const targetToken = menuMode === "slash" ? activeToken : leadingCommandToken(draftText);
			applyCommandText(targetToken, item.label);
			setChainedSlashRange(null);
			setSelectedCommandKey(null);
			setMenuMode("slash");
			return;
		}
		if (item.action === "complete") commandHistoryStore().record(item.key);
		const targetToken = menuMode === "slash" ? activeToken : leadingCommandToken(current.current.text);
		applyCommandText(targetToken, item.label);
		openMenu("closed");
	};
	const syncSlashMenu = (el: HTMLTextAreaElement, resetSelection = false) => {
		const cursor = el.selectionStart ?? el.value.length;
		setCommandCursor(cursor);
		const token = commandQueryAt(el.value, cursor);
		if (token !== null) {
			if (resetSelection) setSelectedCommandKey(null);
			if (menuMode !== "slash") openMenu("slash");
		} else if (menuMode === "slash") {
			openMenu("closed");
		}
	};
	const handleCommandMenuKeyDown = (
		e: KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>,
		source: "textarea" | "search",
	): boolean => {
		if (e.nativeEvent.isComposing || menuMode === "closed") return false;
		if (e.key === "Escape") {
			e.preventDefault();
			openMenu("closed");
			if (source === "search") textarea.current?.focus();
			return true;
		}
		const len = menuItems.length;
		const isNext = e.key === "ArrowDown" || (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "n");
		const isPrev = e.key === "ArrowUp" || (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === "p");
		if (isNext || isPrev) {
			e.preventDefault();
			if (len > 0) {
				const next = (selectedCommand + (isNext ? 1 : -1) + len) % len;
				setSelectedCommandKey(menuItems[next]?.key ?? null);
			}
			return true;
		}
		if (e.key === "PageDown" || e.key === "PageUp") {
			e.preventDefault();
			if (len > 0) {
				const delta = e.key === "PageDown" ? COMMAND_PAGE_STEP : -COMMAND_PAGE_STEP;
				const next = Math.max(0, Math.min(len - 1, selectedCommand + delta));
				setSelectedCommandKey(menuItems[next]?.key ?? null);
			}
			return true;
		}
		if (e.key === "Tab") {
			if (!e.shiftKey && len > 0) {
				e.preventDefault();
				acceptCommand(selectedCommand, "tab");
				return true;
			}
			openMenu("closed");
			return false;
		}
		if (e.key === "Enter" && !e.shiftKey) {
			if (len > 0) {
				e.preventDefault();
				acceptCommand(selectedCommand, "enter");
				return true;
			}
			if (source === "textarea" && menuMode === "slash" && skillsLoading && !skillsLoaded) {
				e.preventDefault();
				return true;
			}
			if (source === "search") {
				e.preventDefault();
				return true;
			}
		}
		return false;
	};
	const groupLabels = useMemo(
		() => ({
			recent: t("command.group.recent"),
			commands: t("command.group.commands"),
			skills: t("command.group.skills"),
		}),
		[t],
	);
	const qUi = useQuestionUi();
	const queued = view?.queued ?? [];
	const waitingQuestions = filterPendingQuestions(props.sessionId, view?.questions?.pending ?? [], qUi.settled);
	const openQuestion = () => {
		const active = questionUi.state.active[props.sessionId];
		const target = waitingQuestions.find((q) => q.id === active) ?? waitingQuestions[0];
		if (target) questionUi.open(props.sessionId, target);
	};
	const [continuing, setContinuing] = useState(false);
	const runFailure = view?.continuable && !props.busy ? view.runFailure : undefined;
	const continueRun = async () => {
		if (continuing) return;
		setContinuing(true);
		setError("");
		setNote("");
		try {
			await appActions.continueRun(props.sessionId);
		} catch (e) {
			setError(e instanceof Error ? localizeCoreError(e.message) : t("runFailure.continueFailed"));
		} finally {
			setContinuing(false);
		}
	};
	const steerQueued = async (item: WireQueuedInput) => {
		if (withdrawing !== null) return;
		setWithdrawing(item.id);
		setError("");
		setNote("");
		try {
			const outcome = await appActions.steer(props.sessionId, item.id);
			if (outcome.result === "withdrawn") {
				const base = current.current.text;
				const text = outcome.text ?? item.preview;
				edit({ text: base.trim() ? `${base}\n${text}` : text });
				setNote(t("composer.queue.steerWithdrawn"));
			} else if (outcome.result === "unknown") setNote(t("composer.queue.gone"));
			else if (outcome.result !== "steered") setNote(t("composer.queue.sentNoSteer"));
		} catch (e) {
			setError(e instanceof Error ? localizeCoreError(e.message) : t("composer.queue.steerFailed"));
		} finally {
			setWithdrawing(null);
		}
	};
	const withdraw = async (item: WireQueuedInput) => {
		if (withdrawing !== null) return;
		setWithdrawing(item.id);
		setError("");
		setNote("");
		try {
			const outcome = await appActions.withdraw(props.sessionId, item.id);
			if (outcome.result === "withdrawn") {
				const base = current.current.text;
				const text = outcome.text ?? item.preview;
				edit({ text: base.trim() ? `${base}\n${text}` : text });
				if (outcome.images) setNote(t("composer.queue.imagesNotRestored"));
				textarea.current?.focus();
			} else if (outcome.result === "unknown") setNote(t("composer.queue.gone"));
			else setNote(t("composer.queue.sentNoWithdraw"));
		} catch (e) {
			setError(e instanceof Error ? localizeCoreError(e.message) : t("composer.queue.withdrawFailed"));
		} finally {
			setWithdrawing(null);
		}
	};
	const busyCard = props.busy || active.some((c) => c.reason === "manual" || c.blocking);
	return (
		<section
			aria-label={t("composer.input")}
			className="relative shrink-0 px-3 pt-1 pb-3 sm:px-4 sm:pb-4"
			onDragOver={(e) => {
				if (e.dataTransfer.types.includes("Files")) {
					e.preventDefault();
					setDrag(true);
				}
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false);
			}}
			onDrop={(e) => {
				e.preventDefault();
				setDrag(false);
				add(Array.from(e.dataTransfer.files));
			}}
		>
			<div className="chat-column">
				<ComputerUseBar computerUse={view?.computerUse} onStop={() => stopDesktopControl().catch(() => stopRun())} />
				{runFailure && (
					<RunFailureBar failure={runFailure} pending={continuing} onContinue={() => void continueRun()} />
				)}
				<QueueBar
					queued={queued}
					busy={withdrawing !== null}
					onSteer={(item) => void steerQueued(item)}
					onWithdraw={(item) => void withdraw(item)}
				/>
				<div
					ref={card}
					className={`composer-card ${busyCard ? "is-busy" : ""} ${drag ? "ring-2 ring-sakura-300" : ""}`}
				>
					{/* 通知/错误行：固定位于卡片顶部，集中间距 */}
					<div className="flex flex-col gap-1 px-4 pt-2.5 empty:pt-0">
						{waitingQuestions.length > 0 && (
							<output
								data-question-hint
								className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-snug text-tianyi-900 sm:text-sm"
							>
								<span className="min-w-0 break-words">{t("composer.questionHint")}</span>
								<button
									type="button"
									className="focus-neko shrink-0 rounded-full border border-tianyi-300 bg-tianyi-50 px-2.5 py-0.5 text-xs text-tianyi-900 hover:bg-tianyi-100"
									onClick={openQuestion}
								>
									{t("composer.openQuestion")}
								</button>
							</output>
						)}
						{drag && <p className="text-sm text-sakura-700">{t("composer.dropHint")}</p>}
						{issue && (
							<p className="text-sm text-sakura-700">
								{issue === "disabled"
									? t("composer.provider.disabled", { provider: currentProviderName })
									: issue === "missing-provider"
										? t("composer.provider.missing", { provider: currentProviderName })
										: missingCredentialLabel(
												credentials?.statuses[view?.agent.model?.provider ?? ""],
												t("composer.provider.keyMissing", { provider: currentProviderName }),
											)}
								{issue !== "missing-provider" && (
									<Link
										to="/settings"
										hash={`credential-${view?.agent.model?.provider ?? ""}`}
										className="focus-neko ml-1 underline"
									>
										{t("composer.provider.goSettings")}
									</Link>
								)}
							</p>
						)}
						{noVision && <p className="text-sm text-sakura-700">{t("composer.noVision")}</p>}
						{!model?.input.includes("image") && view?.items.some((i) => i.type === "user" && i.images?.length) && (
							<p className="text-xs text-ink-500">{t("composer.noHistoryImages")}</p>
						)}
						{note && <output className="block break-words text-sm text-ink-600">{note}</output>}
						{error && (
							<p role="alert" className="break-words text-sm text-sakura-700">
								{error}
							</p>
						)}
					</div>
					{!!draft.files.length && (
						<ul className="flex max-h-40 flex-wrap gap-2 overflow-y-auto px-4 pt-2.5">
							{draft.files.map((a) => (
								<li key={a.id} className="relative w-28 rounded-xl border border-sakura-200 bg-base p-2">
									<Thumbnail file={a.file} />
									<span className="block truncate text-xs" title={a.file.name}>
										{a.file.name}
									</span>
									{a.processing && <span className="text-xs text-ink-500">{t("composer.attach.checking")}</span>}
									{a.error && <span className="text-xs text-sakura-700">{t(a.error)}</span>}
									<button
										type="button"
										aria-label={t("composer.attach.remove", { name: a.file.name })}
										className="focus-neko absolute right-0 top-0 rounded-full bg-base px-1"
										onClick={() => edit({ files: current.current.files.filter((f) => f.id !== a.id) })}
									>
										×
									</button>
								</li>
							))}
						</ul>
					)}
					<textarea
						ref={textarea}
						disabled={props.disabled}
						value={draft.text}
						rows={1}
						placeholder={
							waitingQuestions.length > 0
								? t("composer.placeholder.waiting")
								: props.busy
									? t("composer.placeholder.busy")
									: t("composer.placeholder.idle")
						}
						aria-label={t("composer.input")}
						data-composer-input
						aria-autocomplete="list"
						aria-controls={mentions.controls ?? (menuMode === "slash" ? commandId : undefined)}
						aria-activedescendant={
							mentions.active ??
							(menuMode === "slash" && menuItems.length ? `${commandId}-${selectedCommand}` : undefined)
						}
						onClick={(e) => {
							mentions.refresh();
							syncSlashMenu(e.currentTarget, false);
						}}
						onKeyUp={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
								syncSlashMenu(e.currentTarget, false);
							}
						}}
						onBlur={() => {
							composingSessions.delete(props.sessionId);
							mentions.close();
							if (menuMode === "slash") openMenu("closed");
						}}
						onCompositionStart={() => {
							composingSessions.add(props.sessionId);
							mentions.close();
						}}
						onCompositionEnd={(e) => {
							composingSessions.delete(props.sessionId);
							mentions.refresh();
							syncSlashMenu(e.currentTarget, true);
						}}
						className="composer-input max-h-40 min-h-10 min-w-0 w-full resize-none bg-transparent px-4 py-2 text-ink-900 focus:outline-none"
						onChange={(e) => {
							browse.current = null;
							edit({ text: e.target.value });
							if (!(e.nativeEvent as InputEvent).isComposing) {
								syncSlashMenu(e.currentTarget, true);
								mentions.refresh();
							}
						}}
						onPaste={(e) => {
							const files = Array.from(e.clipboardData.files);
							if (files.length) {
								e.preventDefault();
								add(files);
							}
						}}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (mentions.keyDown(e)) return;
							if (menuMode === "slash" && handleCommandMenuKeyDown(e, "textarea")) return;
							if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !menuOpen && recallHistory(e)) {
								e.preventDefault();
							} else if (e.key === "Enter" && !e.shiftKey) {
								e.preventDefault();
								openMenu("closed");
								void submit();
							}
						}}
					/>
					{/* 工具行：附件/命令菜单/模型入口 + 瞬态状态 + 遥测 + 发送/停止 */}
					<div className="composer-toolbar @container relative flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-sakura-100 px-2 py-1.5">
						<input
							ref={picker}
							type="file"
							accept="image/png,image/jpeg,image/webp"
							multiple
							hidden
							onChange={(e) => {
								add(Array.from(e.target.files ?? []));
								e.target.value = "";
							}}
						/>
						<button
							type="button"
							aria-label={t("composer.addImage")}
							title={t("composer.addImageTitle")}
							disabled={props.disabled}
							onClick={() => picker.current?.click()}
							className="focus-neko inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-ink-600 hover:bg-sakura-50"
						>
							<Icon name="plus" />
						</button>
						<button
							ref={menuButton}
							type="button"
							aria-label={t("composer.menu")}
							aria-expanded={menuOpen}
							className="focus-neko inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-ink-500 hover:bg-sakura-50"
							onClick={() => {
								mentions.close();
								if (menuMode === "button") {
									openMenu("closed");
									textarea.current?.focus();
								} else {
									openMenu("button");
								}
							}}
						>
							<Icon name="more" />
						</button>
						<div className="min-w-0 max-w-64 [&>button]:max-w-full">
							<ModelPicker current={view?.agent.model ?? null} fallbackLabel={view?.model ?? "…"} />
						</div>
						{context && context.window > 0 && (
							<span
								className={`shrink-0 rounded-full bg-tianyi-50 px-2 py-1 font-mono text-xs ${context.percent !== null && context.percent > 90 ? "text-sakura-700 font-semibold" : "text-ink-600"}`}
								title={
									context.tokens === null
										? t("composer.ctx.none")
										: t("composer.ctx.usage", { tokens: context.tokens, window: context.window })
								}
							>
								Ctx {context.percent === null ? "?" : `${context.percent.toFixed(1)}%`}/{formatTokens(context.window)}
							</span>
						)}
						{!props.sessionId.startsWith("none:") && sessionPerm && (
							<button
								ref={permButton}
								type="button"
								data-permission-pill
								data-permission-mode={currentPermMode}
								disabled={props.disabled || permBusy}
								aria-label={t("permission.pill.aria", { mode: t(PERMISSION_MODE_TEXT[currentPermMode].short) })}
								aria-expanded={permMenuAnchor !== null}
								onClick={(e) => setPermMenuAnchor(permMenuAnchor ? null : e.currentTarget)}
								className={`focus-neko inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium disabled:opacity-50 ${
									currentPermMode === "ask"
										? "border-sakura-300 bg-sakura-50 text-sakura-800 hover:bg-sakura-100"
										: currentPermMode === "auto-edit"
											? "border-tianyi-300 bg-tianyi-50 text-tianyi-800 hover:bg-tianyi-100"
											: "border-ink-200 bg-base text-ink-600 hover:bg-ink-100"
								}`}
							>
								<Icon name="shield" size={13} />
								<span>{t(PERMISSION_MODE_TEXT[currentPermMode].short)}</span>
								{sessionPerm.sessionRules.length > 0 && (
									<span className="font-mono text-[10px]">+{sessionPerm.sessionRules.length}</span>
								)}
							</button>
						)}
						<output aria-live="polite" aria-atomic="true" className="contents">
							{compaction && (
								<span
									className={`max-w-full whitespace-nowrap rounded-full border px-2 py-1 text-xs ${compactionFailed ? "border-sakura-300 bg-sakura-50 text-sakura-700" : "border-tianyi-200 bg-tianyi-50 text-ink-600"}`}
									title={
										latest?.phase === "nothing" && !active.length ? t("composer.compaction.nothingTitle") : undefined
									}
								>
									{compaction}
								</span>
							)}
							{plan?.mode === "plan" && (
								<span
									data-plan-mode
									className="max-w-full whitespace-nowrap rounded-full border border-sakura-300 bg-sakura-50 px-2 py-1 text-xs font-medium text-sakura-800"
									title={t("composer.planModeTitle")}
								>
									{planModeLabel()}
								</span>
							)}
						</output>
						<div className="ml-auto flex grow items-center justify-end gap-1">
							{props.busy && props.status !== null && (
								<span
									className="inline-flex min-w-0 max-w-64 items-center gap-1.5 text-xs font-medium text-sakura-700"
									title={localizeCoreText(props.status, t)}
								>
									<span className="dots shrink-0" aria-hidden>
										<span />
										<span />
										<span />
									</span>
									<span className="truncate">{localizeCoreText(props.status, t).replace(/(\.\.\.|…)$/, "")}</span>
								</span>
							)}
							{usage !== null && <Telemetry usage={usage} provider={view?.agent.model?.provider} />}
							<button
								type="button"
								disabled={
									pending ||
									props.disabled ||
									(!draft.text.trim() && !draft.files.length) ||
									(compactInstructions(draft.text) === null &&
										planCommandArgs(draft.text) === null &&
										permissionCommandArgs(draft.text) === null &&
										(missingKey || noVision || draft.files.some((a) => !!a.error || a.processing)))
								}
								onClick={() => void submit()}
								className="btn-primary focus-neko h-10 shrink-0 rounded-full px-3 text-sm disabled:opacity-50"
							>
								{pending ? t("composer.working") : props.busy ? t("composer.queue") : t("composer.send")}
							</button>
							{busyCard && (
								<button
									type="button"
									onClick={() => void stopRun()}
									className="btn-stop focus-neko h-10 rounded-full px-2 text-sm"
									title={t("composer.stopTitle")}
								>
									{t("composer.stop")}
								</button>
							)}
						</div>
					</div>
				</div>
				{mentions.panel}
				{permMenuAnchor && sessionPerm && (
					<Popover
						anchor={permMenuAnchor}
						label={t("settings.permissions.title")}
						onClose={() => setPermMenuAnchor(null)}
					>
						<div className="w-full space-y-2 p-2.5 text-xs">
							<div className="space-y-1">
								{PERMISSION_MODES.map((mode) => (
									<button
										key={mode}
										type="button"
										disabled={permBusy}
										data-permission-option={mode}
										onClick={() => void switchPermissionMode(mode)}
										className={`focus-neko flex w-full items-start gap-2 rounded-xl border px-2.5 py-2 text-left ${
											mode === currentPermMode
												? "border-sakura-400 bg-sakura-50 text-ink-900"
												: "border-transparent hover:bg-ink-100 text-ink-700"
										}`}
									>
										<span className="mt-0.5 inline-flex w-4 shrink-0 justify-center">
											{mode === currentPermMode && <Icon name="check" size={13} />}
										</span>
										<span className="min-w-0 flex-1">
											<span className="block font-semibold text-ink-900">{t(PERMISSION_MODE_TEXT[mode].label)}</span>
											<span className="block text-[11px] text-ink-500">
												{t(PERMISSION_MODE_TEXT[mode].description)}
											</span>
										</span>
									</button>
								))}
							</div>
							<div className="border-t border-sakura-100 pt-2">
								<div className="flex items-center justify-between gap-2">
									<span className="font-medium text-ink-700">
										{t("permission.pill.sessionRules", { count: sessionPerm.sessionRules.length })}
									</span>
									{sessionPerm.sessionRules.length > 0 && (
										<button
											type="button"
											disabled={permBusy}
											onClick={() => void clearSessionRules()}
											className="focus-neko text-[11px] text-sakura-700 underline hover:text-sakura-800 disabled:opacity-50"
										>
											{t("permission.pill.clearSessionRules")}
										</button>
									)}
								</div>
								{sessionPerm.sessionRules.length === 0 ? (
									<p className="mt-1 text-[11px] text-ink-400">{t("permission.pill.noSessionRules")}</p>
								) : (
									<ul className="mt-1 max-h-24 space-y-1 overflow-auto font-mono text-[11px] text-ink-600">
										{sessionPerm.sessionRules.map((rule) => (
											<li key={rule} className="truncate" title={rule}>
												{rule}
											</li>
										))}
									</ul>
								)}
							</div>
							<div className="border-t border-sakura-100 pt-2">
								<Link
									to="/settings/permissions"
									onClick={() => setPermMenuAnchor(null)}
									className="focus-neko block rounded-lg px-2 py-1 text-center font-medium text-sakura-700 hover:bg-sakura-50"
								>
									{t("permission.pill.manageGlobal")}
								</Link>
							</div>
						</div>
					</Popover>
				)}
				{menuOpen && !mentions.open && (
					<ComposerSuggestions
						anchor={card}
						id={commandId}
						title={t("composer.commandTitle")}
						hint={t("command.hint")}
						items={menuItems}
						selected={selectedCommand}
						groupLabels={groupLabels}
						onSelect={(index) => setSelectedCommandKey(menuItems[index]?.key ?? null)}
						message={
							menuItems.length === 0
								? skillsLoading && !skillsLoaded
									? t("composer.skills.loading")
									: skillStatus
										? t(skillStatus)
										: t("composer.noCommands")
								: skillStatus
									? t(skillStatus)
									: undefined
						}
						onAccept={(index) => acceptCommand(index, "click")}
						search={
							menuMode === "button"
								? {
										value: menuFilter,
										label: t("command.searchLabel"),
										placeholder: t("command.searchPlaceholder"),
										triggerRef: menuButton,
										onChange: (next) => {
											setMenuFilter(next);
											setSelectedCommandKey(null);
										},
										onKeyDown: (event) => {
											handleCommandMenuKeyDown(event, "search");
										},
										onClose: () => openMenu("closed"),
									}
								: undefined
						}
					/>
				)}
			</div>
		</section>
	);
}
