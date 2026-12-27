import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { fauxAssistantMessage, fauxText, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
	type ConversationId,
	defineDoc,
	defineExtension,
	defineTool,
	LiveDoc,
	type SubmissionId,
	type TaskId,
	wrapTool,
} from "@earendil-works/pi-durable";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { obj } from "@earendil-works/pi-schema";
import { expect, it, vi } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { projectChatView } from "../src/projection.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { HistoryReader, readHistory, searchHistory } from "../src/session-history.ts";
import { TodosDoc } from "../src/todos.ts";

it("resumes generation, compaction and approval state from a Pi 1.8 SQLite backup", async () => {
	// Created by a real 1.8.0 runtime at a fixed clock. Sessions 1, 12 and 21 hold separate pending states.
	const backup = gunzipSync(await readFile(new URL("fixtures/pi-1.8-retry.sqlite.gz", import.meta.url)));
	const dir = await mkdtemp(join(tmpdir(), "neko-upgrade-"));
	const storagePath = join(dir, "neko.sqlite");
	const due = 1_700_000_060_000;
	const clock = vi.spyOn(Date, "now").mockReturnValue(due - 30_000);
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1_000_000 }] });
	const requests = vi.fn(() => fauxAssistantMessage([fauxText("resumed")]));
	faux.setResponses(Array.from({ length: 8 }, () => requests));
	const open = () =>
		createNekoRuntime({
			storagePath,
			cwd: dir,
			credentials: new InMemoryCredentialStore(),
			providers: [faux.provider],
			model: { provider: "faux", modelId: "compact" },
		});
	try {
		await writeFile(storagePath, backup);
		const runtime = await open();
		try {
			const generation = await runtime.harness.snapshot(LiveDoc, runtime.root.id, runtime.context);
			const compaction = await runtime.harness.snapshot(LiveDoc, 12 as ConversationId, runtime.context);
			const retry = { from: due, at: due, error: "503 service unavailable" };
			expect(generation?.generation?.retry).toEqual(retry);
			expect(generation?.generation?.attempt).toBe(1);
			expect(compaction?.compactions?.[0]).toMatchObject({ retry, attempt: 1 });
			const compactSession = (await runtime.getConversation(12 as ConversationId))!;
			const compactFollow = await compactSession.follow();
			const generationFollow = await runtime.root.follow();
			try {
				const view = projectChatView(generationFollow.value, "faux");
				expect(view.items).toContainEqual(expect.objectContaining({ type: "user", text: "generation backs off" }));
				expect(view.queued).toMatchObject([{ preview: "queued input", mode: "followUp" }]);
				expect(projectChatView(compactFollow.value, "faux").compaction?.active[0]?.retry).toEqual(retry);
			} finally {
				generationFollow.dispose();
				compactFollow.dispose();
			}
			expect(await runtime.harness.snapshot(TodosDoc, runtime.root.id, runtime.context)).toMatchObject({
				items: [{ text: "Keep this item" }],
			});
			const approval = (await runtime.getConversation(21 as ConversationId))!;
			expect(await approval.approvals()).toMatchObject([{ status: "pending" }]);
			expect(requests).not.toHaveBeenCalled();
		} finally {
			await runtime.close();
		}

		clock.mockReturnValue(due + 1);
		const restarted = await open();
		try {
			const compactSession = (await restarted.getConversation(12 as ConversationId))!;
			const generationFollow = await restarted.root.follow();
			try {
				await expect.poll(() => compactSession.compactionRecord()).toMatchObject({ phase: "applied" });
				await expect.poll(() => projectChatView(generationFollow.value, "faux").queued).toEqual([]);
				await expect
					.poll(() => projectChatView(generationFollow.value, "faux").items)
					.toContainEqual(expect.objectContaining({ type: "assistant", text: "resumed" }));
			} finally {
				generationFollow.dispose();
			}
			const legacy = defineDoc({ ...LiveDoc.definition, version: 3, history: "latest", fork: "initial" });
			await expect(restarted.harness.snapshot(legacy, restarted.root.id, restarted.context)).rejects.toThrow(
				"newer version 4 than 3",
			);
		} finally {
			await restarted.close();
		}
	} finally {
		clock.mockRestore();
		await rm(dir, { recursive: true, force: true });
	}
});

