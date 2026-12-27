import { setTimeout as sleep } from "node:timers/promises";
import { type FauxResponseFactory, fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { onCommits } from "../src/commits.ts";
import { projectChatView } from "../src/projection.ts";
import { createNekoRuntime } from "../src/runtime.ts";

it("uses native compaction, distinguishes no-op and applied, preserves recency", async () => {
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000, reasoning: true, maxTokens: 32768 }] });
	faux.setResponses(Array.from({ length: 12 }, () => fauxAssistantMessage([fauxText("Summary or answer")])));
	const runtime = await createNekoRuntime({
		storage: "memory",
		thinkingLevel: "high",
		model: { provider: "faux", modelId: "compact" },
		providers: [faux.provider],
	});
	const result = async (phase: string) => {
		for (let i = 0; i < 200; i++) {
			const latest = await runtime.root.compactionRecord();
			if (latest?.phase === phase) return latest;
			await sleep(10);
		}
		throw new Error(`No ${phase} result`);
	};
	try {
		await runtime.root.compact();
		await result("nothing");
		const state = await runtime.follow();
		expect(projectChatView(state.value, "faux/compact").items).toEqual([]);
		state.dispose();
		await runtime.waitAnswer(await runtime.submit(`first ${"a".repeat(90000)}`));
		await runtime.waitAnswer(await runtime.submit(`second ${"b".repeat(90000)}`));
		const before = (await runtime.listConversations())[0]!;
		const budgets: unknown[] = [];
		faux.setResponses([
			(_, options) => {
				budgets.push({ reasoning: options?.reasoning, maxTokens: options?.maxTokens });
				return fauxAssistantMessage("Summary or answer");
			},
		]);
		await Promise.all([runtime.root.compact("Keep the task"), runtime.root.compact("Keep the task")]);
		await result("applied");
		expect(budgets).toEqual([{ reasoning: "high", maxTokens: undefined }]);
		const history = await runtime.follow();
		const items = projectChatView(history.value, "faux/compact").items;
		history.dispose();
		expect(items.filter((item) => item.type === "user").map((item) => item.text.slice(0, 6))).toEqual([
			"first ",
			"second",
		]);
		expect(items.filter((item) => item.type === "system")).toMatchObject([
			{ text: "[context compacted]", compactionSummary: "Summary or answer" },
		]);
		expect((await runtime.listConversations())[0]!.lastMessageAt).toBe(before.lastMessageAt);
		expect((await runtime.root.conversation.context(runtime.context)).head?.kind).toBe("pi.compaction");
	} finally {
		await runtime.close();
	}
}, 15000);

it("keeps the system baseline ahead of the conversation after compaction without touching recency", async () => {
	let lastMessages: Parameters<FauxResponseFactory>[0]["messages"] = [];
	const record: FauxResponseFactory = (context) => {
		lastMessages = context.messages;
		return fauxAssistantMessage([fauxText("ok")]);
	};
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
	faux.setResponses(Array.from({ length: 12 }, () => record));
	const runtime = await createNekoRuntime({
		storage: "memory",
		model: { provider: "faux", modelId: "compact" },
		providers: [faux.provider],
	});
	try {
		await runtime.waitAnswer(await runtime.submit(`first ${"a".repeat(90000)}`));
		await runtime.waitAnswer(await runtime.submit(`second ${"b".repeat(90000)}`));
		const before = (await runtime.listConversations())[0]!;
		await runtime.root.compact("Keep the task");
		for (let i = 0; i < 200 && (await runtime.root.compactionRecord())?.phase !== "applied"; i++) await sleep(10);
		expect((await runtime.root.compactionRecord())?.phase).toBe("applied");
		expect((await runtime.listConversations())[0]!.lastMessageAt).toBe(before.lastMessageAt);
		await runtime.waitAnswer(await runtime.submit("third"));
		const after = lastMessages.map((message) => message.role);
		expect(lastMessages).toContainEqual(
			expect.objectContaining({
				role: "user",
				content: [{ type: "text", text: expect.stringContaining("<summary>\nok\n</summary>") }],
			}),
		);
		expect(after.filter((role) => role === "system")).toHaveLength(1);
		expect(after[0]).toBe("system");
		expect(after.slice(1).includes("system")).toBe(false);
	} finally {
		await runtime.close();
	}
}, 20000);

