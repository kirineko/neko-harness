import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { type EntryRecord, ToolResultEntry } from "@earendil-works/pi-durable";
import { compile } from "@earendil-works/pi-schema";
import sharp from "sharp";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { createNekoRuntime, type NekoSession } from "../src/runtime.ts";
import {
	HistoryReader,
	historyItem,
	readHistory,
	readParameters,
	searchHistory,
	searchParameters,
} from "../src/session-history.ts";

const say = (text: string) => fauxAssistantMessage([fauxText(text)]);

const input = (id: number, text: string, data = {}) =>
	({
		id,
		kind: "app.neko.input",
		model: [{ role: "user", content: text, timestamp: 0 }],
		data: { images: [], ...data },
	}) as unknown as EntryRecord;

it("bounds exact reads and both scan directions across nested and empty forks", async () => {
	const faux = fauxProvider({ models: [{ id: "test" }] });
	faux.setResponses(Array.from({ length: 20 }, () => say("ok")));
	const runtime = await createNekoRuntime({
		storage: "memory",
		providers: [faux.provider],
		model: { provider: "faux", modelId: "test" },
	});
	const reader = (s: NekoSession) => new HistoryReader(s.conversation, runtime.context);
	const ask = async (s: NekoSession, text: string) => {
		await s.waitAnswer(await s.submit(text));
		const items = (await s.conversation.entries({}, 16, undefined, runtime.context)).items;
		return {
			user: items.find((e) => historyItem(e, "user"))!.id,
			answer: items.find((e) => historyItem(e, "assistant"))!.id,
		};
	};
	try {
		const a = runtime.root;
		const first = await ask(a, "common");
		const hidden = await ask(a, "ancestor secret");
		const b = (await runtime.forkConversationAt(a.id, { kind: "before", entryId: hidden.user })).session;
		const kept = await ask(b, "branch");
		const future = await ask(b, "future");
		const c = (await runtime.forkConversationAt(b.id, { kind: "after", entryId: kept.answer })).session;
		const empty = (await runtime.forkConversationAt(a.id, { kind: "before", entryId: first.user })).session;
		expect(await reader(empty).lookup(first.user)).toBeUndefined();
		const r = reader(c);
		for (const id of [hidden.user, future.user, 999999]) expect(await r.lookup(id)).toBeUndefined();
		expect(await r.lookup(kept.answer, "user")).toBeUndefined();
		expect(await r.lookup(first.user)).toMatchObject({ text: "common" });
		const ids = async (direction: "ascending" | "descending") => {
			const list: number[] = [];
			for await (const { entry: e } of r.scan(kept.user, direction)) if (historyItem(e)) list.push(e.id);
			return list;
		};
		expect(await ids("ascending")).toEqual([kept.answer]);
		expect(await ids("descending")).toEqual([first.answer, first.user]);
	} finally {
		await runtime.close();
	}
});

it("filters internal inputs, skill expansion, thought and non-text blocks without deduplicating", () => {
	for (const key of ["jobReport", "planDecision", "subagentRoundId", "subagentReport"])
		expect(historyItem(input(1, "secret", { [key]: 1 }))).toBeUndefined();
	expect(historyItem(input(2, "secret", { skill: { name: "check", args: "x" } }))?.text).toBe("/skill:check x");
	expect(historyItem(input(3, "photo", { images: [{}] }))).toMatchObject({ images: 1, text: "photo" });
	expect([4, 6].map((id) => historyItem(input(id, "repeat"))?.entryId)).toEqual([4, 6]);
	const answer = {
		id: 7,
		kind: "pi.assistant",
		model: [
			fauxAssistantMessage([
				{ type: "thinking", thinking: "private" },
				fauxText("ok"),
				fauxToolCall("read", { path: "secret" }),
			]),
		],
	};
	expect(historyItem(answer)).toEqual({ entryId: 7, role: "assistant", text: "ok" });
	for (const kind of ["pi.compaction", "queued"]) expect(historyItem({ ...answer, kind })).toBeUndefined();
});

const result = (toolName: string, text = "ENOENT") =>
	({
		id: 7,
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolName,
				toolCallId: "a",
				timestamp: 0,
				isError: true,
				details: { private: true },
				content: [fauxText(text), { type: "image", mimeType: "image/png", data: "private" }],
			},
		],
	}) as unknown as EntryRecord;

