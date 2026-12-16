import { rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { InboxDoc, LiveDoc, ProviderDoc, UsageDoc } from "@earendil-works/pi-durable";
import { jobLogsDirForStorage } from "./job-logs.ts";
import { SessionMetadataDoc } from "./session-metadata.ts";
import { checkStorageSchema } from "./storage-schema.ts";

export const globalKinds = [
	"workspaces",
	"workspaces-removed",
	"codemode-settings",
	"computer-use",
	"search-settings",
	"default-model",
	"provider-settings",
	"context-settings",
	"permission-settings",
	"network-proxy",
].map((k) => `app.neko.${k}`);

export const localKinds = [
	"activity",
	"approvals",
	"codemode",
	"computer-use-session",
	"conversation",
	"delegations",
	"jobs",
	"nested-changes",
	"plan",
	"question",
	"questions",
	"session-metadata",
	"session-permissions",
	"subagent",
	"subagents",
	"todo-receipt",
	"todos",
].map((k) => `app.neko.${k}`);

export const piKinds = [
	"pi.agent",
	"pi.inbox",
	"pi.live",
	"pi.provider",
	"pi.usage",
	"pi.codemode.run",
	"pi.codemode.journal",
	"pi.codemode.store",
	"pi.tool.nested-call",
];

const allowed = [...globalKinds, ...localKinds, ...piKinds];

function resetRoot(db: DatabaseSync) {
	const { next_id, next_seq } = db.prepare("SELECT * FROM durable_metadata").get()!;
	const id = Number(next_id),
		seq = Number(next_seq);
	if (!Number.isSafeInteger(id + 1) || !Number.isSafeInteger(seq + 1)) throw Error("STORAGE_UNSUPPORTED");
	const kind = "app.neko.conversation";
	const record = {
		id,
		kind,
		scope: { kind: "conversation", conversationId: 1 },
		history: "latest",
		fork: "initial",
		createdAt: seq,
	};
	db.prepare("INSERT INTO record_ids VALUES (?,'document')").run(id);
	db.prepare("INSERT INTO documents VALUES (?,?,0,'','conversation',1,?,NULL,?)").run(
		id,
		kind,
		seq,
		JSON.stringify(record),
	);
	db.prepare("INSERT INTO document_revisions VALUES (?,?,'base',1,?)").run(
		id,
		seq,
		JSON.stringify({ archived: true, purged: true }),
	);
	db.prepare("UPDATE durable_metadata SET next_id=?,next_seq=?").run(String(id + 1), seq + 1);
}

// Caller owns the closed runtime. Never use with an active harness.
export function purgeClosedStore(path: string, ids: number[], revision: number) {
	statSync(path);
	const db = new DatabaseSync(path);
	let doomedIds: number[] = [];
	try {
		db.exec("BEGIN IMMEDIATE");
		checkStorageSchema(db);
		if (db.prepare("SELECT next_seq FROM durable_metadata").get()?.next_seq !== revision) throw Error("STORAGE_STALE");
		if (db.prepare("SELECT 1 FROM submissions WHERE status IN ('placed','queued')").get()) throw Error("STORAGE_BUSY");
		db.exec("CREATE TEMP TABLE doomed(id INTEGER PRIMARY KEY)");
		db.prepare(
			"INSERT INTO doomed SELECT id FROM conversations WHERE id IN (SELECT value FROM json_each(?)) AND owner_conversation_id IS NULL",
		).run(JSON.stringify(ids));
		if (db.prepare("SELECT count(*) n FROM doomed").get()?.n !== ids.length || !ids.length)
			throw Error("STORAGE_STALE");
		db.exec(`WITH RECURSIVE children(id) AS (SELECT id FROM doomed UNION SELECT c.id FROM conversations c JOIN children ON c.owner_conversation_id=children.id)
 INSERT OR IGNORE INTO doomed SELECT id FROM children`);
		doomedIds = (db.prepare("SELECT id FROM doomed").all() as { id: number }[]).map((row) => Number(row.id));
		if (
			db
				.prepare(
					"SELECT 1 FROM conversations WHERE id NOT IN doomed AND json_extract(record,'$.parent.conversationId') IN doomed",
				)
				.get()
		)
			throw Error("STORAGE_DEPENDENCY");
		if (db.prepare("SELECT 1 FROM tasks WHERE status!='terminal'").get()) throw Error("STORAGE_BUSY");
		db.exec(`CREATE TEMP TABLE doomed_docs AS SELECT id FROM documents WHERE
 (scope_kind='conversation' AND owner_id IN doomed) OR (scope_kind='task' AND owner_id IN (SELECT id FROM tasks WHERE conversation_id IN doomed))`);
		// Unknown document kinds might be global data anchored on a conversation.
		if (
			db
				.prepare("SELECT 1 FROM documents WHERE id IN doomed_docs AND kind NOT IN (SELECT value FROM json_each(?))")
				.get(JSON.stringify(allowed))
		)
			throw Error("STORAGE_UNSUPPORTED");
		if (ids.includes(1)) {
			db.prepare(
				"DELETE FROM doomed_docs WHERE id IN (SELECT id FROM documents WHERE scope_kind='conversation' AND owner_id=1 AND kind IN (SELECT value FROM json_each(?)))",
			).run(JSON.stringify(globalKinds));
			// Keep the mandatory initial Pi documents, stripping all subsequent revisions.
			db.exec(`CREATE TEMP TABLE initial AS SELECT d.id,d.created_at,d.kind FROM documents d WHERE scope_kind='conversation' AND owner_id=1 AND kind IN ('pi.agent','pi.inbox','pi.live','pi.provider','pi.usage','app.neko.session-metadata') AND retired_at IS NULL;
 DELETE FROM doomed_docs WHERE id IN (SELECT id FROM initial);
 DELETE FROM document_revisions WHERE document_id IN (SELECT id FROM initial) AND seq != (SELECT created_at FROM initial WHERE id=document_id)`);
			for (const { definition } of [InboxDoc, LiveDoc, ProviderDoc, UsageDoc, SessionMetadataDoc]) {
				const { kind, version } = definition;
				const value =
					definition === SessionMetadataDoc.definition
						? { ...definition.initial(), createdAt: Date.now() }
						: definition.initial();
				db.prepare("DELETE FROM document_revisions WHERE document_id IN (SELECT id FROM initial WHERE kind=?)").run(
					kind,
				);
				db.prepare("INSERT INTO document_revisions SELECT id,created_at,'base',?,? FROM initial WHERE kind=?").run(
					version,
					JSON.stringify(value),
					kind,
				);
			}
			if (
				db
					.prepare(
						"SELECT count(*) n FROM document_revisions WHERE document_id IN (SELECT id FROM initial) AND kind='base'",
					)
					.get()?.n !== 6
			)
				throw Error("STORAGE_UNSUPPORTED");
		}
		db.exec(`DELETE FROM document_revisions WHERE document_id IN doomed_docs;
 DELETE FROM record_ids WHERE id IN doomed_docs;
 DELETE FROM documents WHERE id IN doomed_docs;`);
		for (const table of ["submissions", "tasks", "entries"])
			db.exec(`DELETE FROM record_ids WHERE id IN (SELECT id FROM ${table} WHERE conversation_id IN doomed);
 DELETE FROM ${table} WHERE conversation_id IN doomed`);
		db.exec(
			"DELETE FROM record_ids WHERE id IN doomed AND id<>1; DELETE FROM conversations WHERE id IN doomed AND id<>1",
		);
		if (ids.includes(1)) resetRoot(db);
		else db.exec("UPDATE durable_metadata SET next_seq=next_seq+1");
		if (
			db
				.prepare(`SELECT 1 FROM conversations c LEFT JOIN entries e ON e.id=json_extract(c.record,'$.parent.at')
 WHERE json_extract(c.record,'$.parent') IS NOT NULL AND e.id IS NULL`)
				.get()
		)
			throw Error("STORAGE_DEPENDENCY");
		if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok") throw Error("STORAGE_INTEGRITY");
		db.exec("COMMIT");
	} finally {
		db.close();
	}
	// Remove per-conversation job log directories only after the SQLite transaction commits.
	const jobLogsDir = jobLogsDirForStorage(path);
	for (const id of doomedIds) {
		try {
			rmSync(join(jobLogsDir, String(id)), { recursive: true, force: true });
		} catch {
			// Ignore best-effort log cleanup errors after the purge has committed.
		}
	}
}
