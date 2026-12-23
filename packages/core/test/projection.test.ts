import type { ConversationView } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { forkAnchorOf } from "../src/fork-anchor.ts";
import { promptHistory } from "../src/input-history.ts";
import { type ChatItem, projectChatView, summarizeToolCall } from "../src/projection.ts";

type ToolChatItem = Extract<ChatItem, { type: "tool" }>;

const USAGE = { totalTokens: 10, input: 8, output: 2, cacheRead: 0, cacheWrite: 0 };

function assistantWithToolCall(id: number, callId: string, name: string, args: unknown) {
	return {
		id,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				content: [{ type: "toolCall", id: callId, name, arguments: args }],
				stopReason: "toolUse",
				usage: USAGE,
			},
		],
	};
}

function toolResult(id: number, callId: string, toolName: string, details?: unknown) {
	return {
		id,
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolCallId: callId,
				toolName,
				content: [{ type: "text", text: "done" }],
				isError: false,
				timestamp: 0,
				...(details === undefined ? {} : { details }),
			},
		],
	};
}

const BASE_DOCS = { "pi.agent": { cwd: "/work/demo" } };

function makeView(entries: unknown[], docs: Record<string, unknown> = BASE_DOCS): ConversationView {
	return { docs, entries } as unknown as ConversationView;
}

function summaryMessage(body: string) {
	const text = `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${body}\n</summary>`;
	return [{ role: "user", content: [{ type: "text", text }], timestamp: 0 }];
}

it("unwraps only the outer compaction envelope and keeps Markdown whitespace", () => {
	const body = "    code\n\n<summary>inner</summary>\n";
	const entry = { id: 1, kind: "pi.compaction", model: summaryMessage(body) };
	expect(projectChatView(makeView([entry]), "m").items).toEqual([
		{ type: "system", id: 1, key: "e1", text: "[context compacted]", compactionSummary: body },
	]);
});

it("keeps just the compaction notice for missing, blank or unknown envelopes", () => {
	for (const model of [undefined, summaryMessage(" \n"), [{ role: "user", content: "<summary>unknown</summary>" }]]) {
		const entry = { id: 1, kind: "pi.compaction", model };
		expect(projectChatView(makeView([entry]), "m").items).toStrictEqual([
			{ type: "system", id: 1, key: "e1", text: "[context compacted]" },
		]);
	}
});

it("keeps pasted summary text in history and forkable, but not native summaries", () => {
	const model = summaryMessage("pasted");
	const view = makeView([
		{ id: 1, kind: "app.neko.input", model },
		{ id: 2, kind: "pi.compaction", model },
	]);
	const { items } = projectChatView(view, "m");
	expect(promptHistory(items)).toEqual([model[0]!.content[0]!.text]);
	expect(promptHistory(items.slice(1))).toEqual([]);
	expect(items.map(forkAnchorOf)).toEqual([{ kind: "before", entryId: 1 }, undefined]);
});

function toolItems(entries: unknown[], docs?: Record<string, unknown>): ToolChatItem[] {
	return projectChatView(makeView(entries, docs), "test/model").items.filter(
		(item): item is ToolChatItem => item.type === "tool",
	);
}

it("passes through edit details.diff and counts added/removed lines", () => {
	const diff = [
		'  1 import { a } from "x"',
		"- 2 export const old = 1",
		"- 3 const tail = true",
		"+++ synthetic header excluded from counts",
		"--- synthetic header excluded from counts",
		"+ 2 export const next = 2",
		"+ 3 const tail = false",
	].join("\n");
	const [item] = toolItems([
		assistantWithToolCall(1, "c1", "edit", { path: "src/a.ts", edits: [{ oldText: "x", newText: "y" }] }),
		toolResult(2, "c1", "edit", { diff, patch: "...", firstChangedLine: 2 }),
	]);
	expect(item?.diff).toBe(diff);
	expect(item?.diffAdded).toBe(2);
	expect(item?.diffRemoved).toBe(2);
});

