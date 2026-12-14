/**
 * Browser-safe custom model provider types, presets, validation and redaction helpers.
 * Shared across core, gateway, web and TUI via `@neko-harness/core/custom-providers`.
 */

import { isCredentialProvider } from "./credential-providers.ts";
import { isPureEnvTemplate, isSensitiveFieldKey, maskSecretValue, SECRET_MASK_SENTINEL } from "./mcp-types.ts";

export { SECRET_MASK_SENTINEL };

export const CUSTOM_PROVIDER_APIS = [
	"openai-completions",
	"openai-responses",
	"anthropic-messages",
	"google-generative-ai",
] as const;

export type CustomProviderApi = (typeof CUSTOM_PROVIDER_APIS)[number];

export const CUSTOM_PROVIDER_AUTH_MODES = ["api-key", "none"] as const;

export type CustomProviderAuthMode = (typeof CUSTOM_PROVIDER_AUTH_MODES)[number];

export type CustomModelInputModality = "text" | "image";

export const CUSTOM_PROVIDER_LIMITS = {
	maxProviders: 32,
	maxModelsPerProvider: 200,
	maxHeaders: 20,
	maxConfigBytes: 512 * 1024,
	watchDebounceMs: 250,
	discoverTimeoutMs: 8_000,
	discoverMaxResponseBytes: 4 * 1024 * 1024,
	discoverMaxModels: 500,
	defaultContextWindow: 128_000,
	defaultMaxTokens: 16_384,
} as const;

export type CustomModelConfig = {
	readonly id: string;
	readonly name?: string;
	readonly api?: CustomProviderApi;
	readonly contextWindow?: number;
	readonly maxTokens?: number;
	readonly reasoning?: boolean;
	readonly input?: readonly CustomModelInputModality[];
	readonly thinkingLevelMap?: Readonly<Record<string, string | null>>;
	readonly samplingParams?: Readonly<Record<string, unknown>>;
	readonly compat?: Readonly<Record<string, unknown>>;
};

export type CustomProviderConfigInput = {
	readonly name: string;
	readonly api: CustomProviderApi;
	readonly baseUrl: string;
	readonly enabled?: boolean;
	readonly auth: CustomProviderAuthMode;
	readonly apiKeyEnv?: string;
	readonly authHeader?: boolean;
	readonly headers?: Readonly<Record<string, string>>;
	readonly compat?: Readonly<Record<string, unknown>>;
	readonly models: readonly CustomModelConfig[];
};

export type CustomProviderEntrySnapshot = {
	readonly id: string;
	readonly name: string;
	readonly api: CustomProviderApi;
	readonly baseUrl: string;
	readonly enabled: boolean;
	readonly auth: CustomProviderAuthMode;
	readonly apiKeyEnv?: string;
	readonly authHeader?: boolean;
	readonly headers?: Readonly<Record<string, string>>;
	readonly compat?: Readonly<Record<string, unknown>>;
	readonly models: readonly CustomModelConfig[];
};

export type CustomProvidersSnapshot = {
	readonly revision: number;
	readonly configPath: string;
	readonly configError: string | null;
	readonly entryErrors: readonly string[];
	readonly rawJson: string;
	readonly providers: readonly CustomProviderEntrySnapshot[];
};

export type DiscoveredModelInfo = {
	readonly id: string;
	readonly name?: string;
	readonly contextWindow?: number;
	readonly maxTokens?: number;
	readonly reasoning?: boolean;
	readonly input?: readonly CustomModelInputModality[];
};

export type DiscoverModelsResult = {
	readonly models: readonly DiscoveredModelInfo[];
	readonly truncated: boolean;
};

export type CustomProviderPreset = {
	readonly key: string;
	readonly suggestedId: string;
	readonly name: string;
	readonly api: CustomProviderApi;
	readonly baseUrl: string;
	readonly auth: CustomProviderAuthMode;
	readonly local: boolean;
	readonly compat?: Readonly<Record<string, unknown>>;
};

const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";
const OPENAI_COMPAT_PLACEHOLDER_URL = "https://api.example.com/v1";
const OPENAI_OFFICIAL_BASE_URL = "https://api.openai.com/v1";
const ANTHROPIC_OFFICIAL_BASE_URL = "https://api.anthropic.com";
const GOOGLE_OFFICIAL_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

