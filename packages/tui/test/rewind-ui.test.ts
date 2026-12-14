import "./support/lang-en.ts";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { Container, ScrollView, stripTerminalSequences, Text, visibleWidth } from "@earendil-works/pi-tui";
import { renderLayoutFrame } from "@earendil-works/pi-tui/dist/layout.js";
import type { ChatItem, ChatView } from "@neko-harness/core";
import { expect, it } from "vitest";
import { cleanup, connectTestClient, makeGateway, waitFor } from "../../gateway/test/helpers.ts";
import { StatusFooter } from "../src/components/footer.ts";
import { PickerPanel } from "../src/components/picker.ts";
import { localizeError } from "../src/i18n/core-text.ts";
import { createAppLayout } from "../src/layout.ts";
import {
	anchorOfValue,
	anchorValue,
	applyRewind,
	openRewindPanel,
	type RewindHost,
	rewindItems,
} from "../src/rewind-ui.ts";
import { FORK_MARK, sessionPickerItems } from "../src/workspace.ts";
import { createFakeWatchable } from "./support/fake-watchable.ts";

const plain = (lines: readonly string[]) => lines.map(stripTerminalSequences).join("\n");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const newPanel = () =>
	new PickerPanel(
		() => {},
		() => {},
	);

const user = (id: number, text: string, extra: object = {}): ChatItem => ({
	type: "user",
	key: `u${id}`,
	id,
	text,
	...extra,
});

const answer = (id: number, text: string, stopReason: string | null = "stop"): ChatItem => ({
	type: "assistant",
	key: `a${id}`,
	id,
	thinking: "",
	text,
	stopReason,
	errorMessage: null,
	note: null,
});

const tool = (callId: string): ChatItem => ({
	type: "tool",
	key: `t${callId}`,
	callId,
	name: "bash",
	summary: "ls",
	detail: null,
	phase: "done",
	isError: false,
	output: null,
	result: "ok",
	durationMs: 1,
	note: null,
	diff: null,
	diffAdded: null,
	diffRemoved: null,
});

const baseView = (items: ChatItem[]): ChatView => ({
	model: "m",
	agent: { model: null, thinkingLevel: null },
	cwd: "/work",
	busy: false,
	status: null,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
	items,
	streaming: null,
});

it("lists forkable user messages and finished answers, newest first, with a type and a one-line preview", () => {
	const rows = rewindItems([
		user(1, "first\n  question"),
		tool("c1"),
		answer(2, "needs a tool", "toolUse"),
		answer(3, "done"),
		{ type: "system", key: "s", id: 4, text: "[context compacted]" },
		user(5, "", {
			images: [
				{ entryId: 5, contentIndex: 1 },
				{ entryId: 5, contentIndex: 2 },
			],
		}),
		user(6, "sub-agent round input", { subagentRoundId: 9 }),
		answer(7, "aborted", "aborted"),
	]);
	expect(rows.map((row) => row.label)).toEqual([
		"User \u00B7 [2 images]",
		"Answer \u00B7 done",
		"User \u00B7 first question",
	]);
	expect(rows.map((row) => anchorOfValue(row.value))).toEqual([
		{ kind: "before", entryId: 5 },
		{ kind: "after", entryId: 3 },
		{ kind: "before", entryId: 1 },
	]);
	expect(rows[0]?.description).toContain("put its text in the editor");
	expect(rows[1]?.description).toContain("continue from here");
	expect(anchorOfValue("before:x")).toBeUndefined();
	expect(anchorOfValue("middle:3")).toBeUndefined();
	expect(anchorOfValue(anchorValue({ kind: "after", entryId: 12 }))).toEqual({ kind: "after", entryId: 12 });
});

it("states in the title that files on disk are not restored, and shows an empty history as such", async () => {
	const panel = newPanel();
	const chat = createFakeWatchable<ChatView>(baseView([]));
	openRewindPanel(panel, { view: chat.watchable }, async () => {});
	await tick();
	const text = plain(panel.render(100));
	expect(text).toContain("Rewind conversation");
	expect(text).toContain("Files on disk are not restored");
	expect(text).toContain("Nothing to rewind to yet");
});