it("exposes only explicit saved tool text and skips retrieval results", () => {
	expect(historyItem(result("bash"))).toBeUndefined();
	expect(historyItem(result("bash"), "tool")).toEqual({
		entryId: 7,
		role: "tool",
		toolName: "bash",
		text: "ENOENT",
		isError: true,
	});
	for (const name of ["search_history", "read_history"]) expect(historyItem(result(name), "tool")).toBeUndefined();
});

function fixture(entries: EntryRecord[], controller?: AbortController) {
	let pages = 0;
	const reader = new HistoryReader(
		{
			async entries(query, size, cursor) {
				pages++;
				const rows = entries.filter((e) => e.id >= (query.minEntryId ?? 0) && e.id <= (query.maxEntryId ?? Infinity));
				if (query.order !== "ascending") rows.reverse();
				const start = Number(cursor?.start ?? 0);
				const items = rows.slice(start, start + size);
				return { items, ...(start + size < rows.length ? { next: { start: start + size } } : {}) };
			},
		},
		controller ? withAbortSignal(controller.signal, context) : context,
	);
	return { reader, pages: () => pages };
}

it("validates strict role, ID and output limits", () => {
	for (const args of [
		{ query: "" },
		{ query: " " },
		{ query: "abc", conversationId: 1 },
		{ query: "x", limit: 21 },
		{ query: "x", role: "system" },
	])
		expect(compile(searchParameters).check(args)).toBe(false);
	for (const args of [
		{ entryId: 0 },
		{ entryId: 1, after: 6 },
		{ entryId: 1, limit: 16001 },
		{ entryId: 2, offset: -1 },
	])
		expect(compile(readParameters).check(args)).toBe(false);
});

it("resumes literal matches at both size and count boundaries", async () => {
	const { reader } = fixture(Array.from({ length: 27 }, (_, i) => input(i + 1, `中Ab.*${"😀".repeat(320)}`)));
	const found: number[] = [];
	let beforeEntryId: number | undefined;
	do {
		const page = await searchHistory(reader, {
			query: "中aB.*",
			limit: 20,
			...(beforeEntryId ? { beforeEntryId } : {}),
		});
		expect(JSON.stringify(page).length).toBeLessThanOrEqual(4000);
		expect(page.history[0]?.text).toContain("中Ab.*");
		found.push(...page.history.map((hit) => hit.entryId));
		beforeEntryId = "beforeEntryId" in page ? page.beforeEntryId : undefined;
	} while (beforeEntryId);
	expect(found).toEqual(Array.from({ length: 27 }, (_, i) => 27 - i));
	expect((await searchHistory(reader, { query: "中" })).history).toHaveLength(5);
	expect((await searchHistory(reader, { query: "中", role: "assistant" })).history).toEqual([]);
});

it("prioritizes the target and pages by code point, skipping unrelated neighbors", async () => {
	const { reader } = fixture([input(2, "first"), result("bash"), input(20, "问😀答"), input(22, "last")]);
	const page = await readHistory(reader, { entryId: 20, before: 1, after: 1, limit: 2 });
	expect(page).toMatchObject({ history: [{ text: "问😀" }], neighborsOmitted: true, nextOffset: 2 });
	expect((await readHistory(reader, { entryId: 20, offset: 2 })).history[0]?.text).toBe("答");
	expect((await readHistory(reader, { entryId: 20, before: 1, after: 1 })).history.map((x) => x.entryId)).toEqual([
		2, 20, 22,
	]);
	await expect(readHistory(reader, { entryId: 7 })).rejects.toThrow("unavailable");
	await expect(readHistory(reader, { entryId: 20, offset: 4 })).rejects.toThrow("offset");
	expect((await readHistory(reader, { entryId: 7, role: "tool" })).history[0]?.text).toBe("ENOENT");
});

it("bounds sparse scans and stops paging on cancellation", async () => {
	const log = result("bash", "q".repeat(40000));
	const rows = [
		{ ...result("bash", "needle"), id: 1 } as EntryRecord,
		...Array.from({ length: 540 }, (_, i) => ({ ...log, id: i + 2 }) as EntryRecord),
	];
	const controller = new AbortController();
	const { reader, pages } = fixture(rows, controller);
	const page = await searchHistory(reader, { query: "needle", role: "tool" });
	expect(page).toMatchObject({ history: [], partial: true, beforeEntryId: 30 });
	expect(pages()).toBe(32);
	expect((await searchHistory(reader, { query: "needle", role: "tool", beforeEntryId: 30 })).history[0]?.entryId).toBe(
		1,
	);
	const scan = reader.scan();
	await scan.next();
	const previous = pages();
	controller.abort();
	await expect(scan.next()).rejects.toThrow();
	expect(pages()).toBe(previous);
});

