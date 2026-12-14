import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { ConversationView } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { NekoInput } from "../src/input.ts";
import { projectChatView, summarizeToolCall } from "../src/projection.ts";
import { queuedUserInput } from "../src/queued.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import type { SubagentReport } from "../src/subagent-report.ts";
import { type Delegation, DelegationsDoc, installSubagentCoordinator, retractReport } from "../src/subagents.ts";

const view = (entries: unknown[]) =>
	({ docs: { "pi.agent": { cwd: "/work/demo" } }, entries }) as unknown as ConversationView;

const userEntry = (id: number, text: string, data: unknown) => ({
	id,
	kind: NekoInput.kind,
	model: [{ role: "user", content: [{ type: "text", text }], timestamp: 0 }],
	data,
});

const report: SubagentReport = {
	kind: "final",
	agentId: "agent-7",
	roundId: 12,
	title: "Frontend",
	role: "coder",
	profileId: "project:web",
	status: "completed",
	report: "## Done\nline two",
};

it("projects a subagent delivery as a system item that carries its structured reports", () => {
	const text = "Subagent agent-7 round 12 completed: ## Done\nline two";
	const { items } = projectChatView(
		view([
			userEntry(1, "go", { at: 0, prompt: "go", images: [] }),
			userEntry(2, text, { at: 0, prompt: text, images: [], subagentReport: [report] }),
			userEntry(3, text, { at: 0, prompt: text, images: [], subagentReport: true }),
		]),
		"test/model",
	);
	expect(items.map((item) => item.type)).toEqual(["user", "system", "system"]);
	expect(items[1]).toMatchObject({ type: "system", id: 2, text, subagentReport: [report] });
	expect(items[2]).toMatchObject({ type: "system", id: 3, text });
	expect(items[2]).not.toHaveProperty("subagentReport");
});

it("titles every subagent action, including calls whose arguments are still streaming", () => {
	const args = (record: Record<string, unknown>) => summarizeToolCall("subagent", record).args;
	expect(args({ action: "list" })).toBe("List agents");
	expect(args({ type: "coder", title: "Frontend" })).toBe("coder: Frontend");
	expect(args({ action: "continue", agentId: "agent-7", title: "Again" })).toBe("agent-7: Again");
	expect(args({ action: "wait", roundIds: [12, 13], policy: "all" })).toBe("Wait for round #12, #13 (all)");
	expect(args({ action: "result", roundId: 12 })).toBe("Result of round #12");
	expect(args({ action: "stop", roundId: 12 })).toBe("Stop round #12");
	expect(summarizeToolCall("subagent", { action: "send", roundId: 12, message: "hi" })).toEqual({
		args: "Send to round #12",
		detail: "hi",
	});
	expect(args({})).toBe("Subagent");
	expect(args({ type: "coder" })).toBe("coder");
});

it("reports rounds that ended together once, in the order they ended", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "report-batch-"));
	const faux = fauxProvider();
	const seen: string[] = [];
	faux.setResponses([
		(ctx) => {
			seen.push(JSON.stringify(ctx.messages.filter((m) => m.role === "user")));
			return fauxAssistantMessage("ack");
		},
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd,
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		const { harness, context, root } = runtime;
		// Real conversations stand in for the children; the pass only reads them.
		const [c11, c12, c13] = [
			await runtime.createConversation(),
			await runtime.createConversation(),
			await runtime.createConversation(),
		];
		const children: Record<number, number> = { 11: c11.id, 12: c12.id, 13: c13.id };
		const finished = (taskId: number, endedAt: number): Delegation => ({
			parentId: root.id,
			taskId,
			callId: `call-${taskId}`,
			childId: children[taskId]!,
			inputEntryId: 1,
			agentId: `agent-${taskId}`,
			role: "coder",
			title: `Round ${taskId}`,
			createdAt: taskId,
			startedAt: taskId,
			endedAt,
			status: "completed",
			report: `report-${taskId}`,
			background: true,
		});
		await harness.commit(async (tx) => {
			(await tx.doc(DelegationsDoc, root.id)).items.push(finished(11, 300), finished(12, 100), finished(13, 200));
		}, context);
		await installSubagentCoordinator(harness, [root.id], context);
		await expect
			.poll(async () => (await harness.snapshot(DelegationsDoc, root.id, context))?.items.every((r) => r.notified))
			.toBe(true);
		await expect.poll(() => seen.length).toBe(1);
		const entries = (await root.conversation.entries({}, 50, undefined, context)).items.filter(
			(entry) => entry.kind === NekoInput.kind,
		);
		expect(entries).toHaveLength(1);
		const reports = (entries[0]!.data as { subagentReport: SubagentReport[] }).subagentReport;
		expect(reports.map((r) => [r.roundId, r.kind, r.status, r.report])).toEqual([
			[12, "final", "completed", "report-12"],
			[13, "final", "completed", "report-13"],
			[11, "final", "completed", "report-11"],
		]);
		const text = seen[0]!;
		expect(text.indexOf("round 12 completed")).toBeLessThan(text.indexOf("round 13 completed"));
		expect(text.indexOf("round 13 completed")).toBeLessThan(text.indexOf("round 11 completed"));
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
});

