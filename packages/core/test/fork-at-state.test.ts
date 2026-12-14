import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { type ConversationId, UsageDoc } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { createNekoRuntime, projectChatView } from "../src/index.ts";
import { subagentUsageTotals } from "../src/subagent-usage.ts";
import { DelegationsDoc, listDelegations } from "../src/subagents.ts";

const options = (faux: ReturnType<typeof fauxProvider>, modelId: string) => ({
	storage: "memory" as const,
	credentials: new InMemoryCredentialStore(),
	providers: [faux.provider],
	model: { provider: "faux", modelId },
});

const answersOf = async (session: { follow(): Promise<{ value: never; dispose(): void }> }) => {
	const follower = await session.follow();
	try {
		return projectChatView(follower.value, "test").items.flatMap((item) =>
			item.type === "assistant" && item.stopReason === "stop" ? [item] : [],
		);
	} finally {
		follower.dispose();
	}
};

it("keeps the model and thinking level of the fork point, not the ones the source switched to since", async () => {
	const faux = fauxProvider({
		models: [
			{ id: "alpha", reasoning: true },
			{ id: "beta", reasoning: true },
		],
	});
	faux.setResponses([
		fauxAssistantMessage("answer one"),
		fauxAssistantMessage("answer two"),
		fauxAssistantMessage("answer three"),
	]);
	const runtime = await createNekoRuntime(options(faux, "alpha"));
	try {
		const source = await runtime.createConversation({ thinkingLevel: "off" });
		await source.waitAnswer(await source.submit("one"));
		await source.waitAnswer(await source.submit("two"));
		await runtime.configureConversation(source.id, {
			model: { provider: "faux", modelId: "beta" },
			thinkingLevel: "high",
		});
		const answers = await answersOf(source as never);
		const modelOf = async (id: ConversationId) => (await runtime.listConversations()).find((c) => c.id === id)?.model;
		const thinkingOf = async (id: ConversationId) =>
			(await (await runtime.getConversation(id))!.conversation.agent(runtime.context)).thinkingLevel;

		const atPoint = await runtime.forkConversationAt(source.id, { kind: "after", entryId: answers[1]!.id });
		expect(await modelOf(atPoint.session.id)).toEqual({ provider: "faux", modelId: "alpha" });
		expect(await thinkingOf(atPoint.session.id)).toBe("off");
		const earlier = await runtime.forkConversationAt(source.id, { kind: "after", entryId: answers[0]!.id });
		expect(await modelOf(earlier.session.id)).toEqual({ provider: "faux", modelId: "alpha" });

		// A tail fork and an empty copy have no point to carry, so they take what the source runs with now.
		const tail = await runtime.forkConversation(source.id);
		expect(await modelOf(tail.id)).toEqual({ provider: "faux", modelId: "beta" });
		expect(await thinkingOf(tail.id)).toBe("high");
		const follower = await source.follow();
		const first = projectChatView(follower.value, "test").items.find((item) => item.type === "user")!;
		follower.dispose();
		const empty = await runtime.forkConversationAt(source.id, {
			kind: "before",
			entryId: (first as { id: number }).id,
		});
		expect(await modelOf(empty.session.id)).toEqual({ provider: "faux", modelId: "beta" });
		expect(await thinkingOf(empty.session.id)).toBe("high");
	} finally {
		await runtime.close();
	}
}, 30_000);

