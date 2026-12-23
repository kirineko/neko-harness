import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type Message,
} from "@earendil-works/pi-ai";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { createNekoRuntime, type NekoRuntime, type NekoRuntimeOptions, type NekoSession } from "../src/runtime.ts";
import { HistoryReader, historyItem } from "../src/session-history.ts";
import { listDelegations } from "../src/subagents.ts";
import {
	clip,
	formatStatement,
	renderTaskContext,
	TASK_CONTEXT_LIMITS,
	taskContextBudget,
	userStatements,
} from "../src/task-context.ts";

const say = (text: string) => fauxAssistantMessage([fauxText(text)]);

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
	fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

const textOf = (message: Message) =>
	typeof message.content === "string"
		? message.content
		: message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");

const blocksIn = (messages: readonly Message[]) =>
	messages.flatMap((message) => {
		if (message.role !== "user") return [];
		const text = textOf(message);
		const start = text.indexOf("<task_context>");
		return start < 0 ? [] : [text.slice(start)];
	});

const block = (messages: readonly Message[]) => {
	const found = blocksIn(messages);
	expect(found).toHaveLength(1);
	return found[0]!;
};

const withoutBlock = (messages: readonly Message[]) =>
	messages.map((message) => {
		if (message.role !== "user" || typeof message.content === "string") return message;
		const [first] = message.content;
		if (first?.type !== "text" || !first.text.includes("<task_context>")) return message;
		return { ...message, content: [{ type: "text" as const, text: first.text.split("\n\n<task_context>")[0]! }] };
	});

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
	const end = Date.now() + 10_000;
	for (;;) {
		const value = await read();
		if (done(value)) return value;
		if (Date.now() > end) throw new Error("Timed out");
		await sleep(10);
	}
}

/** Records every generation request; queued responses answer them in order, everything else says "ok". */
function harness() {
	const requests: Message[][] = [];
	const summaries: string[] = [];
	const queue: (ReturnType<typeof say> | FauxResponseFactory)[] = [];
	const respond: FauxResponseFactory = async (context, options, state, model) => {
		if (JSON.stringify(context).includes("context summarization assistant")) {
			summaries.push(JSON.stringify(context));
			return say(`Summary ${summaries.length}`);
		}
		requests.push([...context.messages]);
		const next = queue.shift() ?? say("ok");
		return typeof next === "function" ? next(context, options, state, model) : next;
	};
	const faux = fauxProvider({
		models: [
			{ id: "big", contextWindow: 1_000_000 },
			{ id: "small", contextWindow: 20_000 },
		],
	});
	faux.setResponses(Array.from({ length: 200 }, () => respond));
	const options = async (extra: Partial<NekoRuntimeOptions> = {}): Promise<NekoRuntimeOptions & { dir: string }> => {
		const dir = await mkdtemp(join(tmpdir(), "neko-task-context-"));
		return {
			dir,
			storage: "memory",
			cwd: dir,
			promptHome: dir,
			providers: [faux.provider],
			model: { provider: "faux", modelId: "big" },
			contextSettings: { compaction: { enabled: false, keepRecentTokens: 100 } },
			timings: { retryBaseDelayMs: 1 },
			...extra,
		};
	};
	return { requests, summaries, queue, options };
}

const ask = async (session: NekoSession, text: string) => {
	await session.waitAnswer(await session.submit(text));
};

/** Pushes everything said so far out of the retained history and compacts it. */
async function compact(session: NekoSession) {
	await ask(session, `filler ${"x".repeat(2000)}`);
	const previous = (await session.compactionRecord())?.taskId;
	await session.compact();
	await until(
		() => session.compactionRecord(),
		(record) => record?.phase === "applied" && record.taskId !== previous,
	);
}

const lastEntry = async (session: NekoSession, runtime: NekoRuntime, role: "user" | "assistant") =>
	(await session.conversation.entries({}, 64, undefined, runtime.context)).items.find((e) => historyItem(e, role))!.id;