it("synthesizes an all-added diff for write from its content argument", () => {
	const [item] = toolItems([
		assistantWithToolCall(1, "c2", "write", { path: "a.ts", content: "one\ntwo\nthree" }),
		toolResult(2, "c2", "write"),
	]);
	expect(item?.diff).toBe("+ one\n+ two\n+ three");
	expect(item?.diffAdded).toBe(3);
	expect(item?.diffRemoved).toBe(0);
	expect(item?.diffTruncated).toBe(false);
});

it("drops the trailing newline line and empties for write content", () => {
	const [item] = toolItems([
		assistantWithToolCall(1, "c3", "write", { path: "a.ts", content: "one\ntwo\n" }),
		toolResult(2, "c3", "write"),
	]);
	expect(item?.diff).toBe("+ one\n+ two");
	expect(item?.diffAdded).toBe(2);
	expect(item?.diffRemoved).toBe(0);
});

it("truncates synthesized write diffs beyond the line cap", () => {
	const content = Array.from({ length: 2100 }, (_, i) => `line ${i}`).join("\n");
	const [item] = toolItems([
		assistantWithToolCall(1, "c4", "write", { path: "a.ts", content }),
		toolResult(2, "c4", "write"),
	]);
	expect(item?.diff?.split("\n")).toHaveLength(2000);
	expect(item?.diff?.startsWith("+ line 0\n")).toBe(true);
	expect(item?.diffAdded).toBe(2000);
	expect(item?.diffRemoved).toBe(0);
	expect(item?.diffTruncated).toBe(true);
	expect(item?.detail).toBe(`a.ts\n${content}`);
});

it("bounds a 9 MiB single-line write without duplicating it in the payload", () => {
	const content = "x".repeat(9 * 1024 * 1024);
	const view = projectChatView(
		makeView([assistantWithToolCall(1, "big", "write", { path: "big.txt", content }), toolResult(2, "big", "write")]),
		"test/model",
	);
	const item = view.items.find((item) => item.type === "tool");
	expect(item).toMatchObject({ diff: "", diffAdded: 0, diffRemoved: 0, diffTruncated: true });
	if (item?.type !== "tool") throw new Error("missing write card");
	expect(item.detail).toBe(`big.txt\n${content}`);
	expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThan(16 * 1024 * 1024);
});

it("budgets UTF-8 bytes including diff prefixes and separators, retaining complete lines", () => {
	for (const content of ["x".repeat(65534), "x".repeat(65535), `${"猫".repeat(20000)}\n${"猫".repeat(2000)}`]) {
		const [item] = toolItems([assistantWithToolCall(1, "bytes", "write", { path: "big.txt", content })]);
		expect(Buffer.byteLength(item?.diff ?? "")).toBeLessThanOrEqual(65536);
		if (content.length === 65534) {
			expect(item).toMatchObject({ diff: `+ ${content}`, diffAdded: 1, diffTruncated: false });
		} else if (content.length === 65535) {
			expect(item).toMatchObject({ diff: "", diffAdded: 0, diffTruncated: true });
		} else {
			expect(item).toMatchObject({ diff: `+ ${"猫".repeat(20000)}`, diffAdded: 1, diffTruncated: true });
		}
		expect(item?.detail).toBe(`big.txt\n${content}`);
	}
});

it("marks exact line limits and empty writes as complete", () => {
	for (const content of ["", "\n", `${"line\n".repeat(2000)}`]) {
		const [item] = toolItems([assistantWithToolCall(1, "complete", "write", { path: "a.txt", content })]);
		expect(item?.diffTruncated).toBe(false);
		expect(item?.diffAdded).toBe(content === "" ? 0 : content === "\n" ? 1 : 2000);
	}
});

it("propagates truncation on streaming writes", () => {
	const content = "x".repeat(65535);
	const view = projectChatView(
		makeView([], {
			...BASE_DOCS,
			"pi.live": {
				generation: { message: assistantWithToolCall(1, "stream", "write", { path: "a.txt", content }).model[0] },
			},
		}),
		"test/model",
	);
	expect(view.streaming?.toolCalls[0]).toMatchObject({
		diff: "",
		diffAdded: 0,
		diffTruncated: true,
		detail: `a.txt\n${content}`,
	});
});

