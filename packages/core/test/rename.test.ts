import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { rm } from "../../../test/temp-dir.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { normalizeTitleInput } from "../src/session-display.ts";
import {
	MANUAL_TITLE_MAX_CHARS,
	normalizeManualTitle,
	RENAME_INVALID,
	SessionMetadataDoc,
} from "../src/session-metadata.ts";
import { listDelegations } from "../src/subagents.ts";

async function until(test: () => Promise<boolean>) {
	for (let i = 0; i < 300; i++) {
		if (await test()) return;
		await sleep(20);
	}
	throw new Error("metadata timeout");
}

const model = { provider: "faux", modelId: "faux-1" };

const doc = (runtime: Awaited<ReturnType<typeof createNekoRuntime>>, id = runtime.root.id) =>
	runtime.harness.snapshot(SessionMetadataDoc, id, runtime.context);

it("normalizes a manual title without ever truncating it", () => {
	expect(normalizeManualTitle("  a \n\t b\u0007c  ")).toBe("a b c");
	expect(normalizeManualTitle("\x1b[31mred\x1b[0m")).toBe("red");
	expect(normalizeManualTitle(" \n\t\u0000 ")).toBe("");
	expect(MANUAL_TITLE_MAX_CHARS).toBe(80);
	expect([...normalizeManualTitle("猫".repeat(80))]).toHaveLength(80);
	expect([...normalizeManualTitle("猫".repeat(81))]).toHaveLength(81);
	// Counted in code points, not UTF-16 units: this is 160 units but 80 characters.
	expect([...normalizeManualTitle("😺".repeat(80))]).toHaveLength(80);
	expect(normalizeManualTitle("😺".repeat(80)).length).toBe(160);
});

it("normalizeTitleInput, the form's browser-safe mirror, agrees with the server's normalization", () => {
	const spaced = `${"a".repeat(40)}${" ".repeat(60)}${"b".repeat(39)}`;
	for (const value of [
		"  a \n\t b\u0007c  ",
		"\x1b[31mred\x1b[0m",
		"\x1b]0;window\x07 kept",
		" \n\t\u0000 ",
		"tab\there\r\nthere",
		"nbsp\u00a0here \u3000 wide",
		"😺 \u0085 😺",
		spaced,
	])
		expect(normalizeTitleInput(value), JSON.stringify(value)).toBe(normalizeManualTitle(value));
	expect([...normalizeTitleInput(spaced)]).toHaveLength(80);
});

it("rejects invalid titles and conversations that cannot be renamed", async () => {
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "plan", title: "Plan", task: "Plan evidence" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("plan delivery"),
		fauxAssistantMessage("main delivery"),
	]);
	const runtime = await createNekoRuntime({
		credentials: new InMemoryCredentialStore(),
		storage: "memory",
		providers: [faux.provider],
		model,
	});
	try {
		const session = await runtime.createConversation();
		const title = async () => (await runtime.listConversations()).find((s) => s.id === session.id)?.title;
		await runtime.renameConversation(session.id, "Kept");
		for (const bad of ["", "   ", "\n\t\u0007", "x".repeat(81), "猫".repeat(81)])
			await expect(runtime.renameConversation(session.id, bad)).rejects.toThrow(RENAME_INVALID);
		expect(await title()).toBe("Kept");

		await runtime.renameConversation(session.id, "猫".repeat(80));
		expect([...((await title()) ?? "")]).toHaveLength(80);
		await runtime.renameConversation(session.id, "😺".repeat(80));
		expect([...((await title()) ?? "")]).toHaveLength(80);
		await runtime.renameConversation(session.id, "  two \n words\u0007 ");
		expect(await title()).toBe("two words");

		await expect(runtime.renameConversation(999 as never, "x")).rejects.toThrow(/not available/);
		await runtime.waitAnswer(await runtime.submit("Plan this"));
		const child = (await listDelegations(runtime.harness, runtime.root.id, runtime.context))[0]!;
		await expect(runtime.renameConversation(child.childId as never, "x")).rejects.toThrow(/not available/);
		await runtime.archiveConversation(session.id);
		await expect(runtime.renameConversation(session.id, "x")).rejects.toThrow(/not available/);
	} finally {
		await runtime.close();
	}
}, 30000);

