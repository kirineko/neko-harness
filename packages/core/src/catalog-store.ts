import { isDeepStrictEqual } from "node:util";
import {
	type Api,
	type Model,
	type ModelsStore,
	type ModelsStoreEntry,
	PI_AI_VERSION,
	type Provider,
} from "@earendil-works/pi-ai";
import { getBuiltinModelDataGeneratedAt } from "@earendil-works/pi-ai/providers/all";
import { catalogModels, mergeCatalog } from "./catalog-models.ts";
import { requestCatalog } from "./catalog-request.ts";
import { WatchedJsonConfigFile } from "./json-config-file.ts";

type Entry = ModelsStoreEntry & { models: Model<Api>[]; lastModified: number; checkedAt: number };

const generated = getBuiltinModelDataGeneratedAt();

function decode(provider: Provider, entry: Omit<ModelsStoreEntry, "models"> & { models: unknown }): Entry {
	const { lastModified, checkedAt, etag } = entry;
	if (
		!generated ||
		!lastModified ||
		!Number.isSafeInteger(lastModified) ||
		lastModified <= 0 ||
		lastModified > Date.now() ||
		!checkedAt ||
		!Number.isSafeInteger(checkedAt) ||
		checkedAt > Date.now() ||
		checkedAt < lastModified ||
		(etag !== undefined && (typeof etag !== "string" || !/^(W\/)?"[!#-~]{0,512}"$/.test(etag)))
	)
		throw new Error("catalog metadata");
	return { lastModified, checkedAt, etag, models: catalogModels(provider, entry.models) };
}

export class CatalogStore implements ModelsStore {
	readonly #providers = new Map<string, Provider>();
	readonly #file: WatchedJsonConfigFile;
	#entries = new Map<string, Entry>();

	constructor(path: string) {
		this.#file = new WatchedJsonConfigFile(path, { busyMessage: "catalog busy", debounceMs: 0 });
	}

	#parse(text: string | null) {
		const entries = new Map<string, Entry>();
		if (!text) return entries;
		try {
			const data = JSON.parse(text);
			if (data?.format === 1 && data.version === PI_AI_VERSION) {
				for (const [id, provider] of this.#providers) {
					try {
						if (data.entries?.[id]) entries.set(id, decode(provider, data.entries[id]));
					} catch {
						/* Ignore a damaged shard independently. */
					}
				}
			}
		} catch {
			/* Corrupt cache is replaceable. */
		}
		return entries;
	}

	async load() {
		this.#entries = this.#parse(await this.#file.readRaw().catch(() => null));
	}

	overridesSdk(entry: Entry) {
		return generated !== undefined && entry.lastModified > generated;
	}

	async read(id: string) {
		return this.#entries.get(id);
	}

	async write(id: string, entry: ModelsStoreEntry, options?: { signal?: AbortSignal }) {
		const validated = decode(this.#providers.get(id)!, entry);
		await this.#save(id, validated, options?.signal);
	}

	async delete(id: string) {
		await this.#save(id, undefined);
	}

	async #save(id: string, entry: Entry | undefined, signal?: AbortSignal) {
		await this.#file.writeAtomic(async (text) => {
			const entries = this.#parse(text);
			if (entry) {
				if ((entries.get(id)?.lastModified ?? 0) > entry.lastModified) throw new Error("catalog rollback");
				entries.set(id, entry);
			} else entries.delete(id);
			return JSON.stringify({ format: 1, version: PI_AI_VERSION, entries: Object.fromEntries(entries) });
		}, signal);
		if (entry) this.#entries.set(id, entry);
		else this.#entries.delete(id);
	}

	wrap(provider: Provider, changed: (id: string) => void, transport?: typeof fetch): Provider {
		const id = provider.id;
		this.#providers.set(id, provider);
		let current = provider.getModels();
		const others = provider.getAllModels?.().filter((m) => m.type && m.type !== "chat") ?? [];
		const apply = (entry: Entry) => {
			// A valid older body can back conditional requests, but must never override the SDK.
			if (!this.overridesSdk(entry)) return;
			const next = mergeCatalog(provider, entry.models);
			if (isDeepStrictEqual(next, current)) return;
			current = next;
			changed(id);
		};
		return {
			...provider,
			getModels: () => current,
			getAllModels: () => [...current, ...others],
			refreshModelsAuth: "configured",
			refreshModels: async (context) => {
				const stored = this.#entries.get(id);
				if (!context.allowNetwork) {
					if (stored) await context.publish({ update: () => apply(stored) });
					return;
				}
				const result = await requestCatalog(id, context.signal, stored?.etag, transport);
				const checkedAt = Date.now();
				if (!result) {
					if (!stored) throw new Error("missing catalog");
					await context.publish({ persist: { ...stored, checkedAt } });
					return;
				}
				if (stored && result.lastModified < stored.lastModified) throw new Error("catalog rollback");
				const entry = decode(provider, { ...result, checkedAt });
				await context.publish({ persist: entry, update: () => apply(entry) });
			},
		};
	}
}
