/** Text-only recovery for user-triggered upgrade reloads and desktop restarts. Never automatically submits. */
export type UpgradeDraft = {
	version: 1;
	serverId: string;
	workspace: string;
	session: string | null;
	text: string;
	requestId: string;
	/** 保存时间戳（毫秒）；桌面端 localStorage 持久化路径用于短有效期过期判断。 */
	savedAt?: number;
};

export const DEFAULT_UPGRADE_DRAFT_TTL_MS = 10 * 60 * 1000;

const KEY = "neko.upgrade-draft.v1";

export type ReadUpgradeDraftOptions = {
	readonly ttlMs?: number;
	readonly now?: number;
};

export function readUpgradeDraft(
	storage: Pick<Storage, "getItem"> & Partial<Pick<Storage, "removeItem">> = sessionStorage,
	options: ReadUpgradeDraftOptions = {},
): UpgradeDraft | null {
	try {
		const v = JSON.parse(storage.getItem(KEY) ?? "null");
		if (
			v?.version === 1 &&
			typeof v.serverId === "string" &&
			typeof v.workspace === "string" &&
			(typeof v.session === "string" || v.session === null) &&
			typeof v.text === "string" &&
			typeof v.requestId === "string" &&
			(v.savedAt === undefined || (typeof v.savedAt === "number" && Number.isFinite(v.savedAt)))
		) {
			if (options.ttlMs !== undefined) {
				const now = options.now ?? Date.now();
				if (v.savedAt === undefined || now - v.savedAt > options.ttlMs) {
					try {
						storage.removeItem?.(KEY);
					} catch {}
					return null;
				}
			}
			return v;
		}
	} catch {}
	return null;
}

export function saveUpgradeDraft(
	value: UpgradeDraft,
	storage: Pick<Storage, "setItem" | "getItem"> = sessionStorage,
): void {
	const serialized = JSON.stringify(value);
	storage.setItem(KEY, serialized);
	if (storage.getItem(KEY) !== serialized) throw new Error("Draft not saved");
}

export function removeUpgradeDraft(storage: Pick<Storage, "removeItem"> = sessionStorage): void {
	storage.removeItem(KEY);
}