it("keeps a title set before the first answer: no naming request, the first prompt is still recorded", async () => {
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxText("the answer")]),
		fauxAssistantMessage([fauxText("Must not be used")]),
	]);
	const runtime = await createNekoRuntime({
		credentials: new InMemoryCredentialStore(),
		storage: "memory",
		providers: [faux.provider],
		model,
		timings: { namingRetryDelayMs: 20 },
	});
	try {
		await runtime.renameConversation(runtime.root.id, "Manual name");
		expect((await doc(runtime))?.naming).toBe("waiting");
		await runtime.waitAnswer(await runtime.submit("the first question"));
		await until(async () => (await doc(runtime))?.naming === "ready");
		await sleep(250);
		const d = (await doc(runtime))!;
		expect(d.title).toBe("Manual name");
		expect(d.titleLocked).toBe(true);
		expect(d.firstPromptPreview).toBe("the first question");
		expect(d.namingTask).toBeNull();
		expect(d.attempts).toBe(0);
		expect(d.prompt).toBe("");
		expect(d.answer).toBe("");
		expect(faux.state.callCount).toBe(1);
		expect(Object.keys((await runtime.namingUsage()).models)).toHaveLength(0);
		const info = (await runtime.listConversations())[0]!;
		expect(info.title).toBe("Manual name");
		expect(info.firstPromptPreview).toBe("the first question");
	} finally {
		await runtime.close();
	}
});

it("discards a title that was still being generated when the user renamed, but records its usage", async () => {
	const faux = fauxProvider();
	let release!: (message: ReturnType<typeof fauxAssistantMessage>) => void;
	faux.setResponses([
		fauxAssistantMessage([fauxText("the answer")]),
		() =>
			new Promise((resolve) => {
				release = resolve;
			}),
	]);
	const runtime = await createNekoRuntime({
		credentials: new InMemoryCredentialStore(),
		storage: "memory",
		providers: [faux.provider],
		model,
	});
	try {
		await runtime.waitAnswer(await runtime.submit("name me"));
		await until(async () => faux.state.callCount === 2);
		expect((await doc(runtime))?.naming).toBe("running");
		await runtime.renameConversation(runtime.root.id, "Manual name");
		release(fauxAssistantMessage([fauxText("Automatic title")]));
		await until(async () => (await doc(runtime))?.naming === "ready");
		const d = (await doc(runtime))!;
		expect(d.title).toBe("Manual name");
		expect(d.namingTask).not.toBeUndefined();
		expect(Object.values((await runtime.namingUsage()).models)[0]?.totalTokens).toBeGreaterThan(0);
		await sleep(150);
		expect((await runtime.listConversations())[0]!.title).toBe("Manual name");
		expect(faux.state.callCount).toBe(2);
	} finally {
		await runtime.close();
	}
});

it("does not send a naming request that had not started when the user renamed", async () => {
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxText("the answer")]),
		fauxAssistantMessage([fauxText("Must not be used")]),
	]);
	const runtime = await createNekoRuntime({
		credentials: new InMemoryCredentialStore(),
		storage: "memory",
		providers: [faux.provider],
		model,
	});
	try {
		await runtime.waitAnswer(await runtime.submit("name me"));
		// The naming task waits 100 ms before it starts; rename inside that window.
		for (let i = 0; i < 100 && (await doc(runtime))?.naming !== "pending"; i++) await sleep(2);
		expect((await doc(runtime))?.naming).toBe("pending");
		await runtime.renameConversation(runtime.root.id, "Manual name");
		await until(async () => (await doc(runtime))?.naming === "ready");
		await sleep(150);
		expect((await doc(runtime))?.title).toBe("Manual name");
		expect((await doc(runtime))?.attempts).toBe(0);
		expect(faux.state.callCount).toBe(1);
	} finally {
		await runtime.close();
	}
});