it("ends search at the last raw entry even when limit is reached", async () => {
	const { reader } = fixture([input(1, "hit")]);
	expect(await searchHistory(reader, { query: "hit", limit: 1 })).toMatchObject({ partial: false });
});

it("balances the nearest neighbors, redistributes unused space and marks individual cuts", async () => {
	const { reader } = fixture([
		input(1, "distant"),
		input(2, "a".repeat(10000)),
		input(3, "question"),
		input(4, "b".repeat(10000)),
		input(5, "answer"),
	]);
	const page = await readHistory(reader, { entryId: 3, before: 2, after: 1 });
	expect(page.history).toMatchObject([
		{ entryId: 2, truncated: true, nextOffset: 3996 },
		{ entryId: 3, text: "question" },
		{ entryId: 4, truncated: true, nextOffset: 3996 },
	]);
	const more = await readHistory(reader, { entryId: 4, offset: 3996, limit: 6018, before: 1, after: 1 });
	expect(more.history.map((m) => m.text.length)).toEqual([8, 6004, 6]);
});

it.each(["😀", "\u0001"])("keeps large escaped results parseable across native tool calls (%j)", async (char) => {
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		const text = char.repeat(30000);
		faux.setResponses([say("ok")]);
		await runtime.waitAnswer(await runtime.submit(text));
		const reader = new HistoryReader(runtime.conversation, runtime.context);
		const entryId = (await searchHistory(reader, { query: char, role: "user" })).history[0]!.entryId;
		let offset = 0;
		let restored = "";
		do {
			faux.setResponses([
				fauxAssistantMessage([fauxToolCall("read_history", { entryId, offset, limit: 16000 })], {
					stopReason: "toolUse",
				}),
				say("done"),
			]);
			await runtime.waitAnswer(await runtime.submit("read"));
			const entries = await runtime.conversation.entries({}, 8, undefined, runtime.context);
			const message = entries.items.flatMap((e) => e.model ?? []).find((m) => m.role === "toolResult");
			const block = message?.content[0];
			if (block?.type !== "text") throw new Error("Missing result");
			const page = JSON.parse(block.text);
			expect(Buffer.byteLength(block.text)).toBeLessThanOrEqual(48 * 1024);
			restored += page.history[0].text;
			if (page.nextOffset === undefined) break;
			expect(page.nextOffset).toBeGreaterThan(offset);
			offset = page.nextOffset;
		} while (offset < 30000);
		expect(restored === text).toBe(true);
	} finally {
		await runtime.close();
	}
});

