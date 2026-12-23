import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { followConversation } from "../src/conversation-follow.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { listDelegations, SlotsDoc, SlotWakeSignal } from "../src/subagents.ts";

it("delegates in an owned conversation, restricts tools and returns the final report", async () => {
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Find evidence" })], {
			stopReason: "toolUse",
		}),
		(context) => {
			const prompt = JSON.stringify(context.messages.filter((message) => message.role === "system"));
			expect(prompt).toContain("exploration subagent");
			expect(prompt).toContain("Skills never expand your allowed tools");
			expect(prompt).not.toContain("You are an expert coding assistant");
			return fauxAssistantMessage([fauxText("Evidence report")]);
		},
		fauxAssistantMessage([fauxText("Integrated report")]),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		maxTurns: 7,
	});
	try {
		expect(await runtime.waitAnswer(await runtime.submit("Investigate using explore"))).toEqual({
			status: "done",
			text: "Integrated report",
		});
		const records = await listDelegations(runtime.harness, runtime.conversation.id, runtime.context);
		expect(records).toHaveLength(1);
		expect(records[0]!.status).toBe("completed");
		expect(records[0]!.report).toBe("Evidence report");
		const child = await runtime.harness.conversation(records[0]!.childId as never, runtime.context);
		const agent = await child!.agent(runtime.context);
		// The configured turn limit reaches sub-agents too.
		expect(agent.maxTurns).toBe(7);
		expect(agent.tools.map((tool) => tool.name)).toContain("search_text");
		for (const name of ["write", "edit", "subagent"]) expect(agent.tools.map((tool) => tool.name)).not.toContain(name);
		expect(await runtime.listConversations()).toHaveLength(1);
		const view = await followConversation(child!, runtime.context);
		expect(JSON.stringify(view.value.entries)).not.toContain("Investigate using explore");
		view.dispose();
	} finally {
		await runtime.close();
	}
}, 30_000);

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
	const end = Date.now() + 10000;
	for (;;) {
		const value = await read();
		if (done(value)) return value;
		if (Date.now() > end) throw new Error("Subagent state timed out");
		await sleep(10);
	}
}

it("limits foreground children, cancels queued/running delegates and keeps siblings alive", async () => {
	const faux = fauxProvider();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	faux.setResponses([
		fauxAssistantMessage(
			Array.from({ length: 4 }, (_, i) =>
				fauxToolCall("subagent", { type: "explore", title: `Child ${i}`, task: `Task ${i}` }),
			),
			{ stopReason: "toolUse" },
		),
		...Array.from({ length: 3 }, () => async () => {
			await gate;
			return fauxAssistantMessage("child evidence");
		}),
		fauxAssistantMessage("integrated siblings"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	await runtime.roles.policy({ enabled: true, mode: "background", limit: 3 }, 0);
	const list = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
	try {
		const submission = await runtime.submit("Investigate four independent tasks");
		const records = await until(list, (ds) => ds.length === 4 && ds.filter((d) => d.status === "running").length === 3);
		const queued = records.find((d) => d.status === "queued")!;
		const running = records.find((d) => d.status === "running")!;
		await until(
			async () =>
				(await runtime.harness.getTask(queued.runnerId as never, runtime.context))?.state.status === "sleeping",
			Boolean,
		);
		expect((await runtime.harness.snapshot(SlotsDoc, runtime.context))?.waiters?.map((w) => w.taskId)).toEqual([
			queued.taskId,
		]);
		await runtime.harness.abortTask(queued.taskId as never, runtime.context);
		await runtime.harness.waitForTask(queued.taskId as never, runtime.context);
		expect((await runtime.harness.snapshot(SlotsDoc, runtime.context))?.waiters ?? []).toEqual([]);
		await runtime.harness.abortTask(running.taskId as never, runtime.context);
		release();
		await runtime.harness.waitForTask(running.taskId as never, runtime.context);
		await submission.wait(runtime.context);
		const settled = await list();
		expect(settled.filter((d) => d.status === "cancelled")).toHaveLength(2);
		expect(settled.find((d) => d.taskId === queued.taskId)!.roundUsage!.input).toBe(0);
		expect(settled.filter((d) => d.status === "completed")).toHaveLength(2);
		expect(await runtime.harness.snapshot(SlotsDoc, runtime.context)).toEqual({ items: [], waiters: [] });
		const child = await runtime.harness.conversation(queued.childId as never, runtime.context);
		expect((await child!.entries({}, 10, undefined, runtime.context)).items).toHaveLength(0);
	} finally {
		release();
		await runtime.close();
	}
}, 30000);

it("closes promptly while a delegate waits for a slot and reports nothing for the cancelled wait", async () => {
	const faux = fauxProvider();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	faux.setResponses([
		fauxAssistantMessage(
			Array.from({ length: 4 }, (_, i) =>
				fauxToolCall("subagent", { type: "explore", title: `Child ${i}`, task: `Task ${i}` }),
			),
			{ stopReason: "toolUse" },
		),
		...Array.from({ length: 3 }, () => async (_context: unknown, options?: { signal?: AbortSignal }) => {
			await Promise.race([
				gate,
				new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true })),
			]);
			return fauxAssistantMessage("child evidence");
		}),
	]);
	const reports: unknown[] = [];
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		onReport: (error) => reports.push(error),
	});
	await runtime.roles.policy({ enabled: true, mode: "background", limit: 3 }, 0);
	try {
		await runtime.submit("Investigate four independent tasks");
		await until(
			() => listDelegations(runtime.harness, runtime.root.id, runtime.context),
			(ds) => ds.length === 4 && ds.some((d) => d.status === "queued"),
		);
		const started = Date.now();
		await runtime.close();
		expect(Date.now() - started).toBeLessThan(5000);
		expect(reports).toEqual([]);
	} finally {
		release();
	}
}, 30000);

