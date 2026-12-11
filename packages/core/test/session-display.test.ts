import { expect, it } from "vitest";
import { byMessage, forkSource, type SessionDisplay } from "../src/session-display.ts";

const session = (id: string, extra: Partial<SessionDisplay> = {}): SessionDisplay => ({
	id,
	title: "",
	firstPromptPreview: "",
	createdAt: 1,
	lastMessageAt: null,
	lastUsedAt: 1,
	workspaceRoot: "/w",
	...extra,
});

it("names the source of a fork from the visible sessions", () => {
	const all = [session("1", { title: "Login refactor" }), session("2", { firstPromptPreview: "first question" })];
	expect(forkSource(session("9", { forkedFrom: { sessionId: "1", entryId: 5 } }), all)).toBe("Login refactor");
	// An untitled source falls back to its first question, like the list row does.
	expect(forkSource(session("9", { forkedFrom: { sessionId: "2", entryId: 5 } }), all)).toBe("first question");
});

it("returns undefined for an archived source and for a session that is not a fork", () => {
	const all = [session("1", { title: "Login refactor" })];
	expect(forkSource(session("9", { forkedFrom: { sessionId: "404", entryId: 5 } }), all)).toBeUndefined();
	expect(forkSource(session("9"), all)).toBeUndefined();
});

it("does not let the fork marker change the message ordering", () => {
	const fork = session("3", { lastMessageAt: 10, forkedFrom: { sessionId: "1", entryId: 5 } });
	const plain = session("2", { lastMessageAt: 20 });
	expect([fork, plain].sort(byMessage).map((s) => s.id)).toEqual(["2", "3"]);
});
