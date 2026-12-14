import type { DatabaseSync } from "node:sqlite";

// Pi Durable 1.10.0, unprefixed SQLite schema. Review before accepting a new version.
const columns: Record<string, string> = {
	durable_schema: "singleton,version",
	durable_metadata: "singleton,next_id,next_seq",
	record_ids: "id,record_type",
	conversations: "id,owner_conversation_id,owner_task_id,record",
	entries: "id,conversation_id,head,commit_seq,record",
	submissions: "id,conversation_id,request_id,status,record",
	documents: "id,kind,family,key_value,scope_kind,owner_id,created_at,retired_at,record",
	document_revisions: "document_id,seq,kind,version,content",
	tasks: "id,conversation_id,kind,status,abort_requested,background,record",
};

export function checkStorageSchema(db: DatabaseSync) {
	const tables = db.prepare("SELECT name,type FROM sqlite_schema WHERE type IN ('table','view','trigger')").all();
	const names = db.prepare("SELECT name FROM pragma_table_xinfo(?) ORDER BY cid");
	if (
		tables.length !== Object.keys(columns).length ||
		tables.some(
			({ name, type }) =>
				type !== "table" ||
				typeof name !== "string" ||
				names
					.all(name)
					.map((row) => row.name)
					.join(",") !== columns[name],
		) ||
		db.prepare("SELECT version FROM durable_schema WHERE singleton=1").get()?.version !== 3
	) {
		throw new Error("STORAGE_UNSUPPORTED: incompatible SQLite schema");
	}
}
