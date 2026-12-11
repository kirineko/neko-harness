import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { fauxAssistantMessage, fauxText, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { type ConversationId, defineDoc, LiveDoc } from "@earendil-works/pi-durable";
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