const LOCAL_OPENAI_COMPAT: Readonly<Record<string, unknown>> = {
	supportsStore: false,
	supportsReasoningEffort: false,
	maxTokensField: "max_tokens",
	supportsStrictMode: false,
};

export const CUSTOM_PROVIDER_PRESETS: readonly CustomProviderPreset[] = [
	{
		key: "ollama",
		suggestedId: "ollama",
		name: "Ollama",
		api: "openai-completions",
		baseUrl: DEFAULT_OLLAMA_BASE_URL,
		auth: "none",
		local: true,
		compat: LOCAL_OPENAI_COMPAT,
	},
	{
		key: "lmstudio",
		suggestedId: "lmstudio",
		name: "LM Studio",
		api: "openai-completions",
		baseUrl: "http://127.0.0.1:1234/v1",
		auth: "none",
		local: true,
		compat: LOCAL_OPENAI_COMPAT,
	},
	{
		key: "llama-cpp",
		suggestedId: "llama-cpp",
		name: "llama.cpp",
		api: "openai-completions",
		baseUrl: "http://127.0.0.1:8080/v1",
		auth: "none",
		local: true,
		compat: LOCAL_OPENAI_COMPAT,
	},
	{
		key: "vllm",
		suggestedId: "vllm",
		name: "vLLM",
		api: "openai-completions",
		baseUrl: "http://127.0.0.1:8000/v1",
		auth: "none",
		local: true,
		compat: {
			supportsStore: false,
			maxTokensField: "max_tokens",
		},
	},
	{
		key: "openai-compat",
		suggestedId: "openai-custom",
		name: "OpenAI Compatible",
		api: "openai-completions",
		baseUrl: OPENAI_COMPAT_PLACEHOLDER_URL,
		auth: "api-key",
		local: false,
	},
	{
		key: "anthropic-compat",
		suggestedId: "anthropic-proxy",
		name: "Anthropic",
		api: "anthropic-messages",
		baseUrl: ANTHROPIC_OFFICIAL_BASE_URL,
		auth: "api-key",
		local: false,
	},
	{
		key: "google-compat",
		suggestedId: "gemini-custom",
		name: "Gemini Compatible",
		api: "google-generative-ai",
		baseUrl: GOOGLE_OFFICIAL_BASE_URL,
		auth: "api-key",
		local: false,
	},
];

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ENV_VAR_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isCustomProviderApi(value: unknown): value is CustomProviderApi {
	return typeof value === "string" && (CUSTOM_PROVIDER_APIS as readonly string[]).includes(value);
}

export function isCustomProviderAuthMode(value: unknown): value is CustomProviderAuthMode {
	return value === "api-key" || value === "none";
}

export function isValidEnvVarName(value: string): boolean {
	return ENV_VAR_PATTERN.test(value);
}

/** Built-ins not exposed by Neko, including the separately constructed Google AI Ultra. */
export const RESERVED_PI_IDS: readonly string[] = [
	"amazon-bedrock",
	"azure",
	"cloudflare-ai-gateway",
	"cloudflare-workers-ai",
	"github-copilot",
	"google-ai-ultra",
	"google-vertex",
	"openai-codex",
	"radius",
	"typesafe",
];

/** Validate a custom provider id; returns an error message or `null` when valid. */
export function validateCustomProviderId(id: string): string | null {
	if (!PROVIDER_ID_PATTERN.test(id)) {
		return `invalid provider id "${id}" (use lowercase letters, digits, ".", "_" and "-", 1-64 chars)`;
	}
	if (isCredentialProvider(id) || RESERVED_PI_IDS.includes(id)) {
		return `provider id "${id}" conflicts with a built-in provider`;
	}
	return null;
}

/** Derive a valid slug id from a display name for form auto-fill. */
export function slugifyCustomProviderId(name: string): string {
	const raw = name
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[^a-z0-9]+/, "")
		.replace(/-+$/, "")
		.slice(0, 64);
	return raw;
}

export function isControlCharCode(code: number): boolean {
	return code < 32 || (code >= 127 && code <= 159);
}

function hasControlChar(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		if (isControlCharCode(value.charCodeAt(i))) return true;
	}
	return false;
}

