import type { ChatImage, ChatItem, ChatView, StreamingView } from "@neko-harness/core";
import { describe, expect, it } from "vitest";
import {
	buildLightTranscript,
	extractThinkingTail,
	type ProcessStepDot,
	responsiveTimelineCap,
	sliceStepTimeline,
} from "../src/client/lib/transcript-view.ts";

const userItem = (id: number, text: string): Extract<ChatItem, { type: "user" }> => ({
	type: "user",
	key: `u${id}`,
	id,
	text,
});

const assistantItem = (
	id: number,
	overrides: Partial<Extract<ChatItem, { type: "assistant" }>> = {},
): Extract<ChatItem, { type: "assistant" }> => ({
	type: "assistant",
	key: `e${id}`,
	id,
	thinking: "",
	text: "",
	stopReason: "stop",
	errorMessage: null,
	note: null,
	...overrides,
});

const toolItem = (
	callId: string,
	name: string,
	overrides: Partial<Extract<ChatItem, { type: "tool" }>> = {},
): Extract<ChatItem, { type: "tool" }> => ({
	type: "tool",
	key: `t${callId}`,
	callId,
	name,
	summary: `${name} summary`,
	detail: null,
	phase: "done",
	isError: false,
	output: null,
	result: "ok",
	durationMs: 1200,
	note: null,
	diff: null,
	diffAdded: null,
	diffRemoved: null,
	...overrides,
});

const sampleImage = (entryId: number): ChatImage => ({
	entryId,
	contentIndex: 0,
	name: `img-${entryId}.png`,
	mimeType: "image/png",
	width: 100,
	height: 100,
	bytes: 1024,
});