it("renames a running conversation without touching the run, the transcript or the order, and keeps it across a restart and a fork", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-rename-"));
	const faux = fauxProvider();
	let entered!: () => void;
	const started = new Promise<void>((resolve) => {
		entered = resolve;
	});
	let open!: () => void;
	const gate = new Promise<void>((resolve) => {
		open = resolve;
	});
	const extensions = [
		defineExtension({
			name: "rename-gate",
			tools: [
				defineTool({
					name: "rename_gate",
					description: "Hold the run",
					parameters: obj({}, { open: true }),
					execute: async () => {
						entered();
						await gate;
						return { output: [{ type: "text" as const, text: "gate done" }] };
					},
				}),
			],
		}),
	];
	const opts = { storagePath: join(dir, "db.sqlite"), providers: [faux.provider], model, extensions };
	faux.setResponses([
		fauxAssistantMessage([fauxText("answer one")]),
		fauxAssistantMessage([fauxText("Auto title")]),
		fauxAssistantMessage([fauxToolCall("rename_gate", {})], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("answer two")]),
	]);
	let runtime = await createNekoRuntime({ ...opts, credentials: new InMemoryCredentialStore() });
	try {
		const other = await runtime.createConversation();
		await runtime.waitAnswer(await runtime.submit("first question"));
		await until(async () => (await runtime.listConversations()).some((s) => s.title === "Auto title"));
		const second = await runtime.submit("second question");
		await started;
		const listed = async () =>
			(await runtime.listConversations()).map(({ id, title, lastMessageAt }) => ({ id, title, lastMessageAt }));
		const view = await runtime.follow();
		const entryIds = () => view.value.entries.map((e) => e.id);
		const before = await listed();
		const beforeEntries = entryIds();
		let notified = 0;
		const stop = runtime.onDirectoryChange(() => {
			notified++;
		});
		await runtime.renameConversation(runtime.root.id, "手动标题");
		expect(notified).toBeGreaterThan(0);
		stop();
		const after = await listed();
		expect(after.map((s) => s.id)).toEqual(before.map((s) => s.id));
		expect(after.find((s) => s.id === runtime.root.id)).toEqual({
			...before.find((s) => s.id === runtime.root.id),
			title: "手动标题",
		});
		expect(after.find((s) => s.id === other.id)).toEqual(before.find((s) => s.id === other.id));
		expect(entryIds()).toEqual(beforeEntries);
		expect((await runtime.listConversations()).find((s) => s.id === runtime.root.id)?.status).toBe("running");

		open();
		expect(await runtime.waitAnswer(second)).toEqual({ status: "done", text: "answer two" });
		view.dispose();
		expect((await runtime.listConversations())[0]!.title).toBe("手动标题");
		expect(faux.state.callCount).toBe(4);

		await runtime.close();
		runtime = await createNekoRuntime({ ...opts, credentials: new InMemoryCredentialStore() });
		expect((await runtime.listConversations()).find((s) => s.id === runtime.root.id)?.title).toBe("手动标题");
		expect((await doc(runtime))?.titleLocked).toBe(true);

		const fork = await runtime.forkConversation(runtime.root.id);
		expect((await runtime.listConversations()).find((s) => s.id === fork.id)?.title).toBe("手动标题");
		expect((await doc(runtime, fork.id))?.titleLocked).toBe(true);
		faux.appendResponses([fauxAssistantMessage([fauxText("fork answer")])]);
		await fork.waitAnswer(await fork.submit("fork question"));
		await sleep(250);
		expect(faux.state.callCount).toBe(5);
		expect((await runtime.listConversations()).find((s) => s.id === fork.id)?.title).toBe("手动标题");
		expect((await runtime.listConversations()).find((s) => s.id === runtime.root.id)?.title).toBe("手动标题");
	} finally {
		open();
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 30000);