/** Validate an HTTP or HTTPS baseUrl for a custom provider; returns an error message or `null`. */
export function validateCustomProviderBaseUrl(value: string): string | null {
	const trimmed = value.trim();
	if (!trimmed) return "baseUrl is required";
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return `invalid baseUrl "${trimmed}"`;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return `baseUrl must use http:// or https:// (got ${parsed.protocol})`;
	}
	if (!parsed.hostname) return "baseUrl must include a hostname";
	if (parsed.username || parsed.password) {
		return "baseUrl must not include credentials";
	}
	if (parsed.search || parsed.hash) {
		return "baseUrl must not include query parameters or fragments";
	}
	return null;
}

export function maskHeaderValue(key: string, value: string): string {
	if (!isSensitiveFieldKey(key)) return value;
	if (!value || isPureEnvTemplate(value)) return value;
	return maskSecretValue(value);
}

export function maskHeaders(headers: Readonly<Record<string, string>> | undefined): Record<string, string> | undefined {
	if (!headers || Object.keys(headers).length === 0) return undefined;
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(headers)) {
		out[key] = maskHeaderValue(key, value);
	}
	return out;
}

/** Restore masked sensitive header sentinels from an existing headers map when saving or probing. */
export function restoreMaskedHeaders(
	incoming: Readonly<Record<string, string>> | undefined,
	existing: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
	if (!incoming || Object.keys(incoming).length === 0) return undefined;
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(incoming)) {
		if (v === SECRET_MASK_SENTINEL) {
			if (isSensitiveFieldKey(k) && existing && Object.hasOwn(existing, k)) {
				out[k] = existing[k]!;
			} else {
				throw new Error(`Header "${k}" contains a masked placeholder; re-enter its value`);
			}
		} else {
			out[k] = v;
		}
	}
	return out;
}

const VALID_THINKING_KEYS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