it("forks child references at fixed history watermarks without inheriting writable children", async () => {
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "plan", title: "Plan", task: "Plan evidence" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("plan delivery"),
		fauxAssistantMessage("main delivery"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		await runtime.waitAnswer(await runtime.submit("Plan this"));
		const original = (await listDelegations(runtime.harness, runtime.root.id, runtime.context))[0]!;
		const fork = await runtime.forkConversation(runtime.root.id);
		const copied = (await listDelegations(runtime.harness, fork.id, runtime.context))[0]!;
		expect(copied.childId).toBe(original.childId);
		expect(copied.historyThrough).toBeGreaterThan(0);
		expect(await runtime.getConversation(original.childId as never)).toBeUndefined();
		expect(await runtime.listConversations()).toHaveLength(2);
	} finally {
		await runtime.close();
	}
}, 30000);

it("runs coders concurrently in the same workspace and cleans up slots", async () => {
	const faux = fauxProvider();
	let releaseFirst!: () => void;
	let releaseSecond!: () => void;
	const firstGate = new Promise<void>((resolve) => {
		releaseFirst = resolve;
	});
	const secondGate = new Promise<void>((resolve) => {
		releaseSecond = resolve;
	});
	faux.setResponses([
		fauxAssistantMessage(
			[
				fauxToolCall("subagent", { type: "coder", title: "First", task: "First change" }),
				fauxToolCall("subagent", { type: "coder", title: "Second", task: "Second change" }),
				fauxToolCall("subagent", { type: "coder", title: "Third", task: "Third change" }),
			],
			{ stopReason: "toolUse" },
		),
		async () => {
			await firstGate;
			return fauxAssistantMessage("First complete");
		},
		async () => {
			await secondGate;
			return fauxAssistantMessage("Second complete");
		},
		fauxAssistantMessage("Third complete"),
		fauxAssistantMessage("Integrated"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		const submission = await runtime.submit("Make three independent changes");
		const list = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
		const initial = await until(
			list,
			(ds) => ds.filter((d) => d.status === "running").length === 2 && ds.some((d) => d.status === "completed"),
		);
		expect(initial).toHaveLength(3);
		releaseFirst();
		releaseSecond();
		await submission.wait(runtime.context);
		expect((await list()).map((d) => d.status)).toEqual(["completed", "completed", "completed"]);
		expect(await runtime.harness.snapshot(SlotsDoc, runtime.context)).toEqual({ items: [], waiters: [] });
	} finally {
		releaseFirst();
		releaseSecond();
		await runtime.close();
	}
}, 30000);

it("parks parent tool in waiting, sleeps slot waiters without polling, and re-sleeps idempotently on contention", async () => {
	const faux = fauxProvider();
	const releases: Array<() => void> = [];
	const gates = Array.from(
		{ length: 5 },
		(_, i) =>
			new Promise<void>((resolve) => {
				releases[i] = resolve;
			}),
	);
	let nextChild = 0;
	faux.setResponses([
		fauxAssistantMessage(
			Array.from({ length: 5 }, (_, i) =>
				fauxToolCall("subagent", { type: "explore", title: `Child ${i}`, task: `Task ${i}` }),
			),
			{ stopReason: "toolUse" },
		),
		...Array.from({ length: 5 }, () => async () => {
			const idx = nextChild++;
			await gates[idx];
			return fauxAssistantMessage(`report ${idx}`);
		}),
		fauxAssistantMessage("integrated five"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	await runtime.roles.policy({ enabled: true, mode: "background", limit: 3 }, 0);
	const list = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
	try {
		const submission = await runtime.submit("Investigate five tasks");
		const records = await until(list, (ds) => ds.length === 5 && ds.filter((d) => d.status === "running").length === 3);
		await until(async () => {
			const parents = await Promise.all(
				records.map((d) => runtime.harness.getTask(d.taskId as never, runtime.context)),
			);
			const queuedRunners = await Promise.all(
				records
					.filter((d) => d.status === "queued")
					.map((d) => runtime.harness.getTask(d.runnerId as never, runtime.context)),
			);
			return (
				parents.every((t) => t?.state.status === "waiting") &&
				queuedRunners.length === 2 &&
				queuedRunners.every((t) => t?.state.status === "sleeping")
			);
		}, Boolean);
		const snap1 = await runtime.harness.snapshot(SlotsDoc, runtime.context);
		expect(snap1?.items).toHaveLength(3);
		expect(snap1?.waiters?.map((w) => w.wakeSeq)).toEqual([1, 1]);

		// Verify no 100ms timer polling advances wakeSeq while idle.
		await sleep(220);
		const snapAfterIdle = await runtime.harness.snapshot(SlotsDoc, runtime.context);
		expect(snapAfterIdle?.waiters?.map((w) => w.wakeSeq)).toEqual([1, 1]);

		// Contended/spurious wake while all 3 slots are still full increments wakeSeq and re-sleeps cleanly.
		const firstWaiter = snapAfterIdle!.waiters![0]!;
		await runtime.harness.commit(
			(tx) =>
				tx.signal(firstWaiter.runnerId as never, SlotWakeSignal, String(firstWaiter.wakeSeq), {
					seq: firstWaiter.wakeSeq,
				}),
			runtime.context,
		);
		await until(async () => {
			const snap = await runtime.harness.snapshot(SlotsDoc, runtime.context);
			const runner = await runtime.harness.getTask(firstWaiter.runnerId as never, runtime.context);
			return (
				snap?.waiters?.find((w) => w.runnerId === firstWaiter.runnerId)?.wakeSeq === 2 &&
				runner?.state.status === "sleeping"
			);
		}, Boolean);
		expect((await runtime.harness.snapshot(SlotsDoc, runtime.context))?.waiters?.map((w) => w.wakeSeq)).toEqual([2, 1]);

		// Freeing 1 slot wakes only the first FIFO waiter (using wakeSeq=2); the second stays asleep at wakeSeq=1.
		releases[0]!();
		const afterOneFree = await until(
			list,
			(ds) => ds.some((d) => d.status === "completed") && ds.filter((d) => d.status === "running").length === 3,
		);
		expect(afterOneFree.filter((d) => d.status === "queued")).toHaveLength(1);
		const remainingWaiter = (await runtime.harness.snapshot(SlotsDoc, runtime.context))?.waiters;
		expect(remainingWaiter).toHaveLength(1);
		expect(remainingWaiter![0]!.wakeSeq).toBe(1);

		for (let i = 1; i < 5; i++) releases[i]!();
		expect(await runtime.waitAnswer(submission)).toEqual({ status: "done", text: "integrated five" });
		expect((await list()).map((d) => d.status)).toEqual([
			"completed",
			"completed",
			"completed",
			"completed",
			"completed",
		]);
		expect(await runtime.harness.snapshot(SlotsDoc, runtime.context)).toEqual({ items: [], waiters: [] });
	} finally {
		for (const r of releases) r();
		await runtime.close();
	}
}, 30000);

it("rejects unknown roles, denies recursive calls and keeps child intermediate calls out of main context", async () => {
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "custom", title: "Unsupported", task: "Task" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("subagent", { type: "plan", title: "Plan", task: "Research only" })], {
			stopReason: "toolUse",
		}),
		(context) => {
			const prompt = JSON.stringify(context.messages.filter((m) => m.role === "system"));
			expect(prompt).toContain("read-only planning subagent");
			return fauxAssistantMessage([fauxToolCall("subagent", { type: "coder", title: "Nested", task: "Modify" })], {
				stopReason: "toolUse",
			});
		},
		(context) => {
			expect(context.messages.some((m) => m.role === "toolResult" && m.toolName === "subagent" && m.isError)).toBe(
				true,
			);
			return fauxAssistantMessage([]);
		},
		(context) => {
			const transcript = JSON.stringify(context.messages);
			expect(transcript).not.toContain('"title":"Nested"');
			expect(transcript).toContain("without a text report");
			return fauxAssistantMessage("Main report");
		},
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		expect(await runtime.waitAnswer(await runtime.submit("Plan only"))).toEqual({
			status: "done",
			text: "Main report",
		});
		const records = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
		expect(records).toHaveLength(1);
		expect(records[0]!.role).toBe("plan");
		const child = await runtime.harness.conversation(records[0]!.childId as never, runtime.context);
		const agent = await child!.agent(runtime.context);
		expect(agent.model).toEqual((await runtime.root.conversation.agent(runtime.context)).model);
		expect(agent.thinkingLevel).toBe((await runtime.root.conversation.agent(runtime.context)).thinkingLevel);
		expect(agent.cwd).toBe((await runtime.root.conversation.agent(runtime.context)).cwd);
	} finally {
		await runtime.close();
	}
}, 30000);

it("archives by cascading cancellation and retains consumed child usage exactly once", async () => {
	const { totalUsage } = await import("../src/projection.ts");
	const { UsageDoc } = await import("@earendil-works/pi-durable");
	const faux = fauxProvider();
	let entered = false;
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Investigate", task: "Read evidence" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("read", { path: "/nonexistent-neko-archive-evidence" })], {
			stopReason: "toolUse",
		}),
		async (_context, options) => {
			entered = true;
			await new Promise<void>((resolve) => {
				if (options?.signal?.aborted) resolve();
				else options?.signal?.addEventListener("abort", () => resolve(), { once: true });
			});
			return fauxAssistantMessage("", { stopReason: "aborted" });
		},
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		await runtime.submit("Investigate");
		await until(async () => entered, Boolean);
		const record = (await listDelegations(runtime.harness, runtime.root.id, runtime.context))[0]!;
		await runtime.archiveConversation(runtime.root.id);
		expect(await runtime.listConversations()).toHaveLength(0);
		expect((await listDelegations(runtime.harness, runtime.root.id, runtime.context))[0]!.status).toBe("cancelled");
		const child = totalUsage((await runtime.harness.snapshot(UsageDoc, record.childId as never, runtime.context))!);
		const main = totalUsage(await runtime.usage());
		const global = totalUsage(await runtime.globalUsage());
		// Pi 1.5's faux provider reports the prompt as cache reads and writes, not as input.
		expect(child.totalTokens).toBeGreaterThan(0);
		expect(global.input).toBe(main.input + child.input);
		expect(global.output).toBe(main.output + child.output);
		expect(global.cacheRead).toBe(main.cacheRead + child.cacheRead);
	} finally {
		await runtime.close();
	}
}, 30000);

it.each(["plan", "explore", "coder"])("limits %s history to the child's own conversation", async (type) => {
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("subagent", { type, title: "check", task: "Inspect" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("search_history", { query: "private-marker" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("child done"),
			fauxAssistantMessage("done"),
		]);
		await runtime.waitAnswer(await runtime.submit("private-marker"));
		const [round] = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
		const child = await runtime.harness.conversation(round!.childId as never, runtime.context);
		expect((await child!.agent(runtime.context)).tools.map((t) => t.name)).toEqual(
			expect.arrayContaining(["read_history", "search_history"]),
		);
		const entries = await child!.entries({}, 30, undefined, runtime.context);
		const message = entries.items.flatMap((e) => e.model ?? []).find((m) => m.role === "toolResult");
		expect(message).toMatchObject({
			toolName: "search_history",
			isError: false,
			content: [{ text: JSON.stringify({ history: [], partial: false }) }],
		});
	} finally {
		await runtime.close();
	}
});
