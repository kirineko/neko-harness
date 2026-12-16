import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { InboxDoc, LiveDoc, ProviderDoc, UsageDoc } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { jobLogsDirForStorage } from "../src/job-logs.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { SessionMetadataDoc } from "../src/session-metadata.ts";
import { planPurge, SessionStorage } from "../src/session-storage.ts";
import { purgeClosedStore } from "../src/storage-maintenance.ts";
import { checkStorageSchema } from "../src/storage-schema.ts";
import { fileSizes, scanUsage, vacuumClosedStore } from "../src/storage-usage.ts";
import { listDelegations } from "../src/subagents.ts";

async function sample(dir: string) {
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Find evidence" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Private evidence"),
		fauxAssistantMessage("Root result"),
		fauxAssistantMessage("Branch result"),
	]);
	const options = {
		storagePath: join(dir, "custom.sqlite"),
		cwd: dir,
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	};
	const runtime = await createNekoRuntime(options);
	try {
		const root = runtime.root.id;
		await runtime.renameConversation(root, "Root fixture");
		expect(await runtime.waitAnswer(await runtime.submit("Investigate"))).toMatchObject({ text: "Root result" });
		const branch = await runtime.forkConversation(root);
		expect(await branch.waitAnswer(await branch.submit("Continue"))).toMatchObject({ text: "Branch result" });
		const leaf = await runtime.forkConversation(branch.id);
		const other = await runtime.createConversation();
		await runtime.archiveConversation(branch.id);
		await runtime.setCodemodeMode("on");
		return { options, root, branch: branch.id, leaf: leaf.id, other: other.id, faux };
	} finally {
		await runtime.close();
	}
}

it("reopens a custom SQLite store with archived ancestry and owned history", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, root, branch, leaf } = await sample(dir);
	const db = new DatabaseSync(options.storagePath, { readOnly: true });
	try {
		checkStorageSchema(db);
		expect(
			JSON.parse(String(db.prepare("select record from conversations where id=?").get(branch)?.record)).parent
				.conversationId,
		).toBe(root);
	} finally {
		db.close();
	}
	const runtime = await createNekoRuntime(options);
	try {
		expect(await runtime.getConversation(branch)).toBeUndefined();
		expect((await runtime.listConversations()).find((x) => x.id === leaf)?.forkedFrom?.sessionId).toBe(String(branch));
		expect((await runtime.codemodeSettings()).effective.mode).toBe("on");
		expect(await listDelegations(runtime.harness, root, runtime.context)).toMatchObject([
			{ status: "completed", report: "Private evidence" },
		]);
		const view = await runtime.follow(leaf);
		try {
			const history = JSON.stringify(view.value.entries);
			expect(history).toContain("Root result");
			expect(history).toContain("Branch result");
		} finally {
			view.dispose();
		}
	} finally {
		await runtime.close();
	}
}, 30000);

it("rejects a different schema before maintenance", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options } = await sample(dir);
	const db = new DatabaseSync(options.storagePath);
	try {
		db.exec("UPDATE durable_schema SET version=4");
		expect(() => checkStorageSchema(db)).toThrow("STORAGE_UNSUPPORTED");
		db.exec("UPDATE durable_schema SET version=3; ALTER TABLE tasks ADD COLUMN extra TEXT");
		expect(() => checkStorageSchema(db)).toThrow("STORAGE_UNSUPPORTED");
	} finally {
		db.close();
	}
});