it("falls back to null diff when edit details are missing or malformed", () => {
	const project = (details?: unknown) =>
		toolItems([
			assistantWithToolCall(1, "c5", "edit", { path: "a.ts", edits: [{ oldText: "x", newText: "y" }] }),
			toolResult(2, "c5", "edit", details),
		])[0];
	for (const details of [undefined, { patch: "..." }, "not-an-object", { diff: 42 }, null]) {
		expect(project(details)).toMatchObject({ diff: null, diffAdded: null, diffRemoved: null });
	}
});

it("leaves diff fields null for tools other than edit/write", () => {
	const [item] = toolItems([
		assistantWithToolCall(1, "c6", "bash", { command: "ls" }),
		toolResult(2, "c6", "bash", { diff: "ignored for non-edit tools" }),
	]);
	expect(item).toMatchObject({ diff: null, diffAdded: null, diffRemoved: null });
});

it("synthesizes write diff on cards for calls that never ran", () => {
	const [item] = toolItems([
		{
			id: 1,
			kind: "pi.assistant",
			model: [
				{
					role: "assistant",
					content: [{ type: "toolCall", id: "c7", name: "write", arguments: { path: "a.ts", content: "x" } }],
					stopReason: "stop",
					usage: USAGE,
				},
			],
		},
	]);
	expect(item?.diff).toBe("+ x");
	expect(item?.diffAdded).toBe(1);
	expect(item?.diffRemoved).toBe(0);
	expect(item?.note).toBe("Not run: response interrupted.");
});

it("fills streaming call diff fields (write synthesized, others null)", () => {
	const view = projectChatView(
		makeView([], {
			"pi.agent": { cwd: "/work/demo" },
			"pi.live": {
				generation: {
					attempt: 0,
					message: {
						role: "assistant",
						content: [
							{ type: "toolCall", id: "c8", name: "write", arguments: { path: "a.ts", content: "hi" } },
							{ type: "toolCall", id: "c9", name: "edit", arguments: { path: "a.ts", edits: [] } },
						],
						stopReason: "toolUse",
						usage: USAGE,
					},
				},
				tools: [
					{ callId: "c8", name: "write", status: "running", output: "writing" },
					{ callId: "c9", name: "edit", status: "pending" },
				],
			},
		}),
		"test/model",
	);
	expect(view.streaming?.toolCalls[0]).toMatchObject({
		diff: "+ hi",
		diffAdded: 1,
		diffRemoved: 0,
		phase: "running",
	});
	expect(view.streaming?.toolCalls[1]).toMatchObject({
		diff: null,
		diffAdded: null,
		diffRemoved: null,
		phase: "pending",
	});
});

const CODEMODE_ARGS = {
	code: '// @options: {"timeout_ms": 1000}\n\nconst a = await tools.read({ path: "a" });\ntext(a);',
};

it("summarizes a codemode call by its first code line, skipping @options", () => {
	const [item] = toolItems([assistantWithToolCall(1, "cm1", "codemode", CODEMODE_ARGS)]);
	expect(item).toMatchObject({ summary: 'const a = await tools.read({ path: "a" });', detail: CODEMODE_ARGS.code });
	expect(item?.codemode).toBeUndefined();
});

