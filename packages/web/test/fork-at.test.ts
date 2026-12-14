import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { ChatItem, ChatView } from "@neko-harness/core";
import { forkAnchorOf } from "@neko-harness/core/fork-anchor";
import { afterEach, describe, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { startGateway } from "../../gateway/src/index.ts";
import { cleanup, makeGateway, type TestGateway, testSocketPath, waitFor } from "../../gateway/test/helpers.ts";
import { GatewayConnection } from "../src/client/lib/gateway.ts";

// 1x1 PNG
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);

type Listed = { id: string; title: string; forkedFrom?: { sessionId: string; entryId: number } };

type Probe = {
	readonly web: GatewayConnection;
	/** Ordered record of session changes and handed-back drafts, to check the draft lands before the fork opens. */
	readonly log: string[];
	readonly view: () => ChatView | null;
	readonly sessions: () => readonly Listed[];
};

const open: GatewayConnection[] = [];

afterEach(() => {
	for (const web of open.splice(0)) web.dispose();
});

function probe(url: string, serverId: string, workspaceRoot: string): Probe {
	const log: string[] = [];
	let view: ChatView | null = null;
	let sessions: readonly Listed[] = [];
	const web = new GatewayConnection({
		url,
		serverId,
		workspaceRoot,
		retryBaseMs: 20,
		events: {
			onPhase: () => {},
			onError: () => {},
			onDirectory: (state) => {
				sessions = state.sessions;
			},
			onWorkspaces: () => {},
			onWorkspace: () => {},
			onOperation: () => {},
			onModels: () => {},
			onSessionChange: (id) => log.push(`session:${id}`),
			onView: (next) => {
				view = next;
			},
			onDraft: (id, text) => log.push(`draft:${id}:${text}`),
		},
	});
	open.push(web);
	return { web, log, view: () => view, sessions: () => sessions };
}

const texts = (items: readonly ChatItem[]) =>
	items.map((item) => (item.type === "user" || item.type === "assistant" ? item.text : item.type));

const user = (items: readonly ChatItem[], text: string) => {
	const found = items.find(
		(item): item is Extract<ChatItem, { type: "user" }> => item.type === "user" && item.text === text,
	);
	if (!found) throw new Error(`missing user message ${text}`);
	return found;
};

describe("forking from the web connection", () => {
	let target: TestGateway;
	afterEach(async () => {
		await cleanup(target);
	});

	it("rewinds to a user message and hands its text back before the fork opens", async () => {
		target = await makeGateway();
		target.faux.setResponses([
			fauxAssistantMessage([fauxText("a1")]),
			fauxAssistantMessage([fauxText("a2")]),
			fauxAssistantMessage([fauxText("a3")]),
		]);
		const { web, log, view, sessions } = probe(target.wsUrl, target.serverId, await realpath(target.dir));
		await web.start();
		await web.createSession();
		const original = web.currentSessionId!;
		await web.submit("q1");
		await waitFor(() => texts(view()?.items ?? []).includes("a1") && view()?.busy === false, "first answer");
		await web.submit("q2");
		await waitFor(() => texts(view()?.items ?? []).includes("a2") && view()?.busy === false, "second answer");

		const q2 = user(view()!.items, "q2");
		expect(forkAnchorOf(q2)).toEqual({ kind: "before", entryId: q2.id });
		const before = await web.forkSessionAt(original, forkAnchorOf(q2)!);
		const forked = web.currentSessionId!;
		expect(forked).not.toBe(original);
		expect(before.imagesDropped).toBe(0);
		// The text reaches the composer layer before the fork is attached, and nothing was sent for it.
		expect(log.indexOf(`draft:${forked}:q2`)).toBeGreaterThanOrEqual(0);
		expect(log.indexOf(`draft:${forked}:q2`)).toBeLessThan(log.lastIndexOf(`session:${forked}`));
		await waitFor(() => view()?.items.length === 2, "forked history");
		expect(texts(view()!.items)).toEqual(["q1", "a1"]);
		expect(view()!.busy).toBe(false);
		expect(sessions().find((s) => s.id === forked)?.forkedFrom?.sessionId).toBe(original);

		// The original keeps its full history and can be opened again.
		await web.attachTo(original);
		await waitFor(() => texts(view()?.items ?? []).includes("a2"), "original history");
		expect(texts(view()!.items)).toEqual(["q1", "a1", "q2", "a2"]);

		// An answer forks `after` it: the answer is kept and nothing is handed back.
		const a1 = view()!.items.find((item) => item.type === "assistant" && item.text === "a1")!;
		log.length = 0;
		await web.forkSessionAt(original, forkAnchorOf(a1)!);
		await waitFor(() => view()?.items.length === 2, "after-anchor history");
		expect(texts(view()!.items)).toEqual(["q1", "a1"]);
		expect(log.some((line) => line.startsWith("draft:"))).toBe(false);

		// Two quick forks make one session; the second is refused while the first is in flight.
		await web.attachTo(original);
		const count = sessions().length;
		const results = await Promise.allSettled([
			web.forkSessionAt(original, forkAnchorOf(a1)!),
			web.forkSessionAt(original, forkAnchorOf(a1)!),
		]);
		expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
		await waitFor(() => sessions().length === count + 1, "exactly one new session");
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(sessions()).toHaveLength(count + 1);

		// A refused fork changes nothing: same session, still usable. Kept last (a rejection is followed by teardown only).
		const stay = web.currentSessionId;
		const known = sessions().length;
		await expect(web.forkSessionAt(stay!, { kind: "before", entryId: 999_999 })).rejects.toThrow("FORK_POINT_INVALID:");
		expect(web.currentSessionId).toBe(stay);
		expect(web.ready).toBe(true);
		expect(sessions()).toHaveLength(known);
		await expect(web.forkSessionAt("stale", { kind: "before", entryId: 1 })).rejects.toThrow();
		expect(web.currentSessionId).toBe(stay);
	}, 60_000);
});

