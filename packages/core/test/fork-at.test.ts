import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AssistantMessage, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import sharp from "sharp";
import { afterEach, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import { FORK_POINT_INVALID } from "../src/fork-point.ts";
import { createNekoRuntime, type NekoSession, projectChatView } from "../src/index.ts";
import { SessionMetadataDoc } from "../src/session-metadata.ts";

const dirs: string[] = [];

const directory = () => {
	const d = realpathSync(mkdtempSync(join(tmpdir(), "neko-fork-at-")));
	dirs.push(d);
	return d;
};

afterEach(() => {
	for (const d of dirs.splice(0)) removeDirSync(d);
});

const gate = () => {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
};

const todoCall = (id: string, text: string) =>
	fauxAssistantMessage([fauxToolCall("todo", { action: "replace", items: [{ id, text, status: "pending" }] })], {
		stopReason: "toolUse",
	});

const say = (text: string) => fauxAssistantMessage([fauxText(text)]);

/** Three finished turns on a created session; turns 2 and 3 run a `todo` tool round before they answer. */
async function build() {
	const faux = fauxProvider({ models: [{ id: "vision", input: ["text", "image"] }] });
	const script: AssistantMessage[] = [];
	faux.setResponses(Array.from({ length: 80 }, () => () => script.shift() ?? say("unscripted")));
	const hold = { started: gate(), release: gate() };
	const workspace = directory();
	const runtime = await createNekoRuntime({
		storage: "memory",
		providers: [faux.provider],
		model: { provider: "faux", modelId: "vision" },
		cwd: workspace,
		promptHome: directory(),
		timings: { namingRetryDelayMs: 20 },
		extensions: [
			defineExtension({
				name: "fork-gate",
				tools: [
					defineTool({
						name: "gate",
						description: "Hold the run",
						parameters: obj({}, { open: true }),
						execute: async () => {
							hold.started.resolve();
							await hold.release.promise;
							return { output: [{ type: "text" as const, text: "gate done" }] };
						},
					}),
				],
			}),
		],
	});
	const source = await runtime.createConversation();
	const ask = async (session: NekoSession, text: string, ...replies: AssistantMessage[]) => {
		script.push(...replies);
		return session.waitAnswer(await session.submit(text));
	};
	await ask(source, "first question", say("answer one"));
	await ask(source, "second question", todoCall("a", "one"), say("answer two"));
	await ask(source, "third question", todoCall("b", "two"), say("answer three"));
	const chat = async (session: NekoSession) => {
		const follower = await session.follow();
		try {
			return projectChatView(follower.value, "test");
		} finally {
			follower.dispose();
		}
	};
	const view = await chat(source);
	const users = view.items.flatMap((item) => (item.type === "user" ? [item] : []));
	const answers = view.items.flatMap((item) => (item.type === "assistant" && item.stopReason === "stop" ? [item] : []));
	const texts = async (session: NekoSession) =>
		(await chat(session)).items.flatMap((item) =>
			item.type === "user" || (item.type === "assistant" && item.stopReason === "stop")
				? [`${item.type}:${item.text}`]
				: [],
		);
	return { faux, script, hold, workspace, runtime, source, ask, chat, texts, users, answers };
}

const until = async (test: () => Promise<boolean>) => {
	for (let i = 0; i < 300; i++) {
		if (await test()) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	throw new Error("timeout");
};

it("forks before a user message: earlier turns only, original text back, original intact", async () => {
	const { runtime, source, users, answers, chat, texts } = await build();
	try {
		const full = await texts(source);
		const { session, restored } = await runtime.forkConversationAt(source.id, {
			kind: "before",
			entryId: users[1]!.id,
		});
		expect(restored).toEqual({ text: "second question", images: 0 });
		expect(await texts(session)).toEqual(["user:first question", "assistant:answer one"]);
		expect(await texts(source)).toEqual(full);
		expect((await chat(session)).items.some((item) => item.type === "tool")).toBe(false);
		const info = (await runtime.listConversations()).find((c) => c.id === session.id)!;
		expect(info.forkedFrom).toEqual({ sessionId: String(source.id), entryId: answers[0]!.id });
	} finally {
		await runtime.close();
	}
}, 30_000);

it("forks after a final answer without a draft, with the state of the fork point", async () => {
	const { runtime, source, answers, texts, ask, script } = await build();
	try {
		await source.setPlanMode("plan");
		await source.setPermissionMode("ask");
		const { session, restored } = await runtime.forkConversationAt(source.id, {
			kind: "after",
			entryId: answers[1]!.id,
		});
		expect(restored).toBeUndefined();
		expect(await texts(session)).toEqual([
			"user:first question",
			"assistant:answer one",
			"user:second question",
			"assistant:answer two",
		]);
		// The source moved on after the fork point; the fork keeps the values it had there.
		expect((await source.todos()).items.map((i) => i.id)).toEqual(["b"]);
		expect((await session.todos()).items.map((i) => i.id)).toEqual(["a"]);
		expect((await session.plan()).mode).toBe("normal");
		expect((await source.plan()).mode).toBe("plan");
		expect((await session.permissions()).mode).not.toBe("ask");
		expect((await source.permissions()).mode).toBe("ask");
		// An unchanged source answers on while the fork continues on its own.
		await source.setPlanMode("normal");
		await ask(session, "fork only", say("fork reply"));
		expect(script).toHaveLength(0);
		expect((await texts(source)).some((t) => t.includes("fork only"))).toBe(false);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("does not inherit a running session's questions, queued inputs or usage, and leaves it untouched", async () => {
	const { runtime, source, answers, texts, script, chat } = await build();
	try {
		script.push(
			fauxAssistantMessage([fauxToolCall("ask_user", { question: "Which one?" })], { stopReason: "toolUse" }),
		);
		const running = await source.submit("fourth question");
		await until(async () => (await source.questions()).pending.length === 1);
		await source.submit("queued thing", { whenBusy: "followUp" });
		expect((await chat(source)).queued).toHaveLength(1);
		const usageBefore = await source.usage();
		const { session } = await runtime.forkConversationAt(source.id, { kind: "after", entryId: answers[0]!.id });
		expect((await session.questions()).pending).toEqual([]);
		expect((await chat(session)).queued).toEqual([]);
		expect(await session.usage()).toEqual({ models: {}, tools: {} });
		expect(await session.jobs()).toEqual([]);
		// The source still waits for its answer and keeps its queue.
		expect((await source.questions()).pending).toHaveLength(1);
		expect((await chat(source)).queued).toHaveLength(1);
		expect(await source.usage()).toEqual(usageBefore);
		script.push(say("answer four"), say("answer queued"));
		const question = (await source.questions()).pending[0]!;
		await source.respondQuestion(question.id, question.version, { kind: "skip" });
		await source.waitAnswer(running);
		await until(async () => (await texts(source)).includes("assistant:answer queued"));
	} finally {
		await runtime.close();
	}
}, 30_000);

it("cuts before a steer message behind a tool round with the calls and results paired", async () => {
	const { runtime, source, hold, script, chat } = await build();
	try {
		script.push(fauxAssistantMessage([fauxToolCall("gate", {})], { stopReason: "toolUse" }), say("handled steer"));
		const run = await source.submit("fifth question");
		await hold.started.promise;
		const steer = await source.submit("steer it", { whenBusy: "steer" });
		hold.release.resolve();
		await source.waitAnswer(run);
		await source.waitAnswer(steer);
		const items = (await chat(source)).items;
		const steered = items.find((item) => item.type === "user" && item.text === "steer it")!;
		const { session, restored } = await runtime.forkConversationAt(source.id, {
			kind: "before",
			entryId: (steered as { id: number }).id,
		});
		expect(restored).toEqual({ text: "steer it", images: 0 });
		const kept = (await chat(session)).items;
		const tool = kept.at(-1)!;
		expect(tool).toMatchObject({ type: "tool", name: "gate", phase: "done", result: "gate done" });
		expect(kept.some((item) => item.type === "user" && item.text === "steer it")).toBe(false);
	} finally {
		hold.release.resolve();
		await runtime.close();
	}
}, 30_000);

it("hands back the text of an image message and counts its images", async () => {
	const { runtime, source, script, chat } = await build();
	try {
		const image = {
			type: "image" as const,
			mimeType: "image/png",
			data: (
				await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } })
					.png()
					.toBuffer()
			).toString("base64"),
		};
		script.push(say("a red square"), say("with text"));
		await source.waitAnswer(await source.submit([{ type: "text", text: " " }, image, image]));
		await source.waitAnswer(await source.submit([{ type: "text", text: "describe" }, image]));
		const users = (await chat(source)).items.flatMap((item) => (item.type === "user" ? [item] : []));
		const bare = users.at(-2)!;
		const typed = users.at(-1)!;
		expect((await runtime.forkConversationAt(source.id, { kind: "before", entryId: bare.id })).restored).toEqual({
			text: " ",
			images: 2,
		});
		expect((await runtime.forkConversationAt(source.id, { kind: "before", entryId: typed.id })).restored).toEqual({
			text: "describe",
			images: 1,
		});
	} finally {
		await runtime.close();
	}
}, 30_000);

it("rejects points that are not a complete turn boundary and creates no conversation", async () => {
	const { runtime, source, answers, users } = await build();
	try {
		const follower = await source.follow();
		const entries = follower.value.entries;
		follower.dispose();
		const toolUse = entries.find(
			(e) => e.kind === "pi.assistant" && e.model?.[0]?.role === "assistant" && e.model[0].stopReason === "toolUse",
		)!;
		const toolResult = entries.find((e) => e.kind === "pi.tool-result")!;
		const before = (await runtime.listConversations()).length;
		for (const anchor of [
			{ kind: "after", entryId: toolUse.id },
			{ kind: "before", entryId: toolUse.id },
			{ kind: "before", entryId: toolResult.id },
			{ kind: "after", entryId: users[0]!.id },
			{ kind: "before", entryId: answers[0]!.id },
			{ kind: "after", entryId: 999_999 },
		] as const)
			await expect(runtime.forkConversationAt(source.id, anchor)).rejects.toThrow(FORK_POINT_INVALID);
		expect((await runtime.listConversations()).length).toBe(before);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("keeps the source's name when the kept history holds the first question, else starts empty", async () => {
	const { runtime, source, users, answers, ask, texts, faux } = await build();
	try {
		await until(
			async () => (await runtime.listConversations()).find((c) => c.id === source.id)?.title === "Test session",
		);
		const named = await runtime.forkConversationAt(source.id, { kind: "after", entryId: answers[1]!.id });
		const copy = (await runtime.listConversations()).find((c) => c.id === named.session.id)!;
		expect(copy.title).toBe("Test session");
		expect((await runtime.harness.snapshot(SessionMetadataDoc, named.session.id, runtime.context))?.naming).toBe(
			"ready",
		);

		const calls = faux.state.callCount;
		const empty = await runtime.forkConversationAt(source.id, { kind: "before", entryId: users[0]!.id });
		expect(empty.restored).toEqual({ text: "first question", images: 0 });
		expect(await texts(empty.session)).toEqual([]);
		const info = (await runtime.listConversations()).find((c) => c.id === empty.session.id)!;
		expect(info.title).toBe("");
		expect(info.forkedFrom).toBeUndefined();
		expect(info.workspaceRoot).toBe(copy.workspaceRoot);
		expect(info.model).toEqual(copy.model);
		expect(faux.state.callCount).toBe(calls);
		// Its own first question and answer name it.
		await ask(empty.session, "brand new question", say("brand new answer"));
		await until(
			async () => (await runtime.listConversations()).find((c) => c.id === empty.session.id)?.title === "Test session",
		);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("marks forks in the directory, for old tail forks too, and survives the source being archived", async () => {
	const { runtime, source, answers } = await build();
	try {
		const tail = await runtime.forkConversation(source.id);
		const anchored = await runtime.forkConversationAt(source.id, { kind: "after", entryId: answers[0]!.id });
		const list = await runtime.listConversations();
		expect(list.find((c) => c.id === source.id)?.forkedFrom).toBeUndefined();
		expect(list.find((c) => c.id === tail.id)?.forkedFrom).toMatchObject({ sessionId: String(source.id) });
		expect(list.find((c) => c.id === anchored.session.id)?.forkedFrom).toEqual({
			sessionId: String(source.id),
			entryId: answers[0]!.id,
		});
		await runtime.archiveConversation(source.id);
		const after = await runtime.listConversations();
		expect(after.find((c) => c.id === source.id)).toBeUndefined();
		expect(after.find((c) => c.id === anchored.session.id)?.forkedFrom?.sessionId).toBe(String(source.id));
	} finally {
		await runtime.close();
	}
}, 30_000);

it("never touches files on disk", async () => {
	const { runtime, source, users, workspace, ask } = await build();
	try {
		const file = join(workspace, "notes", "keep.txt");
		mkdirSync(join(workspace, "notes"));
		writeFileSync(file, "written after the fork point");
		await ask(source, "sixth question", say("six"));
		await runtime.forkConversationAt(source.id, { kind: "before", entryId: users[0]!.id });
		await runtime.forkConversationAt(source.id, { kind: "before", entryId: users[1]!.id });
		expect(readFileSync(file, "utf8")).toBe("written after the fork point");
	} finally {
		await runtime.close();
	}
}, 30_000);
