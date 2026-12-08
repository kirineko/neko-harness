import { describe, expect, it } from "vitest";
import {
	CUSTOM_PROVIDER_APIS,
	CUSTOM_PROVIDER_PRESETS,
	customProviderApiLabel,
	isCustomProviderApi,
	maskHeaders,
	slugifyCustomProviderId,
	validateCustomProviderBaseUrl,
	validateCustomProviderEntry,
	validateCustomProviderId,
} from "../src/custom-providers.ts";

describe("custom-providers pure module", () => {
	it("validates custom provider IDs and rejects built-in conflicts", () => {
		expect(validateCustomProviderId("ollama")).toBeNull();
		expect(validateCustomProviderId("my.local_llm-1")).toBeNull();
		expect(validateCustomProviderId("anthropic")).toBeNull();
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
		}
	});
});
