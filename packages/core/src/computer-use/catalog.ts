import type { CallToolResult } from "@earendil-works/pi-mcp";
import { classifyComputerUseApp, normalizeAppId, resolveAppAuthStatus, windowsExeBasename } from "./apps.ts";
import { COMPUTER_USE_LIMITS, type ComputerUseAppAuthStatus, isWindowsAumid, isWindowsExecutable } from "./types.ts";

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
	readonly pid: number;
};

function firstTextField(...values: unknown[]): string {
	return values.find((v): v is string => typeof v === "string" && !!v.trim())?.trim() ?? "";
}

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
		let rawId = firstTextField(rec.bundle_id, rec.executable, rec.executable_path, rec.id);
		if (rec.kind === "uwp") {
			const aumid = firstTextField(rec.aumid, rec.launch_path).replace(/^shell:appsFolder\\/i, "");
			if (isWindowsAumid(aumid)) rawId = aumid;
		}
		const name = firstTextField(rec.name, rec.app_name, rawId);
		const pid = typeof rec.pid === "number" && Number.isSafeInteger(rec.pid) && rec.pid > 0 ? rec.pid : 0;
		const running = rec.running === true || rec.is_running === true || (rec.running !== false && pid > 0);
		// Intentionally discard any window titles/ids if a driver ever attached them.
		out.push({ name, rawId, running, pid });
	}
	return out;
}

function runningPidsForExecutable(
	apps: readonly RawDriverApp[],
	executable: string,
	authorized: Iterable<string>,
): number[] {
	const id = normalizeAppId(executable, "win32");
	const name = windowsExeBasename(id);
	const ambiguous = [...authorized].some((other) => other !== id && windowsExeBasename(other) === name);
	const pids = new Set<number>();
	for (const app of apps) {
		if (!app.running || !app.pid) continue;
		if (app.rawId ? normalizeAppId(app.rawId, "win32") === id : !ambiguous && app.name.toLowerCase() === name) {
			pids.add(app.pid);
		}
	}
	return [...pids];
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
		this.#inflight = null;
		this.#cachedRaw = null;
		this.#cachedAt = 0;
	}

	async runningPids(executable: string, authorized: Iterable<string>, signal?: AbortSignal): Promise<number[]> {
		return runningPidsForExecutable(await this.#loadRaw(signal, 1500), executable, authorized);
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
		const images = new Set(rawApps.filter((app) => !app.rawId && app.running).map((app) => app.name.toLowerCase()));
		for (const raw of rawApps) {
			if (input.platform === "win32" && !isWindowsExecutable(raw.rawId) && !isWindowsAumid(raw.rawId)) continue;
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
				running: raw.running || (input.platform === "win32" && images.has(windowsExeBasename(id))),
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

	async #loadRaw(signal?: AbortSignal, maxAgeMs = this.#ttlMs): Promise<RawDriverApp[]> {
		if (signal?.aborted) {
			throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
		}
		const now = this.#now();
		if (this.#cachedRaw && now - this.#cachedAt < Math.min(maxAgeMs, this.#ttlMs)) {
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
					if (this.#inflight === promise) {
						this.#cachedRaw = parsed;
						this.#cachedAt = this.#now();
					}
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