it("freezes a sub-agent at the end of the last round the fork point still called", async () => {
	const faux = fauxProvider();
	let id = "";
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Look", task: "Round one" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("evidence one"),
		fauxAssistantMessage("main one"),
		() =>
			fauxAssistantMessage(
				[fauxToolCall("subagent", { action: "continue", agentId: id, title: "More", task: "Round two" })],
				{ stopReason: "toolUse" },
			),
		fauxAssistantMessage("evidence two is a longer report"),
		fauxAssistantMessage("main two"),
	]);
	const runtime = await createNekoRuntime(options(faux, "faux-1"));
	try {
		await runtime.waitAnswer(await runtime.submit("first"));
		id = (await listDelegations(runtime.harness, runtime.root.id, runtime.context))[0]!.agentId!;
		await runtime.waitAnswer(await runtime.submit("second"));
		const [one, two] = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
		expect(two!.childId).toBe(one!.childId);
		const childId = one!.childId as ConversationId;
		const total = subagentUsageTotals((await runtime.harness.snapshot(UsageDoc, childId, runtime.context))!);
		expect(one!.roundUsage!.output).toBeGreaterThan(0);
		expect(two!.roundUsage!.output).toBeGreaterThan(0);

		const answers = await answersOf(runtime.root as never);
		const delegationsOf = (id: ConversationId) => listDelegations(runtime.harness, id, runtime.context);

		const early = await runtime.forkConversationAt(runtime.root.id, { kind: "after", entryId: answers[0]!.id });
		const [kept, ...rest] = await delegationsOf(early.session.id);
		expect(rest).toEqual([]);
		expect(kept!.taskId).toBe(one!.taskId);
		// Round two's entries and usage are after the fork point, so the frozen view ends before them.
		expect(kept!.historyThrough!).toBeGreaterThanOrEqual(one!.answerEntryId!);
		expect(kept!.historyThrough!).toBeLessThan(two!.inputEntryId!);
		expect(kept!.historyUsage!.output).toBe(one!.roundUsage!.output);
		expect(kept!.historyUsage!.output).toBeLessThan(total.output);

		// A fork that keeps both rounds, and a tail fork, freeze at the child's newest entry and its whole usage.
		const late = await runtime.forkConversationAt(runtime.root.id, { kind: "after", entryId: answers[1]!.id });
		const tail = await runtime.forkConversation(runtime.root.id);
		for (const forkId of [late.session.id, tail.id]) {
			const copied = await delegationsOf(forkId);
			expect(copied.map((d) => d.taskId)).toEqual([one!.taskId, two!.taskId]);
			expect(copied.every((d) => d.historyThrough! >= two!.answerEntryId!)).toBe(true);
			expect(copied[0]!.historyUsage!.output).toBe(total.output);
		}

		// Forking the early fork again keeps its own bound and never reaches back to round two.
		const again = await runtime.forkConversationAt(early.session.id, {
			kind: "after",
			entryId: (await answersOf(early.session as never))[0]!.id,
		});
		const [twice] = await delegationsOf(again.session.id);
		expect(twice!.historyThrough).toBe(kept!.historyThrough);
		expect(twice!.historyUsage).toEqual(kept!.historyUsage);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("skips a round that was cancelled before its input was written when it bounds a sub-agent's history", async () => {
	const faux = fauxProvider();
	let id = "";
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Look", task: "Round one" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("evidence one"),
		fauxAssistantMessage("main one"),
		() =>
			fauxAssistantMessage(
				[fauxToolCall("subagent", { action: "continue", agentId: id, title: "More", task: "Round three" })],
				{ stopReason: "toolUse" },
			),
		fauxAssistantMessage("evidence three is a longer report"),
		fauxAssistantMessage("main two"),
	]);
	const runtime = await createNekoRuntime(options(faux, "faux-1"));
	try {
		await runtime.waitAnswer(await runtime.submit("first"));
		id = (await listDelegations(runtime.harness, runtime.root.id, runtime.context))[0]!.agentId!;
		await runtime.waitAnswer(await runtime.submit("second"));
		const [one, three] = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
		expect(three!.childId).toBe(one!.childId);
		expect(three!.inputEntryId).toBeGreaterThan(one!.answerEntryId!);

		// A round between them that the user cancelled while it was still queued: it has no submission in the child,
		// so no input entry, and its usage snapshot says nothing about where the later history begins.
		const cancelledTaskId = three!.taskId - 1;
		expect(cancelledTaskId).toBeGreaterThan(one!.taskId);
		await runtime.harness.commit(async (tx) => {
			const doc = await tx.doc(DelegationsDoc, runtime.root.id);
			const { inputEntryId: _input, answerEntryId: _answer, historyThrough: _through, ...base } = three!;
			doc.items.splice(1, 0, {
				...base,
				taskId: cancelledTaskId,
				callId: "cancelled-before-input",
				status: "cancelled",
				report: "Subagent cancelled: aborted",
			});
		}, runtime.context);

		const answers = await answersOf(runtime.root as never);
		const early = await runtime.forkConversationAt(runtime.root.id, { kind: "after", entryId: answers[0]!.id });
		const [kept, ...rest] = await listDelegations(runtime.harness, early.session.id, runtime.context);
		expect(rest).toEqual([]);
		expect(kept!.taskId).toBe(one!.taskId);
		// Round three, not the cancelled round, is where the later history starts.
		expect(kept!.historyThrough!).toBeGreaterThanOrEqual(one!.answerEntryId!);
		expect(kept!.historyThrough!).toBeLessThan(three!.inputEntryId!);
		expect(kept!.historyUsage!.output).toBe(one!.roundUsage!.output);
	} finally {
		await runtime.close();
	}
}, 30_000);