// Generated with 1.9.1, empty promptHome, in-memory credentials and faux/compact (codemode on).
// Complete "node -p 1" in the root, then set ask in both sessions. Submit "node -p 2" directly
// and "node -p 3" via tools.bash in the second session. Close when both tasks sleep, replace
// the built-in skills checkout prefix with an equal-length placeholder and gzip the database.
const parked = [
	{ session: 1, submission: 36, id: 39, version: "da3c1dd6-a51c-46c8-9614-2c1ac7913a21", viaCodemode: false },
	{ session: 22, submission: 44, id: 53, version: "1584b464-e1f8-40dc-a948-b8b6dbfd4f3d", viaCodemode: true },
] as const;

// Only relocate the decompressed 1.9.1 copy. The original macOS path is unavailable on
// Linux and resolves to a different drive-qualified path on Windows. Both pending
// approvals bind the physical cwd into their digest, which we verify before replacing.
function relocateParkedWorkspace(storagePath: string, cwd: string) {
	const original = "/private/tmp";
	const db = new DatabaseSync(storagePath);
	try {
		const update = db.prepare(
			"UPDATE document_revisions SET content = replace(content, ?, ?) WHERE instr(content, ?) > 0",
		);
		const replace = (from: string, to: string) =>
			update.run(JSON.stringify(from), JSON.stringify(to), JSON.stringify(from)).changes;
		expect(replace(original, cwd)).toBe(6);
		for (const command of ["node -p 2", "node -p 3"]) {
			const digest = (path: string) =>
				createHash("sha256")
					.update(JSON.stringify(["bash", command, path, null]))
					.digest("hex");
			expect(replace(digest(original), digest(cwd))).toBe(1);
		}
	} finally {
		db.close();
	}
}