for (const [label, extra, expectedBlocking] of [
	["background", 40000, false],
	["blocking", 300000, true],
] as const) {
	it(`keeps native ${label} thresholds`, async () => {
		const faux = fauxProvider({ models: [{ id: "threshold", contextWindow: 100000 }] });
		faux.setResponses(Array.from({ length: 20 }, () => fauxAssistantMessage([fauxText("ok")])));
		const runtime = await createNekoRuntime({
			storage: "memory",
			model: { provider: "faux", modelId: "threshold" },
			providers: [faux.provider],
		});
		const states: { blocking: boolean; trigger: string }[] = [];
		const stop = onCommits(runtime.harness, ({ changes }) => {
			for (const c of changes)
				if (c.type === "document" && c.kind === "change" && c.record.kind === "pi.live")
					for (const status of (c.value.compactions ?? []) as { blocking: boolean; trigger: string }[])
						states.push(status);
		});
		try {
			await runtime.waitAnswer(await runtime.submit("a".repeat(80000)));
			await runtime.waitAnswer(await runtime.submit("b".repeat(80000)));
			await runtime.waitAnswer(await runtime.submit("c".repeat(extra)));
			expect(states.some((s) => s.trigger === "threshold" && s.blocking === expectedBlocking)).toBe(true);
		} finally {
			stop();
			await runtime.close();
		}
	}, 15000);
}

async function untilPhase(runtime: Awaited<ReturnType<typeof createNekoRuntime>>, phase: string) {
	for (let n = 0; n < 1200; n++) {
		if ((await runtime.root.compactionRecord())?.phase === phase) return;
		await sleep(10);
	}
	throw new Error(`Missing phase ${phase}`);
}

for (const mode of ["failure", "cancel", "retry", "overflow"] as const) {
	it(`projects native ${mode} without changing policy`, async () => {
		const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
		const runtime = await createNekoRuntime({
			storage: "memory",
			model: { provider: "faux", modelId: "compact" },
			providers: [faux.provider],
			timings: { retryBaseDelayMs: 20 },
		});
		const statuses: { trigger: string; retry?: { from: number; at: number } }[] = [];
		const stop = onCommits(runtime.harness, ({ changes }) => {
			for (const c of changes)
				if (c.type === "document" && c.kind === "change" && c.record.kind === "pi.live")
					statuses.push(...((c.value.compactions ?? []) as typeof statuses));
		});
		try {
			faux.setResponses(Array.from({ length: 2 }, () => fauxAssistantMessage([fauxText("ok")])));
			await runtime.waitAnswer(await runtime.submit("a".repeat(90000)));
			await runtime.waitAnswer(await runtime.submit("b".repeat(90000)));
			const before = (await runtime.listConversations())[0]!;
			if (mode === "failure") {
				faux.setResponses([fauxAssistantMessage([], { stopReason: "error", errorMessage: "invalid request" })]);
				await runtime.compact();
				await untilPhase(runtime, "failed");
			} else if (mode === "cancel") {
				faux.setResponses([
					async (_ctx, options) => {
						await new Promise<void>((r) => {
							if (options?.signal?.aborted) r();
							else options?.signal?.addEventListener("abort", () => r(), { once: true });
						});
						return fauxAssistantMessage([], { stopReason: "aborted" });
					},
				]);
				await runtime.compact();
				await sleep(30);
				await runtime.abort();
				await untilPhase(runtime, "cancelled");
			} else if (mode === "retry") {
				faux.setResponses([
					fauxAssistantMessage([], { stopReason: "error", errorMessage: "503 service unavailable" }),
					fauxAssistantMessage([fauxText("summary")]),
				]);
				await runtime.compact();
				await untilPhase(runtime, "applied");
				const retry = statuses.find((s) => s.retry)?.retry;
				expect(retry?.from).toEqual(expect.any(Number));
				expect(retry!.at).toBeGreaterThan(retry!.from);
			} else {
				faux.setResponses([
					fauxAssistantMessage([], { stopReason: "error", errorMessage: "maximum context length exceeded" }),
					fauxAssistantMessage([fauxText("summary")]),
					fauxAssistantMessage([fauxText("retried answer")]),
				]);
				expect((await runtime.waitAnswer(await runtime.submit("continue"))).status).toBe("done");
				expect(statuses.some((s) => s.trigger === "overflow")).toBe(true);
			}
			if (mode !== "overflow") expect((await runtime.listConversations())[0]!.lastMessageAt).toBe(before.lastMessageAt);
		} finally {
			stop();
			await runtime.close();
		}
	}, 15000);
}