it("reports again the rounds of a withdrawn report that the model did not fetch", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "report-retract-"));
	const faux = fauxProvider();
	const seen: string[] = [];
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	faux.setResponses([
		async () => {
			await gate;
			return fauxAssistantMessage("busy done");
		},
		(ctx) => {
			seen.push(JSON.stringify(ctx.messages.at(-1)));
			return fauxAssistantMessage("ack");
		},
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd,
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		const { harness, context, root } = runtime;
		const [c11, c12, c13] = [
			await runtime.createConversation(),
			await runtime.createConversation(),
			await runtime.createConversation(),
		];
		const children: Record<number, number> = { 11: c11.id, 12: c12.id, 13: c13.id };
		const finished = (taskId: number): Delegation => ({
			parentId: root.id,
			taskId,
			callId: `call-${taskId}`,
			childId: children[taskId]!,
			inputEntryId: 1,
			agentId: `agent-${taskId}`,
			role: "coder",
			title: `Round ${taskId}`,
			createdAt: taskId,
			startedAt: taskId,
			endedAt: taskId * 10,
			status: "completed",
			report: `report-${taskId}`,
			background: true,
		});
		await harness.commit(async (tx) => {
			(await tx.doc(DelegationsDoc, root.id)).items.push(finished(11), finished(12), finished(13));
		}, context);
		// The parent is mid-turn, so the batched report queues behind it instead of starting a turn.
		await runtime.submit("busy");
		await installSubagentCoordinator(harness, [root.id], context);
		const items = async () => (await harness.snapshot(DelegationsDoc, root.id, context))!.items;
		await expect.poll(async () => (await items()).every((r) => r.reportSubmission !== undefined)).toBe(true);
		const queued = (await items())[0]!.reportSubmission!;
		await retractReport(harness, root.id, queued, [11], context);
		const after = await items();
		expect(after.find((r) => r.taskId === 11)).toMatchObject({ notified: true });
		expect(after.find((r) => r.taskId === 11)?.reportSubmission).toBeUndefined();
		for (const id of [12, 13]) {
			expect(after.find((r) => r.taskId === id)?.notified).toBe(true);
			expect(after.find((r) => r.taskId === id)?.reportSubmission).not.toBe(queued);
		}
		release();
		await expect.poll(() => seen.length).toBe(1);
		expect(seen[0]).toContain("round 12 completed");
		expect(seen[0]).toContain("round 13 completed");
		expect(seen[0]).not.toContain("round 11 completed");
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
});

it("lists the instructions sent to a subagent as queued without making them withdrawable drafts", () => {
	const input = (id: number, mode: string, text: string, data: Record<string, unknown>) => ({
		id,
		mode,
		content: text,
		entry: { kind: NekoInput.kind, data: { at: 0, prompt: text, images: [], ...data } },
	});
	const instruction = input(5, "steer", "also check the docs", { subagentRoundId: 7 });
	const items = [
		instruction,
		input(6, "followUp", "typed by the user", {}),
		input(8, "steer", "report", { subagentReport: [report] }),
		{ id: 9, mode: "write", entry: { kind: NekoInput.kind, data: {} } },
	];
	const docs = { "pi.agent": { cwd: "/work/demo" }, "pi.inbox": { items } };
	const { queued } = projectChatView({ docs, entries: [] } as unknown as ConversationView, "test/model");
	expect(queued).toEqual([
		{ id: 5, mode: "steer", preview: "also check the docs", images: 0 },
		{ id: 6, mode: "followUp", preview: "typed by the user", images: 0 },
	]);
	expect(queuedUserInput(instruction)).toBeUndefined();
	expect(queuedUserInput(items[1])).toMatchObject({ id: 6, text: "typed by the user" });
});
