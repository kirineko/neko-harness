import { describe, expect, it } from "vitest";
import { buildDiscoveryUrl, discoverCustomProviderModels } from "../src/custom-provider-discovery.ts";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "content-type": "application/json" },
		...init,
	});
}

describe("custom-provider-discovery", () => {
	it("builds protocol-specific discovery URLs", () => {
		expect(buildDiscoveryUrl("openai-completions", "http://127.0.0.1:11434/v1/")).toBe(
			"http://127.0.0.1:11434/v1/models",
		);
		expect(buildDiscoveryUrl("openai-responses", "https://api.example.com/v1")).toBe(
			"https://api.example.com/v1/models",
		);
		expect(buildDiscoveryUrl("anthropic-messages", "https://api.anthropic.com")).toBe(
			"https://api.anthropic.com/v1/models",
		);
		expect(buildDiscoveryUrl("anthropic-messages", "https://proxy.example.com/v1")).toBe(
			"https://proxy.example.com/v1/models",
		);
		expect(buildDiscoveryUrl("google-generative-ai", "https://generativelanguage.googleapis.com/v1beta")).toBe(
			"https://generativelanguage.googleapis.com/v1beta/models",
		);
	});

	it("discovers OpenAI-compatible and llama.cpp local models with metadata", async () => {
		const mockFetch: typeof globalThis.fetch = async (url, init) => {
			expect(String(url)).toBe("http://127.0.0.1:11434/v1/models");
			const headers = init?.headers as Record<string, string>;
			expect(headers["X-Tag"]).toBe("expanded-val");
			return jsonResponse({
				data: [
					{ id: "qwen2.5-coder:32b", meta: { n_ctx: 32768 }, architecture: { input_modalities: ["text", "image"] } },
					{ id: "llama3.2", context_length: 131072 },
					{ id: "llama3.2" },
				],
			});
		};

		const result = await discoverCustomProviderModels(
			{
				api: "openai-completions",
				baseUrl: "http://127.0.0.1:11434/v1",
				auth: "none",
				headers: { "X-Tag": "${TEST_TAG}" },
			},
			{ fetch: mockFetch, env: { TEST_TAG: "expanded-val" } },
		);
		expect(result.truncated).toBe(false);
		expect(result.models).toEqual([
			{ id: "llama3.2", contextWindow: 131072 },
			{ id: "qwen2.5-coder:32b", contextWindow: 32768, input: ["text", "image"] },
		]);
	});

	it("discovers Anthropic models using x-api-key or Bearer authHeader", async () => {
		const seenHeaders: Record<string, string>[] = [];
		const mockFetch: typeof globalThis.fetch = async (url, init) => {
			expect(String(url)).toBe("https://proxy.example.com/v1/models");
			seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
			return jsonResponse({
				data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5", max_input_tokens: 200000 }],
			});
		};

		const first = await discoverCustomProviderModels(
			{
				api: "anthropic-messages",
				baseUrl: "https://proxy.example.com",
				auth: "api-key",
				apiKey: "sk-ant-test",
			},
			{ fetch: mockFetch },
		);
		expect(first.models).toEqual([{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", contextWindow: 200000 }]);
		expect(seenHeaders[0]?.["x-api-key"]).toBe("sk-ant-test");
		expect(seenHeaders[0]?.["anthropic-version"]).toBe("2023-06-01");

		await discoverCustomProviderModels(
			{
				api: "anthropic-messages",
				baseUrl: "https://proxy.example.com",
				auth: "api-key",
				apiKey: "sk-ant-bearer",
				authHeader: true,
			},
			{ fetch: mockFetch },
		);
		expect(seenHeaders[1]?.authorization).toBe("Bearer sk-ant-bearer");
	});

	it("discovers Google Gemini models and strips models/ prefix", async () => {
		const mockFetch: typeof globalThis.fetch = async (url, init) => {
			expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/models");
			const headers = (init?.headers ?? {}) as Record<string, string>;
			expect(headers["x-goog-api-key"]).toBe("gm-key");
			return jsonResponse({
				models: [
					{
						name: "models/gemini-2.5-pro",
						displayName: "Gemini 2.5 Pro",
						inputTokenLimit: 1048576,
						outputTokenLimit: 65536,
					},
				],
			});
		};

		const result = await discoverCustomProviderModels(
			{
				api: "google-generative-ai",
				baseUrl: "https://generativelanguage.googleapis.com/v1beta",
				auth: "api-key",
				apiKey: "gm-key",
			},
			{ fetch: mockFetch },
		);
		expect(result.models).toEqual([
			{
				id: "gemini-2.5-pro",
				name: "Gemini 2.5 Pro",
				contextWindow: 1048576,
				maxTokens: 65536,
			},
		]);
	});

	it("handles 401 without echoing API key, enforces timeout, byte limit, and truncates oversized lists", async () => {
		const secret = "sk-super-secret-do-not-leak";
		const authFailFetch: typeof globalThis.fetch = async () => jsonResponse({ error: "unauthorized" }, { status: 401 });
		try {
			await discoverCustomProviderModels(
				{
					api: "openai-responses",
					baseUrl: "https://api.example.com/v1",
					auth: "api-key",
					apiKey: secret,
				},
				{ fetch: authFailFetch },
			);
			expect.unreachable();
		} catch (error) {
			expect(String(error)).toContain("HTTP 401");
			expect(String(error)).not.toContain(secret);
		}

		const slowFetch: typeof globalThis.fetch = (_url, init) =>
			new Promise((_resolve, reject) => {
				init?.signal?.addEventListener("abort", () => {
					const err = new Error("aborted");
					err.name = "TimeoutError";
					reject(err);
				});
			});
		await expect(
			discoverCustomProviderModels(
				{ api: "openai-completions", baseUrl: "http://127.0.0.1:8080/v1", auth: "none" },
				{ fetch: slowFetch, timeoutMs: 40 },
			),
		).rejects.toThrow("timed out");

		const oversizedFetch: typeof globalThis.fetch = async () => new Response("x".repeat(2048), { status: 200 });
		await expect(
			discoverCustomProviderModels(
				{ api: "openai-completions", baseUrl: "http://127.0.0.1:8080/v1", auth: "none" },
				{ fetch: oversizedFetch, maxBytes: 512 },
			),
		).rejects.toThrow("exceeded 512 bytes");

		const manyFetch: typeof globalThis.fetch = async () =>
			jsonResponse({ data: Array.from({ length: 10 }, (_, i) => ({ id: `m-${i}` })) });
		const truncated = await discoverCustomProviderModels(
			{ api: "openai-completions", baseUrl: "http://127.0.0.1:8080/v1", auth: "none" },
			{ fetch: manyFetch, maxModels: 3 },
		);
		expect(truncated.truncated).toBe(true);
		expect(truncated.models).toHaveLength(3);
	});

	it("disables redirects, filters Google embedding models, marks nextPageToken truncated, and strips control chars", async () => {
		let seenRedirect: RequestInit["redirect"];
		const redirectFetch: typeof globalThis.fetch = async (_url, init) => {
			seenRedirect = init?.redirect;
			return new Response(null, { status: 302, headers: { location: "https://evil.example.com/v1/models" } });
		};
		await expect(
			discoverCustomProviderModels(
				{ api: "anthropic-messages", baseUrl: "https://proxy.example.com", auth: "api-key", apiKey: "sk-1" },
				{ fetch: redirectFetch },
			),
		).rejects.toThrow("does not follow redirects");
		expect(seenRedirect).toBe("manual");

		const googleFetch: typeof globalThis.fetch = async () =>
			jsonResponse({
				models: [
					{
						name: "models/text-embedding-004",
						supportedGenerationMethods: ["embedContent"],
					},
					{
						name: "models/gemini-2.5-flash\x1b[31m",
						displayName: "Gemini\x1b[0m Flash",
						supportedGenerationMethods: ["generateContent"],
						inputTokenLimit: 1048576,
					},
				],
				nextPageToken: "page-2",
			});
		const google = await discoverCustomProviderModels(
			{ api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com/v1beta", auth: "api-key" },
			{ fetch: googleFetch },
		);
		expect(google.truncated).toBe(true);
		expect(google.models).toEqual([
			{
				id: "gemini-2.5-flash[31m",
				name: "Gemini[0m Flash",
				contextWindow: 1048576,
			},
		]);

		// Codeless fetch errors (e.g. invalid header value containing a secret) must not echo error.message.
		const secretHeaderErrFetch: typeof globalThis.fetch = async () => {
			throw new TypeError('Headers.append: "Bearer sk-must-never-echo" is an invalid header value');
		};
		try {
			await discoverCustomProviderModels(
				{ api: "openai-completions", baseUrl: "https://proxy.example.com/v1", auth: "api-key" },
				{ fetch: secretHeaderErrFetch },
			);
			expect.unreachable();
		} catch (error) {
			expect(String(error)).toContain("Model discovery request failed");
			expect(String(error)).not.toContain("sk-must-never-echo");
		}
	});
});