it("shrinks every limit with the window and keeps one contiguous newest run", () => {
	expect(taskContextBudget(1_000_000)).toBe(TASK_CONTEXT_LIMITS.totalChars);
	expect(taskContextBudget(20_000)).toBe(2000);
	expect(taskContextBudget(undefined)).toBe(TASK_CONTEXT_LIMITS.totalChars);
	expect(clip("ab😀c", 3)).toBe("ab");
	expect(clip("中文内容", 2)).toBe("中文");

	const statements = [
		{ entryId: 30, text: "撤销：不要推送 🚫" },
		{ entryId: 20, text: "长".repeat(5000) },
		{ entryId: 10, text: "可以推送" },
	];
	expect(formatStatement(statements[1]!, 2000)).toContain('read_history entryId=20 role="user"');
	const full = renderTaskContext({ budget: 16000, statements })!;
	expect(full.indexOf("可以推送")).toBeLessThan(full.indexOf("撤销：不要推送"));
	expect(full).not.toContain("Earlier user messages are not included");
	expect(renderTaskContext({ budget: 16000, statements })).toBe(full);

	// The long message does not fit, so the older short one must not take its place.
	const small = renderTaskContext({
		budget: 700,
		statements: [
			statements[0]!,
			{ entryId: 25, text: "😀".repeat(400) },
			{ entryId: 20, text: "😀".repeat(400) },
			statements[2]!,
		],
	})!;
	expect(small.length).toBeLessThanOrEqual(700);
	expect(small).toContain("撤销");
	expect(small).not.toContain("可以推送");
	expect(small).toContain("Earlier user messages are not included");
	expect(small.isWellFormed()).toBe(true);

	const plan = { title: "计划", version: "v1", steps: ["步".repeat(9000)], note: "", approvalEntryId: 5 };
	const todos = Array.from({ length: 50 }, (_, i) => ({
		id: `t${i}`,
		text: "待".repeat(80),
		status: "pending" as const,
	}));
	for (const budget of [16000, 3000]) {
		const full = renderTaskContext({ budget, statements, plan, todos })!;
		expect(full.length).toBeLessThanOrEqual(budget);
		expect(full).toContain('read_history entryId=5 role="plan"');
		expect(full).toMatch(/more unfinished todos/);
		expect(full.isWellFormed()).toBe(true);
	}
	const tight = renderTaskContext({ budget: 430, statements })!;
	expect(tight.length).toBeLessThanOrEqual(430);
	expect(tight).toContain("Earlier user messages are not included");
	expect(renderTaskContext({ budget: 100, statements })).toBeUndefined();
});

it("stops reading back at the scan limit and says older messages remain", async () => {
	const entries = Array.from(
		{ length: TASK_CONTEXT_LIMITS.scanEntries + 40 },
		(_, i) =>
			({
				id: i + 1,
				kind: "app.neko.input",
				model: [{ role: "user", content: "", timestamp: 0 }],
				data: { images: [] },
			}) as unknown as EntryRecord,
	).reverse();
	let read = 0;
	const reader = new HistoryReader(
		{
			async entries(_query, size, cursor) {
				const start = (cursor as unknown as number | undefined) ?? 0;
				read += size;
				const next = start + size < entries.length ? { next: (start + size) as never } : {};
				return { items: entries.slice(start, start + size), ...next };
			},
		},
		BACKGROUND_CONTEXT,
	);
	expect(await userStatements(reader, entries.length + 1)).toEqual({ statements: [], more: true });
	expect(read).toBe(TASK_CONTEXT_LIMITS.scanEntries);
});