function validateModelEntry(
	providerId: string,
	raw: unknown,
	index: number,
): { kind: "ok"; model: CustomModelConfig } | { kind: "error"; error: string } {
	if (!isRecord(raw)) {
		return { kind: "error", error: `provider "${providerId}": models[${index}] must be an object` };
	}
	if (typeof raw.id !== "string" || !raw.id.trim()) {
		return { kind: "error", error: `provider "${providerId}": models[${index}].id must be a non-empty string` };
	}
	const id = raw.id.trim();
	if (hasControlChar(id)) {
		return {
			kind: "error",
			error: `provider "${providerId}": models[${index}].id must not contain control characters`,
		};
	}
	if (id.length > 256) {
		return { kind: "error", error: `provider "${providerId}": model "${id}" id exceeds 256 characters` };
	}
	let name: string | undefined;
	if (raw.name !== undefined) {
		if (typeof raw.name !== "string" || !raw.name.trim()) {
			return { kind: "error", error: `provider "${providerId}", model "${id}": name must be a non-empty string` };
		}
		if (hasControlChar(raw.name)) {
			return {
				kind: "error",
				error: `provider "${providerId}", model "${id}": name must not contain control characters`,
			};
		}
		name = raw.name.trim();
	}
	let api: CustomProviderApi | undefined;
	if (raw.api !== undefined) {
		if (!isCustomProviderApi(raw.api)) {
			return {
				kind: "error",
				error: `provider "${providerId}", model "${id}": unsupported api "${String(raw.api)}"`,
			};
		}
		api = raw.api;
	}
	let contextWindow: number | undefined;
	if (raw.contextWindow !== undefined) {
		if (typeof raw.contextWindow !== "number" || !Number.isFinite(raw.contextWindow) || raw.contextWindow <= 0) {
			return {
				kind: "error",
				error: `provider "${providerId}", model "${id}": contextWindow must be a positive number`,
			};
		}
		contextWindow = Math.floor(raw.contextWindow);
	}
	let maxTokens: number | undefined;
	if (raw.maxTokens !== undefined) {
		if (typeof raw.maxTokens !== "number" || !Number.isFinite(raw.maxTokens) || raw.maxTokens <= 0) {
			return {
				kind: "error",
				error: `provider "${providerId}", model "${id}": maxTokens must be a positive number`,
			};
		}
		maxTokens = Math.floor(raw.maxTokens);
	}
	let reasoning: boolean | undefined;
	if (raw.reasoning !== undefined) {
		if (typeof raw.reasoning !== "boolean") {
			return { kind: "error", error: `provider "${providerId}", model "${id}": reasoning must be a boolean` };
		}
		reasoning = raw.reasoning;
	}
	let input: CustomModelInputModality[] | undefined;
	if (raw.input !== undefined) {
		if (!Array.isArray(raw.input) || raw.input.length === 0) {
			return { kind: "error", error: `provider "${providerId}", model "${id}": input must be a non-empty array` };
		}
		const seen = new Set<CustomModelInputModality>();
		for (const item of raw.input) {
			if (item !== "text" && item !== "image") {
				return {
					kind: "error",
					error: `provider "${providerId}", model "${id}": unsupported input modality "${String(item)}"`,
				};
			}
			seen.add(item);
		}
		input = [...seen];
	}
	let thinkingLevelMap: Record<string, string | null> | undefined;
	if (raw.thinkingLevelMap !== undefined) {
		if (!isRecord(raw.thinkingLevelMap)) {
			return { kind: "error", error: `provider "${providerId}", model "${id}": thinkingLevelMap must be an object` };
		}
		thinkingLevelMap = {};
		for (const [level, mapped] of Object.entries(raw.thinkingLevelMap)) {
			if (!VALID_THINKING_KEYS.has(level)) {
				return {
					kind: "error",
					error: `provider "${providerId}", model "${id}": unknown thinkingLevelMap key "${level}"`,
				};
			}
			if (mapped !== null && (typeof mapped !== "string" || !mapped.trim())) {
				return {
					kind: "error",
					error: `provider "${providerId}", model "${id}": thinkingLevelMap.${level} must be a non-empty string or null`,
				};
			}
			thinkingLevelMap[level] = mapped;
		}
	}
	let samplingParams: Record<string, unknown> | undefined;
	if (raw.samplingParams !== undefined) {
		if (!isRecord(raw.samplingParams)) {
			return { kind: "error", error: `provider "${providerId}", model "${id}": samplingParams must be an object` };
		}
		samplingParams = { ...raw.samplingParams };
	}
	let compat: Record<string, unknown> | undefined;
	if (raw.compat !== undefined) {
		if (!isRecord(raw.compat)) {
			return { kind: "error", error: `provider "${providerId}", model "${id}": compat must be an object` };
		}
		compat = { ...raw.compat };
	}
	return {
		kind: "ok",
		model: {
			id,
			...(name !== undefined ? { name } : {}),
			...(api !== undefined ? { api } : {}),
			...(contextWindow !== undefined ? { contextWindow } : {}),
			...(maxTokens !== undefined ? { maxTokens } : {}),
			...(reasoning !== undefined ? { reasoning } : {}),
			...(input !== undefined ? { input } : {}),
			...(thinkingLevelMap !== undefined ? { thinkingLevelMap } : {}),
			...(samplingParams !== undefined ? { samplingParams } : {}),
			...(compat !== undefined ? { compat } : {}),
		},
	};
}

