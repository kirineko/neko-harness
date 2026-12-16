import type { CallToolResult } from "@earendil-works/pi-mcp";
import { classifyComputerUseApp, normalizeAppId, resolveAppAuthStatus } from "./apps.ts";
import { COMPUTER_USE_LIMITS, type ComputerUseAppAuthStatus } from "./types.ts";

export type CatalogAppEntry = {
	readonly id: string;
	readonly displayId: string;
	readonly name: string;
	readonly running: boolean;
	readonly authStatus: ComputerUseAppAuthStatus;
};

export type CatalogQueryResult = {
	readonly apps: readonly CatalogAppEntry[];
	readonly totalMatched: number;
	readonly omittedCount: number;
};

type RawDriverApp = {
	readonly name: string;
	readonly rawId: string;
	readonly running: boolean;
};

function parseRawAppsFromDriverResult(result: CallToolResult): RawDriverApp[] {
	const sc = result.structuredContent as Record<string, unknown> | undefined;
	let rawList: unknown[] | null = Array.isArray(sc?.apps) ? (sc!.apps as unknown[]) : null;
	if (!rawList) {
		const firstText = (result.content ?? []).find((b) => b.type === "text" && typeof b.text === "string");
		if (firstText && firstText.type === "text") {
			try {
				const parsed = JSON.parse(firstText.text) as unknown;
				if (Array.isArray(parsed)) rawList = parsed;
				else if (parsed && typeof parsed === "object" && Array.isArray((parsed as { apps?: unknown[] }).apps)) {
					rawList = (parsed as { apps: unknown[] }).apps;
				}
			} catch {
				rawList = null;
			}
		}
	}
	if (!rawList) return [];

	const out: RawDriverApp[] = [];
	for (const item of rawList) {
		if (!item || typeof item !== "object") continue;
		const rec = item as Record<string, unknown>;
		const rawId =
			typeof rec.bundle_id === "string" && rec.bundle_id.trim()
				? rec.bundle_id.trim()
				: typeof rec.executable === "string" && rec.executable.trim()
					? rec.executable.trim()
					: typeof rec.executable_path === "string" && rec.executable_path.trim()
						? rec.executable_path.trim()
						: typeof rec.id === "string" && rec.id.trim()
							? rec.id.trim()
							: "";
		if (!rawId) continue;
		const name =
			typeof rec.name === "string" && rec.name.trim()
				? rec.name.trim()
				: typeof rec.app_name === "string" && rec.app_name.trim()
					? rec.app_name.trim()
					: rawId;
		const running = rec.running === true || rec.is_running === true || (typeof rec.pid === "number" && rec.pid > 0);
		// Intentionally discard any window titles/ids if a driver ever attached them.
		out.push({ name, rawId, running });
	}
	return out;
}

export class ComputerUseAppCatalog {
	readonly #fetchListApps: (signal?: AbortSignal) => Promise<CallToolResult>;
	readonly #ttlMs: number;
	readonly #now: () => number;
	#cachedAt = 0;
	#cachedRaw: RawDriverApp[] | null = null;
	#inflight: Promise<RawDriverApp[]> | null = null;

	constructor(options: {
		readonly fetchListApps: (signal?: AbortSignal) => Promise<CallToolResult>;
		readonly ttlMs?: number;
		readonly now?: () => number;
	}) {
		this.#fetchListApps = options.fetchListApps;
		this.#ttlMs = options.ttlMs ?? COMPUTER_USE_LIMITS.catalogCacheTtlMs;
		this.#now = options.now ?? Date.now;
	}

	invalidate(): void {
		this.#cachedRaw = null;
		this.#cachedAt = 0;
	}

	async list(input: {
		readonly platform: "darwin" | "win32";
		readonly authorizedAppIds: ReadonlySet<string>;
		readonly query?: string;
		readonly limit?: number;
		readonly hostExecutablePath?: string | null;
		readonly driverExecutablePath?: string | null;
		readonly signal?: AbortSignal;
	}): Promise<CatalogQueryResult> {
		const rawApps = await this.#loadRaw(input.signal);
		const needle = input.query?.trim().toLowerCase() ?? "";
		const maxItems = Math.max(
			1,
			Math.min(COMPUTER_USE_LIMITS.maxCatalogApps, input.limit ?? COMPUTER_USE_LIMITS.maxCatalogApps),
		);

		const seen = new Set<string>();
		const matched: CatalogAppEntry[] = [];
		for (const raw of rawApps) {
			const id = normalizeAppId(raw.rawId, input.platform);
			if (!id || seen.has(id)) continue;
			seen.add(id);
			if (needle && !raw.name.toLowerCase().includes(needle) && !raw.rawId.toLowerCase().includes(needle)) {
				continue;
			}
			const securityClass = classifyComputerUseApp({
				id,
				name: raw.name,
				platform: input.platform,
				hostExecutablePath: input.hostExecutablePath,
				driverExecutablePath: input.driverExecutablePath,
			});
			const authStatus = resolveAppAuthStatus({
				securityClass,
				isAuthorized: input.authorizedAppIds.has(id),
			});
			matched.push({
				id,
				displayId: raw.rawId,
				name: raw.name,
				running: raw.running,
				authStatus,
			});
		}

		const apps = matched.slice(0, maxItems);
		return {
			apps,
			totalMatched: matched.length,
			omittedCount: Math.max(0, matched.length - apps.length),
		};
	}

	async #loadRaw(signal?: AbortSignal): Promise<RawDriverApp[]> {
		if (signal?.aborted) {
			throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
		}
		const now = this.#now();
		if (this.#cachedRaw && now - this.#cachedAt < this.#ttlMs) {
			return this.#cachedRaw;
		}
		let shared = this.#inflight;
		if (!shared) {
			// Decouple the shared in-flight fetch from any single caller's AbortSignal so cancelling session A
			// never aborts session B's concurrent list_apps request.
			const promise = this.#fetchListApps(undefined)
				.then((res) => {
					if (res.isError) {
						const errText = (res.content ?? [])
							.map((b) => (b.type === "text" ? b.text : ""))
							.join("\n")
							.trim();
						throw new Error(errText || "Failed to list applications via Cua Driver.");
					}
					const parsed = parseRawAppsFromDriverResult(res);
					this.#cachedRaw = parsed;
					this.#cachedAt = this.#now();
					return parsed;
				})
				.finally(() => {
					if (this.#inflight === promise) this.#inflight = null;
				});
			this.#inflight = promise;
			shared = promise;
		}
		if (!signal) return shared;
		return new Promise<RawDriverApp[]>((resolve, reject) => {
			const onAbort = () => {
				reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
			};
			signal.addEventListener("abort", onAbort, { once: true });
			shared.then(
				(value) => {
					signal.removeEventListener("abort", onAbort);
					resolve(value);
				},
				(err) => {
					signal.removeEventListener("abort", onAbort);
					reject(err);
				},
			);
		});
	}
}