it("shows Loading until the session view is projected, then lists the whole history", async () => {
	const panel = newPanel();
	const chat = createFakeWatchable<ChatView>({ ...baseView([]), cwd: "" });
	const stop = openRewindPanel(panel, { view: chat.watchable }, async () => {});
	await tick();
	expect(plain(panel.render(100))).toContain("Loading");
	chat.publish(baseView([user(1, "q1"), answer(2, "a1"), user(3, "q2"), answer(4, "a2")]));
	await waitFor(() => plain(panel.render(100)).includes("Answer \u00B7 a2"), "the full history");
	expect(plain(panel.render(100))).not.toContain("Loading");
	stop();
	panel.close();
});

it("rewinds through the real gateway: a user message gives the text back, an answer keeps itself", async () => {
	const target = await makeGateway();
	target.faux.setResponses([
		fauxAssistantMessage([fauxText("a1")]),
		fauxAssistantMessage([fauxText("a2")]),
		fauxAssistantMessage([fauxText("a3")]),
	]);
	const client = await connectTestClient(target);
	try {
		const original = String(target.gateway.runtime.root.id);
		const chat = await client.attach(original);
		for (const [index, question] of ["q1", "q2", "q3"].entries()) {
			await chat.submit({ content: question });
			await waitFor(
				() =>
					chat.view.value.busy === false &&
					chat.view.value.items.some((i) => i.type === "assistant" && i.text === `a${index + 1}`),
				`answer ${index + 1}`,
			);
		}
		const sessionCount = () => client.directory.snapshot.value.sessions.length;
		const forks: string[] = [];
		const drafts: (string | undefined)[] = [];
		const open = async () => {
			const panel = newPanel();
			openRewindPanel(panel, chat, async (anchor) => {
				forks.push(anchorValue(anchor));
				const forked = await client.management.forkAt({
					sessionId: original,
					anchor: anchor.kind,
					entryId: anchor.entryId,
				});
				drafts.push(forked.draft);
			});
			await waitFor(() => plain(panel.render(100)).includes("Answer \u00B7 a3"), "rewind rows");
			return panel;
		};
		const texts = async (sessionId: string) => {
			const forked = await client.attach(sessionId);
			await waitFor(() => forked.view.value.cwd !== "", "the fork's view");
			return forked.view.value.items.map((item) =>
				item.type === "user" || item.type === "assistant" ? item.text : item.type,
			);
		};

		// Newest first: Answer a3, User q3, Answer a2, User q2, ...
		const panel = await open();
		const rows = plain(panel.render(100));
		expect(rows.indexOf("Answer \u00B7 a3")).toBeLessThan(rows.indexOf("User \u00B7 q3"));
		expect(rows.indexOf("User \u00B7 q3")).toBeLessThan(rows.indexOf("Answer \u00B7 a2"));
		for (let i = 0; i < 3; i++) panel.handleInput("\x1b[B");
		expect(plain(panel.render(100))).toContain("\u276F User \u00B7 q2");
		const before = sessionCount();
		// Two Enters in a row make one fork: the panel is applying after the first.
		panel.handleInput("\r");
		panel.handleInput("\r");
		await waitFor(() => !panel.open, "the panel closes after the fork");
		expect(forks).toEqual([anchorValue(anchorOfValue(forks[0] ?? "")!)]);
		expect(forks[0]).toMatch(/^before:/);
		expect(drafts).toEqual(["q2"]);
		await waitFor(() => sessionCount() === before + 1, "exactly one new session");
		const fork = client.directory.snapshot.value.sessions.find((s) => s.forkedFrom?.sessionId === original);
		expect(fork?.forkedFrom?.entryId).toBeGreaterThan(0);
		expect(await texts(fork!.id)).toEqual(["q1", "a1"]);

		// An answer forks after itself and hands nothing back.
		const second = await open();
		second.handleInput("\x1b[B");
		second.handleInput("\x1b[B");
		expect(plain(second.render(100))).toContain("\u276F Answer \u00B7 a2");
		second.handleInput("\r");
		await waitFor(() => !second.open, "the second fork");
		expect(forks[1]).toMatch(/^after:/);
		expect(drafts[1]).toBeUndefined();
		await waitFor(() => sessionCount() === before + 2, "the second session");
		const afterFork = client.directory.snapshot.value.sessions.find(
			(s) => s.forkedFrom?.sessionId === original && s.id !== fork!.id,
		);
		expect(await texts(afterFork!.id)).toEqual(["q1", "a1", "q2", "a2"]);

		// The original keeps all three rounds.
		expect(chat.view.value.items.filter((item) => item.type === "user")).toHaveLength(3);
	} finally {
		await client.close();
		await cleanup(target);
	}
}, 60_000);

