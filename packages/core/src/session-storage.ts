import { stat } from "node:fs/promises";
import type { NekoRuntime } from "./runtime.ts";
import { fileSizes, scanUsage } from "./storage-usage.ts";

export type StoredSession = {
	id: number;
	path: string;
	title: string;
	bytes: number;
	activity: number;
	archived: boolean;
	busy: boolean;
	parent: number | null;
	/** Direct forks of this session. It cannot be deleted unless they go with it. */
	forks: number;
};

export type StorageQuery = {
	path?: string;
	search?: string;
	archived?: boolean;
	before?: number;
	order?: "bytes" | "activity";
	offset?: number;
};

export type StorageGroup = {
	path: string;
	removed: boolean;
	missing: boolean;
	count: number;
	archived: number;
	bytes: number;
};

export type StorageSummary = {
	files: ReturnType<typeof fileSizes>;
	free: number;
	revision: number;
	time: number;
	groups: StorageGroup[];
};

type Snapshot = { summary: StorageSummary; items: StoredSession[] };

export function matching(items: StoredSession[], q: StorageQuery) {
	const search = q.search?.trim().toLowerCase();
	return items
		.filter(
			(x) =>
				(q.path === undefined || q.path === x.path) &&
				(!search || x.title.toLowerCase().includes(search)) &&
				(q.archived === undefined || q.archived === x.archived) &&
				(q.before === undefined || (x.activity > 0 && x.activity < q.before)),
		)
		.sort((a, b) => b[q.order ?? "bytes"] - a[q.order ?? "bytes"] || a.id - b.id);
}

export class SessionStorage {
	readonly runtime: NekoRuntime;
	readonly path: string;
	#current: Snapshot | undefined;
	#pending: Promise<Snapshot> | undefined;

	constructor(runtime: NekoRuntime, path: string) {
		this.runtime = runtime;
		this.path = path;
	}

	async #read(): Promise<Snapshot> {
		const [scan, workspaces, sessions] = await Promise.all([
			scanUsage(this.path),
			this.runtime.listWorkspaces(),
			this.runtime.listConversations({ storage: true }),
		]);
		const sizes = new Map(scan.rows.map((row) => [row.id, row]));
		const groups = new Map<string, StorageGroup>();
		const group = (path: string, removed: boolean) => {
			const g = groups.get(path) ?? { path, removed, missing: false, count: 0, archived: 0, bytes: 0 };
			groups.set(path, g);
			return g;
		};
		for (const w of workspaces) group(w.path, false);
		const forks = new Map<number, number>();
		const listed = sessions.map((s) => {
			const row = sizes.get(s.id);
			if (!row) throw Error("STORAGE_STALE");
			const g = group(s.workspaceRoot, true);
			g.count++;
			g.bytes += row.bytes;
			if (s.archived) g.archived++;
			const parent = s.forkedFrom ? Number(s.forkedFrom.sessionId) : null;
			if (parent !== null) forks.set(parent, (forks.get(parent) ?? 0) + 1);
			return {
				id: Number(s.id),
				title: s.title || s.firstPromptPreview || `#${s.id}`,
				path: g.path,
				archived: s.archived,
				bytes: row.bytes,
				activity: Math.max(s.lastUsedAt, s.lastMessageAt ?? 0) || s.createdAt,
				parent,
				busy: !!row.busy || s.status === "running" || s.awaitingAnswer || s.awaitingApproval || s.awaitingPlan,
			};
		});
		const items = listed.map((x) => ({ ...x, forks: forks.get(x.id) ?? 0 }));
		await Promise.all(
			Array.from(groups.values(), async (g) => {
				g.missing = !(await stat(g.path).then(
					(x) => x.isDirectory(),
					() => false,
				));
			}),
		);
		return {
			items,
			summary: {
				files: fileSizes(this.path),
				free: scan.free,
				time: Date.now(),
				revision: scan.revision,
				groups: [...groups.values()].sort((a, b) => b.bytes - a.bytes),
			},
		};
	}

	invalidate() {
		this.#current = undefined;
		this.#pending = undefined;
	}

	refresh() {
		if (this.#pending) return this.#pending;
		const pending = this.#read()
			.then((snapshot) => {
				// A scan started before a restore must not overwrite a newer snapshot.
				if (this.#pending !== pending) throw Error("STORAGE_STALE");
				this.#current = snapshot;
				return snapshot;
			})
			.finally(() => {
				if (this.#pending === pending) this.#pending = undefined;
			});
		this.#pending = pending;
		return pending;
	}

	list(revision: number, q: StorageQuery) {
		if (!this.#current || this.#current.summary.revision !== revision) throw Error("STORAGE_STALE");
		const items = matching(this.#current.items, q),
			offset = q.offset ?? 0;
		return { total: items.length, items: items.slice(offset, offset + 50) };
	}
}

export type StorageSelection = {
	ids?: number[];
	path?: string;
	before?: number;
	archived?: true;
	includeForks?: boolean;
};

export function planPurge(items: StoredSession[], selection: StorageSelection) {
	const byId = new Map(items.map((x) => [x.id, x]));
	const children = new Map<number, number[]>();
	for (const x of items) {
		if (x.parent === null) continue;
		if (!byId.has(x.parent)) throw Error("STORAGE_UNKNOWN");
		const list = children.get(x.parent) ?? [];
		list.push(x.id);
		children.set(x.parent, list);
	}
	if (!selection.ids && !selection.path && !selection.archived && !selection.before) throw Error("STORAGE_EMPTY");
	// Pi assigns monotonically increasing IDs. A self-edge or a forward edge
	// cannot be a valid parent and could otherwise hide a dependency cycle.
	if (items.some((x) => x.parent !== null && x.parent >= x.id)) throw Error("STORAGE_UNKNOWN");
	const chosen = new Set(selection.ids ?? matching(items, selection).map((x) => x.id));
	const descendants = new Set(chosen);
	for (const id of descendants) {
		if (!byId.has(id)) throw Error("STORAGE_STALE");
		for (const child of children.get(id) ?? []) descendants.add(child);
	}
	if (selection.includeForks) for (const id of descendants) chosen.add(id);
	const blocked = new Map<number, number>();
	const excluded = new Set(items.filter((x) => x.busy || !chosen.has(x.id)).map((x) => x.id));
	for (const id of excluded) {
		const parent = byId.get(id)!.parent;
		if (parent !== null && !excluded.has(parent)) {
			blocked.set(parent, id);
			excluded.add(parent);
		}
	}
	const rows = items
		.filter((x) => descendants.has(x.id))
		.map((x) => ({
			...x,
			reason: !chosen.has(x.id) ? "outside" : x.busy ? "busy" : blocked.has(x.id) ? "dependency" : "",
			blocking: blocked.get(x.id) ?? null,
		}));
	const eligible = rows.filter((x) => !x.reason);
	return {
		rows,
		ids: eligible.map((x) => x.id),
		bytes: eligible.reduce((n, x) => n + x.bytes, 0),
		needsForks: descendants.size > chosen.size,
		canSubmit: eligible.length > 0 && (!selection.ids || !blocked.size),
	};
}
