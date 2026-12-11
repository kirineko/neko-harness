// 会话管理契约（steer/follow-up 透传 + fork）：
// - submit 的 whenBusy:"steer" 把输入插入当前工具轮之后（与 pi-durable postTools 边界一致），
//   whenBusy:"followUp" 排队到当前 run 结束（最终边界），二者经由 ChatView 的条目顺序可区分。
// - fork 从会话当前状态分叉：新会话带父会话历史、可独立继续；空会话 fork 退化为新建。

import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Watchable } from "@earendil-works/chord/watch";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { ChatItem, ChatView } from "@neko-harness/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rm } from "../../../test/temp-dir.ts";
import { subscribeState } from "../src/client-session.ts";
import type { NekoGatewayClient } from "../src/index.ts";
import { cleanup, connectTestClient, connectTestWsClient, makeGateway, type TestGateway, waitFor } from "./helpers.ts";

let target: TestGateway;

beforeEach(async () => {
	target = await makeGateway();
});

afterEach(async () => {
	await cleanup(target);
});

function collect(view: Watchable<ChatView>): ChatView[] {
	const values: ChatView[] = [];
	subscribeState(view, (value) => {
		if (value) values.push(value);
	});
	return values;
}

function indexOfItem(items: readonly ChatItem[], match: (item: ChatItem) => boolean): number {
	return items.findIndex(match);
}

describe("submit whenBusy", () => {
	it("places steer at the postTools boundary and followUp at the final boundary", async () => {
		const gateDir = await mkdtemp(join(tmpdir(), "neko-steer-test-"));
		const gateFile = join(gateDir, "go");
		// 第一轮：调用一个被闸门阻塞的 bash 工具；之后两轮分别回答 steer 与 follow-up。
		target.faux.setResponses([
			fauxAssistantMessage(
				[fauxToolCall("bash", { command: `while [ ! -f '${gateFile}' ]; do sleep 0.05; done; echo tool-done` })],
				{
					stopReason: "toolUse",
				},
			),
			fauxAssistantMessage([fauxText("after tools")]),
			fauxAssistantMessage([fauxText("follow-up")]),
		]);
		const client = await connectTestClient(target);
		try {
			const chat = await client.attach("1");
			const seen = collect(chat.view);
			await chat.submit({ content: "a" });
			// 工具轮已开始（工具条目出现）但 bash 仍在等闸门：此刻会话忙碌。
			await waitFor(
				() => seen.some((view) => view.items.some((item) => item.type === "tool" && item.name === "bash")),
				"bash 工具开始运行",
			);

			await chat.submit({ content: "s", whenBusy: "steer" });
			await chat.submit({ content: "f", whenBusy: "followUp" });
			await writeFile(gateFile, "go");

			await waitFor(() => {
				const items = seen[seen.length - 1]?.items ?? [];
				return (
					items.some((item) => item.type === "assistant" && item.text.includes("after tools")) &&
					items.some((item) => item.type === "assistant" && item.text.includes("follow-up"))
				);
			}, "steer 与 follow-up 都被回答");
			const final = seen[seen.length - 1];
			expect(final?.busy).toBe(false);
			const items = final?.items ?? [];
			const at = (match: (item: ChatItem) => boolean): number => {
				const index = indexOfItem(items, match);
				expect(index).toBeGreaterThanOrEqual(0);
				return index;
			};
			const userA = at((item) => item.type === "user" && item.text === "a");
			const tool = at((item) => item.type === "tool" && item.name === "bash");
			const userS = at((item) => item.type === "user" && item.text === "s");
			const afterTools = at((item) => item.type === "assistant" && item.text.includes("after tools"));
			const userF = at((item) => item.type === "user" && item.text === "f");
			const followUp = at((item) => item.type === "assistant" && item.text.includes("follow-up"));
			// steer 在工具轮之后、postTools 回答之前；followUp 在 run 结束之后。
			expect(userA).toBeLessThan(tool);
			expect(tool).toBeLessThan(userS);
			expect(userS).toBeLessThan(afterTools);
			expect(afterTools).toBeLessThan(userF);
			expect(userF).toBeLessThan(followUp);
			await rm(gateDir, { recursive: true, force: true });
		} finally {
			await client.close();
		}
	}, 60_000);
});

