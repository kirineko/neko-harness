import { type CredentialStore, envApiKeyAuth, type Provider } from "@earendil-works/pi-ai";
import { credentialProvider, type ModelLoginId, providerEnvVars, supportsModelLogin } from "./credential-providers.ts";
import { type LoginStore, loginStore } from "./credentials.ts";

/** Pi must never consult ambient credentials after OAuth logout. Resolve env keys only in the selected Key branch. */
export function modelProvider(provider: Provider): Provider {
	if (provider.id === "anthropic")
		return {
			...provider,
			auth: { apiKey: envApiKeyAuth("Anthropic API key", providerEnvVars(credentialProvider("anthropic"))) },
		};
	if (!supportsModelLogin(provider.id)) return provider;
	return { ...provider, auth: { ...provider.auth, apiKey: envApiKeyAuth(provider.name, []) } };
}

export class ModelAuth {
	readonly records: LoginStore;
	readonly credentials: CredentialStore;
	readonly #keys: CredentialStore;

	constructor(storage: CredentialStore, keys = storage) {
		this.records = loginStore(storage);
		this.#keys = keys;
		this.credentials = {
			read: async (id) => {
				if (!supportsModelLogin(id)) return keys.read(id);
				const record = await this.records.readLogin(id);
				if (record?.mode === "oauth") return record.credential;
				return this.key(id);
			},
			list: () => keys.list(),
			delete: (id) => keys.delete(id),
			modify: async (id, fn, options) => {
				if (!supportsModelLogin(id)) return keys.modify(id, fn, options);
				// Pi runs its refresh callback under this transaction, rechecking expiry after obtaining the lock.
				const updated = await this.records.updateLogin(id, async (record) => {
					options?.signal?.throwIfAborted();
					if (record.mode !== "oauth" || !record.credential) return record;
					const next = await fn(record.credential);
					if (!next) return record;
					if (next.type !== "oauth") throw new Error("Unexpected credential type");
					return { ...record, credential: next };
				});
				return updated.mode === "oauth" ? updated.credential : undefined;
			},
		};
	}

	/** Host-only snapshot. Neither deriving it nor checking its generation takes the refresh lock. */
	async quotaAuthorization(id: ModelLoginId, now = Date.now()) {
		const record = await this.records.readLogin(id);
		if (record?.mode !== "oauth" || !record.credential || record.credential.expires <= now + 60_000) return;
		const { deviceId, revision } = record;
		const { access, accountId } = record.credential;
		return {
			id,
			access,
			accountId: typeof accountId === "string" ? accountId : undefined,
			isCurrent: async () => {
				const current = await this.records.readLogin(id);
				return (
					current?.mode === "oauth" &&
					!!current.credential &&
					current.deviceId === deviceId &&
					current.revision === revision
				);
			},
		};
	}

	private async key(id: ModelLoginId) {
		const saved = await this.#keys.read(id);
		if (saved?.type === "api_key" && saved.key) return saved;
		for (const name of providerEnvVars(credentialProvider(id))) {
			const key = process.env[name];
			if (key) return { type: "api_key" as const, key };
		}
		return undefined;
	}

	async select(id: ModelLoginId, mode: "key" | "oauth") {
		await this.records.updateLogin(id, async (r) => {
			if (mode === "oauth" ? !r.credential : !(await this.key(id))) throw new Error("Configure credentials first.");
			return { ...r, mode, revision: r.revision + 1 };
		});
	}

	async logout(id: ModelLoginId) {
		await this.records.updateLogin(id, async ({ credential: _, ...r }) => ({ ...r, revision: r.revision + 1 }));
	}
}
