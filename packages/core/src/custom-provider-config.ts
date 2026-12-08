import { homedir } from "node:os";
import { join } from "node:path";
import {
	CUSTOM_PROVIDER_LIMITS,
	type CustomProviderConfigInput,
	maskHeaders,
	maskHeaderValue,
	restoreMaskedHeaders,
	validateCustomProviderEntry,
} from "./custom-providers.ts";
import { WatchedJsonConfigFile } from "./json-config-file.ts";
import { isSensitiveFieldKey } from "./mcp-types.ts";

export const DEFAULT_CUSTOM_PROVIDERS_PATH = join(homedir(), ".neko", "providers.json");

export type ParsedCustomProvider = {
	readonly id: string;
	readonly enabled: boolean;
	readonly config: CustomProviderConfigInput;
};

export type ParsedCustomProvidersConfig = {
	readonly providers: readonly ParsedCustomProvider[];
	readonly entryErrors: readonly string[];
};

export type CustomProvidersConfigState = ParsedCustomProvidersConfig & {
	readonly configPath: string;
	readonly configError: string | null;
	readonly rawJson: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripBom(text: string): string {
	return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function defaultRawJson(): string {
	return `${JSON.stringify({ providers: {} }, null, 2)}\n`;
}

/**
 * Parse top-level `providers.json`. Throws on syntax error, non-object root, or non-object `providers`.
 * Individual invalid entries are skipped and reported in `entryErrors`.
 */
export function parseCustomProvidersConfigText(text: string): {
	parsed: ParsedCustomProvidersConfig;
	root: Record<string, unknown>;
} {
	if (Buffer.byteLength(text, "utf8") > CUSTOM_PROVIDER_LIMITS.maxConfigBytes) {
		throw new Error(`providers.json exceeds ${CUSTOM_PROVIDER_LIMITS.maxConfigBytes} bytes`);
	}
	const trimmed = stripBom(text).trim();
	if (trimmed === "") {
		return { parsed: { providers: [], entryErrors: [] }, root: { providers: {} } };
	}
	let value: unknown;
	try {
		value = JSON.parse(trimmed);
	} catch (error) {
		throw new Error(`Invalid providers.json syntax: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (!isRecord(value)) {
		throw new Error("providers.json must contain a JSON object");
	}
	const rawProviders = value.providers ?? {};
	if (!isRecord(rawProviders)) {
		throw new Error('providers.json: "providers" must be an object');
	}
	const entries = Object.entries(rawProviders);
	if (entries.length > CUSTOM_PROVIDER_LIMITS.maxProviders) {
		throw new Error(`providers.json exceeds limit of ${CUSTOM_PROVIDER_LIMITS.maxProviders} custom providers`);
	}
	const providers: ParsedCustomProvider[] = [];
	const entryErrors: string[] = [];
	for (const [id, raw] of entries) {
		const checked = validateCustomProviderEntry(id, raw);
		if (checked.kind === "error") {
			entryErrors.push(checked.error);
			continue;
		}
		providers.push({
			id,
			enabled: checked.config.enabled !== false,
			config: checked.config,
		});
	}
	return { parsed: { providers, entryErrors }, root: value };
}

/** Serialize one `CustomProviderConfigInput` into a canonical JSON object after validation. */
export function serializeCustomProviderInput(id: string, input: CustomProviderConfigInput): Record<string, unknown> {
	const checked = validateCustomProviderEntry(id, input);
	if (checked.kind === "error") throw new Error(checked.error);
	const cfg = checked.config;
	const entry: Record<string, unknown> = {
		name: cfg.name,
		api: cfg.api,
		baseUrl: cfg.baseUrl,
		auth: cfg.auth,
	};
	if (cfg.enabled === false) entry.enabled = false;
	if (cfg.apiKeyEnv !== undefined) entry.apiKeyEnv = cfg.apiKeyEnv;
	if (cfg.authHeader !== undefined) entry.authHeader = cfg.authHeader;
	if (cfg.headers && Object.keys(cfg.headers).length > 0) entry.headers = { ...cfg.headers };
	if (cfg.compat && Object.keys(cfg.compat).length > 0) entry.compat = { ...cfg.compat };
	entry.models = cfg.models.map((m) => ({
		id: m.id,
		...(m.name !== undefined && m.name !== m.id ? { name: m.name } : {}),
		...(m.api !== undefined ? { api: m.api } : {}),
		...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
		...(m.maxTokens !== undefined ? { maxTokens: m.maxTokens } : {}),
		...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
		...(m.input !== undefined ? { input: [...m.input] } : {}),
		...(m.thinkingLevelMap !== undefined ? { thinkingLevelMap: { ...m.thinkingLevelMap } } : {}),
		...(m.samplingParams !== undefined ? { samplingParams: { ...m.samplingParams } } : {}),
		...(m.compat !== undefined ? { compat: { ...m.compat } } : {}),
	}));
	return entry;
}

const NON_SECRET_ENTRY_KEYS = new Set(["auth", "apiKeyEnv"]);

/** Best-effort text fallback for redacting sensitive JSON string pairs when raw JSON has syntax errors. */
function redactMalformedProvidersJson(text: string): string {
	return text.replace(
		/"((?:\\.|[^"\\])+)"(\s*:\s*)"((?:\\.|[^"\\])*)"/g,
		(match, rawKey: string, sep: string, rawVal: string) => {
			let key = rawKey;
			let value = rawVal;
			try {
				key = JSON.parse(`"${rawKey}"`) as string;
				value = JSON.parse(`"${rawVal}"`) as string;
			} catch {
				// Keep raw tokens if escape decoding fails.
			}
			if (NON_SECRET_ENTRY_KEYS.has(key) || !isSensitiveFieldKey(key)) return match;
			const masked = maskHeaderValue(key, value);
			if (masked === value) return match;
			return `"${rawKey}"${sep}${JSON.stringify(masked)}`;
		},
	);
}

/** Recursively redact sensitive string fields across any JSON value, keeping `auth`/`apiKeyEnv` and `${ENV}` templates intact. */
function redactJsonNode(node: unknown): { value: unknown; changed: boolean } {
	if (Array.isArray(node)) {
		let changed = false;
		const next = node.map((item) => {
			const res = redactJsonNode(item);
			if (res.changed) changed = true;
			return res.value;
		});
		return { value: changed ? next : node, changed };
	}
	if (!isRecord(node)) return { value: node, changed: false };
	let changed = false;
	const next: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(node)) {
		if (typeof v === "string") {
			if (!NON_SECRET_ENTRY_KEYS.has(k) && isSensitiveFieldKey(k)) {
				const masked = maskHeaderValue(k, v);
				if (masked !== v) changed = true;
				next[k] = masked;
			} else {
				next[k] = v;
			}
		} else {
			const res = redactJsonNode(v);
			if (res.changed) changed = true;
			next[k] = res.value;
		}
	}
	return { value: changed ? next : node, changed };
}

/** Mask plaintext sensitive fields (including forbidden entry-level/nested `apiKey` and headers) in raw JSON returned to frontends while keeping `${ENV}` templates intact. */
export function redactRawProvidersJson(text: string): string {
	const trimmed = stripBom(text).trim();
	if (!trimmed) return text;
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return redactMalformedProvidersJson(text);
	}
	const { value, changed } = redactJsonNode(parsed);
	if (!changed) return text;
	return `${JSON.stringify(value, null, 2)}\n`;
}

/** Build frontend-safe masked header view for a parsed provider entry. */
export function toMaskedProviderEntry(entry: ParsedCustomProvider) {
	const headers = maskHeaders(entry.config.headers);
	return {
		id: entry.id,
		name: entry.config.name,
		api: entry.config.api,
		baseUrl: entry.config.baseUrl,
		enabled: entry.enabled,
		auth: entry.config.auth,
		...(entry.config.apiKeyEnv !== undefined ? { apiKeyEnv: entry.config.apiKeyEnv } : {}),
		...(entry.config.authHeader !== undefined ? { authHeader: entry.config.authHeader } : {}),
		...(headers !== undefined ? { headers } : {}),
		...(entry.config.compat !== undefined ? { compat: entry.config.compat } : {}),
		models: entry.config.models,
	};
}

/**
 * Single source of truth for `~/.neko/providers.json`: atomic locked writes, self-write suppression,
 * debounced directory watching, and last-valid fallback on malformed external edits.
 */
export class CustomProviderConfigStore {
	readonly path: string;
	readonly #file: WatchedJsonConfigFile;

	#state: CustomProvidersConfigState;
	readonly #listeners = new Set<(state: CustomProvidersConfigState) => void>();

	constructor(path: string = DEFAULT_CUSTOM_PROVIDERS_PATH, options: { debounceMs?: number } = {}) {
		this.path = path;
		this.#file = new WatchedJsonConfigFile(path, {
			busyMessage: "Custom provider config file is busy or unavailable.",
			debounceMs: options.debounceMs ?? CUSTOM_PROVIDER_LIMITS.watchDebounceMs,
		});
		this.#state = {
			configPath: path,
			providers: [],
			entryErrors: [],
			configError: null,
			rawJson: defaultRawJson(),
		};
	}

	get state(): CustomProvidersConfigState {
		return this.#state;
	}

	subscribe(listener: (state: CustomProvidersConfigState) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	/** Read and parse `providers.json` from disk without creating it when absent. */
	async reload(): Promise<CustomProvidersConfigState> {
		let text: string | null;
		try {
			text = await this.#file.readRaw();
		} catch (error) {
			const message = `Cannot read providers.json: ${error instanceof Error ? error.message : String(error)}`;
			this.#state = { ...this.#state, configError: message };
			this.#emit();
			return this.#state;
		}
		if (text === null) {
			this.#file.markApplied(null);
			this.#state = {
				configPath: this.path,
				providers: [],
				entryErrors: [],
				configError: null,
				rawJson: defaultRawJson(),
			};
			this.#emit();
			return this.#state;
		}
		this.#file.markApplied(text);
		try {
			const { parsed } = parseCustomProvidersConfigText(text);
			this.#state = {
				configPath: this.path,
				providers: parsed.providers,
				entryErrors: parsed.entryErrors,
				configError: null,
				rawJson: redactRawProvidersJson(text),
			};
		} catch (error) {
			// Keep the last valid providers list so a syntax error does not drop active custom providers.
			this.#state = {
				...this.#state,
				configError: error instanceof Error ? error.message : String(error),
				rawJson: redactRawProvidersJson(text),
			};
		}
		this.#emit();
		return this.#state;
	}

	/** Start watching the directory containing `providers.json` for external edits. */
	startWatching(): void {
		this.#file.startWatching(() => {
			void this.reload();
		});
	}

	async upsertProvider(
		id: string,
		input: CustomProviderConfigInput,
		options?: { createOnly?: boolean },
	): Promise<CustomProvidersConfigState> {
		return this.#mutate((root, providers) => {
			if (options?.createOnly && Object.hasOwn(providers, id)) {
				throw new Error(`Custom provider "${id}" already exists`);
			}
			const existingRaw = providers[id];
			const existingHeaders =
				isRecord(existingRaw) && isRecord(existingRaw.headers)
					? (existingRaw.headers as Record<string, string>)
					: undefined;
			const restoredHeaders = restoreMaskedHeaders(input.headers, existingHeaders);
			const nextInput: CustomProviderConfigInput = {
				...input,
				...(restoredHeaders !== undefined ? { headers: restoredHeaders } : { headers: undefined }),
			};
			const serialized = serializeCustomProviderInput(id, nextInput);
			if (!Object.hasOwn(providers, id) && Object.keys(providers).length >= CUSTOM_PROVIDER_LIMITS.maxProviders) {
				throw new Error(`providers.json exceeds limit of ${CUSTOM_PROVIDER_LIMITS.maxProviders} custom providers`);
			}
			providers[id] = serialized;
			root.providers = providers;
		});
	}

	async removeProvider(id: string): Promise<CustomProvidersConfigState> {
		return this.#mutate((root, providers) => {
			if (!Object.hasOwn(providers, id)) {
				throw new Error(`Custom provider "${id}" not found`);
			}
			delete providers[id];
			root.providers = providers;
		});
	}

	async setEnabled(id: string, enabled: boolean): Promise<CustomProvidersConfigState> {
		return this.#mutate((root, providers) => {
			const existing = providers[id];
			if (!isRecord(existing)) {
				throw new Error(`Custom provider "${id}" not found`);
			}
			const next = { ...existing };
			if (enabled) delete next.enabled;
			else next.enabled = false;
			const checked = validateCustomProviderEntry(id, next);
			if (checked.kind === "error") throw new Error(checked.error);
			providers[id] = next;
			root.providers = providers;
		});
	}

	/** Validate and atomically replace `providers.json` with raw JSON text (rejects any syntax or entry error). */
	async saveRawJson(rawText: string): Promise<CustomProvidersConfigState> {
		let nextParsed: ParsedCustomProvidersConfig | undefined;
		const writtenText = await this.#file.writeAtomic(async (currentText) => {
			const { parsed: incomingParsed, root: incomingRoot } = parseCustomProvidersConfigText(rawText);
			if (incomingParsed.entryErrors.length > 0) {
				throw new Error(incomingParsed.entryErrors.join("; "));
			}
			// Preserve existing sensitive header values if the user kept the redacted mask sentinel.
			let existingProviders: Record<string, unknown> = {};
			if (currentText) {
				try {
					const current = parseCustomProvidersConfigText(currentText);
					if (isRecord(current.root.providers)) existingProviders = current.root.providers;
				} catch {
					// Current file on disk may be malformed; overwrite directly.
				}
			}
			let restoredAny = false;
			const incomingProviders = isRecord(incomingRoot.providers) ? { ...incomingRoot.providers } : {};
			for (const [id, rawEntry] of Object.entries(incomingProviders)) {
				if (!isRecord(rawEntry) || !isRecord(rawEntry.headers)) continue;
				const prev = existingProviders[id];
				const prevHeaders =
					isRecord(prev) && isRecord(prev.headers) ? (prev.headers as Record<string, string>) : undefined;
				const incomingStrings: Record<string, string> = {};
				for (const [hk, hv] of Object.entries(rawEntry.headers)) {
					if (typeof hv === "string") incomingStrings[hk] = hv;
				}
				const restored = restoreMaskedHeaders(incomingStrings, prevHeaders) ?? {};
				for (const [hk, hv] of Object.entries(restored)) {
					if (incomingStrings[hk] !== hv) restoredAny = true;
				}
				incomingProviders[id] = { ...rawEntry, headers: restored };
			}
			const finalText = restoredAny
				? `${JSON.stringify({ ...incomingRoot, providers: incomingProviders }, null, 2)}\n`
				: rawText.endsWith("\n")
					? rawText
					: `${rawText}\n`;
			const verified = parseCustomProvidersConfigText(finalText);
			if (verified.parsed.entryErrors.length > 0) {
				throw new Error(verified.parsed.entryErrors.join("; "));
			}
			nextParsed = verified.parsed;
			return finalText;
		});
		if (nextParsed) {
			this.#state = {
				configPath: this.path,
				providers: nextParsed.providers,
				entryErrors: [],
				configError: null,
				rawJson: redactRawProvidersJson(writtenText),
			};
			this.#file.tryAttachWatcher();
			this.#emit();
		}
		return this.#state;
	}

	async #mutate(
		edit: (root: Record<string, unknown>, providers: Record<string, unknown>) => void,
	): Promise<CustomProvidersConfigState> {
		let nextParsed: ParsedCustomProvidersConfig | undefined;
		const writtenText = await this.#file.writeAtomic(async (currentText) => {
			const { root } = parseCustomProvidersConfigText(currentText ?? "");
			const existingProviders = isRecord(root.providers) ? { ...root.providers } : {};
			const nextRoot = { ...root };
			edit(nextRoot, existingProviders);
			const nextText = `${JSON.stringify(nextRoot, null, 2)}\n`;
			const checked = parseCustomProvidersConfigText(nextText);
			nextParsed = checked.parsed;
			return nextText;
		});
		if (nextParsed) {
			this.#state = {
				configPath: this.path,
				providers: nextParsed.providers,
				entryErrors: nextParsed.entryErrors,
				configError: null,
				rawJson: redactRawProvidersJson(writtenText),
			};
			this.#file.tryAttachWatcher();
			this.#emit();
		}
		return this.#state;
	}

	#emit(): void {
		for (const listener of this.#listeners) listener(this.#state);
	}

	close(): void {
		this.#file.close();
		this.#listeners.clear();
	}
}
