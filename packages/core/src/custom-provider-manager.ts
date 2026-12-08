import type { CredentialStore, Model, Provider, ProviderHeaders, ProviderStreams } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createProvider, type MutableModels } from "@earendil-works/pi-ai/models";
import type { CredentialStatus } from "./credentials.ts";
import {
	CustomProviderConfigStore,
	type CustomProvidersConfigState,
	DEFAULT_CUSTOM_PROVIDERS_PATH,
	type ParsedCustomProvider,
	toMaskedProviderEntry,
} from "./custom-provider-config.ts";
import { type DiscoverCustomProviderDeps, discoverCustomProviderModels } from "./custom-provider-discovery.ts";
import {
	CUSTOM_PROVIDER_LIMITS,
	type CustomProviderApi,
	type CustomProviderAuthMode,
	type CustomProviderConfigInput,
	type CustomProvidersSnapshot,
	type DiscoverModelsResult,
	restoreMaskedHeaders,
} from "./custom-providers.ts";
import { expandRecordTemplates } from "./mcp-config.ts";

const LOCAL_KEY_PLACEHOLDER = "local";

const LAZY_APIS: Record<CustomProviderApi, ProviderStreams> = {
	"openai-completions": openAICompletionsApi(),
	"openai-responses": openAIResponsesApi(),
	"anthropic-messages": anthropicMessagesApi(),
	"google-generative-ai": googleGenerativeAIApi(),
};