it("repeats one block across tool rounds, retries, restarts and compactions, and drops it after a reset", async () => {
	const { requests, summaries, queue, options } = harness();
	const base = await options({ storage: "sqlite" });
	const settings = { ...base, storagePath: join(base.dir, "s.sqlite") };
	try {
		let first: string;
		const writer = await createNekoRuntime(settings);
		try {
			await ask(writer.root, "You may push to origin.");
			await ask(writer.root, "Correction: never push; commit only.");
			expect(blocksIn(requests.at(-1)!)).toEqual([]);
			await compact(writer.root);

			queue.push(call("todo", { action: "list" }), say("listed"));
			const before = requests.length;
			await ask(writer.root, "continue");
			const [toolCall, toolRound] = requests.slice(before);
			first = block(toolCall!);
			expect(first).toMatch(/#\d+: You may push to origin\.\n#\d+: Correction: never push; commit only\./);
			expect(first).not.toContain("continue");
			expect(block(toolRound!)).toBe(first);
			const view = (await writer.root.conversation.context(writer.context)).messages;
			expect(JSON.stringify(view)).not.toContain("<task_context>");
			expect(withoutBlock(toolRound!)).toEqual(view.slice(0, toolRound!.length));

			queue.push(fauxAssistantMessage([], { stopReason: "error", errorMessage: "529 overloaded" }), say("after"));
			const retried = requests.length;
			await ask(writer.root, "retry please");
			expect(requests.length - retried).toBe(2);
			expect(block(requests[retried]!)).toBe(first);
			expect(block(requests[retried + 1]!)).toBe(first);
		} finally {
			await writer.close();
		}
		const runtime = await createNekoRuntime(settings);
		try {
			await ask(runtime.root, "after restart");
			expect(block(requests.at(-1)!)).toBe(first);

			await compact(runtime.root);
			await ask(runtime.root, "once more");
			const second = block(requests.at(-1)!);
			expect(second).not.toBe(first);
			expect(second).toContain("after restart");
			expect(second).toContain("never push");
			expect(summaries.every((request) => !request.includes("<task_context>"))).toBe(true);

			await runtime.root.conversation.reset(undefined, runtime.context);
			await ask(runtime.root, "fresh start");
			expect(blocksIn(requests.at(-1)!)).toEqual([]);
			await ask(runtime.root, "only after the reset");
			await compact(runtime.root);
			await ask(runtime.root, "next");
			const fresh = block(requests.at(-1)!);
			expect(fresh).toContain("fresh start");
			expect(fresh).not.toContain("never push");
		} finally {
			await runtime.close();
		}
	} finally {
		await rm(base.dir, { recursive: true, force: true });
	}
}, 60_000);

it("reports the approved plan and unfinished todos as of the compaction, in forks too", async () => {
	const { requests, queue, options } = harness();
	const settings = await options();
	const runtime = await createNekoRuntime(settings);
	const root = runtime.root;
	const planStatus = (status: string) =>
		until(
			() => root.plan(),
			(view) => view.current?.status === status,
		);
	try {
		await root.setPlanMode("plan");
		queue.push(call("submit_plan", { title: "Ship it", steps: ["Read", "Edit"], note: "Keep the API" }));
		await root.submit("plan the change");
		const pending = (await planStatus("awaiting_approval")).current!;
		queue.push(
			call("todo", {
				action: "replace",
				items: [
					{ id: "a", text: "Read files", status: "completed" },
					{ id: "b", text: "Edit files", status: "in_progress" },
					{ id: "c", text: "Run tests", status: "pending" },
				],
			}),
			say("executing"),
		);
		await root.respondPlan(pending.version, { kind: "approve" });
		await until(
			async () => JSON.stringify((await root.conversation.entries({}, 8, undefined, runtime.context)).items),
			(text) => text.includes("executing"),
		);

		await compact(root);
		queue.push(call("todo", { action: "replace", items: [] }), say("cleared"));
		const before = requests.length;
		await ask(root, "continue");
		const recovered = block(requests[before]!);
		expect(recovered).toContain('Approved plan "Ship it"');
		expect(recovered).toContain("1. Read\n2. Edit\nNotes: Keep the API");
		expect(recovered).toContain("- [in_progress] b: Edit files\n- [pending] c: Run tests");
		expect(recovered).not.toContain("Read files");
		expect(block(requests[before + 1]!)).toBe(recovered);

		const fork = (
			await runtime.forkConversationAt(root.id, {
				kind: "after",
				entryId: await lastEntry(root, runtime, "assistant"),
			})
		).session;
		await ask(fork, "in the fork");
		expect(block(requests.at(-1)!)).toBe(recovered);

		await root.setPlanMode("plan");
		queue.push(call("submit_plan", { title: "Second", steps: ["Again"] }));
		await root.submit("plan something else");
		const second = (await planStatus("awaiting_approval")).current!;
		// Compacting adds no user message, so the newest version is still pending as of the compaction.
		const previous = (await root.compactionRecord())?.taskId;
		await root.compact();
		await until(
			() => root.compactionRecord(),
			(record) => record?.phase === "applied" && record.taskId !== previous,
		);
		const asked = requests.length;
		await root.respondPlan(second.version, { kind: "revise", feedback: "Too vague" });
		await until(
			async () => requests.length,
			(count) => count > asked,
		);
		// The earlier approved plan must not come back while the newer one waits.
		expect(block(requests[asked]!)).not.toContain("Approved plan");
		await until(
			async () => JSON.stringify((await root.conversation.entries({}, 8, undefined, runtime.context)).items),
			(text) => text.includes("Too vague") && text.includes('"ok"'),
		);
		await compact(root);
		await ask(root, "next");
		const revised = block(requests.at(-1)!);
		expect(revised).not.toContain("Approved plan");
		expect(revised).toContain("(plan feedback): Too vague");
		expect(revised).not.toContain("Unfinished todos");
	} finally {
		await runtime.close();
		await rm(settings.dir, { recursive: true, force: true });
	}
}, 60_000);

it("leaves the plan out while its approval message is still retained", async () => {
	const { requests, queue, options } = harness();
	const settings = await options({ contextSettings: { compaction: { enabled: false, keepRecentTokens: 3000 } } });
	const runtime = await createNekoRuntime(settings);
	const root = runtime.root;
	try {
		await ask(root, `old ${"o".repeat(20_000)}`);
		await root.setPlanMode("plan");
		queue.push(call("submit_plan", { title: "Retained", steps: ["Read"] }));
		await root.submit("plan it");
		const pending = (
			await until(
				() => root.plan(),
				(view) => view.current?.status === "awaiting_approval",
			)
		).current!;
		queue.push(say("executing"));
		await root.respondPlan(pending.version, { kind: "approve" });
		await until(
			async () => JSON.stringify((await root.conversation.entries({}, 8, undefined, runtime.context)).items),
			(text) => text.includes("executing"),
		);
		await root.compact();
		await until(
			() => root.compactionRecord(),
			(record) => record?.phase === "applied",
		);
		await ask(root, "continue");
		const request = requests.at(-1)!;
		expect(JSON.stringify(withoutBlock(request))).toContain("Retained");
		expect(block(request)).not.toContain("Approved plan");
	} finally {
		await runtime.close();
		await rm(settings.dir, { recursive: true, force: true });
	}
}, 30_000);

it("rebuilds for a smaller window, never includes messages after a fork point, and skips subagents", async () => {
	const { requests, queue, options } = harness();
	const settings = await options();
	const runtime = await createNekoRuntime(settings);
	const root = runtime.root;
	try {
		await ask(root, "允许推送 🚀");
		await ask(root, "更正：不要推送");
		const correction = await lastEntry(root, runtime, "user");
		for (let i = 0; i < 5; i++) await ask(root, `${i} ${"需求说明🧩".repeat(400)}`);
		const fork = (await runtime.forkConversationAt(root.id, { kind: "before", entryId: correction })).session;

		await compact(root);
		await ask(root, "next");
		const big = block(requests.at(-1)!);
		await root.conversation.configure({ model: { provider: "faux", modelId: "small" } }, runtime.context);
		await ask(root, "switched");
		const small = block(requests.at(-1)!);
		expect(small.length).toBeLessThanOrEqual(2000);
		expect(small.length).toBeLessThan(big.length);
		expect(small).toContain("truncated");
		expect(small.isWellFormed()).toBe(true);

		await compact(fork);
		await ask(fork, "in the fork");
		const forked = block(requests.at(-1)!);
		expect(forked).toContain("允许推送");
		expect(forked).not.toContain("不要推送");

		queue.push(call("subagent", { type: "explore", title: "look", task: "look around", mode: "foreground" }));
		await ask(root, "delegate");
		const child = (await listDelegations(runtime.harness, root.id, runtime.context))[0]!;
		const conversation = await runtime.harness.conversation(child.childId as never, runtime.context);
		const extensions = (await conversation!.agent(runtime.context)).extensions.map((e) => e.name);
		expect(extensions).not.toContain("neko-task-context");
		expect(extensions).toContain("neko-session-history");
	} finally {
		await runtime.close();
		await rm(settings.dir, { recursive: true, force: true });
	}
}, 60_000);

it("uses a compaction that landed behind a running request without covering its retained messages", async () => {
	const { requests, queue, options } = harness();
	const settings = await options();
	const runtime = await createNekoRuntime(settings);
	const root = runtime.root;
	try {
		await ask(root, "early rule: tabs only");
		await ask(root, `filler ${"x".repeat(2000)}`);
		const gate = Promise.withResolvers<void>();
		const started = Promise.withResolvers<void>();
		queue.push(async () => {
			started.resolve();
			await gate.promise;
			return call("todo", { action: "list" });
		});
		const before = requests.length;
		const job = await root.submit(`current request ${"y".repeat(2000)}`);
		await started.promise;
		await root.compact();
		await sleep(100);
		gate.resolve();
		await root.waitAnswer(job);
		expect(blocksIn(requests[before]!)).toEqual([]);
		const recovered = block(requests[before + 1]!);
		expect(recovered).toContain("early rule: tabs only");
		expect(recovered).not.toContain("current request");
	} finally {
		await runtime.close();
		await rm(settings.dir, { recursive: true, force: true });
	}
}, 30_000);

it("sends the request unchanged when history cannot be read and passes cancellation on", async () => {
	const { requests, queue, options } = harness();
	const reports: string[] = [];
	const settings = await options({ onReport: (error) => reports.push(String(error)) });
	const runtime = await createNekoRuntime(settings);
	const root = runtime.root;
	try {
		await ask(root, "remember this");
		await compact(root);
		const scan = vi.spyOn(HistoryReader.prototype, "scan").mockImplementation(() => {
			throw new Error("unreadable: remember this");
		});
		await ask(root, "while broken");
		expect(blocksIn(requests.at(-1)!)).toEqual([]);
		expect(reports.join("\n")).toContain("history_read_failed");
		expect(reports.join("\n")).not.toContain("remember this");

		const started = Promise.withResolvers<void>();
		scan.mockImplementation(async function* (this: HistoryReader) {
			const signal = this.context.abortSignal!;
			started.resolve();
			await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
		});
		const sent = requests.length;
		const todos = await root.todos();
		await root.submit("cancel me");
		await started.promise;
		await root.abort();
		await sleep(100);
		expect(requests.length).toBe(sent);
		expect(await root.todos()).toEqual(todos);

		scan.mockRestore();
		queue.push(say("recovered"));
		await ask(root, "again");
		expect(block(requests.at(-1)!)).toContain("remember this");
	} finally {
		vi.restoreAllMocks();
		await runtime.close();
		await rm(settings.dir, { recursive: true, force: true });
	}
}, 30_000);