describe("fork", () => {
	it("forks a session with its history and both evolve independently", async () => {
		target.faux.setResponses([fauxAssistantMessage([fauxText("pong")]), fauxAssistantMessage([fauxText("pong-2")])]);
		const client = await connectTestClient(target);
		try {
			const chat = await client.attach("1");
			const seen = collect(chat.view);
			await chat.submit({ content: "hello" });
			await waitFor(
				() => seen.some((view) => view.items.some((item) => item.type === "assistant" && item.text.includes("pong"))),
				"父会话收到回答",
			);

			// fork 当前会话：目录新增，新会话带父会话历史。
			const forked = await client.management.fork("1");
			expect(forked.id).not.toBe("1");
			await waitFor(
				() => client.directory.snapshot.value?.sessions.some((session) => session.id === forked.id) === true,
				"fork 出现在目录",
			);
			const directory = client.directory.snapshot.value?.sessions.map((session) => session.id) ?? [];
			expect(directory).toContain("1");
			expect(directory).toContain(forked.id);

			const forkChat = await client.attach(forked.id);
			const forkSeen = collect(forkChat.view);
			const forkItems = forkSeen[0]?.items ?? [];
			expect(forkItems.some((item) => item.type === "user" && item.text === "hello")).toBe(true);
			expect(forkItems.some((item) => item.type === "assistant" && item.text.includes("pong"))).toBe(true);

			// 分叉后各自独立演进：fork 提交新输入并收到第二个回答。
			await forkChat.submit({ content: "again" });
			await waitFor(
				() => (forkSeen[forkSeen.length - 1]?.items.length ?? 0) >= forkItems.length + 2,
				"fork 会话收到新回答",
			);

			// 父会话快照不受影响（forkChat 的新输入不在其中）。
			const parentAgain = await client.attach("1");
			const parentItems = parentAgain.view.value?.items ?? [];
			expect(parentItems.some((item) => item.type === "user" && item.text === "again")).toBe(false);
			expect(parentItems.length).toBe(2);
		} finally {
			await client.close();
		}
	}, 60_000);

	it("fork of an empty session falls back to create", async () => {
		const client: NekoGatewayClient = await connectTestClient(target);
		try {
			const empty = await client.management.create({});
			const forked = await client.management.fork(empty.id);
			expect(forked.id).not.toBe(empty.id);
			const chat = await client.attach(forked.id);
			expect(chat.view.value?.items).toEqual([]);
		} finally {
			await client.close();
		}
	}, 30_000);
});