it.each(["allow_once", "deny"] as const)(
	"restores Pi 1.9.1 parked tools and settles once (%s)",
	async (decision) => {
		const dir = await mkdtemp(join(tmpdir(), "neko-tools-"));
		const storagePath = join(dir, "state.sqlite");
		const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
		faux.setResponses(Array.from({ length: 10 }, () => fauxAssistantMessage("resumed")));
		const commands: string[] = [];
		const probe = executionProbe(commands);
		const open = () =>
			createNekoRuntime({
				storagePath,
				cwd: dir,
				promptHome: dir,
				credentials: new InMemoryCredentialStore(),
				providers: [faux.provider],
				extensions: [probe],
				model: { provider: "faux", modelId: "compact" },
			});
		try {
			await writeFile(
				storagePath,
				gunzipSync(await readFile(new URL("fixtures/pi-1.9.1-tools.sqlite.gz", import.meta.url))),
			);
			relocateParkedWorkspace(storagePath, await realpath(dir));
			const runtime = await open();
			try {
				for (const { session, submission, id, version, viaCodemode } of parked) {
					const target = (await runtime.getConversation(session as ConversationId))!;

					const job = await runtime.harness.submission(submission as SubmissionId, runtime.context);
					if (viaCodemode) {
						await target.waitAnswer(job!);
						expect(await target.approvals()).toMatchObject([{ id, version, viaCodemode, status: "cancelled" }]);
						const entries = await target.conversation.entries({}, 100, undefined, runtime.context);
						const result = entries.items
							.flatMap((entry) => entry.model ?? [])
							.find((message) => message.role === "toolResult" && message.toolName === "codemode");
						expect(JSON.stringify(result)).toContain(
							"The script cannot resume: it started under code mode version 2, this is 3.",
						);
						continue;
					}
					expect(await target.approvals()).toMatchObject([{ id, version, viaCodemode, status: "pending" }]);
					expect(commands).toEqual([]);
					await target.decideApproval({ id, version, decision });
					await target.waitAnswer(job!);
				}
			} finally {
				await runtime.close();
			}
			const expected = decision === "allow_once" ? ["node -p 2"] : [];
			expect(commands).toEqual(expected);
			const restarted = await open();
			try {
				for (const { session, id, viaCodemode } of parked) {
					const target = (await restarted.getConversation(session as ConversationId))!;
					expect((await target.conversation.agent(restarted.context)).tools.map((t) => t.name)).toEqual(
						expect.arrayContaining(["search_history", "read_history"]),
					);
					expect(await target.approvals()).toMatchObject([
						{ id, status: viaCodemode ? "cancelled" : decision === "allow_once" ? "allowed" : "denied" },
					]);
				}
				if (decision === "allow_once") {
					for (const ch of ["a", "b"]) await restarted.waitAnswer(await restarted.submit(ch.repeat(90000)));
					await restarted.root.compact();
					await expect.poll(() => restarted.root.compactionRecord()).toMatchObject({ phase: "applied" });
					const fork = await restarted.forkConversation(restarted.root.id);
					await fork.waitAnswer(await fork.submit("continue"));
				}
			} finally {
				await restarted.close();
			}
			expect(commands).toEqual(expected);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	},
	20000,
);

// Generated with 1.10.0 in /private/tmp/neko-pi110, empty promptHome, ask mode and faux/compact (codemode on).
// Four sessions wait on an approval: bash "node -p 2"; a script that ran "node -p 1" and asks for "node -p 3";
// write "@notes.txt", which 1.10.0 resolved to notes.txt; and write "kept.txt". The built-in skills checkout
// prefix is replaced by an equal-length placeholder.
const parkedOn110 = {
	bash: { session: 1, submission: 13, id: 18, version: "ab0428ac-5c6d-4985-80f2-5b3d9c8b6b39" },
	codemode: { session: 19, submission: 29, id: 44, version: "b905bd97-4126-46df-bb31-2b077ea8bae3" },
	atPath: { session: 45, submission: 55, id: 60, version: "bbed7d66-c1a0-4dfa-86f1-5bf991bab42d" },
	kept: { session: 61, submission: 71, id: 76, version: "bf5cff33-aa21-484d-befc-b4da628cb4cb" },
} as const;

// Same relocation as above. Approvals bind the physical cwd or target into their digest, checked before replacing;
// the "@notes.txt" one moves too, so that only the changed path semantics can refuse it.
function relocateApprovals(storagePath: string, cwd: string, version: "110" | "111") {
	const original = version === "110" ? "/private/tmp/neko-pi110" : "/private/tmp/neko-pi111-Q7zfjM";
	const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
	const bash = (command: string, path: string) => sha256(JSON.stringify(["bash", command, path, null]));
	const write = (target: string) => sha256(JSON.stringify(["write", target, sha256("from 1.10")]));
	const db = new DatabaseSync(storagePath);
	try {
		const update = db.prepare(
			"UPDATE document_revisions SET content = replace(content, ?, ?) WHERE instr(content, ?) > 0",
		);
		const replace = (from: string, to: string) =>
			update.run(JSON.stringify(from), JSON.stringify(to), JSON.stringify(from)).changes;
		expect(replace(original, cwd)).toBeGreaterThan(0);
		const commands = version === "110" ? [2, 3] : [1, 2, 3, 4];
		for (const command of commands.map((n) => "node -p " + n))
			expect(replace(bash(command, original), bash(command, cwd))).toBe(command === "node -p 1" ? 2 : 1);
		if (version === "111") return;
		for (const name of ["notes.txt", "kept.txt"])
			expect(replace(write(`${original}/${name}`), write(join(cwd, name)))).toBe(1);
	} finally {
		db.close();
	}
}

it("decides approvals parked by Pi 1.10.0 once, and refuses one whose path now means another file", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-110-"));
	const cwd = await realpath(dir);
	const storagePath = join(dir, "state.sqlite");
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
	faux.setResponses(Array.from({ length: 10 }, () => fauxAssistantMessage("resumed")));
	const commands: string[] = [];
	const open = () =>
		createNekoRuntime({
			storagePath,
			cwd,
			promptHome: cwd,
			credentials: new InMemoryCredentialStore(),
			providers: [faux.provider],
			extensions: [executionProbe(commands)],
			model: { provider: "faux", modelId: "compact" },
			// The mode the fixture was made in; it is configuration, so the database does not carry it.
			permissionSettings: { defaultMode: "ask" },
		});
	try {
		await writeFile(
			storagePath,
			gunzipSync(await readFile(new URL("fixtures/pi-1.10.0-approvals.sqlite.gz", import.meta.url))),
		);
		relocateApprovals(storagePath, cwd, "110");
		let runtime = await open();
		try {
			for (const { session, id, version } of Object.values(parkedOn110)) {
				const target = (await runtime.getConversation(session as ConversationId))!;
				expect(await target.approvals()).toContainEqual(expect.objectContaining({ id, version, status: "pending" }));
			}
			await runtime.close();
			expect(commands).toEqual([]);
			runtime = await open();
			const results: Record<string, string> = {};
			for (const [name, { session, submission, id, version }] of Object.entries(parkedOn110)) {
				const target = (await runtime.getConversation(session as ConversationId))!;
				await target.decideApproval({ id, version, decision: "allow_once" });
				await target.waitAnswer((await runtime.harness.submission(submission as SubmissionId, runtime.context))!);
				const entries = await target.conversation.entries({}, 100, undefined, runtime.context);
				results[name] = JSON.stringify(
					entries.items.flatMap((entry) => entry.model ?? []).filter((message) => message.role === "toolResult"),
				);
			}
			// "node -p 1" ran under 1.10.0 and must come from the journal.
			expect(commands).toEqual(["node -p 2", "node -p 3"]);
			expect(results.codemode).toContain("Script completed");
			expect(results.atPath).toContain("Approval operation changed");
			expect(existsSync(join(cwd, "notes.txt"))).toBe(false);
			expect(existsSync(join(cwd, "@notes.txt"))).toBe(false);
			expect(await readFile(join(cwd, "kept.txt"), "utf8")).toBe("from 1.10");
		} finally {
			await runtime.close();
		}
		runtime = await open();
		await runtime.close();
		expect(commands).toEqual(["node -p 2", "node -p 3"]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 30_000);

function executionProbe(commands: string[]) {
	return defineExtension({
		name: "execution-probe",
		wraps: [
			wrapTool(createBashTool(), (inner) => ({
				...inner,
				execute: async (args) => {
					commands.push(args.command);
					return {
						output: [{ type: "text", text: "ok" }],
						structuredOutput: { output: "ok", truncated: false, exitCode: 0 },
					};
				},
			})),
		],
	});
}

it.each(["allow_once", "deny"] as const)(
	"resumes a current Codemode approval after restart (%s)",
	async (decision) => {
		const dir = await mkdtemp(join(tmpdir(), "neko-resume-"));
		const commands: string[] = [];
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("codemode", { code: 'return await tools.bash({command:"node -p 4"});' })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);
		const open = () =>
			createNekoRuntime({
				storagePath: join(dir, "state.sqlite"),
				cwd: dir,
				promptHome: dir,
				credentials: new InMemoryCredentialStore(),
				providers: [faux.provider],
				extensions: [executionProbe(commands)],
				model: { provider: "faux", modelId: "faux-1" },
				codemodeSettings: { mode: "on" },
				permissionSettings: { defaultMode: "ask" },
			});
		let runtime = await open();
		try {
			const job = await runtime.submit("nested");
			await expect
				.poll(async () => (await runtime.root.approvals())[0], { timeout: 5000 })
				.toMatchObject({ status: "pending", viaCodemode: true });
			const { id, version } = (await runtime.root.approvals())[0]!;
			await expect
				.poll(async () => (await runtime.harness.getTask(id as TaskId, runtime.context))?.state.status)
				.toBe("sleeping");
			await runtime.close();
			runtime = await open();
			expect(await runtime.root.approvals()).toMatchObject([{ id, version, status: "pending" }]);
			expect(commands).toEqual([]);
			await runtime.root.decideApproval({ id, version, decision });
			await runtime.waitAnswer((await runtime.harness.submission(job.id, runtime.context))!);
			expect(commands).toEqual(decision === "allow_once" ? ["node -p 4"] : []);
		} finally {
			await runtime.close();
			await rm(dir, { recursive: true, force: true });
		}
	},
	20000,
);

it("recovers original IDs and pruned evidence through two compactions, restart and fork", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-history-"));
	const storagePath = join(dir, "state.sqlite");
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
	const failed = vi.fn(async () => ({ isError: true, output: [fauxText(`ENOENT ${"q".repeat(40000)}`)] }));
	const probe = defineExtension({
		name: "history-probe",
		tools: [defineTool({ name: "fail_probe", description: "fixture", parameters: obj({}), execute: failed })],
	});
	const open = () =>
		createNekoRuntime({
			storagePath,
			cwd: dir,
			promptHome: dir,
			credentials: new InMemoryCredentialStore(),
			providers: [faux.provider],
			extensions: [probe],
			model: { provider: "faux", modelId: "compact" },
			contextSettings: {
				pruning: { enabled: true, triggerPercent: 1, keepRecent: 0, minSavePercent: 1, minChars: 1000 },
			},
		});
	try {
		await writeFile(
			storagePath,
			gunzipSync(await readFile(new URL("fixtures/pi-1.9.1-tools.sqlite.gz", import.meta.url))),
		);
		relocateParkedWorkspace(storagePath, await realpath(dir));
		faux.setResponses(Array.from({ length: 20 }, () => fauxAssistantMessage("ok")));
		const runtime = await open();
		let toolId: number, originalId: number;
		try {
			const pending = parked[0]!;
			const other = parked[1]!;
			const sibling = (await runtime.getConversation(other.session as ConversationId))!;
			await sibling.waitAnswer((await runtime.harness.submission(other.submission as SubmissionId, runtime.context))!);
			await runtime.root.decideApproval({ id: pending.id, version: pending.version, decision: "deny" });
			await runtime.waitAnswer(
				(await runtime.harness.submission(pending.submission as SubmissionId, runtime.context))!,
			);
			faux.setResponses([
				fauxAssistantMessage([fauxToolCall("fail_probe", {})], { stopReason: "toolUse" }),
				...Array.from({ length: 20 }, () => fauxAssistantMessage("ok")),
			]);
			await runtime.waitAnswer(await runtime.submit("Use Redis"));
			await runtime.waitAnswer(await runtime.submit("Correction: SQLite only"));
			const reader = new HistoryReader(runtime.conversation, runtime.context);
			originalId = (await searchHistory(reader, { query: "Use Redis" })).history[0]!.entryId;
			toolId = (await searchHistory(reader, { query: "ENOENT", role: "tool" })).history[0]!.entryId;
			await expect
				.poll(async () =>
					(await runtime.conversation.context(runtime.context)).entries.some((e) =>
						e.edits?.some((edit) => edit.target === toolId),
					),
				)
				.toBe(true);
			for (let round = 0; round < 2; round++) {
				for (const ch of ["a", "b"]) await runtime.waitAnswer(await runtime.submit(ch.repeat(90000)));
				const last = await runtime.root.compactionRecord();
				await runtime.root.compact();
				await expect
					.poll(async () => {
						const current = await runtime.root.compactionRecord();
						return current?.taskId !== last?.taskId && current?.phase === "applied";
					})
					.toBe(true);
			}
		} finally {
			await runtime.close();
		}
		const restarted = await open();
		try {
			const fork = await restarted.forkConversation(restarted.root.id);
			const reader = new HistoryReader(fork.conversation, restarted.context);
			expect(await reader.lookup(12)).toMatchObject({ text: "completed" });
			expect(await reader.lookup(originalId)).toMatchObject({ role: "user", text: "Use Redis" });
			expect((await searchHistory(reader, { query: "SQLite only" })).history).toHaveLength(1);
			expect(await reader.lookup(toolId)).toBeUndefined();
			expect((await readHistory(reader, { entryId: toolId, role: "tool", limit: 6 })).history[0]).toMatchObject({
				text: "ENOENT",
				isError: true,
			});
			faux.setResponses([
				fauxAssistantMessage([fauxToolCall("read_history", { entryId: toolId, role: "tool", limit: 6 })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("checked"),
			]);
			await fork.waitAnswer(await fork.submit("Check the earlier error"));
			const entries = await fork.conversation.entries({}, 10, undefined, restarted.context);
			expect(
				entries.items.some(
					(e) =>
						e.model?.[0]?.role === "toolResult" &&
						e.model[0].toolName === "read_history" &&
						JSON.stringify(e.model[0].content).includes("ENOENT"),
				),
			).toBe(true);
			expect(failed).toHaveBeenCalledTimes(1);
		} finally {
			await restarted.close();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}, 30000);

// Pi 1.11.0 fixture: Date.now fixed at 1700000000000, empty promptHome and in-memory credentials,
// faux/compact (1M context), ask mode, Codemode on. Session 1 asks for node -p 2. In 19 and 47,
// scripts with timeout_ms 30000 ran node -p 1 once and await approval for node -p 3 and 4.
// In 74, two 90k character turns followed by manual compact and a faux 503 parked a 60s retry.
// Close, replace the checkout prefix with an equal-length placeholder, then gzip the SQLite file.
const fixture111 = new URL("fixtures/pi-1.11.0.sqlite.gz", import.meta.url);

it.each([false, true])(
	"resumes Pi 1.11 approvals and compaction at their original deadlines (expired=%s)",
	async (expired) => {
		const dir = await mkdtemp(join(tmpdir(), "neko-111-"));
		const cwd = await realpath(dir);
		const storagePath = join(dir, "state.sqlite");
		const commands: string[] = [];
		const start = 1700000000000;
		const clock = vi.spyOn(Date, "now").mockReturnValue(start + (expired ? 30001 : 10000));
		const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1000000 }] });
		const budgets: unknown[] = [];
		const open = () =>
			createNekoRuntime({
				storagePath,
				cwd,
				promptHome: cwd,
				credentials: new InMemoryCredentialStore(),
				providers: [faux.provider],
				extensions: [executionProbe(commands)],
				model: { provider: "faux", modelId: "compact" },
				permissionSettings: { defaultMode: "ask" },
			});
		try {
			await writeFile(storagePath, gunzipSync(await readFile(fixture111)));
			relocateApprovals(storagePath, cwd, "111");
			faux.setResponses(Array.from({ length: 8 }, () => fauxAssistantMessage("resumed")));
			const runtime = await open();
			try {
				expect(
					(await runtime.harness.snapshot(LiveDoc, 74 as ConversationId, runtime.context))?.compactions?.[0]?.retry?.at,
				).toBe(start + 60000);
				for (const [session, submission] of [
					[1, 13],
					[19, 29],
					[47, 57],
				] as const) {
					const target = (await runtime.getConversation(session as ConversationId))!;
					if (expired && session !== 1) {
						await expect.poll(async () => (await target.approvals()).at(-1)?.status).toBe("cancelled");
					} else {
						const approval = (await target.approvals()).at(-1)!;
						expect(approval.status).toBe("pending");
						await target.decideApproval({
							id: approval.id,
							version: approval.version,
							decision: session === 47 ? "deny" : "allow_once",
						});
					}
					await target.waitAnswer((await runtime.harness.submission(submission as SubmissionId, runtime.context))!);
				}
				expect(commands).toEqual(expired ? ["node -p 2"] : ["node -p 2", "node -p 3"]);
			} finally {
				await runtime.close();
			}
			clock.mockReturnValue(start + 60001);
			faux.setResponses([
				(_, opts) => {
					budgets.push(opts?.maxTokens);
					return fauxAssistantMessage("summary");
				},
			]);
			const restarted = await open();
			try {
				const session = (await restarted.getConversation(74 as ConversationId))!;
				await expect.poll(() => session.compactionRecord()).toMatchObject({ phase: "applied" });
				expect(budgets).toEqual([undefined]);
			} finally {
				await restarted.close();
			}
		} finally {
			clock.mockRestore();
			await rm(dir, { recursive: true, force: true });
		}
	},
	30000,
);