/** Validate and normalize one custom provider entry from JSON or RPC input. */
export function validateCustomProviderEntry(
	id: string,
	raw: unknown,
): { kind: "ok"; config: CustomProviderConfigInput } | { kind: "error"; error: string } {
	const idError = validateCustomProviderId(id);
	if (idError) return { kind: "error", error: idError };
	if (!isRecord(raw)) {
		return { kind: "error", error: `provider "${id}": entry must be an object` };
	}
	if (Object.hasOwn(raw, "apiKey") && raw.apiKey !== undefined) {
		return {
			kind: "error",
			error: `provider "${id}": plaintext "apiKey" is not allowed in providers.json; save the key in credentials storage or set "apiKeyEnv"`,
		};
	}
	const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id;
	if (hasControlChar(name)) {
		return { kind: "error", error: `provider "${id}": name must not contain control characters` };
	}
	if (name.length > 80) {
		return { kind: "error", error: `provider "${id}": name exceeds 80 characters` };
	}
	if (!isCustomProviderApi(raw.api)) {
		return {
			kind: "error",
			error: `provider "${id}": api must be one of ${CUSTOM_PROVIDER_APIS.join(", ")}`,
		};
	}
	if (typeof raw.baseUrl !== "string") {
		return { kind: "error", error: `provider "${id}": baseUrl must be a string` };
	}
	const baseUrlError = validateCustomProviderBaseUrl(raw.baseUrl);
	if (baseUrlError) {
		return { kind: "error", error: `provider "${id}": ${baseUrlError}` };
	}
	const baseUrl = raw.baseUrl.trim();
	const auth: CustomProviderAuthMode = raw.auth === undefined ? "api-key" : (raw.auth as CustomProviderAuthMode);
	if (!isCustomProviderAuthMode(auth)) {
		return { kind: "error", error: `provider "${id}": auth must be "api-key" or "none"` };
	}
	let enabled: boolean | undefined;
	if (raw.enabled !== undefined) {
		if (typeof raw.enabled !== "boolean") {
			return { kind: "error", error: `provider "${id}": enabled must be a boolean` };
		}
		enabled = raw.enabled;
	}
	let apiKeyEnv: string | undefined;
	if (raw.apiKeyEnv !== undefined && raw.apiKeyEnv !== "") {
		if (typeof raw.apiKeyEnv !== "string" || !isValidEnvVarName(raw.apiKeyEnv.trim())) {
			return { kind: "error", error: `provider "${id}": apiKeyEnv must be a valid environment variable name` };
		}
		apiKeyEnv = raw.apiKeyEnv.trim();
	}
	let authHeader: boolean | undefined;
	if (raw.authHeader !== undefined) {
		if (typeof raw.authHeader !== "boolean") {
			return { kind: "error", error: `provider "${id}": authHeader must be a boolean` };
		}
		authHeader = raw.authHeader;
	}
	let headers: Record<string, string> | undefined;
	if (raw.headers !== undefined) {
		if (!isRecord(raw.headers)) {
			return { kind: "error", error: `provider "${id}": headers must be an object of string values` };
		}
		const entries = Object.entries(raw.headers);
		if (entries.length > CUSTOM_PROVIDER_LIMITS.maxHeaders) {
			return {
				kind: "error",
				error: `provider "${id}": headers exceed limit of ${CUSTOM_PROVIDER_LIMITS.maxHeaders}`,
			};
		}
		headers = {};
		for (const [k, v] of entries) {
			const trimmedKey = k.trim();
			if (!trimmedKey || /[\r\n]/.test(trimmedKey)) {
				return { kind: "error", error: `provider "${id}": invalid header name "${k}"` };
			}
			if (typeof v !== "string" || /[\r\n]/.test(v)) {
				return { kind: "error", error: `provider "${id}": header "${trimmedKey}" must be a single-line string` };
			}
			headers[trimmedKey] = v;
		}
		if (Object.keys(headers).length === 0) headers = undefined;
	}
	let compat: Record<string, unknown> | undefined;
	if (raw.compat !== undefined) {
		if (!isRecord(raw.compat)) {
			return { kind: "error", error: `provider "${id}": compat must be an object` };
		}
		compat = { ...raw.compat };
		if (Object.keys(compat).length === 0) compat = undefined;
	}
	if (!Array.isArray(raw.models) || raw.models.length === 0) {
		return { kind: "error", error: `provider "${id}": models must be a non-empty array` };
	}
	if (raw.models.length > CUSTOM_PROVIDER_LIMITS.maxModelsPerProvider) {
		return {
			kind: "error",
			error: `provider "${id}": models exceed limit of ${CUSTOM_PROVIDER_LIMITS.maxModelsPerProvider}`,
		};
	}
	const models: CustomModelConfig[] = [];
	const seenModelIds = new Set<string>();
	for (let i = 0; i < raw.models.length; i++) {
		const checked = validateModelEntry(id, raw.models[i], i);
		if (checked.kind === "error") return checked;
		if (seenModelIds.has(checked.model.id)) {
			return { kind: "error", error: `provider "${id}": duplicate model id "${checked.model.id}"` };
		}
		seenModelIds.add(checked.model.id);
		models.push(checked.model);
	}
	return {
		kind: "ok",
		config: {
			name,
			api: raw.api,
			baseUrl,
			...(enabled !== undefined ? { enabled } : {}),
			auth,
			...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}),
			...(authHeader !== undefined ? { authHeader } : {}),
			...(headers !== undefined ? { headers } : {}),
			...(compat !== undefined ? { compat } : {}),
			models,
		},
	};
}