it("waits for the native write boundary and restores terminal state after reopening", async () => {
	const { mkdtemp } = await import("node:fs/promises");
	const { rm } = await import("../../../test/temp-dir.ts");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "neko-compact-recovery-"));
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
	const options = {
		storagePath: join(dir, "history.sqlite"),
		model: { provider: "faux", modelId: "compact" },
		providers: [faux.provider],
	};
	let runtime = await createNekoRuntime(options);
	let release = () => {};
	try {
		faux.setResponses(Array.from({ length: 2 }, () => fauxAssistantMessage([fauxText("answer")])));
		await runtime.waitAnswer(await runtime.submit("a".repeat(90000)));
		await runtime.waitAnswer(await runtime.submit("b".repeat(90000)));
		const gate = new Promise<void>((r) => {
			release = r;
		});
		faux.setResponses([
			async () => {
				await gate;
				return fauxAssistantMessage([fauxText("finished")]);
			},
			fauxAssistantMessage([fauxText("summary")]),
		]);
		const running = await runtime.submit("continue");
		await sleep(20);
		await runtime.compact();
		await untilPhase(runtime, "waiting-to-apply");
		const waiting = (await runtime.root.compactionRecord())!;
		await runtime.compact();
		expect((await runtime.root.compactionRecord())!.taskId).toBe(waiting.taskId);
		release();
		await runtime.waitAnswer(running);
		await untilPhase(runtime, "applied");
		const usage = await runtime.usage();
		const recency = (await runtime.listConversations())[0]!.lastMessageAt;
		await runtime.close();
		runtime = await createNekoRuntime(options);
		await untilPhase(runtime, "applied");
		expect(await runtime.usage()).toEqual(usage);
		expect((await runtime.listConversations())[0]!.lastMessageAt).toBe(recency);
	} finally {
		release();
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 30_000);

it("resumes an interrupted native summary after runtime restart", async () => {
	const { mkdtemp } = await import("node:fs/promises");
	const { rm } = await import("../../../test/temp-dir.ts");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "neko-summary-restart-"));
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
	const options = {
		storagePath: join(dir, "history.sqlite"),
		model: { provider: "faux", modelId: "compact" },
		providers: [faux.provider],
	};
	let runtime = await createNekoRuntime(options);
	let started = false;
	try {
		faux.setResponses(Array.from({ length: 2 }, () => fauxAssistantMessage([fauxText("answer")])));
		await runtime.waitAnswer(await runtime.submit("a".repeat(90000)));
		await runtime.waitAnswer(await runtime.submit("b".repeat(90000)));
		faux.setResponses([
			async (_ctx, opts) => {
				started = true;
				await new Promise<void>((r) => opts?.signal?.addEventListener("abort", () => r(), { once: true }));
				return fauxAssistantMessage([], { stopReason: "aborted" });
			},
		]);
		await runtime.compact();
		for (let n = 0; n < 100 && !started; n++) await sleep(10);
		expect(started).toBe(true);
		await runtime.close();
		faux.setResponses([fauxAssistantMessage([fauxText("recovered summary")])]);
		runtime = await createNekoRuntime(options);
		await untilPhase(runtime, "applied");
		expect((await runtime.root.conversation.context(runtime.context)).head?.kind).toBe("pi.compaction");
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 15000);

