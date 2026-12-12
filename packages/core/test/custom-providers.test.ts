import { describe, expect, it } from "vitest";
import {
	adaptCustomProviderBaseUrlForApi,
	CUSTOM_PROVIDER_APIS,
	CUSTOM_PROVIDER_PRESETS,
	customProviderApiLabel,
	customProviderBaseUrlPlaceholder,
	isCustomProviderApi,
	maskHeaders,
	previewCustomProviderEndpoint,
	slugifyCustomProviderId,
	validateCustomProviderBaseUrl,
	validateCustomProviderEntry,
	validateCustomProviderId,
} from "../src/custom-providers.ts";

describe("custom-providers pure module", () => {
	it("validates custom provider IDs and rejects built-in conflicts", () => {
		expect(validateCustomProviderId("ollama")).toBeNull();
		expect(validateCustomProviderId("my.local_llm-1")).toBeNull();
		expect(validateCustomProviderId("anthropic-proxy")).toBeNull();
		expect(validateCustomProviderId("deepseek")).toContain("conflicts");
		expect(validateCustomProviderId("openai")).toContain("conflicts");
		expect(validateCustomProviderId("tavily")).toContain("conflicts");
		expect(validateCustomProviderId("Bad_ID")).toContain("invalid provider id");
		expect(validateCustomProviderId("-starts-dash")).toContain("invalid provider id");
	});

	it("slugifies display names cleanly", () => {
		expect(slugifyCustomProviderId("Ollama (Local)")).toBe("ollama-local");
		expect(slugifyCustomProviderId("  My Proxy #1 ")).toBe("my-proxy-1");
		expect(slugifyCustomProviderId("!!!")).toBe("");
	});

	it("accepts http and https baseUrls and rejects other schemes", () => {
		expect(validateCustomProviderBaseUrl("http://127.0.0.1:11434/v1")).toBeNull();
		expect(validateCustomProviderBaseUrl("http://localhost:8080/v1")).toBeNull();
		expect(validateCustomProviderBaseUrl("https://proxy.example.com")).toBeNull();
		expect(validateCustomProviderBaseUrl("file:///tmp/model")).toContain("http:// or https://");
		expect(validateCustomProviderBaseUrl("https://user:pass@proxy.example.com/v1")).toContain("credentials");
		expect(validateCustomProviderBaseUrl("https://proxy.example.com/v1?api_key=123")).toContain("query parameters");
		expect(validateCustomProviderBaseUrl("https://proxy.example.com/v1#frag")).toContain("fragments");
		expect(validateCustomProviderBaseUrl("not-a-url")).toContain("invalid baseUrl");
		expect(validateCustomProviderBaseUrl("   ")).toContain("required");
	});

	it("rejects control characters in provider names, model ids, and model names", () => {
		const badProviderName = validateCustomProviderEntry("ollama", {
			name: "Bad\x1b[31mName",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:11434/v1",
			auth: "none",
			models: [{ id: "m1" }],
		});
		expect(badProviderName.kind).toBe("error");
		const badModelId = validateCustomProviderEntry("ollama", {
			name: "Ollama",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:11434/v1",
			auth: "none",
			models: [{ id: "m1\x1b[2J" }],
		});
		expect(badModelId.kind).toBe("error");
		const badModelName = validateCustomProviderEntry("ollama", {
			name: "Ollama",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:11434/v1",
			auth: "none",
			models: [{ id: "m1", name: "Line1\nLine2" }],
		});
		expect(badModelName.kind).toBe("error");
	});

	it("rejects plaintext apiKey in providers.json entries", () => {
		const result = validateCustomProviderEntry("my-proxy", {
			name: "My Proxy",
			api: "openai-completions",
			baseUrl: "https://proxy.example.com/v1",
			auth: "api-key",
			apiKey: "sk-secret",
			models: [{ id: "gpt-4o" }],
		});
		expect(result.kind).toBe("error");
		if (result.kind === "error") {
			expect(result.error).toContain('plaintext "apiKey" is not allowed');
		}
	});

	it("validates full custom provider entry including model overrides and rejects duplicate models", () => {
		const valid = validateCustomProviderEntry("ollama", {
			name: "Ollama",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:11434/v1",
			auth: "none",
			compat: { supportsStore: false, maxTokensField: "max_tokens" },
			headers: { "X-Tag": "local", Authorization: "${LOCAL_AUTH}" },
			models: [
				{
					id: "qwen2.5-coder:32b",
					name: "Qwen 2.5 Coder 32B",
					contextWindow: 32768,
					maxTokens: 8192,
					reasoning: true,
					input: ["text", "image"],
				},
			],
		});
		expect(valid.kind).toBe("ok");
		if (valid.kind === "ok") {
			expect(valid.config.auth).toBe("none");
			expect(valid.config.models[0]?.contextWindow).toBe(32768);
			expect(valid.config.models[0]?.input).toEqual(["text", "image"]);
		}

		const dup = validateCustomProviderEntry("ollama", {
			name: "Ollama",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:11434/v1",
			auth: "none",
			models: [{ id: "m1" }, { id: "m1" }],
		});
		expect(dup.kind).toBe("error");
		if (dup.kind === "error") expect(dup.error).toContain("duplicate model id");
	});

	it("masks sensitive header values while preserving pure env templates and non-sensitive headers", () => {
		const masked = maskHeaders({
			Authorization: "Bearer sk-123456",
			"X-API-Key": "${MY_KEY}",
			"X-Gateway-Token": "plain-secret",
			"X-App-Name": "neko",
		});
		expect(masked).toEqual({
			Authorization: "••••••••",
			"X-API-Key": "${MY_KEY}",
			"X-Gateway-Token": "••••••••",
			"X-App-Name": "neko",
		});
	});

	it("ships valid presets for all expected local and proxy engines", () => {
		expect(CUSTOM_PROVIDER_PRESETS.map((p) => p.key)).toEqual([
			"ollama",
			"lmstudio",
			"llama-cpp",
			"vllm",
			"openai-compat",
			"anthropic-compat",
			"google-compat",
		]);
		for (const preset of CUSTOM_PROVIDER_PRESETS) {
			expect(isCustomProviderApi(preset.api)).toBe(true);
			expect(validateCustomProviderId(preset.suggestedId)).toBeNull();
			expect(validateCustomProviderBaseUrl(preset.baseUrl)).toBeNull();
		}
		for (const api of CUSTOM_PROVIDER_APIS) {
			expect(customProviderApiLabel(api).length).toBeGreaterThan(0);
			expect(validateCustomProviderBaseUrl(customProviderBaseUrlPlaceholder(api))).toBeNull();
		}
	});

	it("adapts baseUrl across API protocols while preserving custom hosts and subpaths", () => {
		// Blank and invalid / query URLs are left untouched
		expect(adaptCustomProviderBaseUrlForApi("", "anthropic-messages")).toBe("");
		expect(adaptCustomProviderBaseUrlForApi("   ", "google-generative-ai")).toBe("   ");
		expect(adaptCustomProviderBaseUrlForApi("not-a-url", "anthropic-messages")).toBe("not-a-url");
		expect(adaptCustomProviderBaseUrlForApi("http://127.0.0.1:1234/v1?foo=1", "anthropic-messages")).toBe(
			"http://127.0.0.1:1234/v1?foo=1",
		);

		// Cloud preset default URLs switch to real official endpoints (never overwriting real URLs with api.example.com)
		expect(adaptCustomProviderBaseUrlForApi("https://api.example.com/v1", "openai-responses")).toBe(
			"https://api.example.com/v1",
		);
		expect(adaptCustomProviderBaseUrlForApi("https://api.example.com/v1", "anthropic-messages")).toBe(
			"https://api.anthropic.com",
		);
		expect(adaptCustomProviderBaseUrlForApi("https://api.anthropic.com", "google-generative-ai")).toBe(
			"https://generativelanguage.googleapis.com/v1beta",
		);
		expect(
			adaptCustomProviderBaseUrlForApi("https://generativelanguage.googleapis.com/v1beta/", "openai-responses"),
		).toBe("https://api.openai.com/v1");
		expect(adaptCustomProviderBaseUrlForApi("https://api.openai.com/v1", "openai-completions")).toBe(
			"https://api.openai.com/v1",
		);
		expect(adaptCustomProviderBaseUrlForApi("https://api.anthropic.com", "openai-completions")).toBe(
			"https://api.openai.com/v1",
		);

		// Local host preserves scheme://host:port and adapts standard version suffixes
		expect(adaptCustomProviderBaseUrlForApi("http://127.0.0.1:1234/v1", "openai-responses")).toBe(
			"http://127.0.0.1:1234/v1",
		);
		expect(adaptCustomProviderBaseUrlForApi("http://127.0.0.1:1234/v1", "anthropic-messages")).toBe(
			"http://127.0.0.1:1234",
		);
		expect(adaptCustomProviderBaseUrlForApi("http://127.0.0.1:1234", "openai-completions")).toBe(
			"http://127.0.0.1:1234/v1",
		);
		expect(adaptCustomProviderBaseUrlForApi("http://127.0.0.1:1234/v1", "google-generative-ai")).toBe(
			"http://127.0.0.1:1234/v1beta",
		);
		expect(adaptCustomProviderBaseUrlForApi("http://127.0.0.1:1234/v1beta", "anthropic-messages")).toBe(
			"http://127.0.0.1:1234",
		);

		// Custom subpaths are never overwritten
		expect(adaptCustomProviderBaseUrlForApi("https://gateway.example.com/api/paas/v4", "anthropic-messages")).toBe(
			"https://gateway.example.com/api/paas/v4",
		);
		expect(adaptCustomProviderBaseUrlForApi("https://gateway.example.com/openai/v1", "google-generative-ai")).toBe(
			"https://gateway.example.com/openai/v1",
		);
	});

	it("previews resolved chat endpoints for valid URLs and returns null for invalid ones", () => {
		expect(previewCustomProviderEndpoint("openai-completions", "http://127.0.0.1:1234/v1/")).toBe(
			"POST http://127.0.0.1:1234/v1/chat/completions",
		);
		expect(previewCustomProviderEndpoint("openai-responses", "http://127.0.0.1:1234/v1")).toBe(
			"POST http://127.0.0.1:1234/v1/responses",
		);
		expect(previewCustomProviderEndpoint("anthropic-messages", "http://127.0.0.1:1234")).toBe(
			"POST http://127.0.0.1:1234/v1/messages",
		);
		expect(
			previewCustomProviderEndpoint("google-generative-ai", "https://generativelanguage.googleapis.com/v1beta"),
		).toBe("POST https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent");
		expect(previewCustomProviderEndpoint("openai-completions", "")).toBeNull();
		expect(previewCustomProviderEndpoint("openai-completions", "not-a-url")).toBeNull();
	});
});
