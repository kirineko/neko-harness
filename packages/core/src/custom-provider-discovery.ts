import {
	CUSTOM_PROVIDER_LIMITS,
	type CustomModelInputModality,
	type CustomProviderApi,
	type CustomProviderAuthMode,
	type DiscoveredModelInfo,
	type DiscoverModelsResult,
	isControlCharCode,
	validateCustomProviderBaseUrl,
} from "./custom-providers.ts";
import { expandRecordTemplates } from "./mcp-config.ts";

export type DiscoverCustomProviderInput = {
	readonly api: CustomProviderApi;
	readonly baseUrl: string;
	readonly auth: CustomProviderAuthMode;
	readonly apiKey?: string;
	readonly authHeader?: boolean;
	readonly headers?: Readonly<Record<string, string>>;
};

export type DiscoverCustomProviderDeps = {
	readonly fetch?: typeof globalThis.fetch;
	readonly env?: NodeJS.ProcessEnv;
	readonly timeoutMs?: number;
	readonly maxBytes?: number;
	readonly maxModels?: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveInt(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
	return Math.floor(value);
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
	const target = name.toLowerCase();
	return Object.keys(headers).some((k) => k.toLowerCase() === target);
}

export function buildDiscoveryUrl(api: CustomProviderApi, baseUrl: string): string {
	const trimmed = baseUrl.trim().replace(/\/+$/, "");
	if (api === "anthropic-messages") {
		return trimmed.endsWith("/v1") ? `${trimmed}/models` : `${trimmed}/v1/models`;
	}
	return `${trimmed}/models`;
}

export async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
	if (!response.body) return "";
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				throw new Error(`Model discovery response exceeded ${maxBytes} bytes`);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const combined = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder("utf-8").decode(combined);
}

function parseOpenAIModels(payload: unknown): DiscoveredModelInfo[] {
	if (!isRecord(payload)) return [];
	const list = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : null;
	if (!list) return [];
	const results: DiscoveredModelInfo[] = [];
	for (const item of list) {
		if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim()) continue;
		const id = item.id.trim();
		const name =
			typeof item.name === "string" && item.name.trim() && item.name.trim() !== id ? item.name.trim() : undefined;
		const meta = isRecord(item.meta) ? item.meta : undefined;
		const contextWindow =
			positiveInt(meta?.n_ctx) ??
			positiveInt(item.context_length) ??
			positiveInt(item.context_window) ??
			positiveInt(item.max_model_len) ??
			positiveInt(meta?.n_ctx_train);
		const maxTokens = positiveInt(item.max_output_tokens);
		let input: CustomModelInputModality[] | undefined;
		const arch = isRecord(item.architecture) ? item.architecture : undefined;
		if (Array.isArray(arch?.input_modalities) && arch.input_modalities.includes("image")) {
			input = ["text", "image"];
		}
		results.push({
			id,
			...(name !== undefined ? { name } : {}),
			...(contextWindow !== undefined ? { contextWindow } : {}),
			...(maxTokens !== undefined ? { maxTokens } : {}),
			...(input !== undefined ? { input } : {}),
		});
	}
	return results;
}

function parseAnthropicModels(payload: unknown): DiscoveredModelInfo[] {
	if (!isRecord(payload)) return [];
	const list = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : null;
	if (!list) return [];
	const results: DiscoveredModelInfo[] = [];
	for (const item of list) {
		if (!isRecord(item) || typeof item.id !== "string" || !item.id.trim()) continue;
		const id = item.id.trim();
		const displayName =
			typeof item.display_name === "string" && item.display_name.trim() && item.display_name.trim() !== id
				? item.display_name.trim()
				: typeof item.name === "string" && item.name.trim() && item.name.trim() !== id
					? item.name.trim()
					: undefined;
		const contextWindow = positiveInt(item.max_input_tokens) ?? positiveInt(item.context_window);
		const maxTokens = positiveInt(item.max_tokens) ?? positiveInt(item.max_output_tokens);
		results.push({
			id,
			...(displayName !== undefined ? { name: displayName } : {}),
			...(contextWindow !== undefined ? { contextWindow } : {}),
			...(maxTokens !== undefined ? { maxTokens } : {}),
		});
	}
	return results;
}

function stripControlChars(value: string): string {
	let out = "";
	for (let i = 0; i < value.length; i++) {
		if (!isControlCharCode(value.charCodeAt(i))) out += value[i];
	}
	return out.trim();
}

function parseGoogleModels(payload: unknown): { models: DiscoveredModelInfo[]; hasMore: boolean } {
	if (!isRecord(payload) || !Array.isArray(payload.models)) return { models: [], hasMore: false };
	const results: DiscoveredModelInfo[] = [];
	for (const item of payload.models) {
		if (!isRecord(item)) continue;
		if (
			Array.isArray(item.supportedGenerationMethods) &&
			!item.supportedGenerationMethods.includes("generateContent")
		) {
			continue;
		}
		const rawId = typeof item.name === "string" ? item.name.trim() : typeof item.id === "string" ? item.id.trim() : "";
		if (!rawId) continue;
		const id = rawId.startsWith("models/") ? rawId.slice("models/".length) : rawId;
		if (!id) continue;
		const displayName =
			typeof item.displayName === "string" && item.displayName.trim() && item.displayName.trim() !== id
				? item.displayName.trim()
				: undefined;
		const contextWindow = positiveInt(item.inputTokenLimit);
		const maxTokens = positiveInt(item.outputTokenLimit);
		results.push({
			id,
			...(displayName !== undefined ? { name: displayName } : {}),
			...(contextWindow !== undefined ? { contextWindow } : {}),
			...(maxTokens !== undefined ? { maxTokens } : {}),
		});
	}
	const hasMore = typeof payload.nextPageToken === "string" && payload.nextPageToken.trim().length > 0;
	return { models: results, hasMore };
}

