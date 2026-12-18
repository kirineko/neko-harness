import type { ChatImage, ChatItem, ChatView, StreamingToolCall, StreamingView } from "@neko-harness/core";
import { isComputerUseToolName } from "@neko-harness/core/computer-use";

export type ProcessPhase = "connecting" | "thinking" | "tool" | "waiting" | "done";

export type StepDotStatus = "ok" | "error" | "running";

export type ProcessStepDot =
	| {
			readonly key: string;
			readonly kind: "thinking";
			readonly status: StepDotStatus;
	  }
	| {
			readonly key: string;
			readonly kind: "tool";
			readonly label: string;
			readonly status: StepDotStatus;
	  };

export type ProcessActivityRow = {
	readonly key: string;
	readonly name: string;
	readonly summary: string;
	readonly status: StepDotStatus;
	readonly durationMs: number | null;
};

export type ProcessEntry =
	| { readonly kind: "thinking"; readonly key: string; readonly text: string }
	| { readonly kind: "preamble"; readonly key: string; readonly item: Extract<ChatItem, { type: "assistant" }> }
	| { readonly kind: "tool"; readonly key: string; readonly item: Extract<ChatItem, { type: "tool" }> }
	| { readonly kind: "streaming-thinking"; readonly key: string; readonly text: string }
	| { readonly kind: "streaming-preamble"; readonly key: string; readonly text: string }
	| { readonly kind: "streaming-tool"; readonly key: string; readonly call: StreamingToolCall };

export type ProcessStats = {
	readonly thinkingCount: number;
	readonly toolCount: number;
	readonly errorCount: number;
	readonly totalDurationMs: number;
};

export type ProcessSegment = {
	readonly kind: "process";
	readonly key: string;
	readonly entries: readonly ProcessEntry[];
	readonly live: boolean;
	readonly phase: ProcessPhase;
	readonly activeToolName: string | null;
	readonly statusText: string | null;
	readonly stats: ProcessStats;
	readonly recentSteps: readonly ProcessActivityRow[];
	readonly timeline: readonly ProcessStepDot[];
	readonly thinkingPreview: string | null;
};

export type TranscriptSegment =
	| {
			readonly kind: "item";
			readonly key: string;
			readonly item: ChatItem;
			readonly stripThinking?: boolean;
	  }
	| ProcessSegment
	| {
			readonly kind: "tool-images";
			readonly key: string;
			readonly images: readonly ChatImage[];
	  }
	| {
			readonly kind: "streaming-answer";
			readonly key: string;
			readonly text: string;
	  };

export type SlicedTimeline = {
	readonly omittedCount: number;
	readonly omittedErrors: number;
	readonly visibleSteps: readonly ProcessStepDot[];
};

const MAX_RECENT_STEPS = 3;
const THINKING_TAIL_WINDOW = 400;
const THINKING_PREVIEW_MAX = 140;

/** 从流式思考文本尾部 O(1) 截取最后一行非空摘要，供进行中卡片实时预览。 */
export function extractThinkingTail(text: string): string | null {
	if (text.trim() === "") return null;
	const tail = text.length > THINKING_TAIL_WINDOW ? text.slice(-THINKING_TAIL_WINDOW) : text;
	const lines = tail.split(/\r?\n/);
	for (let i = lines.length - 1; i >= 0; i--) {
		const normalized = (lines[i] ?? "").replace(/\s+/g, " ").trim();
		if (normalized === "") continue;
		return normalized.length > THINKING_PREVIEW_MAX ? `…${normalized.slice(-(THINKING_PREVIEW_MAX - 1))}` : normalized;
	}
	return null;
}

/** 底部迷你步骤时间线的尾部滑动窗口裁剪：超限时保留最近步数并聚合早期总数与失败数。 */
export function sliceStepTimeline(steps: readonly ProcessStepDot[], maxVisible: number): SlicedTimeline {
	const cap = Math.max(1, Math.floor(maxVisible));
	if (steps.length <= cap) {
		return { omittedCount: 0, omittedErrors: 0, visibleSteps: steps };
	}
	const split = steps.length - cap;
	let omittedErrors = 0;
	for (let i = 0; i < split; i++) {
		if (steps[i]?.status === "error") omittedErrors++;
	}
	return {
		omittedCount: split,
		omittedErrors,
		visibleSteps: steps.slice(split),
	};
}

