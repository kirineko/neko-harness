import { createHash } from "node:crypto";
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
	LiveDoc,
	type SubmissionId,
	type TaskId,
	wrapTool,
} from "@earendil-works/pi-durable";
import { createBashTool } from "@earendil-works/pi-durable/tools";
import { expect, it, vi } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { projectChatView } from "../src/projection.ts";
import { createNekoRuntime } from "../src/runtime.ts";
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

function executionProbe(commands: string[]) {
	return defineExtension({
		name: "execution-probe",
		wraps: [
			wrapTool(createBashTool(), (inner) => ({
				...inner,
				execute: async (args) => {
					commands.push(args.command);
					return { output: [{ type: "text", text: "ok" }] };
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