it("keeps the panel open with the error when the fork is refused, and Esc cancels without forking", async () => {
	const panel = newPanel();
	const chat = createFakeWatchable<ChatView>(baseView([user(1, "q1"), answer(2, "a1")]));
	let calls = 0;
	openRewindPanel(panel, { view: chat.watchable }, async () => {
		calls++;
		throw new Error(localizeError("FORK_POINT_INVALID: This point cannot be used to fork the conversation."));
	});
	await waitFor(() => plain(panel.render(100)).includes("Answer \u00B7 a1"), "rows");
	panel.handleInput("\r");
	await waitFor(() => plain(panel.render(120)).includes("FORK_POINT_INVALID"), "the refusal");
	expect(plain(panel.render(120))).toContain("pick a finished message or answer");
	expect(calls).toBe(1);
	panel.handleInput("\x1b");
	expect(panel.open).toBe(false);
	expect(calls).toBe(1);
});

it("shows message text as plain text: terminal sequences are escaped, never sent to the terminal", async () => {
	const hostile = "before\x1b]0;owned\x07 \x1b[2J \x1b]52;c;ZXZpbA==\x07 after";
	const rows = rewindItems([user(1, hostile), answer(2, "reply \x1b[31mred\x1b[0m")]);
	const hasControl = (text: string) =>
		[...text].some((char) => {
			const code = char.codePointAt(0) ?? 0;
			return code < 0x20 || code === 0x7f;
		});
	for (const row of rows) expect(hasControl(row.label + (row.searchText ?? ""))).toBe(false);
	expect(rows[1]?.label).toContain("before");
	expect(rows[1]?.label).toContain("after");
	const panel = newPanel();
	const chat = createFakeWatchable<ChatView>(baseView([user(1, hostile), answer(2, "reply")]));
	openRewindPanel(panel, { view: chat.watchable }, async () => {});
	await waitFor(() => plain(panel.render(120)).includes("Answer \u00B7 reply"), "rows");
	const raw = panel.render(120).join("\n");
	expect(raw).not.toContain("\x1b]0;");
	expect(raw).not.toContain("\x1b]52;");
	expect(raw).not.toContain("\x1b[2J");
	panel.close();
});

const rewindHost = (over: Partial<RewindHost> = {}) => {
	const log: string[] = [];
	const host: RewindHost = {
		sessionId: "original",
		forkAt: async () => ({ session: { id: "fork" }, draft: "the text", imagesDropped: 0 }),
		switchSession: async (id) => {
			log.push(`switch:${id}`);
		},
		setDraft: (text) => log.push(`draft:${text}`),
		notice: (text) => log.push(`notice:${text}`),
		...over,
	};
	return { host, log };
};

const live = { dismissed: () => false, lock: () => () => {} };

it("switches to the fork and puts the original text in the editor, with a notice for dropped images", async () => {
	const first = rewindHost();
	await applyRewind(first.host, { kind: "before", entryId: 3 }, live);
	expect(first.log).toEqual(["switch:fork", "draft:the text"]);

	const withImages = rewindHost({
		forkAt: async () => ({ session: { id: "fork" }, draft: "", imagesDropped: 2 }),
	});
	await applyRewind(withImages.host, { kind: "before", entryId: 3 }, live);
	expect(withImages.log).toEqual([
		"switch:fork",
		"notice:The message had images. They are not restored; attach them again.",
	]);
});