describe.each([
	["unix socket (memory link on Windows)", connectTestClient],
	["websocket", connectTestWsClient],
])("fork at an anchor and rename over %s", (_transport, connect) => {
	type Chat = Awaited<ReturnType<NekoGatewayClient["attach"]>>;
	const itemsOf = (chat: Chat) => chat.view.value?.items ?? [];
	const textsOf = (chat: Chat, type: "user" | "assistant") =>
		itemsOf(chat).flatMap((item) => (item.type === type ? [item.text] : []));

	/** Two answered turns on session 1; returns the user and assistant items so tests can pick anchors. */
	async function converse(client: NekoGatewayClient) {
		target.faux.setResponses([
			fauxAssistantMessage([fauxText("answer one")]),
			fauxAssistantMessage([fauxText("answer two")]),
		]);
		const chat = await client.attach("1");
		const seen = collect(chat.view);
		for (const [index, content] of ["question one", "question two"].entries()) {
			await chat.submit({ content });
			await waitFor(
				() => {
					const last = seen[seen.length - 1];
					return (
						last?.busy === false &&
						last.items.filter((item) => item.type === "assistant" && item.stopReason === "stop").length === index + 1
					);
				},
				`第 ${index + 1} 轮回答完成`,
			);
		}
		const items = seen[seen.length - 1]!.items;
		const pick = (match: (item: ChatItem) => boolean) => items.find(match) as Extract<ChatItem, { id: number }>;
		return {
			chat,
			q1: pick((item) => item.type === "user" && item.text === "question one"),
			a1: pick((item) => item.type === "assistant" && item.text === "answer one"),
			q2: pick((item) => item.type === "user" && item.text === "question two"),
			a2: pick((item) => item.type === "assistant" && item.text === "answer two"),
		};
	}

	it("forks before a user message with its text, after an answer without, and leaves the source intact", async () => {
		const client = await connect(target);
		try {
			const { chat, q2, a1, a2 } = await converse(client);

			const before = await client.management.forkAt({ sessionId: "1", anchor: "before", entryId: q2.id });
			expect(before.draft).toBe("question two");
			expect(before.imagesDropped).toBe(0);
			expect(before.session.id).not.toBe("1");
			expect(before.session.forkedFrom).toMatchObject({ sessionId: "1" });
			const beforeChat = await client.attach(before.session.id);
			expect(textsOf(beforeChat, "user")).toEqual(["question one"]);
			expect(textsOf(beforeChat, "assistant")).toEqual(["answer one"]);

			const after = await client.management.forkAt({ sessionId: "1", anchor: "after", entryId: a1.id });
			expect(after.draft).toBeUndefined();
			expect(after.imagesDropped).toBe(0);
			expect(after.session.forkedFrom).toMatchObject({ sessionId: "1", entryId: a1.id });
			const afterChat = await client.attach(after.session.id);
			expect(textsOf(afterChat, "user")).toEqual(["question one"]);
			expect(textsOf(afterChat, "assistant")).toEqual(["answer one"]);

			// The source session keeps every turn, and a fork at the very end sees the whole history.
			expect(textsOf(chat, "user")).toEqual(["question one", "question two"]);
			const last = await client.management.forkAt({ sessionId: "1", anchor: "after", entryId: a2.id });
			expect(textsOf(await client.attach(last.session.id), "assistant")).toEqual(["answer one", "answer two"]);

			// The directory announces the new sessions with their source.
			await waitFor(
				() => client.directory.snapshot.value?.sessions.some((s) => s.id === last.session.id) === true,
				"目录出现新分叉",
			);
			const directory = client.directory.snapshot.value?.sessions ?? [];
			expect(directory.find((s) => s.id === before.session.id)?.forkedFrom?.sessionId).toBe("1");
			expect(directory.find((s) => s.id === "1")?.forkedFrom).toBeUndefined();
		} finally {
			await client.close();
		}
	}, 60_000);

	it("rejects anchors that are not a clean boundary and sessions that are gone, without creating anything", async () => {
		const client = await connect(target);
		try {
			const { q1, a1 } = await converse(client);
			const count = () => client.directory.snapshot.value?.sessions.length ?? 0;
			await waitFor(() => count() >= 1, "目录已加载");
			const known = count();

			await expect(client.management.forkAt({ sessionId: "1", anchor: "before", entryId: a1.id })).rejects.toThrow(
				"FORK_POINT_INVALID:",
			);
			await expect(client.management.forkAt({ sessionId: "1", anchor: "after", entryId: q1.id })).rejects.toThrow(
				"FORK_POINT_INVALID:",
			);
			await expect(client.management.forkAt({ sessionId: "1", anchor: "after", entryId: 987654 })).rejects.toThrow(
				"FORK_POINT_INVALID:",
			);
			await expect(
				client.management.forkAt({ sessionId: "999", anchor: "after", entryId: a1.id }),
			).rejects.toMatchObject({ code: "gone" });
			await expect(client.management.rename({ sessionId: "999", title: "x" })).rejects.toMatchObject({ code: "gone" });
			await expect(
				client.management.forkAt({ sessionId: "abc", anchor: "after", entryId: a1.id }),
			).rejects.toMatchObject({ code: "invalid" });

			const archived = await client.management.create({});
			await client.management.archive(archived.id);
			await expect(client.management.rename({ sessionId: archived.id, title: "x" })).rejects.toMatchObject({
				code: "gone",
			});
			await expect(
				client.management.forkAt({ sessionId: archived.id, anchor: "after", entryId: a1.id }),
			).rejects.toMatchObject({ code: "gone" });
			await waitFor(() => count() === known, "拒绝的请求没有新增会话");
		} finally {
			await client.close();
		}
	}, 60_000);

	it("forks concurrently at different anchors into independent sessions", async () => {
		const client = await connect(target);
		try {
			const { q1, q2, a1 } = await converse(client);
			const [one, two, three] = await Promise.all([
				client.management.forkAt({ sessionId: "1", anchor: "before", entryId: q1.id }),
				client.management.forkAt({ sessionId: "1", anchor: "after", entryId: a1.id }),
				client.management.forkAt({ sessionId: "1", anchor: "before", entryId: q2.id }),
			]);
			expect(new Set([one.session.id, two.session.id, three.session.id]).size).toBe(3);
			expect(one.draft).toBe("question one");
			expect(two.draft).toBeUndefined();
			expect(three.draft).toBe("question two");
			expect(textsOf(await client.attach(one.session.id), "user")).toEqual([]);
			expect(textsOf(await client.attach(two.session.id), "user")).toEqual(["question one"]);
			expect(textsOf(await client.attach(three.session.id), "assistant")).toEqual(["answer one"]);
		} finally {
			await client.close();
		}
	}, 60_000);

	it("renames a session, returns the stored title, publishes it and refuses an invalid title", async () => {
		const client = await connect(target);
		try {
			const { chat } = await converse(client);
			const view = collect(chat.view);
			const renamed = await client.management.rename({ sessionId: "1", title: "  My \n title  " });
			expect(renamed.id).toBe("1");
			expect(renamed.title).toBe("My title");
			await waitFor(
				() => client.directory.snapshot.value?.sessions.find((s) => s.id === "1")?.title === "My title",
				"目录出现新标题",
			);
			// A rename neither adds to the conversation nor disturbs it.
			expect(view[view.length - 1]?.items.length ?? itemsOf(chat).length).toBe(itemsOf(chat).length);
			expect(textsOf(chat, "user")).toEqual(["question one", "question two"]);

			for (const title of ["", "   ", "x".repeat(81)])
				await expect(client.management.rename({ sessionId: "1", title })).rejects.toThrow("RENAME_INVALID:");
			expect(client.directory.snapshot.value?.sessions.find((s) => s.id === "1")?.title).toBe("My title");
		} finally {
			await client.close();
		}
	}, 60_000);
});