it("replaces a cleared root without exposing its id or losing global settings", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, root, branch, leaf, other, faux } = await sample(dir);
	const { revision } = await scanUsage(options.storagePath);
	expect(() => purgeClosedStore(options.storagePath, [root], revision)).toThrow("STORAGE_DEPENDENCY");
	purgeClosedStore(options.storagePath, [root, branch, leaf], revision);
	const db = new DatabaseSync(options.storagePath, { readOnly: true });
	try {
		const revision = db.prepare(`SELECT r.version, r.content FROM document_revisions r
			JOIN documents d ON d.id=r.document_id WHERE d.owner_id=1 AND d.kind=? AND r.kind='base'`);
		for (const { definition } of [InboxDoc, LiveDoc, ProviderDoc, UsageDoc, SessionMetadataDoc]) {
			const row = revision.get(definition.kind)!;
			expect(row.version, definition.kind).toBe(definition.version);
			if (definition === LiveDoc.definition) expect(JSON.parse(String(row.content))).toEqual(definition.initial());
		}
	} finally {
		db.close();
	}
	faux.setResponses([fauxAssistantMessage("Fresh"), fauxAssistantMessage("Survived")]);
	const runtime = await createNekoRuntime(options);
	const replacement = runtime.root.id;
	try {
		expect(replacement).toBeGreaterThan(other);
		expect(runtime.conversation.id).toBe(replacement);
		expect(await runtime.getConversation(root)).toBeUndefined();
		await expect(runtime.follow(root)).rejects.toThrow();
		await expect(runtime.forkConversation(root)).rejects.toThrow();
		expect((await runtime.listConversations()).map((x) => x.id)).toEqual([other]);
		expect((await runtime.codemodeSettings()).effective.mode).toBe("on");
		expect(await runtime.waitAnswer(await runtime.submit("New default"))).toMatchObject({ text: "Fresh" });
		const session = (await runtime.getConversation(other))!;
		expect(await session.waitAnswer(await session.submit("Continue"))).toMatchObject({ text: "Survived" });
		expect((await runtime.forkConversation(other)).id).toBeGreaterThan(replacement);
	} finally {
		await runtime.close();
	}
	const again = await createNekoRuntime(options);
	try {
		expect(again.root.id).toBe(replacement);
		expect((await again.listConversations()).some((x) => x.id === replacement)).toBe(true);
	} finally {
		await again.close();
	}
});

it("counts serialized entries once and attributes child output to the owner", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, root, leaf } = await sample(dir);
	const db = new DatabaseSync(options.storagePath);
	try {
		db.exec(
			"PRAGMA journal_mode=WAL; CREATE TABLE scratch(x); INSERT INTO scratch VALUES(zeroblob(65536)); DROP TABLE scratch",
		);
		expect(fileSizes(options.storagePath).wal).toBeGreaterThan(0);
		const { rows, free } = await scanUsage(options.storagePath);
		expect(free).toBeGreaterThan(0);
		expect(rows).toHaveLength(4);
		const bytes = (id: number) => rows.find((r) => r.id === id)!.bytes;
		expect(bytes(root)).toBeGreaterThan(bytes(leaf));
		const total = () => rows.reduce((s, r) => s + r.bytes, 0);
		db.exec(
			"UPDATE document_revisions SET content=json_object('mode','only') WHERE document_id IN (SELECT id FROM documents WHERE kind='app.neko.codemode-settings')",
		);
		db.exec(
			"UPDATE entries SET record=record||' ' WHERE conversation_id IN (SELECT id FROM conversations WHERE owner_conversation_id=1)",
		);
		const diff = db.prepare("SELECT changes() n").get()!.n;
		expect(diff).toBeGreaterThan(0);
		const after = await scanUsage(options.storagePath);
		expect(after.rows.find((r) => r.id === root)!.bytes - bytes(root)).toBe(diff);
		expect(after.rows.reduce((s, r) => s + r.bytes, 0) - total()).toBe(diff);
	} finally {
		db.close();
	}
});