it("goes back to the original session when attaching the fork fails, and reports the failure", async () => {
	const attached: string[] = [];
	const { host, log } = rewindHost({
		switchSession: async (id) => {
			attached.push(id);
			if (id === "fork") throw new Error("attach failed");
		},
	});
	await expect(applyRewind(host, { kind: "after", entryId: 3 }, live)).rejects.toThrow("attach failed");
	expect(attached).toEqual(["fork", "original"]);
	expect(log).toEqual([]);

	// Still reports the fork failure when the way back fails too.
	const stuck = rewindHost({
		switchSession: async () => {
			throw new Error("gateway down");
		},
	});
	await expect(applyRewind(stuck.host, { kind: "after", entryId: 3 }, live)).rejects.toThrow("gateway down");
});

it("does not switch or fill the editor when the panel was dismissed while the fork was in flight", async () => {
	// The app releases the panel's rewind state from the panel's close hook; wire it the same way.
	let stop = () => {};
	const panel = new PickerPanel(
		() => {},
		() => stop(),
	);
	const chat = createFakeWatchable<ChatView>(baseView([user(1, "q1"), answer(2, "a1")]));
	let release!: () => void;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const { host, log } = rewindHost({
		forkAt: async () => {
			await held;
			return { session: { id: "fork" }, draft: "q1", imagesDropped: 1 };
		},
	});
	let done: Promise<void> | undefined;
	stop = openRewindPanel(panel, { view: chat.watchable }, (anchor, state) => {
		done = applyRewind(host, anchor, state);
		return done;
	});
	await waitFor(() => plain(panel.render(100)).includes("Answer \u00B7 a1"), "rows");
	panel.handleInput("\r");
	expect(done).toBeDefined();
	panel.handleInput("\x1b");
	expect(panel.open).toBe(false);
	release();
	await done;
	expect(log).toEqual(["notice:Rewind cancelled, but the fork was already created; find it in the session list"]);
});

it("ignores Esc while the switch to the fork is under way, so the editor is not filled after a cancel", async () => {
	let stop = () => {};
	const panel = new PickerPanel(
		() => {},
		() => stop(),
	);
	const chat = createFakeWatchable<ChatView>(baseView([user(1, "q1"), answer(2, "a1")]));
	let release!: () => void;
	const attaching = new Promise<void>((resolve) => {
		release = resolve;
	});
	let entered!: () => void;
	const switching = new Promise<void>((resolve) => {
		entered = resolve;
	});
	const { host, log } = rewindHost({
		switchSession: async (id) => {
			log.push(`switch:${id}`);
			entered();
			await attaching;
		},
	});
	let done: Promise<void> | undefined;
	stop = openRewindPanel(panel, { view: chat.watchable }, (anchor, state) => {
		done = applyRewind(host, anchor, state);
		return done;
	});
	await waitFor(() => plain(panel.render(100)).includes("Answer \u00B7 a1"), "rows");
	panel.handleInput("\r");
	await switching;
	// The fork request is back and the session is being attached: Esc can no longer cancel anything.
	panel.handleInput("\x1b");
	panel.handleInput("\x03");
	expect(panel.open).toBe(true);
	release();
	await done;
	expect(log).toEqual(["switch:fork", "draft:the text"]);
	await waitFor(() => !panel.open, "the panel closes once the switch is done");
});

it("unlocks the panel when attaching the fork fails, so Esc closes it again", async () => {
	const panel = newPanel();
	const chat = createFakeWatchable<ChatView>(baseView([user(1, "q1"), answer(2, "a1")]));
	const { host } = rewindHost({
		switchSession: async (id) => {
			if (id === "fork") throw new Error("attach failed");
		},
	});
	openRewindPanel(panel, { view: chat.watchable }, (anchor, state) => applyRewind(host, anchor, state));
	await waitFor(() => plain(panel.render(100)).includes("Answer \u00B7 a1"), "rows");
	panel.handleInput("\r");
	await waitFor(() => plain(panel.render(120)).includes("attach failed"), "the failure");
	expect(panel.locked).toBe(false);
	panel.handleInput("\x1b");
	expect(panel.open).toBe(false);
});