it("lists the nested calls of a running script from pi.live.nestedTools", () => {
	const nested = (key: string, name: string, status: string, summary?: unknown) => ({
		callId: `cm2/${key}`,
		parentCallId: "cm2",
		parentTaskId: 1,
		taskId: 2,
		name,
		status,
		arguments: { path: "x".repeat(500) },
		...(key === "c4" ? { arguments: { path: "y".repeat(1025) } } : {}),
		...(summary === undefined ? {} : { summary }),
	});
	const docs = {
		...BASE_DOCS,
		"pi.live": {
			tools: [{ callId: "cm2", name: "codemode", status: "running" }],
			nestedTools: [
				nested("c1", "read", "done", { isError: false, durationMs: 12 }),
				nested("c2", "read", "done", { isError: true, durationMs: 3, error: "e".repeat(500) }),
				nested("c3", "bash", "running"),
				nested("c4", "grep", "done"),
				{ ...nested("c1", "read", "done"), parentCallId: "other", callId: "other/c1" },
			],
		},
	};
	const [item] = toolItems([assistantWithToolCall(1, "cm2", "codemode", CODEMODE_ARGS)], docs);
	expect(item?.codemode?.omitted).toBe(0);
	expect(item?.codemode?.fullOutputPath).toBeNull();
	expect(item?.codemode?.calls.map((c) => [c.id, c.name, c.status, c.durationMs])).toEqual([
		[1, "read", "ok", 12],
		[2, "read", "error", 3],
		[3, "bash", "running", null],
		[4, "grep", "cancelled", null],
	]);
	expect(item?.codemode?.calls[0]?.args.length).toBe(200);
	expect(item?.codemode?.calls[1]?.error?.length).toBe(200);
	// Only file tools name a file, and an over-long path is left out rather than cut.
	expect(item?.codemode?.calls.map((c) => c.path)).toEqual(["x".repeat(500), "x".repeat(500), undefined, undefined]);

	const streaming = projectChatView(
		makeView([], {
			...docs,
			"pi.live": {
				...docs["pi.live"],
				generation: { attempt: 0, message: assistantWithToolCall(1, "cm2", "codemode", CODEMODE_ARGS).model[0] },
			},
		}),
		"test/model",
	).streaming;
	expect(streaming?.toolCalls[0]?.codemode?.calls).toHaveLength(4);
});

it("uses the persisted details for a finished script, bounded to 100 calls", () => {
	const calls = Array.from({ length: 130 }, (_, i) => ({
		id: i + 1,
		name: "read",
		args: '{"path":"a"}',
		status: i === 0 ? "cancelled" : i === 1 ? "error" : "ok",
		durationMs: 5,
		...(i === 1 ? { error: "boom" } : {}),
	}));
	const [item] = toolItems([
		assistantWithToolCall(1, "cm3", "codemode", CODEMODE_ARGS),
		toolResult(2, "cm3", "codemode", { calls, fullOutputPath: "/tmp/out.txt" }),
	]);
	expect(item?.codemode?.calls).toHaveLength(100);
	expect(item?.codemode).toMatchObject({ omitted: 30, fullOutputPath: "/tmp/out.txt" });
	expect(item?.codemode?.calls[0]).toMatchObject({ id: 1, status: "cancelled", error: null });
	expect(item?.codemode?.calls[1]).toMatchObject({ status: "error", error: "boom" });
});

it("takes a finished call's file path from its subject, leaving older and over-long ones out", () => {
	const call = (id: number, subject?: unknown) => ({
		id,
		name: "read",
		args: '{"path":"ignored"}',
		status: "ok",
		durationMs: 1,
		...(subject === undefined ? {} : { subject }),
	});
	const calls = [call(1, { path: "src/a.ts" }), call(2), call(3, { path: "z".repeat(1025) }), call(4, { path: 1 })];
	const [item] = toolItems([
		assistantWithToolCall(1, "cm6", "codemode", CODEMODE_ARGS),
		toolResult(2, "cm6", "codemode", { calls }),
	]);
	expect(item?.codemode?.calls.map((c) => c.path)).toEqual(["src/a.ts", undefined, undefined, undefined]);
});

it("leaves codemode absent without usable details", () => {
	for (const details of [undefined, null, { calls: "x" }, "x"]) {
		const [item] = toolItems([
			assistantWithToolCall(1, "cm4", "codemode", CODEMODE_ARGS),
			toolResult(2, "cm4", "codemode", details),
		]);
		expect(item?.codemode).toBeUndefined();
	}
	const [other] = toolItems([
		assistantWithToolCall(1, "cm5", "bash", { command: "ls" }),
		toolResult(2, "cm5", "bash", { calls: [] }),
	]);
	expect(other?.codemode).toBeUndefined();
});

function answer(id: number, totalTokens: number) {
	return {
		id,
		kind: "pi.assistant",
		model: [
			{
				role: "assistant",
				content: [{ type: "text", text: "ok" }],
				stopReason: "stop",
				usage: { ...USAGE, totalTokens },
			},
		],
	};
}