function sanitizeDiscoveryError(error: unknown, url: string, timeoutMs: number): Error {
	if (error instanceof Error) {
		if (error.name === "TimeoutError" || error.name === "AbortError") {
			return new Error(`Model discovery timed out after ${Math.round(timeoutMs / 1000)}s (${url})`);
		}
		if (error.message.startsWith("Model discovery") || error.message.startsWith("Environment variable ")) {
			return error;
		}
		const cause = (error as { cause?: { code?: string; message?: string } }).cause;
		if (cause?.code === "ECONNREFUSED") {
			return new Error(`Cannot connect to ${url} (connection refused)`);
		}
		if (cause?.code === "ENOTFOUND") {
			return new Error(`Cannot resolve host for ${url}`);
		}
		if (cause?.code) {
			return new Error(`Model discovery request failed for ${url}: ${cause.code}`);
		}
	}
	return new Error(`Model discovery request failed for ${url}`);
}

/**
 * Probe a custom or local provider endpoint to list candidate models.
 * Transient API keys are used strictly for this single request and never logged or persisted.
 */
export async function discoverCustomProviderModels(
	input: DiscoverCustomProviderInput,
	deps: DiscoverCustomProviderDeps = {},
): Promise<DiscoverModelsResult> {
	const urlError = validateCustomProviderBaseUrl(input.baseUrl);
	if (urlError) throw new Error(urlError);

	const fetchFn = deps.fetch ?? globalThis.fetch;
	const timeoutMs = deps.timeoutMs ?? CUSTOM_PROVIDER_LIMITS.discoverTimeoutMs;
	const maxBytes = deps.maxBytes ?? CUSTOM_PROVIDER_LIMITS.discoverMaxResponseBytes;
	const maxModels = deps.maxModels ?? CUSTOM_PROVIDER_LIMITS.discoverMaxModels;
	const url = buildDiscoveryUrl(input.api, input.baseUrl);

	const headers: Record<string, string> = {
		accept: "application/json",
		...(expandRecordTemplates(input.headers, deps.env ?? process.env) ?? {}),
	};

	const apiKey = input.apiKey?.trim();
	if (input.api === "anthropic-messages") {
		if (!hasHeaderCaseInsensitive(headers, "anthropic-version")) {
			headers["anthropic-version"] = "2023-06-01";
		}
		if (apiKey) {
			if (input.authHeader) {
				if (!hasHeaderCaseInsensitive(headers, "authorization")) {
					headers.authorization = `Bearer ${apiKey}`;
				}
			} else if (!hasHeaderCaseInsensitive(headers, "x-api-key")) {
				headers["x-api-key"] = apiKey;
			}
		}
	} else if (input.api === "google-generative-ai") {
		if (apiKey && !hasHeaderCaseInsensitive(headers, "x-goog-api-key")) {
			headers["x-goog-api-key"] = apiKey;
		}
	} else {
		if (apiKey && !hasHeaderCaseInsensitive(headers, "authorization")) {
			headers.authorization = `Bearer ${apiKey}`;
		}
	}

	let response: Response;
	try {
		response = await fetchFn(url, {
			method: "GET",
			headers,
			redirect: "manual",
			signal: AbortSignal.timeout(timeoutMs),
		});
	} catch (error) {
		throw sanitizeDiscoveryError(error, url, timeoutMs);
	}

	if (response.status >= 300 && response.status < 400) {
		throw new Error(
			`Model discovery does not follow redirects (HTTP ${response.status}); use the final endpoint URL directly`,
		);
	}
	if (!response.ok) {
		if (response.status === 401 || response.status === 403) {
			throw new Error(`Model discovery authentication failed (HTTP ${response.status})`);
		}
		if (response.status === 404) {
			throw new Error(`Model discovery endpoint not found (HTTP 404 at ${url}); add models manually instead`);
		}
		throw new Error(`Model discovery failed with HTTP ${response.status} ${response.statusText}`.trim());
	}

	const rawText = await readBoundedText(response, maxBytes);
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch {
		throw new Error(`Model discovery returned non-JSON response from ${url}`);
	}

	let rawModels: DiscoveredModelInfo[];
	let hasMorePages = false;
	if (input.api === "anthropic-messages") {
		rawModels = parseAnthropicModels(parsed);
	} else if (input.api === "google-generative-ai") {
		const google = parseGoogleModels(parsed);
		rawModels = google.models;
		hasMorePages = google.hasMore;
	} else {
		rawModels = parseOpenAIModels(parsed);
	}

	const byId = new Map<string, DiscoveredModelInfo>();
	for (const model of rawModels) {
		const cleanId = stripControlChars(model.id);
		if (!cleanId) continue;
		const cleanName = model.name !== undefined ? stripControlChars(model.name) : undefined;
		if (!byId.has(cleanId)) {
			byId.set(cleanId, {
				...model,
				id: cleanId,
				...(cleanName && cleanName !== cleanId ? { name: cleanName } : { name: undefined }),
			});
		}
	}
	const sorted = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
	const truncated = sorted.length > maxModels || hasMorePages;
	return {
		models: sorted.length > maxModels ? sorted.slice(0, maxModels) : sorted,
		truncated,
	};
}