/** 按时间线可用容器宽度确定可见节点数上限，避免 20-30+ 步在窄屏或子侧栏折行溢出。 */
export function responsiveTimelineCap(containerWidthPx: number): number {
	if (containerWidthPx >= 520) return 12;
	if (containerWidthPx >= 360) return 8;
	if (containerWidthPx > 0) return 5;
	return 8;
}

function isTopLevelTool(item: Extract<ChatItem, { type: "tool" }>): boolean {
	return item.interaction?.kind === "ask_user" || item.interaction?.kind === "submit_plan";
}

function isWaitingForUser(view: ChatView | null | undefined): boolean {
	if (!view) return false;
	if (view.approvals?.some((approval) => approval.status === "pending")) return true;
	if ((view.questions?.pending?.length ?? 0) > 0) return true;
	if (view.plan?.current?.status === "awaiting_approval") return true;
	return false;
}

function isVisibleFinalAssistant(item: Extract<ChatItem, { type: "assistant" }>): boolean {
	if (item.stopReason === "toolUse") return false;
	if (item.stopReason === "stop") return true;
	return item.text.trim() !== "" || item.note !== null;
}

function buildProcessSegment(params: {
	key: string;
	entries: readonly ProcessEntry[];
	live: boolean;
	waiting: boolean;
	statusText: string | null;
	streamingThinking: string | null;
}): ProcessSegment {
	const { key, entries, live, waiting, statusText, streamingThinking } = params;
	let thinkingCount = 0;
	let toolCount = 0;
	let errorCount = 0;
	let totalDurationMs = 0;
	let activeToolName: string | null = null;
	let hasRunningTool = false;
	let hasStreamingThinking = false;
	const timeline: ProcessStepDot[] = [];
	const toolRows: ProcessActivityRow[] = [];

	for (const entry of entries) {
		switch (entry.kind) {
			case "thinking":
				thinkingCount++;
				timeline.push({ key: entry.key, kind: "thinking", status: "ok" });
				break;
			case "streaming-thinking":
				thinkingCount++;
				hasStreamingThinking = true;
				timeline.push({
					key: entry.key,
					kind: "thinking",
					status: live ? "running" : "ok",
				});
				break;
			case "tool": {
				toolCount++;
				const status: StepDotStatus = entry.item.phase !== "done" ? "running" : entry.item.isError ? "error" : "ok";
				if (status === "error") errorCount++;
				if (status === "running") {
					hasRunningTool = true;
					activeToolName = entry.item.name;
				}
				if (entry.item.durationMs !== null && entry.item.durationMs > 0) {
					totalDurationMs += entry.item.durationMs;
				}
				timeline.push({ key: entry.key, kind: "tool", label: entry.item.name, status });
				toolRows.push({
					key: entry.key,
					name: entry.item.name,
					summary: entry.item.summary,
					status,
					durationMs: entry.item.durationMs,
				});
				break;
			}
			case "streaming-tool": {
				toolCount++;
				const status: StepDotStatus = entry.call.phase === "done" ? "ok" : "running";
				if (status === "running") {
					hasRunningTool = true;
					activeToolName = entry.call.name;
				}
				timeline.push({ key: entry.key, kind: "tool", label: entry.call.name, status });
				toolRows.push({
					key: entry.key,
					name: entry.call.name,
					summary: entry.call.summary,
					status,
					durationMs: null,
				});
				break;
			}
			case "preamble":
			case "streaming-preamble":
				break;
		}
	}

	// If a tool is currently running, mark any preceding streaming-thinking dot as done so only the active step pulses.
	const normalizedTimeline =
		live && hasRunningTool
			? timeline.map((dot) =>
					dot.kind === "thinking" && dot.status === "running" ? { ...dot, status: "ok" as const } : dot,
				)
			: timeline;

	const phase: ProcessPhase = !live
		? "done"
		: waiting
			? "waiting"
			: hasRunningTool
				? "tool"
				: hasStreamingThinking
					? "thinking"
					: "connecting";

	return {
		kind: "process",
		key,
		entries,
		live,
		phase,
		activeToolName,
		statusText: live ? statusText : null,
		stats: { thinkingCount, toolCount, errorCount, totalDurationMs },
		recentSteps: toolRows.slice(-MAX_RECENT_STEPS),
		timeline: normalizedTimeline,
		thinkingPreview: live && streamingThinking ? extractThinkingTail(streamingThinking) : null,
	};
}