it("counts context tokens after the newest compaction or new context, over the whole transcript", () => {
	const history = [answer(1, 900), { id: 2, kind: "pi.compaction" }, answer(3, 120)];
	expect(projectChatView(makeView(history), "test/model").contextUsage?.tokens).toBe(120);
	// Right after a compaction or a reset nothing answered in the new context yet.
	expect(
		projectChatView(makeView([answer(1, 900), { id: 2, kind: "pi.compaction" }]), "m").contextUsage?.tokens,
	).toBeNull();
	expect(projectChatView(makeView([answer(1, 900), { id: 2, kind: "pi.reset" }]), "m").contextUsage?.tokens).toBeNull();
	expect(
		projectChatView(makeView([...history, { id: 4, kind: "pi.reset" }, answer(5, 40)]), "m").contextUsage?.tokens,
	).toBe(40);
});

it("maps Pi's compaction trigger to the reason field frontends read", () => {
	const docs = {
		...BASE_DOCS,
		"pi.live": {
			compactions: [{ taskId: 7, trigger: "manual", blocking: true, attempt: 1 }],
			compactionFailure: { taskId: 6, trigger: "overflow", error: "too large" },
		},
	};
	const view = projectChatView(makeView([], docs), "m");
	expect(view.compaction?.active).toEqual([{ taskId: 7, reason: "manual", blocking: true, attempt: 1 }]);
	expect(view.compaction?.failure).toEqual({ taskId: 6, reason: "overflow", error: "too large" });
});

it("shows the newest run failure only while idle, with a bounded plain detail", () => {
	const failure = { taskId: 3, inputs: [2], reason: "model_error", detail: `bad\u0007 key ${"x".repeat(900)}` };
	const idle = projectChatView(makeView([], { ...BASE_DOCS, "pi.live": { runFailure: failure } }), "m");
	expect(idle.continuable).toBe(true);
	expect(idle.runFailure?.reason).toBe("model_error");
	expect(idle.runFailure?.detail?.startsWith("bad  key x")).toBe(true);
	expect(idle.runFailure?.detail?.length).toBe(501);
	const running = projectChatView(
		makeView([], { ...BASE_DOCS, "pi.live": { runFailure: failure, run: { taskId: 4, inputs: [], turns: 0 } } }),
		"m",
	);
	expect(running.runFailure).toBeUndefined();
	expect(projectChatView(makeView([]), "m").runFailure).toBeUndefined();
});

it("summarizes tool_search and mcp__* tool calls cleanly", () => {
	const search = summarizeToolCall("tool_search", { query: "github issues", limit: 5 });
	expect(search.args).toBe("github issues");
	expect(search.detail).toContain('"query": "github issues"');

	const mcpWithArgs = summarizeToolCall("mcp__github__list_issues", { repo: "neko", state: "open" });
	expect(mcpWithArgs.args).toContain("github / list_issues:");
	expect(mcpWithArgs.args).toContain('"repo":"neko"');

	const mcpEmpty = summarizeToolCall("mcp__docs__ping", {});
	expect(mcpEmpty.args).toBe("docs / ping");
});

it("shows glob in find_files summaries", () => {
	const summary = summarizeToolCall("find_files", { glob: "src/**/*.ts" });
	expect(summary.args).toBe(". src/**/*.ts");
});

it("shows the query in search_text summaries", () => {
	const summary = summarizeToolCall("search_text", { path: "src", query: "needle" });
	expect(summary.args).toBe("src needle");
});

it("summarizes history scope without embedding results", () => {
	expect(summarizeToolCall("search_history", { role: "tool", query: "ENOENT" }).args).toBe("tool ENOENT");
	expect(summarizeToolCall("search_history", {}).args).toBe("");
	expect(summarizeToolCall("search_history", { role: "tool" }).args).toBe("tool");
	expect(summarizeToolCall("read_history", {}).args).toBe("");
	expect(summarizeToolCall("read_history", { entryId: 42 }).args).toBe("#42");
});