it("groups empty and removed directories without registering them, shares scans, pages and orders", async ({
	onTestFinished,
}) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, root, branch } = await sample(dir);
	const runtime = await createNekoRuntime(options);
	try {
		const empty = await runtime.addWorkspace(mkdtempSync(join(dir, "empty")));
		const hidden = await runtime.addWorkspace(mkdtempSync(join(dir, "hidden")));
		await runtime.createConversation({ cwd: hidden.path });
		await runtime.removeWorkspace(hidden.path);
		rmSync(hidden.path, { recursive: true });
		for (let i = 0; i < 48; i++) await runtime.createConversation();
		const storage = new SessionStorage(runtime, options.storagePath);
		const first = storage.refresh();
		expect(storage.refresh()).toBe(first);
		const { summary } = await first;
		expect(summary.groups).toContainEqual(expect.objectContaining({ path: empty.path, count: 0 }));
		expect(summary.groups).toContainEqual(
			expect.objectContaining({ path: hidden.path, removed: true, missing: true, count: 1 }),
		);
		expect(summary.groups[0]?.archived).toBe(1);
		expect(storage.list(summary.revision, { offset: 50 }).items).toHaveLength(3);
		const everything = [
			...storage.list(summary.revision, {}).items,
			...storage.list(summary.revision, { offset: 50 }).items,
		];
		expect(Object.fromEntries(everything.filter((x) => x.forks).map((x) => [x.id, x.forks]))).toEqual({
			[root]: 1,
			[branch]: 1,
		});
		expect(storage.list(summary.revision, { search: "Root fixture" }).total).toBeGreaterThan(0);
		expect(storage.list(summary.revision, { order: "activity" }).items[0]?.activity).toBeGreaterThan(0);
		expect(await runtime.listWorkspaces()).not.toContainEqual(hidden);
	} finally {
		await runtime.close();
	}
});

it("discards an invalidated in-flight scan without disturbing the next refresh", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const storagePath = join(dir, "sample.db");
	const runtime = await createNekoRuntime({ storagePath, cwd: dir, credentials: new InMemoryCredentialStore() });
	try {
		const storage = new SessionStorage(runtime, storagePath);
		const old = storage.refresh();
		storage.invalidate();
		const current = storage.refresh();
		expect(storage.refresh()).toBe(current);
		const [, { summary }] = await Promise.all([expect(old).rejects.toThrow("STORAGE_STALE"), current]);
		expect(storage.list(summary.revision, {}).total).toBe(1);
	} finally {
		await runtime.close();
	}
});

it("restores an archive without reviving a workspace or replaying submissions", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, branch } = await sample(dir);
	let runtime = await createNekoRuntime(options);
	try {
		const original = (await runtime.listWorkspaces())[0]!;
		await runtime.addWorkspace(mkdtempSync(join(dir, "empty")));
		await runtime.removeWorkspace(original.path);
		await runtime.restoreConversation(branch);
		expect(await runtime.listConversations()).toEqual([]);
		await expect(runtime.restoreConversation(branch)).rejects.toThrow("STORAGE_STALE");
	} finally {
		await runtime.close();
	}
	runtime = await createNekoRuntime({ ...options, cwd: mkdtempSync(join(dir, "alternate")) });
	try {
		expect(await runtime.listConversations()).toEqual([]);
		await runtime.addWorkspace(dir);
		expect((await runtime.listConversations()).find((x) => x.id === branch)?.title).toBe("Root fixture");
		const view = await runtime.follow(branch);
		try {
			expect(JSON.stringify(view.value.entries).match(/Branch result/g)).toHaveLength(1);
		} finally {
			view.dispose();
		}
	} finally {
		await runtime.close();
	}
});

it("keeps excluded ancestors blocked, supports explicit closure, and excludes cutoff equality", () => {
	const rows = [null, 1, 1, 2].map((parent, i, all) => ({
		id: i + 1,
		parent,
		forks: all.filter((x) => x === i + 1).length,
		bytes: 10,
		path: "hidden",
		title: "",
		activity: i + 1,
		busy: false,
		archived: i === 3,
	}));
	expect(planPurge(rows, { ids: [1, 2, 3] })).toMatchObject({ canSubmit: false, needsForks: true });
	expect(planPurge(rows, { ids: [4] }).ids).toEqual([4]);
	expect(planPurge(rows, { ids: [1], includeForks: true }).ids).toEqual([1, 2, 3, 4]);
	expect(planPurge(rows, { before: 4 }).ids).toEqual([3]);
	rows[3]!.busy = true;
	expect(planPurge(rows, { path: "hidden" }).ids).toEqual([3]);
});