it("reports a native stale summary as skipped instead of applied", async () => {
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
	const runtime = await createNekoRuntime({
		storage: "memory",
		providers: [faux.provider],
		model: { provider: "faux", modelId: "compact" },
	});
	let release = () => {};
	let started = false;
	try {
		faux.setResponses(Array.from({ length: 2 }, () => fauxAssistantMessage([fauxText("answer")])));
		await runtime.waitAnswer(await runtime.submit("a".repeat(90000)));
		await runtime.waitAnswer(await runtime.submit("b".repeat(90000)));
		const gate = new Promise<void>((r) => {
			release = r;
		});
		faux.setResponses([
			async () => {
				started = true;
				await gate;
				return fauxAssistantMessage([fauxText("stale summary")]);
			},
		]);
		await runtime.compact();
		for (let n = 0; n < 100 && !started; n++) await sleep(10);
		await runtime.root.conversation.reset("new context", runtime.context);
		release();
		await untilPhase(runtime, "skipped");
	} finally {
		release();
		await runtime.close();
	}
}, 15000);

it("keeps the native compaction failure visible after reopening and a later no-op", async () => {
	const { mkdtemp } = await import("node:fs/promises");
	const { rm } = await import("../../../test/temp-dir.ts");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = await mkdtemp(join(tmpdir(), "neko-failure-restart-"));
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
	const options = {
		storagePath: join(dir, "history.sqlite"),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "compact" },
	};
	let runtime = await createNekoRuntime(options);
	try {
		faux.setResponses(Array.from({ length: 2 }, () => fauxAssistantMessage([fauxText("answer")])));
		await runtime.waitAnswer(await runtime.submit("a".repeat(90000)));
		await runtime.waitAnswer(await runtime.submit("b".repeat(90000)));
		faux.setResponses([fauxAssistantMessage([], { stopReason: "error", errorMessage: "invalid summary" })]);
		await runtime.compact();
		await untilPhase(runtime, "failed");
		await runtime.close();
		runtime = await createNekoRuntime(options);
		const state = await runtime.follow();
		const failed = projectChatView(state.value, "test");
		expect(failed.compaction?.failure?.error).toContain("invalid summary");
		expect(failed.items.some((item) => item.type === "system" && item.text === "[context compacted]")).toBe(false);
		state.dispose();
		await runtime.conversation.reset("empty", runtime.context);
		await runtime.compact();
		await untilPhase(runtime, "nothing");
		const fresh = await runtime.follow();
		expect(projectChatView(fresh.value, "test").compaction?.failure?.error).toContain("invalid summary");
		fresh.dispose();
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 15000);

it("preserves the native bash nonzero result and diagnostic", async () => {
	const faux = fauxProvider();
	const { fauxToolCall } = await import("@earendil-works/pi-ai");
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("bash", { command: "printf 'native failure\\n'; exit 7" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxText("failed command")]),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		await runtime.waitAnswer(await runtime.submit("execute"));
		const state = await runtime.follow();
		const tool = projectChatView(state.value, "test").items.find((item) => item.type === "tool")!;
		expect(tool.type === "tool" && tool.isError).toBe(true);
		expect(tool.type === "tool" && tool.result).toContain("native failure");
		expect(tool.type === "tool" && tool.result).toContain("7");
		state.dispose();
	} finally {
		await runtime.close();
	}
});