it("opens at most one panel", async () => {
	const panel = newPanel();
	const chat = createFakeWatchable<ChatView>(baseView([user(1, "q1")]));
	openRewindPanel(panel, { view: chat.watchable }, async () => {});
	await tick();
	const second = openRewindPanel(panel, { view: chat.watchable }, async () => {});
	second();
	expect(plain(panel.render(100))).toContain("User \u00B7 q1");
	panel.close();
});

const session = (over: Partial<Parameters<typeof sessionPickerItems>[0][number]> & { id: string }) => ({
	workspaceRoot: "/w",
	lastUsedAt: 1,
	createdAt: 1,
	lastMessageAt: null,
	title: "",
	firstPromptPreview: "",
	model: null,
	status: "idle" as const,
	...over,
});

it("marks forked sessions in the list and says where they come from, never showing ids", () => {
	const now = 10_000_000;
	const sessions = [
		session({ id: "1", title: "Refactor login", lastMessageAt: now - 3 * 3600_000 }),
		session({
			id: "2",
			title: "Login, take two",
			lastMessageAt: now - 3600_000,
			forkedFrom: { sessionId: "1", entryId: 4 },
		}),
		session({ id: "3", title: "Orphan fork", lastMessageAt: now - 60_000, forkedFrom: { sessionId: "9", entryId: 2 } }),
	];
	const items = sessionPickerItems(sessions, "/w", "2", now);
	expect(items.map((item) => item.value)).toEqual(["3", "2", "1"]);
	expect(items[0]?.label).toBe(`Orphan fork ${FORK_MARK}`);
	expect(items[1]?.label).toBe(`* Login, take two ${FORK_MARK}`);
	expect(items[2]?.label).toBe("Refactor login");
	expect(items[1]?.description).toContain("Forked from Refactor login");
	expect(items[0]?.description).toContain("Forked session");
	expect(items[0]?.description).not.toContain("Forked from");
	for (const item of items) expect(item.description + item.label + item.searchText).not.toMatch(/entryId|"9"/);
	expect(items[1]?.searchText).toBe(" 2");
});

it("keeps the title, relative time, current mark and detail visible at 120x40, 80x24 and 60x16", async () => {
	const now = Date.now();
	const sessions = [
		session({
			id: "1",
			title: "A rather long title for the source session that goes on",
			lastMessageAt: now - 5 * 3600_000,
		}),
		session({
			id: "2",
			title: "A very long title of the forked session that cannot possibly fit on one row of the panel",
			lastMessageAt: now - 2 * 3600_000,
			forkedFrom: { sessionId: "1", entryId: 4 },
		}),
	];
	for (const [width, height] of [
		[120, 40],
		[80, 24],
		[60, 16],
	] as const) {
		const panel = newPanel();
		const root = createAppLayout({
			transcript: new ScrollView(new Text("history\n".repeat(200), 0, 0), { primary: true }),
			panel,
			editor: new Text("input", 0, 0),
			footer: new StatusFooter(),
			notices: new Container(),
			panelOpen: () => panel.open,
		});
		await panel.show(
			"Sessions",
			async () => sessionPickerItems(sessions, "/w", "2", now),
			async () => {},
		);
		const frame = renderLayoutFrame(root, width, height, () => {});
		const text = plain(frame.lines);
		expect(text, `${width}x${height}`).toContain("* A very long");
		expect(text, `${width}x${height}`).toContain("2h");
		expect(text, `${width}x${height}`).toContain("5h");
		expect(text, `${width}x${height}`).toContain("Forked from A rather long tit...");
		expect(frame.lines.every((line) => visibleWidth(line) <= width)).toBe(true);
		panel.close();
	}
});