it("propagates a child task to its owning session", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, root } = await sample(dir);
	const db = new DatabaseSync(options.storagePath);
	try {
		db.exec(
			"UPDATE tasks SET status='running' WHERE conversation_id IN (SELECT id FROM conversations WHERE owner_conversation_id=1)",
		);
		expect((await scanUsage(options.storagePath)).rows.find((x) => x.id === root)?.busy).toBe(1);
	} finally {
		db.close();
	}
});

it("rolls back late failure and preserves unrelated files and records", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, root, branch, leaf, other } = await sample(dir);
	const file = join(dir, "project.txt");
	writeFileSync(file, "unchanged");
	const { revision } = await scanUsage(options.storagePath);
	const ids = [root, branch, leaf];
	expect(() => purgeClosedStore(options.storagePath, ids, revision - 1)).toThrow("STORAGE_STALE");
	const db = new DatabaseSync(options.storagePath);
	try {
		const snapshot = () =>
			["entries", "documents", "document_revisions", "submissions", "tasks", "record_ids", "conversations"].map((t) =>
				db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all(),
			);
		const before = snapshot();
		const next = db.prepare("SELECT next_id FROM durable_metadata").get()!.next_id!;
		db.exec("UPDATE durable_metadata SET next_id='1'");
		expect(() => purgeClosedStore(options.storagePath, ids, revision)).toThrow();
		expect(snapshot()).toEqual(before);
		db.prepare("UPDATE durable_metadata SET next_id=?").run(next);
		purgeClosedStore(options.storagePath, ids, revision);
		expect(db.prepare("SELECT id FROM conversations ORDER BY id").all()).toEqual([{ id: root }, { id: other }]);
		expect(JSON.stringify(snapshot())).not.toMatch(/Private evidence|Branch result|Root result/);
		expect(readFileSync(file, "utf8")).toBe("unchanged");
	} finally {
		db.close();
	}
});

it("only vacuums explicitly and handles locks, low space and zero savings", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, leaf } = await sample(dir);
	const path = options.storagePath;
	const db = new DatabaseSync(path);
	try {
		db.exec("BEGIN IMMEDIATE");
		expect(() => vacuumClosedStore(path)).toThrow();
		db.exec("ROLLBACK; CREATE TABLE pad(x); INSERT INTO pad VALUES(zeroblob(1000000)); DROP TABLE pad");
	} finally {
		db.close();
	}
	expect(() => vacuumClosedStore(path, () => 0)).toThrow("STORAGE_SPACE");
	purgeClosedStore(path, [leaf], (await scanUsage(path)).revision);
	expect((await scanUsage(path)).free).toBeGreaterThan(0);
	const result = vacuumClosedStore(path);
	expect(result.before.main).toBeGreaterThan(result.after.main);
	expect(vacuumClosedStore(path).after.main).toBe(result.after.main);
	const runtime = await createNekoRuntime(options);
	try {
		expect(await runtime.createConversation()).toBeDefined();
	} finally {
		await runtime.close();
	}
});

it("refuses to remove unknown extension documents", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, leaf } = await sample(dir);
	const db = new DatabaseSync(options.storagePath);
	try {
		db.prepare("UPDATE documents SET kind='unknown.extension' WHERE owner_id=? AND kind='pi.agent'").run(leaf);
		const { revision } = await scanUsage(options.storagePath);
		expect(() => purgeClosedStore(options.storagePath, [leaf], revision)).toThrow("STORAGE_UNSUPPORTED");
		expect(db.prepare("SELECT id FROM conversations WHERE id=?").get(leaf)).toBeDefined();
	} finally {
		db.close();
	}
});

it("uses the saved model and configured thinking level for the replacement root", async ({ onTestFinished }) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const faux = fauxProvider({ models: [{ id: "base" }, { id: "reasoning", reasoning: true }] });
	const options = {
		storagePath: join(dir, "sample.db"),
		cwd: dir,
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "base" },
		thinkingLevel: "medium" as const,
	};
	const saved = { provider: "faux", modelId: "reasoning" };
	const first = await createNekoRuntime(options);
	try {
		await first.setDefaultModel(saved);
	} finally {
		await first.close();
	}
	purgeClosedStore(options.storagePath, [first.root.id], (await scanUsage(options.storagePath)).revision);
	const reopened = await createNekoRuntime(options);
	try {
		expect(await reopened.getAgent(reopened.root.id)).toMatchObject({ model: saved, thinkingLevel: "medium" });
	} finally {
		await reopened.close();
	}
});