describe("buildLightTranscript", () => {
	it("renders direct Q&A without creating an empty process capsule", () => {
		const segments = buildLightTranscript({
			items: [userItem(1, "你好"), assistantItem(2, { text: "你好，有什么可以帮你的？" })],
			streaming: null,
			busy: false,
		});
		expect(segments.map((s) => s.kind)).toEqual(["item", "item"]);
		expect(segments[1]).toMatchObject({ kind: "item", stripThinking: true });
	});

	it("folds multi-step thinking, preambles, tool calls and final thinking into one process capsule", () => {
		const segments = buildLightTranscript({
			items: [
				userItem(1, "那能演示vllm部署吗"),
				assistantItem(2, { stopReason: "toolUse", thinking: "先查文档", text: "我先搜索一下资料。" }),
				toolItem("c1", "codemode", { durationMs: 6300 }),
				assistantItem(3, { stopReason: "toolUse", thinking: "第一次抓取失败，换个链接" }),
				toolItem("c2", "codemode", { isError: true, durationMs: 50 }),
				toolItem("c3", "codemode", { durationMs: 1300 }),
				assistantItem(4, { stopReason: "stop", thinking: "整理最终部署步骤", text: "可以，步骤如下…" }),
			],
			streaming: null,
			busy: false,
		});

		expect(segments.map((s) => s.kind)).toEqual(["item", "process", "item"]);
		const proc = segments[1]!;
		expect(proc.kind).toBe("process");
		if (proc.kind === "process") {
			expect(proc.key).toBe("proc:u1:0");
			expect(proc.live).toBe(false);
			expect(proc.phase).toBe("done");
			expect(proc.stats).toEqual({
				thinkingCount: 3,
				toolCount: 3,
				errorCount: 1,
				totalDurationMs: 7650,
			});
			expect(proc.entries.map((e) => e.kind)).toEqual([
				"thinking",
				"preamble",
				"tool",
				"thinking",
				"tool",
				"tool",
				"thinking",
			]);
			expect(proc.recentSteps).toHaveLength(3);
			expect(proc.timeline).toHaveLength(6);
		}
		expect(segments[2]).toMatchObject({ kind: "item", key: "e4", stripThinking: true });
	});

	it("splits process capsules around ask_user, submit_plan, compaction and report system items in order", () => {
		const segments = buildLightTranscript({
			items: [
				userItem(1, "帮我重构"),
				toolItem("c1", "read"),
				toolItem("c2", "submit_plan", {
					interaction: { kind: "submit_plan", version: "v1", title: "重构计划", steps: ["步骤1"], note: "" },
				}),
				{ type: "system", key: "s1", id: 10, text: "Plan approved", planDecision: { version: "v1", kind: "approve" } },
				toolItem("c3", "edit"),
				toolItem("c4", "ask_user", {
					interaction: {
						kind: "ask_user",
						id: 7,
						question: "要运行测试吗？",
						multiple: false,
						options: [],
						status: "answered",
						text: "要",
					},
				}),
				{ type: "system", key: "s2", id: 11, text: "[context compacted]", compactionSummary: "摘要" },
				{ type: "system", key: "s3", id: 12, text: "job done", jobId: "j1" },
				toolItem("c5", "bash"),
				assistantItem(20, { text: "全部完成" }),
			],
			streaming: null,
			busy: false,
		});

		expect(segments.map((s) => s.kind)).toEqual([
			"item", // user
			"process", // read
			"item", // submit_plan
			"item", // planDecision
			"process", // edit
			"item", // ask_user
			"item", // compaction
			"item", // job report
			"process", // bash
			"item", // final answer
		]);
		const procKeys = segments.filter((s) => s.kind === "process").map((s) => s.key);
		expect(procKeys).toEqual(["proc:u1:0", "proc:u1:1", "proc:u1:2"]);
	});

	it("surfaces non-CUA tool images outside the capsule while keeping CUA screenshots inside", () => {
		const segments = buildLightTranscript({
			items: [
				userItem(1, "画一张图并截个屏"),
				toolItem("c1", "generate_image", { images: [sampleImage(101), sampleImage(102)] }),
				toolItem("c2", "cua__screenshot", { images: [sampleImage(103)] }),
				assistantItem(5, { text: "已生成图片。" }),
			],
			streaming: null,
			busy: false,
		});

		expect(segments.map((s) => s.kind)).toEqual(["item", "process", "tool-images", "item"]);
		const imagesSeg = segments[2]!;
		expect(imagesSeg.kind).toBe("tool-images");
		if (imagesSeg.kind === "tool-images") {
			expect(imagesSeg.images.map((img) => img.entryId)).toEqual([101, 102]);
		}
	});

	it("keeps a stable segment key from TTFT placeholder through streaming to final convergence", () => {
		const baseItems: ChatItem[] = [userItem(1, "分析日志")];

		// 1. TTFT: busy with no streaming yet
		const ttft = buildLightTranscript({ items: baseItems, streaming: null, busy: true });
		expect(ttft.map((s) => s.kind)).toEqual(["item", "process"]);
		const ttftProc = ttft[1]!;
		expect(ttftProc.kind).toBe("process");
		if (ttftProc.kind === "process") {
			expect(ttftProc.key).toBe("proc:u1:0");
			expect(ttftProc.live).toBe(true);
			expect(ttftProc.phase).toBe("connecting");
		}

		// 2. Streaming thinking + running tool
		const streamingTool: StreamingView = {
			thinking: "第一行思考\n正在检查错误栈定位根因",
			text: "我先读取日志文件。",
			toolCalls: [
				{
					callId: "live1",
					name: "bash",
					summary: "tail -n 50 app.log",
					detail: null,
					phase: "running",
					output: null,
					diff: null,
					diffAdded: null,
					diffRemoved: null,
				},
			],
		};
		const running = buildLightTranscript({ items: baseItems, streaming: streamingTool, busy: true });
		const runningProc = running[1]!;
		expect(runningProc.kind).toBe("process");
		if (runningProc.kind === "process") {
			expect(runningProc.key).toBe("proc:u1:0");
			expect(runningProc.live).toBe(true);
			expect(runningProc.phase).toBe("tool");
			expect(runningProc.activeToolName).toBe("bash");
			expect(runningProc.thinkingPreview).toBe("正在检查错误栈定位根因");
			// streaming preamble is folded into entries when toolCalls exist
			expect(runningProc.entries.some((e) => e.kind === "streaming-preamble")).toBe(true);
		}

		// 3. Final answer starts streaming (text present, no toolCalls): capsule converges & text streams live
		const streamingAnswer: StreamingView = {
			thinking: "结论已经明确",
			text: "根因是连接池耗尽…",
			toolCalls: [],
		};
		const converging = buildLightTranscript({
			items: [...baseItems, toolItem("live1", "bash")],
			streaming: streamingAnswer,
			busy: true,
		});
		expect(converging.map((s) => s.kind)).toEqual(["item", "process", "streaming-answer"]);
		const convProc = converging[1]!;
		expect(convProc.kind).toBe("process");
		if (convProc.kind === "process") {
			expect(convProc.key).toBe("proc:u1:0");
			expect(convProc.live).toBe(false);
			expect(convProc.phase).toBe("done");
		}
		expect(converging[2]).toEqual({ kind: "streaming-answer", key: "st:answer", text: "根因是连接池耗尽…" });

		// 4. Final answer committed while busy briefly lingers (streaming === null): do not append an empty connecting card below the answer
		const postCommitBusy = buildLightTranscript({
			items: [...baseItems, toolItem("live1", "bash"), assistantItem(4, { text: "根因是连接池耗尽。" })],
			streaming: null,
			busy: true,
		});
		expect(postCommitBusy.map((s) => s.kind)).toEqual(["item", "process", "item"]);

		// 5. Auto-retry backoff commits an error assistant entry while busy stays true with Retrying status: keep live retry card visible
		const retryingView = { status: "Retrying (attempt 2)..." } as unknown as ChatView;
		const retrying = buildLightTranscript({
			items: [...baseItems, assistantItem(5, { stopReason: "error", text: "", note: "Error: 429 rate limited" })],
			streaming: null,
			busy: true,
			view: retryingView,
		});
		expect(retrying.map((s) => s.kind)).toEqual(["item", "item", "process"]);
		const retryProc = retrying[2]!;
		expect(retryProc.kind).toBe("process");
		if (retryProc.kind === "process") {
			expect(retryProc.live).toBe(true);
			expect(retryProc.statusText).toBe("Retrying (attempt 2)...");
		}
	});

	it("marks live process as waiting when approvals, questions or plan confirmation are pending", () => {
		const view = {
			approvals: [{ id: "a1", callId: "c1", status: "pending" }],
			status: "等待审批…",
		} as unknown as ChatView;
		const segments = buildLightTranscript({
			items: [userItem(1, "执行脚本")],
			streaming: null,
			busy: true,
			view,
		});
		const proc = segments[1]!;
		expect(proc.kind).toBe("process");
		if (proc.kind === "process") {
			expect(proc.phase).toBe("waiting");
			expect(proc.live).toBe(true);
		}

		const planWaitingView = {
			plan: { active: true, current: { version: "v1", status: "awaiting_approval" } },
		} as unknown as ChatView;
		const planSegments = buildLightTranscript({
			items: [userItem(1, "规划架构")],
			streaming: null,
			busy: true,
			view: planWaitingView,
		});
		const planProc = planSegments[1]!;
		expect(planProc.kind).toBe("process");
		if (planProc.kind === "process") {
			expect(planProc.phase).toBe("waiting");
		}
	});
});