/** Human-readable short protocol label for UI badges. */
export function customProviderApiLabel(api: CustomProviderApi): string {
	switch (api) {
		case "openai-completions":
			return "OpenAI Chat";
		case "openai-responses":
			return "OpenAI Responses";
		case "anthropic-messages":
			return "Anthropic";
		case "google-generative-ai":
			return "Gemini";
	}
}

const CLOUD_DEFAULT_BASE_URLS: Readonly<Record<CustomProviderApi, string>> = {
	"openai-completions": OPENAI_OFFICIAL_BASE_URL,
	"openai-responses": OPENAI_OFFICIAL_BASE_URL,
	"anthropic-messages": ANTHROPIC_OFFICIAL_BASE_URL,
	"google-generative-ai": GOOGLE_OFFICIAL_BASE_URL,
};

const REAL_CLOUD_BASE_URL_SET = new Set<string>(Object.values(CLOUD_DEFAULT_BASE_URLS));
const STANDARD_VERSION_PATHS = new Set<string>(["", "/v1", "/v1beta"]);

/** Protocol-specific placeholder example for the Base URL input. */
export function customProviderBaseUrlPlaceholder(api: CustomProviderApi): string {
	switch (api) {
		case "openai-completions":
			return DEFAULT_OLLAMA_BASE_URL;
		case "openai-responses":
			return OPENAI_OFFICIAL_BASE_URL;
		case "anthropic-messages":
			return ANTHROPIC_OFFICIAL_BASE_URL;
		case "google-generative-ai":
			return GOOGLE_OFFICIAL_BASE_URL;
	}
}

/**
 * Adapt an existing Base URL when the user switches API protocol in the form:
 * - Blank or invalid URLs are left untouched.
 * - Built-in cloud default URLs switch to the target protocol's real official default (never a fake placeholder host).
 * - The generic OpenAI-compatible placeholder (`api.example.com/v1`) stays as-is across OpenAI protocols and
 *   switches to the real default when changing to Anthropic or Gemini.
 * - Local or custom hosts preserve `origin` and custom subpaths, only adapting standard
 *   version suffixes (`""`, `"/v1"`, `"/v1beta"`) to match each protocol's Pi SDK convention.
 */
export function adaptCustomProviderBaseUrlForApi(currentUrl: string, nextApi: CustomProviderApi): string {
	const trimmed = currentUrl.trim();
	if (!trimmed) return currentUrl;
	const normalized = trimmed.replace(/\/+$/, "");
	if (normalized === OPENAI_COMPAT_PLACEHOLDER_URL) {
		return nextApi === "openai-completions" || nextApi === "openai-responses"
			? OPENAI_COMPAT_PLACEHOLDER_URL
			: CLOUD_DEFAULT_BASE_URLS[nextApi];
	}
	if (REAL_CLOUD_BASE_URL_SET.has(normalized)) {
		return CLOUD_DEFAULT_BASE_URLS[nextApi];
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return currentUrl;
	}
	if (
		(parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
		!parsed.hostname ||
		parsed.username ||
		parsed.password ||
		parsed.search ||
		parsed.hash
	) {
		return currentUrl;
	}
	const cleanPath = parsed.pathname.replace(/\/+$/, "");
	if (!STANDARD_VERSION_PATHS.has(cleanPath)) {
		return currentUrl;
	}
	switch (nextApi) {
		case "openai-completions":
		case "openai-responses":
			return `${parsed.origin}/v1`;
		case "anthropic-messages":
			return parsed.origin;
		case "google-generative-ai":
			return `${parsed.origin}/v1beta`;
	}
}

/** Preview the actual chat completion HTTP endpoint Pi SDK will call for a valid Base URL. */
export function previewCustomProviderEndpoint(api: CustomProviderApi, baseUrl: string): string | null {
	if (validateCustomProviderBaseUrl(baseUrl) !== null) return null;
	const base = baseUrl.trim().replace(/\/+$/, "");
	switch (api) {
		case "openai-completions":
			return `POST ${base}/chat/completions`;
		case "openai-responses":
			return `POST ${base}/responses`;
		case "anthropic-messages":
			return `POST ${base}/v1/messages`;
		case "google-generative-ai":
			return `POST ${base}/models/{model}:streamGenerateContent`;
	}
}
