import { readdirSync, rmSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { jobLogsDirForStorage } from "./job-logs.ts";
import { globalKinds } from "./storage-maintenance.ts";
import { checkStorageSchema } from "./storage-schema.ts";

export function fileSizes(path: string) {
	const size = (suffix: string) => statSync(path + suffix, { throwIfNoEntry: false })?.size ?? 0;
	return { main: statSync(path).size, wal: size("-wal"), shm: size("-shm"), journal: size("-journal") };
}

// Count actual serialized records once, irrespective of how many forks read them.
const query = `WITH RECURSIVE owners(id,main) AS (
 SELECT id,id FROM conversations WHERE owner_conversation_id IS NULL
 UNION ALL SELECT c.id,o.main FROM owners o JOIN conversations c ON c.owner_conversation_id=o.id
), docs AS (
 SELECT d.id,CASE d.scope_kind WHEN 'conversation' THEN d.owner_id ELSE t.conversation_id END cid,
 octet_length(d.record) bytes FROM documents d LEFT JOIN tasks t ON d.scope_kind='task' AND d.owner_id=t.id
 WHERE d.scope_kind!='session' AND NOT (d.scope_kind='conversation' AND d.owner_id=1 AND d.kind IN (SELECT value FROM json_each(?)))
), parts(cid,bytes,busy) AS (
 SELECT id,octet_length(record),0 FROM conversations
 UNION ALL SELECT conversation_id,octet_length(record),0 FROM entries
 UNION ALL SELECT conversation_id,octet_length(record),status!='terminal' FROM tasks
 UNION ALL SELECT conversation_id,octet_length(record),status IN ('queued','placed') FROM submissions
 UNION ALL SELECT cid,bytes,0 FROM docs
 UNION ALL SELECT d.cid,octet_length(r.content),0 FROM docs d JOIN document_revisions r ON r.document_id=d.id
)
SELECT main id,sum(bytes) bytes,max(busy) busy FROM parts LEFT JOIN owners ON cid=owners.id GROUP BY main`;

// Inline worker survives both the source loader and the single-file gateway build.
const source = `
const {parentPort,workerData:{path,query,kinds}}=require("node:worker_threads");
const db=new (require("node:sqlite").DatabaseSync)(path,{readOnly:true});
try{
 db.exec("BEGIN");
 const {next_seq:revision}=db.prepare("SELECT next_seq FROM durable_metadata").get();
 const free=db.prepare("SELECT page_size*freelist_count bytes FROM pragma_page_size,pragma_freelist_count").get().bytes;
 const rows=db.prepare(query).all(kinds);
 if(rows.some(row=>row.id==null))throw Error("STORAGE_UNSUPPORTED");
 parentPort.postMessage({revision,free,rows});
}finally{db.close()}`;

export type UsageScan = { revision: number; free: number; rows: { id: number; bytes: number; busy: number }[] };

export function scanUsage(path: string): Promise<UsageScan> {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		checkStorageSchema(db);
	} finally {
		db.close();
	}
	return new Promise((resolve, reject) => {
		const worker = new Worker(source, {
			eval: true,
			execArgv: [],
			workerData: { path, query, kinds: JSON.stringify(globalKinds) },
		});
		let value: UsageScan | undefined;
		worker.once("message", (result) => {
			value = result;
		});
		worker.once("error", reject);
		worker.once("exit", (code) => (code === 0 && value ? resolve(value) : reject(Error("STORAGE_SCAN_FAILED"))));
	});
}

function available(path: string) {
	const { bavail, bsize } = statfsSync(path);
	return bavail * bsize;
}

export function vacuumClosedStore(path: string, space = available) {
	const before = fileSizes(path);
	const db = new DatabaseSync(path);
	let existingIds = new Set<string>();
	try {
		checkStorageSchema(db);

		if (space(path) < 2 * (before.main + before.wal)) throw Error("STORAGE_SPACE");
		db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
		if (
			db
				.prepare(
					"SELECT 1 FROM tasks WHERE status!='terminal' UNION ALL SELECT 1 FROM submissions WHERE status IN ('queued','placed') LIMIT 1",
				)
				.get()
		)
			throw Error("STORAGE_BUSY");
		db.exec("COMMIT");
		if (db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy) throw Error("STORAGE_BUSY");
		db.exec("VACUUM");
		existingIds = new Set(
			(db.prepare("SELECT id FROM conversations").all() as { id: number }[]).map((row) => String(row.id)),
		);
	} finally {
		db.close();
	}
	// Best-effort sweep of orphan per-conversation job log directories left behind by crashes or older purges.
	try {
		const jobLogsDir = jobLogsDirForStorage(path);
		for (const entry of readdirSync(jobLogsDir, { withFileTypes: true })) {
			if (!/^\d+$/.test(entry.name) || existingIds.has(entry.name)) continue;
			try {
				rmSync(join(jobLogsDir, entry.name), { recursive: true, force: true });
			} catch {
				// Ignore transient filesystem errors during best-effort cleanup.
			}
		}
	} catch {
		// job-logs directory does not exist or cannot be scanned.
	}
	return { before, after: fileSizes(path) };
}
