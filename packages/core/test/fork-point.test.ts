import type { Message } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { FORK_POINT_INVALID, type ForkEntry, resolveForkPoint } from "../src/fork-point.ts";
import type { InputData } from "../src/input.ts";

let next = 10;

// Ids are global, so a conversation's own ids are not contiguous.
const id = () => {
	next += 3;
	return next;
};

const input = (text: string, extra: Partial<InputData> = {}): ForkEntry => ({
	id: id(),
	kind: "app.neko.input",
	model: [{ role: "user", content: text, timestamp: 0 }],
	data: { at: 0, prompt: text, images: [], ...extra },
});

const assistant = (stopReason: string, calls: string[] = []): ForkEntry => ({
	id: id(),
	kind: "pi.assistant",
	model: [
		{
			role: "assistant",
			content: [
				{ type: "text", text: "answer" },
				...calls.map((c) => ({ type: "toolCall", id: c, name: "bash", arguments: {} })),
			],
			stopReason,
		} as unknown as Message,
	],
});

const result = (callId: string): ForkEntry => ({
	id: id(),
	kind: "pi.tool-result",
	model: [{ role: "toolResult", toolCallId: callId, toolName: "bash", content: [], isError: false, timestamp: 0 }],
});

/** Newest first through `anchor`, the order of the scan the runtime performs. */
const through = (entries: ForkEntry[], anchor: ForkEntry) => entries.slice(0, entries.indexOf(anchor) + 1).reverse();

const q1 = input("first");
const a1 = assistant("stop");
const q2 = input("second");
const a2 = assistant("toolUse", ["c1", "c2"]);
const r1 = result("c1");
const r2 = result("c2");
const steer = input("also this");
const a3 = assistant("stop");
const history = [q1, a1, q2, a2, r1, r2, steer, a3];

it("keeps everything through a finished answer for an after anchor", () => {
	expect(resolveForkPoint({ kind: "after", entryId: a1.id }, through(history, a1))).toEqual({ at: a1.id });
	expect(resolveForkPoint({ kind: "after", entryId: a3.id }, through(history, a3))).toEqual({ at: a3.id });
});

it("stops before a user message and returns its text for a before anchor", () => {
	expect(resolveForkPoint({ kind: "before", entryId: q2.id }, through(history, q2))).toEqual({
		at: a1.id,
		restored: { text: "second", images: 0 },
	});
});

it("takes the previous entry of the conversation, not entryId - 1", () => {
	const point = resolveForkPoint({ kind: "before", entryId: q2.id }, through(history, q2));
	expect(point.at).not.toBe(q2.id - 1);
	expect(point.at).toBe(a1.id);
});

it("cuts after the complete tool round for a steer message inserted behind it", () => {
	const point = resolveForkPoint({ kind: "before", entryId: steer.id }, through(history, steer));
	expect(point).toEqual({ at: r2.id, restored: { text: "also this", images: 0 } });
});

it("rejects an anchor that is not the newest entry of the scan or does not exist", () => {
	expect(() => resolveForkPoint({ kind: "before", entryId: q2.id }, through(history, a2))).toThrow(FORK_POINT_INVALID);
	expect(() => resolveForkPoint({ kind: "after", entryId: 999_999 }, through(history, a3))).toThrow(FORK_POINT_INVALID);
	expect(() => resolveForkPoint({ kind: "after", entryId: 1 }, [])).toThrow(FORK_POINT_INVALID);
});

it("rejects a before anchor that is not typed user input", () => {
	const report = input("job done", { jobReport: { jobId: "j1", status: "done", exitCode: 0 } });
	const decision = input("approved", { planDecision: { version: "1", kind: "approve", title: "t" } });
	const round = input("child", { subagentRoundId: 4 });
	for (const entry of [report, decision, round, a1, r1])
		expect(() => resolveForkPoint({ kind: "before", entryId: entry.id }, through([q1, entry], entry))).toThrow(
			FORK_POINT_INVALID,
		);
});

it("rejects an after anchor that is not a normally finished answer", () => {
	for (const reason of ["toolUse", "aborted", "error", "length"]) {
		const answer = assistant(reason);
		expect(() => resolveForkPoint({ kind: "after", entryId: answer.id }, through([q1, answer], answer))).toThrow(
			FORK_POINT_INVALID,
		);
	}
	expect(() => resolveForkPoint({ kind: "after", entryId: q1.id }, through([q1], q1))).toThrow(FORK_POINT_INVALID);
});

it("rejects a point that leaves a toolUse answer without its result", () => {
	const lone = assistant("toolUse", ["c9"]);
	const done = assistant("stop");
	const blocked = [q1, lone, r1, done]; // r1 answers c1, not c9
	expect(() => resolveForkPoint({ kind: "after", entryId: done.id }, through(blocked, done))).toThrow(
		FORK_POINT_INVALID,
	);
	const later = input("next");
	expect(() => resolveForkPoint({ kind: "before", entryId: later.id }, through([...blocked, later], later))).toThrow(
		FORK_POINT_INVALID,
	);
});

it("lets the orphan calls of an interrupted answer stay out of the way of later forks", () => {
	const interrupted = assistant("aborted", ["never-ran"]);
	const later = input("try again");
	const reply = assistant("stop");
	const entries = [q1, interrupted, later, reply];
	expect(resolveForkPoint({ kind: "after", entryId: reply.id }, through(entries, reply))).toEqual({ at: reply.id });
	expect(resolveForkPoint({ kind: "before", entryId: later.id }, through(entries, later)).at).toBe(interrupted.id);
});

it("degrades to an empty copy when no user input precedes a before anchor", () => {
	expect(resolveForkPoint({ kind: "before", entryId: q1.id }, [q1])).toEqual({
		at: undefined,
		restored: { text: "first", images: 0 },
	});
	const reset: ForkEntry = { id: id(), kind: "pi.reset" };
	const first = input("hello");
	expect(resolveForkPoint({ kind: "before", entryId: first.id }, through([reset, first], first)).at).toBeUndefined();
	// A job report before the first message is not a user input either.
	const report = input("job", { jobReport: { jobId: "j", status: "done", exitCode: 0 } });
	const second = input("hi");
	expect(
		resolveForkPoint({ kind: "before", entryId: second.id }, through([report, second], second)).at,
	).toBeUndefined();
});

it("restores a skill call, counts images and keeps an image-only message as empty text", () => {
	const skill = input("<skill>", { skill: { name: "pdf", location: "/x", body: "b", args: "a.pdf" } });
	expect(resolveForkPoint({ kind: "before", entryId: skill.id }, through([q1, a1, skill], skill)).restored).toEqual({
		text: "/skill:pdf a.pdf",
		images: 0,
	});
	const pic: ForkEntry = {
		id: id(),
		kind: "app.neko.input",
		model: [{ role: "user", content: [{ type: "image", data: "AAAA", mimeType: "image/png" }], timestamp: 0 }],
		data: {
			at: 0,
			prompt: "",
			images: [{ name: "a.png", mimeType: "image/png", width: 1, height: 1, bytes: 4, contentIndex: 0 }],
		},
	};
	expect(resolveForkPoint({ kind: "before", entryId: pic.id }, through([q1, a1, pic], pic)).restored).toEqual({
		text: "",
		images: 1,
	});
});
