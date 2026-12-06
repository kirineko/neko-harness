import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { afterEach, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { createNekoRuntime } from "../src/runtime.ts";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "neko-sqlite-v3-"));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (dirs.length > 0) {
		await rm(dirs.pop()!, { recursive: true, force: true });
	}
});

/** Rewrite a v3 SQLite database back to authentic Pi 1.7.0 schema v2 (JSON-quoted indexed strings). */
function rewriteToV2Schema(dbPath: string): void {
	const db = new DatabaseSync(dbPath);
	try {
		db.exec("BEGIN IMMEDIATE");
		db.exec("UPDATE tasks SET kind = json_quote(kind)");
		db.exec("UPDATE submissions SET request_id = json_quote(request_id) WHERE request_id IS NOT NULL");
		db.exec("UPDATE documents SET kind = json_quote(kind), key_value = json_quote(key_value)");
		db.exec("UPDATE durable_schema SET version = 2");
		db.exec("COMMIT");
	} finally {
		db.close();
	}
}

it("migrates a Pi 1.7.0 schema v2 SQLite store in-place to v3, preserves sessions, and gives actionable errors on blocked or newer schemas", async () => {
	const dir = await tempDir();
	const dbPath = join(dir, "state.sqlite");
	const credPath = join(dir, "credentials.json");
	const promptHome = join(dir, "empty-home");

	const faux1 = fauxProvider();
	faux1.setResponses([fauxAssistantMessage([fauxText("seed reply")])]);
	const seedRt = await createNekoRuntime({
		storagePath: dbPath,
		credentialsPath: credPath,
		promptHome,
		cwd: dir,
		providers: [faux1.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	const seededConv = await seedRt.createConversation({ cwd: dir });
	const sub1 = await seededConv.submit("hello before upgrade");
	expect((await sub1.wait(seedRt.context)).status).toBe("done");
	await seedRt.close();

	// Downgrade to authentic Pi 1.7.0 schema v2 (JSON-quoted indexed string columns).
	rewriteToV2Schema(dbPath);
	const badCopy = join(dir, "bad-v2.sqlite");
	const newerCopy = join(dir, "newer.sqlite");
	await copyFile(dbPath, badCopy);
	await copyFile(dbPath, newerCopy);

	// 1. Happy path: v2 opens cleanly under Pi 1.8.0, migrates to v3 with plain text indexed strings, and continues chatting.
	const faux2 = fauxProvider();
	faux2.setResponses([fauxAssistantMessage([fauxText("post-upgrade reply")])]);
	const upgradedRt = await createNekoRuntime({
		storagePath: dbPath,
		credentialsPath: credPath,
		promptHome,
		cwd: dir,
		providers: [faux2.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		const conv = await upgradedRt.getConversation(seededConv.id);
		expect(conv).toBeDefined();
		const sub2 = await conv!.submit("hello after upgrade");
		expect((await sub2.wait(upgradedRt.context)).status).toBe("done");
	} finally {
		await upgradedRt.close();
	}

	const checkDb = new DatabaseSync(dbPath, { readOnly: true });
	try {
		const ver = checkDb.prepare("SELECT version FROM durable_schema").get() as { version: number };
		const taskKinds = checkDb.prepare("SELECT kind FROM tasks").all() as { kind: string }[];
		expect(ver.version).toBe(3);
		expect(taskKinds.length).toBeGreaterThan(0);
		expect(taskKinds.every((row) => !row.kind.startsWith('"'))).toBe(true);
	} finally {
		checkDb.close();
	}

	// 2. Blocked migration: a v2 row carrying an escaped lone surrogate fails with an actionable message naming storagePath and rolls back cleanly.
	const corruptDb = new DatabaseSync(badCopy);
	try {
		corruptDb.exec(`UPDATE submissions SET request_id = '"bad\\ud800id"' WHERE request_id IS NOT NULL`);
	} finally {
		corruptDb.close();
	}
	await expect(
		createNekoRuntime({
			storagePath: badCopy,
			credentialsPath: credPath,
			promptHome,
			cwd: dir,
			providers: [faux2.provider],
			model: { provider: "faux", modelId: "faux-1" },
		}),
	).rejects.toThrow(new RegExp(`SQLite 存储迁移失败.*${badCopy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

	const afterFailedDb = new DatabaseSync(badCopy, { readOnly: true });
	try {
		const ver = afterFailedDb.prepare("SELECT version FROM durable_schema").get() as { version: number };
		expect(ver.version).toBe(2);
	} finally {
		afterFailedDb.close();
	}

	// 3. Newer schema version gives an actionable upgrade message naming storagePath.
	const futureDb = new DatabaseSync(newerCopy);
	try {
		futureDb.exec("UPDATE durable_schema SET version = 99");
	} finally {
		futureDb.close();
	}
	await expect(
		createNekoRuntime({
			storagePath: newerCopy,
			credentialsPath: credPath,
			promptHome,
			cwd: dir,
			providers: [faux2.provider],
			model: { provider: "faux", modelId: "faux-1" },
		}),
	).rejects.toThrow(new RegExp(`SQLite 存储版本过新.*${newerCopy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
});