describe("renaming from the web connection", () => {
	let target: TestGateway;
	afterEach(async () => {
		await cleanup(target);
	});

	it("renames another session in place: no switch, same order, refusals change nothing", async () => {
		target = await makeGateway();
		const { web, log, sessions } = probe(target.wsUrl, target.serverId, await realpath(target.dir));
		await web.start();
		await web.createSession();
		const older = web.currentSessionId!;
		await web.createSession();
		const current = web.currentSessionId!;
		await waitFor(
			() => sessions().some((s) => s.id === older) && sessions().some((s) => s.id === current),
			"both listed",
		);
		const order = () => sessions().map((s) => s.id);
		const before = order();
		const opened = log.length;

		await web.renameSession(older, "  My   older\tsession ");
		await waitFor(
			() => sessions().find((s) => s.id === older && s.title === "My older session") !== undefined,
			"new title listed",
		);
		expect(web.currentSessionId).toBe(current);
		expect(order()).toEqual(before);
		expect(log.length).toBe(opened); // no session change, no draft
		expect(web.ready).toBe(true);

		await expect(web.renameSession(older, "   ")).rejects.toThrow("RENAME_INVALID:");
		await expect(web.renameSession(older, "x".repeat(81))).rejects.toThrow("RENAME_INVALID:");
		expect(sessions().find((s) => s.id === older)?.title).toBe("My older session");
		expect(web.currentSessionId).toBe(current);
	}, 60_000);
});

describe("forking a message with an image", () => {
	it("reports the image as not restored and hands back an empty draft so the composer still takes focus", async () => {
		const dir = await realpath(await mkdtemp(join(tmpdir(), "neko-web-fork-")));
		const faux = fauxProvider({ models: [{ id: "vision", input: ["text", "image"] }] });
		faux.setResponses([fauxAssistantMessage([fauxText("seen")])]);
		const gateway = await startGateway({
			storage: "memory",
			storagePath: join(dir, "neko.sqlite"),
			providers: [faux.provider],
			model: { provider: "faux", modelId: "vision" },
			socketPath: testSocketPath(dir),
			port: 0,
		});
		try {
			const { web, log, view } = probe(gateway.wsUrl!, gateway.serverId, dir);
			await web.start();
			await web.createSession();
			const original = web.currentSessionId!;
			await web.submit("", [{ name: "dot.png", mimeType: "image/png", bytes: PNG }]);
			await waitFor(() => texts(view()?.items ?? []).includes("seen") && view()?.busy === false, "answer to the image");
			const first = view()!.items.find((item) => item.type === "user")!;
			const result = await web.forkSessionAt(original, forkAnchorOf(first)!);
			expect(result.imagesDropped).toBe(1);
			expect(web.currentSessionId).not.toBe(original);
			expect(log.filter((line) => line.startsWith("draft:"))).toEqual([`draft:${web.currentSessionId}:`]);
			await waitFor(() => view()?.items.length === 0 && view()?.busy === false, "empty fork");
		} finally {
			await gateway.close().catch(() => {});
			await rm(dir, { recursive: true, force: true });
		}
	}, 60_000);
});
