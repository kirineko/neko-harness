import type { StorageSummary } from "./contract.ts";
import type { Translate } from "./i18n/index.ts";
import { formatBytes } from "./workspace.ts";

/** Page size fixed by the gateway's `neko.storage` contract. */
export const STORAGE_PAGE_SIZE = 50;

/** Rows shown per page. The gateway hands sessions out STORAGE_PAGE_SIZE at a time, so most page turns need no request. */
export const SESSION_VIEW_SIZE = 10;
export const WORKSPACE_VIEW_SIZE = 10;

/** First row of the gateway page that holds `offset`. */
export const gatewayOffset = (offset: number) => offset - (offset % STORAGE_PAGE_SIZE);

/** Largest valid page start for `total` rows, so a list that shrinks never strands the view past its end. */
export const lastPageStart = (total: number, size: number) => (total <= 0 ? 0 : Math.floor((total - 1) / size) * size);

export type StorageGroup = StorageSummary["groups"][number];

export const formatSize = (n: number) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(2)} GiB` : formatBytes(n));

export function storageMessage(t: Translate, error: unknown): string {
	const e = String(error);
	if (e.includes("STORAGE_COMMITTED")) return t("storage.committed");
	if (e.includes("STORAGE_CLOSE_FAILED")) return t("storage.failedClose");
	if (e.includes("REOPEN_FAILED")) return t("storage.failedOpen");
	if (e.includes("STORAGE_BUSY")) return t("storage.busy");
	if (e.includes("STORAGE_STALE")) return t("storage.stale");
	if (e.includes("STORAGE_SPACE")) return t("storage.space");
	if (/UNSUPPORTED|unknown contract|not served|gone|unavailable/i.test(e)) return t("storage.unsupported");
	return t("storage.error");
}

/** Splits a workspace path so the last segment can be emphasised; `dir + name` always equals the input. */
export function splitPath(path: string): { dir: string; name: string } {
	const trimmed = path.replace(/[\\/]+$/, "");
	const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	if (cut < 0) return { dir: "", name: path };
	return { dir: trimmed.slice(0, cut + 1), name: trimmed.slice(cut + 1) + path.slice(trimmed.length) };
}

export type StorageUsage = { total: number; live: number; reusable: number; logs: number };

/** Reusable pages live inside the main file, so they are carved out of it rather than added on top. */
export function storageUsage(files: StorageSummary["files"], free: number): StorageUsage {
	const logs = files.wal + files.shm + files.journal;
	const reusable = Math.min(Math.max(free, 0), files.main);
	return { total: files.main + logs, live: files.main - reusable, reusable, logs };
}

export function storageTotals(groups: readonly StorageGroup[]) {
	let sessions = 0;
	let archived = 0;
	let bytes = 0;
	for (const g of groups) {
		sessions += g.count;
		archived += g.archived;
		bytes += g.bytes;
	}
	return { workspaces: groups.length, sessions, archived, bytes };
}

/** Whole-number share; anything non-empty shows at least 1% so it never reads as zero. */
export function sharePercent(part: number, total: number): number {
	if (part <= 0 || total <= 0) return 0;
	return Math.min(100, Math.max(1, Math.round((part / total) * 100)));
}