describe("sliceStepTimeline and extractThinkingTail", () => {
	const makeSteps = (count: number, errorIndices: number[] = []): ProcessStepDot[] =>
		Array.from({ length: count }, (_, idx) => ({
			key: `s${idx + 1}`,
			kind: "tool",
			label: `tool-${idx + 1}`,
			status: idx === count - 1 ? "running" : errorIndices.includes(idx) ? "error" : "ok",
		}));

	it("returns all steps without omission when within cap", () => {
		const result = sliceStepTimeline(makeSteps(5), 10);
		expect(result.omittedCount).toBe(0);
		expect(result.omittedErrors).toBe(0);
		expect(result.visibleSteps).toHaveLength(5);
	});

	it("slices 26 and 35 steps with trailing sliding window and surfaces omitted error counts", () => {
		const res26 = sliceStepTimeline(makeSteps(26, [1, 4, 22]), 8);
		expect(res26.omittedCount).toBe(18);
		expect(res26.omittedErrors).toBe(2); // indices 1 and 4 are in 0..17; index 22 is visible
		expect(res26.visibleSteps).toHaveLength(8);
		expect(res26.visibleSteps[0]?.key).toBe("s19");
		expect(res26.visibleSteps[7]?.status).toBe("running");

		const res35 = sliceStepTimeline(makeSteps(35, [0, 10, 29]), 5);
		expect(res35.omittedCount).toBe(30);
		expect(res35.omittedErrors).toBe(3);
		expect(res35.visibleSteps.map((s) => s.key)).toEqual(["s31", "s32", "s33", "s34", "s35"]);
	});

	it("adapts cap to container width for desktop, medium and narrow/subagent panels", () => {
		expect(responsiveTimelineCap(640)).toBe(12);
		expect(responsiveTimelineCap(420)).toBe(8);
		expect(responsiveTimelineCap(280)).toBe(5);
		expect(responsiveTimelineCap(0)).toBe(8);
	});

	it("extracts last non-empty line from thinking tail safely", () => {
		expect(extractThinkingTail("   \n  ")).toBeNull();
		expect(extractThinkingTail("第一段\n\n  第二段   细节 \n")).toBe("第二段 细节");
		const longLine = "a".repeat(220);
		const preview = extractThinkingTail(longLine);
		expect(preview?.startsWith("…")).toBe(true);
		expect(preview?.length).toBeLessThanOrEqual(140);
	});
});