/** 将扁平 ChatView 投影为精简模式（Light）分段序列，严格保留外露关键节点的时间先后顺序。 */
export function buildLightTranscript(params: {
	items: readonly ChatItem[];
	streaming: StreamingView | null;
	busy: boolean;
	view?: ChatView | null;
}): readonly TranscriptSegment[] {
	const { items, streaming, busy, view } = params;
	const segments: TranscriptSegment[] = [];
	const waiting = isWaitingForUser(view);
	const statusText = view?.status ?? null;

	let turnAnchor = "root";
	let segmentIndex = 0;
	let pendingEntries: ProcessEntry[] = [];
	let pendingImages: ChatImage[] = [];

	const nextProcessKey = (): string => `proc:${turnAnchor}:${segmentIndex}`;

	const flushProcess = (options: { live: boolean; forceEmpty?: boolean; streamingThinking?: string | null }): void => {
		const { live, forceEmpty = false, streamingThinking = null } = options;
		if (pendingEntries.length === 0 && !forceEmpty) {
			if (pendingImages.length > 0) {
				segments.push({ kind: "tool-images", key: `img:${turnAnchor}:${segmentIndex}`, images: pendingImages });
				pendingImages = [];
			}
			return;
		}
		const key = nextProcessKey();
		segmentIndex++;
		segments.push(
			buildProcessSegment({
				key,
				entries: pendingEntries,
				live,
				waiting,
				statusText,
				streamingThinking,
			}),
		);
		pendingEntries = [];
		if (pendingImages.length > 0) {
			segments.push({ kind: "tool-images", key: `img:${key}`, images: pendingImages });
			pendingImages = [];
		}
	};

	for (const item of items) {
		switch (item.type) {
			case "user":
				flushProcess({ live: false });
				turnAnchor = item.key;
				segmentIndex = 0;
				segments.push({ kind: "item", key: item.key, item });
				break;
			case "system":
				flushProcess({ live: false });
				segments.push({ kind: "item", key: item.key, item });
				break;
			case "tool":
				if (isTopLevelTool(item)) {
					flushProcess({ live: false });
					segments.push({ kind: "item", key: item.key, item });
				} else {
					pendingEntries.push({ kind: "tool", key: item.key, item });
					if (!isComputerUseToolName(item.name) && item.images && item.images.length > 0) {
						pendingImages.push(...item.images);
					}
				}
				break;
			case "assistant":
				if (isVisibleFinalAssistant(item)) {
					if (item.thinking.trim() !== "") {
						pendingEntries.push({ kind: "thinking", key: `${item.key}:thinking`, text: item.thinking });
					}
					flushProcess({ live: false });
					segments.push({ kind: "item", key: item.key, item, stripThinking: true });
				} else {
					if (item.thinking.trim() !== "") {
						pendingEntries.push({ kind: "thinking", key: `${item.key}:thinking`, text: item.thinking });
					}
					if (item.text.trim() !== "") {
						pendingEntries.push({ kind: "preamble", key: `${item.key}:preamble`, item });
					}
				}
				break;
		}
	}

	if (streaming !== null) {
		const streamingFinalAnswer = streaming.text.trim() !== "" && streaming.toolCalls.length === 0;
		if (streamingFinalAnswer) {
			if (streaming.thinking.trim() !== "") {
				pendingEntries.push({ kind: "streaming-thinking", key: "st:thinking", text: streaming.thinking });
			}
			flushProcess({ live: false });
			segments.push({ kind: "streaming-answer", key: "st:answer", text: streaming.text });
		} else {
			if (streaming.thinking.trim() !== "") {
				pendingEntries.push({ kind: "streaming-thinking", key: "st:thinking", text: streaming.thinking });
			}
			if (streaming.text.trim() !== "") {
				pendingEntries.push({ kind: "streaming-preamble", key: "st:preamble", text: streaming.text });
			}
			for (const call of streaming.toolCalls) {
				pendingEntries.push({ kind: "streaming-tool", key: `st:${call.callId}`, call });
			}
			flushProcess({
				live: busy,
				forceEmpty: busy,
				streamingThinking: streaming.thinking.trim() !== "" ? streaming.thinking : null,
			});
		}
	} else if (busy) {
		const lastSegment = segments.at(-1);
		// 仅对正常收敛的 stop 终答抑制空 TTFT 卡；auto-retry 会先落盘 error 助手条目再退避重试，需保留重试活动卡。
		const settledFinalAnswer =
			pendingEntries.length === 0 &&
			lastSegment?.kind === "item" &&
			lastSegment.item.type === "assistant" &&
			lastSegment.item.stopReason === "stop";
		if (!settledFinalAnswer) {
			flushProcess({ live: true, forceEmpty: true });
		}
	} else {
		flushProcess({ live: false });
	}

	return segments;
}