function mergeCompat(
	base: Readonly<Record<string, unknown>> | undefined,
	override: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> | undefined {
	if (!base && !override) return undefined;
	return { ...base, ...override };
}

/** Build a `pi-ai` `Provider` from one validated custom provider entry. */
export function buildPiCustomProvider(
	entry: ParsedCustomProvider,
	envProvider: () => NodeJS.ProcessEnv = () => process.env,
): Provider<CustomProviderApi> {
	const cfg = entry.config;
	const models: Model<CustomProviderApi>[] = cfg.models.map((m) => {
		const compat = mergeCompat(cfg.compat, m.compat);
		return {
			id: m.id,
			name: m.name ?? m.id,
			api: m.api ?? cfg.api,
			provider: entry.id,
			baseUrl: cfg.baseUrl,
			reasoning: m.reasoning ?? false,
			...(m.thinkingLevelMap
				? { thinkingLevelMap: m.thinkingLevelMap as Model<CustomProviderApi>["thinkingLevelMap"] }
				: {}),
			input: (m.input ? [...m.input] : ["text"]) as ("text" | "image")[],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: m.contextWindow ?? CUSTOM_PROVIDER_LIMITS.defaultContextWindow,
			maxTokens: m.maxTokens ?? CUSTOM_PROVIDER_LIMITS.defaultMaxTokens,
			...(m.samplingParams ? { samplingParams: { ...m.samplingParams } } : {}),
			...(compat ? { compat: compat as Model<CustomProviderApi>["compat"] } : {}),
		};
	});

	const resolveHeaders = (): ProviderHeaders | undefined => {
		if (!cfg.headers) return undefined;
		return expandRecordTemplates(cfg.headers, envProvider());
	};

	const withBearerHeader = (
		headers: ProviderHeaders | undefined,
		apiKey: string,
		enabled: boolean,
	): ProviderHeaders | undefined => {
		if (!enabled) return headers;
		return { ...headers, Authorization: `Bearer ${apiKey}` };
	};

	return createProvider<CustomProviderApi>({
		id: entry.id,
		name: cfg.name,
		baseUrl: cfg.baseUrl,
		auth: {
			apiKey: {
				name: `${cfg.name} API key`,
				login: async (interaction) => {
					interaction.signal.throwIfAborted();
					const key = await interaction.prompt({ type: "secret", message: `Enter ${cfg.name} API key` });
					interaction.signal.throwIfAborted();
					return { type: "api_key", key };
				},
				check: async ({ ctx, credential, signal }) => {
					signal.throwIfAborted();
					if (cfg.auth === "none") {
						return { type: "api_key", source: "keyless" };
					}
					if (credential?.key?.trim()) {
						return { type: "api_key", source: "stored credential" };
					}
					if (cfg.apiKeyEnv) {
						const envValue = (await ctx.env(cfg.apiKeyEnv))?.trim();
						signal.throwIfAborted();
						if (envValue) return { type: "api_key", source: cfg.apiKeyEnv };
					}
					return undefined;
				},
				resolve: async ({ ctx, credential, signal }) => {
					signal.throwIfAborted();
					const expandedHeaders = resolveHeaders();
					const savedKey = credential?.key?.trim();
					const envKey = cfg.apiKeyEnv ? (await ctx.env(cfg.apiKeyEnv))?.trim() : undefined;
					signal.throwIfAborted();

					if (cfg.auth === "none") {
						const effectiveKey = savedKey || envKey || LOCAL_KEY_PLACEHOLDER;
						const sendBearer = Boolean(cfg.authHeader && (savedKey || envKey));
						const headers = withBearerHeader(expandedHeaders, effectiveKey, sendBearer);
						return {
							auth: {
								apiKey: effectiveKey,
								...(headers ? { headers } : {}),
							},
							...(credential?.env ? { env: credential.env } : {}),
							source: savedKey ? "stored credential" : envKey && cfg.apiKeyEnv ? cfg.apiKeyEnv : "keyless",
						};
					}

					const effectiveKey = savedKey || envKey;
					if (!effectiveKey) return undefined;
					const headers = withBearerHeader(expandedHeaders, effectiveKey, Boolean(cfg.authHeader));
					return {
						auth: {
							apiKey: effectiveKey,
							...(headers ? { headers } : {}),
						},
						...(credential?.env ? { env: credential.env } : {}),
						source: savedKey ? "stored credential" : (cfg.apiKeyEnv ?? "environment"),
					};
				},
			},
		},
		models,
		api: LAZY_APIS,
	});
}

export type CustomProviderUpsertInput = {
	readonly id: string;
	readonly config: CustomProviderConfigInput;
	readonly apiKey?: string;
	readonly removeApiKey?: boolean;
	readonly createOnly?: boolean;
};

export type CustomProviderDiscoverInput = {
	readonly id?: string;
	readonly api: CustomProviderApi;
	readonly baseUrl: string;
	readonly auth: CustomProviderAuthMode;
	readonly apiKey?: string;
	readonly apiKeyEnv?: string;
	readonly authHeader?: boolean;
	readonly headers?: Readonly<Record<string, string>>;
};

export type CustomProviderManagerOptions = {
	readonly configPath?: string;
	readonly watch?: boolean;
	readonly discoveryDeps?: DiscoverCustomProviderDeps;
	readonly env?: () => NodeJS.ProcessEnv;
};

/**
 * Coordinates `~/.neko/providers.json`, `MutableModels` registration, credential cleanup,
 * and on-demand model discovery.
 */
export class CustomProviderManager {
	readonly #store: CustomProviderConfigStore;
	readonly #models: MutableModels;
	readonly #credentials: CredentialStore;
	readonly #watch: boolean;
	readonly #discoveryDeps: DiscoverCustomProviderDeps;
	readonly #envProvider: () => NodeJS.ProcessEnv;

	#revision = 0;
	#entries = new Map<string, ParsedCustomProvider>();
	#registeredIds = new Set<string>();
	#unsubscribeStore: (() => void) | null = null;
	readonly #listeners = new Set<(snapshot: CustomProvidersSnapshot) => void>();

	constructor(models: MutableModels, credentials: CredentialStore, options: CustomProviderManagerOptions = {}) {
		this.#models = models;
		this.#credentials = credentials;
		this.#watch = options.watch ?? true;
		this.#discoveryDeps = options.discoveryDeps ?? {};
		this.#envProvider = options.env ?? (() => process.env);
		this.#store = new CustomProviderConfigStore(options.configPath ?? DEFAULT_CUSTOM_PROVIDERS_PATH);
	}

	async start(): Promise<void> {
		this.#unsubscribeStore = this.#store.subscribe((state) => {
			this.#applyConfigState(state);
		});
		await this.#store.reload();
		if (this.#watch) this.#store.startWatching();
	}

	#applyConfigState(state: CustomProvidersConfigState): void {
		const nextEntries = new Map<string, ParsedCustomProvider>();
		for (const entry of state.providers) {
			nextEntries.set(entry.id, entry);
		}
		for (const existingId of this.#registeredIds) {
			if (!nextEntries.has(existingId)) {
				this.#models.deleteProvider(existingId);
			}
		}
		const nextRegistered = new Set<string>();
		for (const entry of state.providers) {
			this.#models.setProvider(buildPiCustomProvider(entry, this.#envProvider));
			nextRegistered.add(entry.id);
		}
		this.#entries = nextEntries;
		this.#registeredIds = nextRegistered;
		this.#revision += 1;
		const snap = this.snapshot();
		for (const listener of this.#listeners) listener(snap);
	}

	snapshot(): CustomProvidersSnapshot {
		const state = this.#store.state;
		return {
			revision: this.#revision,
			configPath: state.configPath,
			configError: state.configError,
			entryErrors: state.entryErrors,
			rawJson: state.rawJson,
			providers: state.providers.map(toMaskedProviderEntry),
		};
	}

	subscribe(listener: (snapshot: CustomProvidersSnapshot) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	getEntry(id: string): ParsedCustomProvider | undefined {
		return this.#entries.get(id);
	}

	has(id: string): boolean {
		return this.#entries.has(id);
	}

	isEnabled(id: string): boolean {
		return this.#entries.get(id)?.enabled ?? false;
	}

	async credentialStatus(id: string): Promise<CredentialStatus> {
		const entry = this.#entries.get(id);
		if (!entry) throw new Error(`Unknown custom provider: ${id}`);
		const saved = await this.#credentials.read(id);
		const savedConfigured = Boolean(saved?.type === "api_key" && saved.key?.trim());
		const env = this.#envProvider();
		const environmentConfigured = Boolean(entry.config.apiKeyEnv && env[entry.config.apiKeyEnv]?.trim());
		const source: CredentialStatus["source"] = savedConfigured
			? "saved"
			: environmentConfigured
				? "environment"
				: entry.config.auth === "none"
					? "keyless"
					: "none";
		return { savedConfigured, environmentConfigured, source };
	}

	async upsertProvider(input: CustomProviderUpsertInput): Promise<CustomProvidersSnapshot> {
		if (input.apiKey !== undefined && input.apiKey !== "") {
			if (/[\r\n\0]/.test(input.apiKey)) {
				throw new Error("API key cannot contain control characters.");
			}
			if (!input.apiKey.trim()) {
				throw new Error("API key cannot be blank.");
			}
		}
		const previousEntry = this.#entries.get(input.id);
		await this.#store.upsertProvider(input.id, input.config, { createOnly: input.createOnly });
		try {
			if (input.removeApiKey) {
				await this.#credentials.delete(input.id);
			} else if (input.apiKey?.trim()) {
				await this.#credentials.modify(input.id, async () => ({
					type: "api_key",
					key: input.apiKey!.trim(),
				}));
			}
		} catch (error) {
			if (!previousEntry) {
				await this.#store.removeProvider(input.id).catch(() => {});
			} else {
				await this.#store.upsertProvider(input.id, previousEntry.config).catch(() => {});
			}
			throw error;
		}
		return this.snapshot();
	}

	async removeProvider(id: string): Promise<CustomProvidersSnapshot> {
		await this.#store.removeProvider(id);
		if ((await this.#credentials.read(id)) !== undefined) {
			await this.#credentials.delete(id);
		}
		return this.snapshot();
	}

	async setEnabled(id: string, enabled: boolean): Promise<CustomProvidersSnapshot> {
		await this.#store.setEnabled(id, enabled);
		return this.snapshot();
	}

	async saveRawConfig(rawJson: string): Promise<CustomProvidersSnapshot> {
		const previousIds = new Set(this.#entries.keys());
		await this.#store.saveRawJson(rawJson);
		const currentIds = new Set(this.#entries.keys());
		for (const removedId of previousIds) {
			if (!currentIds.has(removedId) && (await this.#credentials.read(removedId)) !== undefined) {
				await this.#credentials.delete(removedId);
			}
		}
		return this.snapshot();
	}

	async discoverModels(input: CustomProviderDiscoverInput): Promise<DiscoverModelsResult> {
		const existing = input.id ? this.#entries.get(input.id) : undefined;
		const env = this.#envProvider();
		let apiKey: string | undefined;
		if (input.auth === "api-key") {
			apiKey = input.apiKey?.trim() || undefined;
			if (!apiKey && input.id) {
				const saved = await this.#credentials.read(input.id);
				if (saved?.type === "api_key" && saved.key?.trim()) {
					apiKey = saved.key.trim();
				}
			}
			const apiKeyEnv =
				input.apiKeyEnv !== undefined ? input.apiKeyEnv.trim() || undefined : existing?.config.apiKeyEnv;
			if (!apiKey && apiKeyEnv) {
				apiKey = env[apiKeyEnv]?.trim() || undefined;
			}
		}

		const headers = restoreMaskedHeaders(input.headers, existing?.config.headers);

		return discoverCustomProviderModels(
			{
				api: input.api,
				baseUrl: input.baseUrl,
				auth: input.auth,
				...(apiKey ? { apiKey } : {}),
				...(input.authHeader !== undefined ? { authHeader: input.authHeader } : {}),
				...(headers ? { headers } : {}),
			},
			{ env, ...this.#discoveryDeps },
		);
	}

	close(): void {
		if (this.#unsubscribeStore) {
			this.#unsubscribeStore();
			this.#unsubscribeStore = null;
		}
		this.#store.close();
		this.#listeners.clear();
	}
}