it("preserves job logs on archive/restore and removes them on purge (including root reset and child conversations)", async ({
	onTestFinished,
}) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, root, branch, leaf } = await sample(dir);
	const db = new DatabaseSync(options.storagePath, { readOnly: true });
	const child = Number(
		(db.prepare("SELECT id FROM conversations WHERE owner_conversation_id = ?").get(root) as { id: number }).id,
	);
	db.close();
	const logDir = jobLogsDirForStorage(options.storagePath);
	const siblingLogDir = jobLogsDirForStorage(join(dir, "other.sqlite"));
	const seedLog = (id: number, base = logDir) => {
		const folder = join(base, String(id));
		mkdirSync(folder, { recursive: true });
		writeFileSync(join(folder, "job-1.log"), `logs for ${id}\n`);
		return folder;
	};
	const rootLog = seedLog(root);
	const branchLog = seedLog(branch);
	const leafLog = seedLog(leaf);
	const childLog = seedLog(child);
	const siblingRootLog = seedLog(root, siblingLogDir);

	// Archiving and restoring keeps persisted disk logs intact.
	const runtime = await createNekoRuntime(options);
	try {
		await runtime.archiveConversation(leaf);
		expect(existsSync(leafLog)).toBe(true);
		await runtime.restoreConversation(leaf);
		expect(existsSync(leafLog)).toBe(true);
	} finally {
		await runtime.close();
	}

	// A rejected stale purge must not delete job logs.
	const { revision } = await scanUsage(options.storagePath);
	expect(() => purgeClosedStore(options.storagePath, [leaf], revision - 1)).toThrow("STORAGE_STALE");
	expect(existsSync(leafLog)).toBe(true);

	// Purging leaf removes only leaf's job logs.
	purgeClosedStore(options.storagePath, [leaf], revision);
	expect(existsSync(leafLog)).toBe(false);
	expect(existsSync(branchLog)).toBe(true);
	expect(existsSync(rootLog)).toBe(true);
	expect(existsSync(childLog)).toBe(true);

	// Purging root + branch also removes root's reset logs and root's cascaded child conversation logs.
	const nextRevision = (await scanUsage(options.storagePath)).revision;
	purgeClosedStore(options.storagePath, [root, branch], nextRevision);
	expect(existsSync(rootLog)).toBe(false);
	expect(existsSync(branchLog)).toBe(false);
	expect(existsSync(childLog)).toBe(false);
	expect(existsSync(siblingRootLog)).toBe(true);
});

it("sweeps orphan job log directories during vacuumClosedStore while keeping active conversations", async ({
	onTestFinished,
}) => {
	const dir = mkdtempSync(join(tmpdir(), "storage-"));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
	const { options, root, leaf } = await sample(dir);
	const logDir = jobLogsDirForStorage(options.storagePath);
	const siblingOrphan = join(jobLogsDirForStorage(join(dir, "other.sqlite")), "99999");
	const keepLog = join(logDir, String(root));
	const orphanLog = join(logDir, "99999");
	const unrelated = join(logDir, "notes");
	mkdirSync(keepLog, { recursive: true });
	mkdirSync(orphanLog, { recursive: true });
	mkdirSync(unrelated, { recursive: true });
	mkdirSync(siblingOrphan, { recursive: true });
	writeFileSync(join(keepLog, "job-1.log"), "keep\n");
	writeFileSync(join(orphanLog, "job-1.log"), "orphan\n");
	writeFileSync(join(siblingOrphan, "job-1.log"), "other db\n");

	purgeClosedStore(options.storagePath, [leaf], (await scanUsage(options.storagePath)).revision);
	vacuumClosedStore(options.storagePath);

	expect(existsSync(keepLog)).toBe(true);
	expect(existsSync(orphanLog)).toBe(false);
	expect(existsSync(unrelated)).toBe(true);
	expect(existsSync(siblingOrphan)).toBe(true);
});