it("pages large SQLite results without returning image data or fetching past cancellation", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-history-scan-"));
	const faux = fauxProvider();
	const options = {
		storage: "sqlite" as const,
		storagePath: join(dir, "history.sqlite"),
		cwd: dir,
		promptHome: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	};
	try {
		const writer = await createNekoRuntime(options);
		try {
			const png = await sharp(randomBytes(512 * 512 * 3), { raw: { width: 512, height: 512, channels: 3 } })
				.png()
				.toBuffer();
			const data = png.toString("base64");
			const text = "line of output\n".repeat(2500);
			for (let batch = 0; batch < 9; batch++) {
				await writer.harness.commit(async (tx) => {
					for (let i = 0; i < 64; i++) {
						const id = batch * 64 + i;
						await tx.appendEntry(ToolResultEntry, writer.root.id, {
							data: { diagnostics: [] },
							model: [
								{
									role: "toolResult",
									toolCallId: String(id),
									toolName: "fixture",
									isError: false,
									timestamp: 0,
									content: [
										fauxText(id === 0 ? "early match" : text),
										...(i === 0 ? [{ type: "image" as const, mimeType: "image/png", data }] : []),
									],
								},
							],
						});
					}
				}, writer.context);
			}
		} finally {
			await writer.close();
		}
		const runtime = await createNekoRuntime(options);
		try {
			const controller = new AbortController();
			let pages = 0,
				rows = 0;
			const reader = new HistoryReader(
				{
					async entries(...args) {
						const page = await runtime.conversation.entries(...args);
						pages++;
						rows += page.items.length;
						return page;
					},
				},
				withAbortSignal(controller.signal, context),
			);
			const start = performance.now();
			const heap = process.memoryUsage().heapUsed;
			const args = { query: "early match", role: "tool" as const };
			const first = await searchHistory(reader, args);
			expect(first).toMatchObject({ partial: true, history: [] });
			expect(rows).toBe(512);
			expect(pages).toBe(32);
			console.info("SQLite history scan", {
				pages,
				rows,
				ms: performance.now() - start,
				heapDelta: process.memoryUsage().heapUsed - heap,
			});
			if (!first.partial || !("beforeEntryId" in first) || !first.beforeEntryId) throw new Error("Missing cursor");
			const second = await searchHistory(reader, { ...args, beforeEntryId: first.beforeEntryId });
			expect(second).toMatchObject({ partial: false, history: [{ text: "early match" }] });
			expect(JSON.stringify(second).length).toBeLessThan(500);
			const scan = reader.scan();
			await scan.next();
			const previous = pages;
			controller.abort();
			await expect(scan.next()).rejects.toThrow();
			expect(pages).toBe(previous);
		} finally {
			await runtime.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 20000);

it("uses the serialized byte budget for the entire neighborhood", async () => {
	const { reader } = fixture([input(1, "😀".repeat(10000)), input(2, "center"), input(3, "\u0001".repeat(10000))]);
	const page = await readHistory(reader, { entryId: 2, before: 1, after: 1, limit: 16000 });
	expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(48 * 1024);
	expect(page.history).toMatchObject([{ truncated: true }, { text: "center" }, { truncated: true }]);
	for (const item of [page.history[0]!, page.history[2]!]) {
		expect(item.nextOffset).toBe(Array.from(item.text).length);
		const rest = await readHistory(reader, { entryId: item.entryId, offset: item.nextOffset! });
		expect(Array.from(item.text + rest.history[0]!.text)).toHaveLength(10000);
	}
});

const answered = (id: number, details: unknown) =>
	({
		id,
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolName: "ask_user",
				toolCallId: "q",
				timestamp: 0,
				isError: false,
				details,
				content: [fauxText("answered")],
			},
		],
	}) as unknown as EntryRecord;

const question = { id: 1, question: "Scope?", multiple: false, options: [{ id: "a", label: "Core only" }] };

const submitted = (id: number, version: string, plan: { title: string; steps: string[]; note: string }) =>
	({
		id,
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolName: "submit_plan",
				toolCallId: "p",
				timestamp: 0,
				isError: false,
				details: { version, ...plan },
				content: [fauxText("submitted")],
			},
		],
	}) as unknown as EntryRecord;

const approval = (id: number, version: string) =>
	input(id, "Execute the plan now", { planDecision: { version, kind: "approve", title: "t" } });

it("treats plan feedback and answered questions as user words, never skipped cards or execution text", async () => {
	const feedback = input(1, "wrapper", {
		planDecision: { version: "1", kind: "revise", title: "t", feedback: "Keep the API" },
	});
	const reply = answered(2, {
		...question,
		status: "answered",
		optionIds: ["a"],
		labels: ["Core only"],
		text: "No new deps",
	});
	for (const role of ["user", "all"] as const) {
		expect(historyItem(feedback, role)).toEqual({
			entryId: 1,
			role: "user",
			source: "plan_feedback",
			text: "Keep the API",
		});
		expect(historyItem(reply, role)).toEqual({
			entryId: 2,
			role: "user",
			source: "question_answer",
			text: "Question: Scope?\nSelected: Core only\nReply: No new deps",
		});
	}
	expect(historyItem(reply, "assistant")).toBeUndefined();
	expect(historyItem(reply, "tool")).toMatchObject({ role: "tool", text: "answered" });
	const ignored = [
		answered(3, { ...question, status: "skipped" }),
		answered(4, { ...question, status: "cancelled" }),
		answered(5, undefined),
		input(6, "wrapper", { planDecision: { version: "1", kind: "revise", title: "t" } }),
		approval(7, "1"),
	];
	for (const entry of ignored)
		for (const role of ["user", "all", "assistant", "plan"] as const) expect(historyItem(entry, role)).toBeUndefined();

	const { reader } = fixture([
		submitted(1, "other", { title: "Other", steps: ["x"], note: "" }),
		approval(2, "missing"),
		approval(3, "other"),
	]);
	const plans = await searchHistory(reader, { role: "plan" });
	expect(plans).toEqual({
		history: [
			{
				entryId: 3,
				role: "plan",
				title: "Other",
				version: "other",
				text: 'Approved plan "Other" (version other):\n1. x',
			},
		],
		partial: false,
	});
	for (const role of ["user", "all"] as const)
		expect(JSON.stringify(await searchHistory(reader, { query: "Execute", role }))).not.toContain("Execute");
	await expect(readHistory(reader, { entryId: 2, role: "plan" })).rejects.toThrow("unavailable");
});

it("requires a query outside user and plan browsing and keeps every page within the limit", async () => {
	const long = "\u0001".repeat(2000);
	const entries = [
		submitted(1, "v", {
			title: "\u0001".repeat(120),
			steps: Array.from({ length: 30 }, () => "s".repeat(500)),
			note: "n".repeat(4000),
		}),
		approval(2, "v"),
		...Array.from({ length: 6 }, (_, i) =>
			answered(3 + i, {
				...question,
				question: long,
				status: "answered",
				optionIds: ["a"],
				labels: [long],
				text: long,
			}),
		),
	];
	const { reader } = fixture(entries);
	for (const role of [undefined, "all", "assistant", "tool"] as const)
		await expect(searchHistory(reader, role ? { role } : {})).rejects.toThrow("query is required");
	const seen: number[] = [];
	let beforeEntryId: number | undefined;
	do {
		const page = await searchHistory(reader, {
			role: "user",
			limit: 20,
			...(beforeEntryId ? { beforeEntryId } : {}),
		});
		expect(page.history.length).toBeGreaterThan(0);
		expect(JSON.stringify(page).length).toBeLessThanOrEqual(4000);
		seen.push(...page.history.map((item) => item.entryId));
		const next = "beforeEntryId" in page ? page.beforeEntryId : undefined;
		if (next !== undefined && beforeEntryId !== undefined) expect(next).toBeLessThan(beforeEntryId);
		beforeEntryId = next;
	} while (beforeEntryId);
	expect(seen).toEqual([8, 7, 6, 5, 4, 3]);
	const plan = await searchHistory(reader, { role: "plan" });
	expect(plan.history).toMatchObject([{ entryId: 2 }]);
	expect(JSON.stringify(plan).length).toBeLessThanOrEqual(4000);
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

it("browses the user's words and approved plans after two compactions and a restart", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-history-browse-"));
	const faux = fauxProvider({ models: [{ id: "test", contextWindow: 1_000_000 }] });
	const options = {
		storage: "sqlite" as const,
		storagePath: join(dir, "history.sqlite"),
		cwd: dir,
		promptHome: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "test" },
	};
	const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
		fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
	const note = "Keep the public API unchanged. ".repeat(120).trim();
	try {
		let forkId: number;
		let version: string;
		const writer = await createNekoRuntime(options);
		try {
			faux.setResponses([say("hi")]);
			await writer.waitAnswer(await writer.submit("hello there"));
			const answer = (await writer.conversation.entries({}, 16, undefined, writer.context)).items.find((e) =>
				historyItem(e, "assistant"),
			)!;
			await writer.root.setPlanMode("plan");
			faux.setResponses([
				call("ask_user", { question: "Which package?" }),
				call("submit_plan", { title: "Plan one", steps: ["Read"] }),
				call("submit_plan", { title: "Plan two", steps: ["Read", "Edit"], note }),
				say("Executing."),
			]);
			const job = await writer.submit("plan the change");
			const [pending] = (
				await until(
					() => writer.root.questions(),
					(q) => q.pending.length > 0,
				)
			).pending;
			await writer.root.respondQuestion(pending!.id, pending!.version, {
				kind: "answer",
				text: "Do not add dependencies",
			});
			await writer.waitAnswer(job).catch(() => {});
			const awaiting = async (title: string) =>
				(
					await until(
						() => writer.root.plan(),
						(v) => v.current?.status === "awaiting_approval" && v.current.title === title,
					)
				).current!;
			const first = await awaiting("Plan one");
			await writer.root.respondPlan(first.version, { kind: "revise", feedback: "Also add the edit step" });
			const second = await awaiting("Plan two");
			version = second.version;
			await writer.root.respondPlan(second.version, { kind: "approve" });
			await until(
				async () => JSON.stringify((await writer.conversation.entries({}, 8, undefined, writer.context)).items),
				(text) => text.includes("Executing."),
			);
			const fork = await writer.forkConversationAt(writer.root.id, { kind: "after", entryId: answer.id });
			forkId = fork.session.id;
			for (const name of ["first", "second"]) {
				faux.setResponses([say("ok"), say("summary"), say("summary")]);
				await writer.waitAnswer(await writer.submit(`${name} filler ${"a".repeat(90_000)}`));
				await writer.waitAnswer(await writer.submit(`${name} filler ${"b".repeat(90_000)}`)).catch(() => {});
				const previous = (await writer.root.compactionRecord())?.taskId;
				faux.setResponses([say("summary"), say("summary")]);
				await writer.root.compact();
				await until(
					() => writer.root.compactionRecord(),
					(record) => record?.phase === "applied" && record.taskId !== previous,
				);
			}
		} finally {
			await writer.close();
		}
		const runtime = await createNekoRuntime(options);
		try {
			const reader = new HistoryReader(runtime.conversation, runtime.context);
			const items: { entryId: number; text: string; source?: string }[] = [];
			let beforeEntryId: number | undefined;
			do {
				const page = await searchHistory(reader, {
					role: "user",
					limit: 2,
					...(beforeEntryId ? { beforeEntryId } : {}),
				});
				items.push(...page.history);
				beforeEntryId = "beforeEntryId" in page ? page.beforeEntryId : undefined;
			} while (beforeEntryId);
			expect(new Set(items.map((item) => item.entryId)).size).toBe(items.length);
			expect(items.map((item) => item.text.split("\n")[0]!.slice(0, 12))).toEqual([
				"second fille",
				"second fille",
				"first filler",
				"first filler",
				"Also add the",
				"Question: Wh",
				"plan the cha",
				"hello there",
			]);
			expect(items.map((item) => item.source)).toContain("plan_feedback");
			expect(items.map((item) => item.source)).toContain("question_answer");
			expect((await searchHistory(reader, { query: "add dependencies" })).history).toMatchObject([
				{ source: "question_answer" },
			]);
			const plans = await searchHistory(reader, { role: "plan" });
			expect(plans.history).toMatchObject([{ role: "plan", title: "Plan two", version }]);
			const entryId = plans.history[0]!.entryId;
			let offset = 0;
			let restored = "";
			for (;;) {
				const page = await readHistory(reader, { entryId, role: "plan", offset, limit: 1000 });
				restored += page.history[0]!.text;
				if (page.nextOffset === undefined) break;
				offset = page.nextOffset;
			}
			expect(restored).toBe(`Approved plan "Plan two" (version ${version}):\n1. Read\n2. Edit\n\nNotes: ${note}`);
			for (const role of ["user", "all", "plan"] as const)
				expect((await searchHistory(reader, { query: "Execute the plan", role })).history).toEqual([]);
			const fork = (await runtime.harness.conversation(forkId as never, runtime.context))!;
			const forked = new HistoryReader(fork, runtime.context);
			expect((await searchHistory(forked, { role: "plan" })).history).toEqual([]);
			expect((await searchHistory(forked, { role: "user" })).history.map((item) => item.text)).toEqual(["hello there"]);
		} finally {
			await runtime.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 30_000);

it("browses user words from a codemode script without a query", async () => {
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		codemodeSettings: { mode: "on" },
	});
	try {
		faux.setResponses([say("ok")]);
		await runtime.waitAnswer(await runtime.submit("remember the tab width"));
		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code: 'return JSON.stringify(await tools.search_history({ role: "user" }));',
					}),
				],
				{ stopReason: "toolUse" },
			),
			say("done"),
		]);
		await runtime.waitAnswer(await runtime.submit("look back"));
		const result = (await runtime.conversation.entries({}, 8, undefined, runtime.context)).items
			.flatMap((entry) => entry.model ?? [])
			.find((message) => message.role === "toolResult");
		expect(result).toMatchObject({ isError: false });
		expect(JSON.stringify(result!.content)).toContain("remember the tab width");
	} finally {
		await runtime.close();
	}
}, 30_000);
