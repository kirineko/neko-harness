import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	CustomProviderConfigStore,
	parseCustomProvidersConfigText,
	redactRawProvidersJson,
} from "../src/custom-provider-config.ts";

describe("custom-provider-config", () => {
	const tempDirs: string[] = [];

	async function makeTempPath() {
		const dir = await mkdtemp(join(tmpdir(), "neko-custom-providers-"));
		tempDirs.push(dir);
		return join(dir, "providers.json");
	}

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("parses valid providers and collects invalid entries separately", () => {
		const { parsed } = parseCustomProvidersConfigText(
			JSON.stringify({
				providers: {
					ollama: {
						name: "Ollama",
						api: "openai-completions",
						baseUrl: "http://127.0.0.1:11434/v1",
						auth: "none",
						models: [{ id: "qwen2.5-coder:7b" }],
					},
					anthropic: {
						name: "Bad Conflict",
						api: "openai-completions",
						baseUrl: "https://example.com/v1",
						auth: "api-key",
						models: [{ id: "m1" }],
					},
				},
			}),
		);
		expect(parsed.providers.map((p) => p.id)).toEqual(["ollama"]);
		expect(parsed.entryErrors).toHaveLength(1);
		expect(parsed.entryErrors[0]).toContain("conflicts");
	});

	it("loads an upgraded file whose legacy anthropic entry now collides, keeping the renamed entry and the file untouched", async () => {
		const filePath = await makeTempPath();
		const entry = {
			api: "anthropic-messages",
			baseUrl: "https://proxy.example.com",
			auth: "api-key",
			models: [{ id: "claude-sonnet-4-5" }],
		};
		const text = JSON.stringify({
			providers: { anthropic: { name: "Legacy", ...entry }, "anthropic-proxy": { name: "Renamed", ...entry } },
		});
		await writeFile(filePath, text, "utf8");
		const store = new CustomProviderConfigStore(filePath);
		try {
			const state = await store.reload();
			expect(state.providers.map((p) => p.id)).toEqual(["anthropic-proxy"]);
			expect(state.entryErrors).toHaveLength(1);
			expect(state.entryErrors[0]).toContain("anthropic");
			expect(state.entryErrors[0]).toContain("conflicts");
			expect(await readFile(filePath, "utf8")).toBe(text);
		} finally {
			store.close();
		}
	});
	it("writes atomically, preserves env templates, masks sensitive headers on read, and restores masked values on save", async () => {
		const filePath = await makeTempPath();
		const store = new CustomProviderConfigStore(filePath, { debounceMs: 20 });
		try {
			const state = await store.upsertProvider("proxy", {
				name: "Proxy",
				api: "anthropic-messages",
				baseUrl: "https://proxy.example.com",
				auth: "api-key",
				apiKeyEnv: "PROXY_KEY",
				authHeader: true,
				headers: {
					"X-Gateway-Token": "super-secret-value",
					"X-Env-Header": "${ENV_TOKEN}",
					"X-Plain": "hello",
				},
				models: [{ id: "claude-sonnet-4-5", reasoning: true, input: ["text", "image"] }],
			});
			expect(state.providers).toHaveLength(1);
			// Disk preserves raw values and ${ENV} templates
			const disk = JSON.parse(await readFile(filePath, "utf8"));
			expect(disk.providers.proxy.headers["X-Gateway-Token"]).toBe("super-secret-value");
			expect(disk.providers.proxy.headers["X-Env-Header"]).toBe("${ENV_TOKEN}");
			// State rawJson redacts plaintext sensitive header but keeps ${ENV} template
			expect(state.rawJson).not.toContain("super-secret-value");
			expect(state.rawJson).toContain("${ENV_TOKEN}");
			expect(state.rawJson).toContain("••••••••");

			// Re-saving rawJson with masked placeholder restores original secret on disk
			await store.saveRawJson(state.rawJson);
			const diskAfter = JSON.parse(await readFile(filePath, "utf8"));
			expect(diskAfter.providers.proxy.headers["X-Gateway-Token"]).toBe("super-secret-value");

			// Toggle enabled and remove
			const disabled = await store.setEnabled("proxy", false);
			expect(disabled.providers[0]?.enabled).toBe(false);
			const removed = await store.removeProvider("proxy");
			expect(removed.providers).toHaveLength(0);
		} finally {
			store.close();
		}
	});

	it("keeps last-valid providers when top-level JSON becomes malformed externally and hot-reloads valid edits", async () => {
		const filePath = await makeTempPath();
		const store = new CustomProviderConfigStore(filePath, { debounceMs: 30 });
		try {
			await store.upsertProvider("ollama", {
				name: "Ollama",
				api: "openai-completions",
				baseUrl: "http://127.0.0.1:11434/v1",
				auth: "none",
				models: [{ id: "llama3.2" }],
			});
			store.startWatching();
			// Give macOS FSEvents time to register the directory watcher before writing externally
			await new Promise((r) => setTimeout(r, 150));

			// Write malformed JSON externally
			await writeFile(filePath, "{ invalid json", "utf8");
			for (let i = 0; i < 160 && store.state.configError === null; i++) {
				await new Promise((r) => setTimeout(r, 25));
			}
			expect(store.state.configError).toContain("Invalid providers.json syntax");
			expect(store.state.providers.map((p) => p.id)).toEqual(["ollama"]);

			// Fix file externally and verify hot reload picks up the new provider
			await writeFile(
				filePath,
				JSON.stringify({
					providers: {
						vllm: {
							name: "vLLM Local",
							api: "openai-completions",
							baseUrl: "http://127.0.0.1:8000/v1",
							auth: "none",
							models: [{ id: "qwen3-32b" }],
						},
					},
				}),
				"utf8",
			);
			for (let i = 0; i < 160 && store.state.configError !== null; i++) {
				await new Promise((r) => setTimeout(r, 25));
			}
			expect(store.state.configError).toBeNull();
			expect(store.state.providers.map((p) => p.id)).toEqual(["vllm"]);
		} finally {
			store.close();
		}
	});

	it("rejects reserved IDs on form and raw saves", async () => {
		const store = new CustomProviderConfigStore(await makeTempPath());
		try {
			const input = {
				name: "Proxy",
				api: "anthropic-messages",
				baseUrl: "https://example.org",
				auth: "api-key",
				models: [{ id: "m" }],
			} as const;
			await expect(store.upsertProvider("azure", input)).rejects.toThrow("conflicts");
			await expect(store.saveRawJson(JSON.stringify({ providers: { "openai-codex": input } }))).rejects.toThrow(
				"conflicts",
			);
			await store.upsertProvider("anthropic-proxy", input);
		} finally {
			store.close();
		}
	});
	it("rejects rawJson containing plaintext apiKey without clobbering existing config", async () => {
		const filePath = await makeTempPath();
		const store = new CustomProviderConfigStore(filePath);
		try {
			await store.upsertProvider("ollama", {
				name: "Ollama",
				api: "openai-completions",
				baseUrl: "http://127.0.0.1:11434/v1",
				auth: "none",
				models: [{ id: "llama3.2" }],
			});
			await expect(
				store.saveRawJson(
					JSON.stringify({
						providers: {
							proxy: {
								name: "Proxy",
								api: "openai-completions",
								baseUrl: "https://example.com/v1",
								auth: "api-key",
								apiKey: "sk-nope",
								models: [{ id: "m1" }],
							},
						},
					}),
				),
			).rejects.toThrow('plaintext "apiKey" is not allowed');
			expect(store.state.providers.map((p) => p.id)).toEqual(["ollama"]);
		} finally {
			store.close();
		}
	});

	it("redacts sensitive headers in raw JSON even when syntax is invalid", () => {
		const malformed = `{ "providers": { "p": { "headers": { "Authorization": "Bearer sk-leak", "X-Token": "${"${ENV_OK}"}", "X-Plain": "hi" }`;
		const redacted = redactRawProvidersJson(malformed);
		expect(redacted).not.toContain("sk-leak");
		expect(redacted).toContain("••••••••");
		expect(redacted).toContain(`\${ENV_OK}`);
		expect(redacted).toContain('"X-Plain": "hi"');
	});

	it("rejects duplicate ids when createOnly is true", async () => {
		const filePath = await makeTempPath();
		const store = new CustomProviderConfigStore(filePath);
		try {
			await store.upsertProvider("ollama", {
				name: "Ollama",
				api: "openai-completions",
				baseUrl: "http://127.0.0.1:11434/v1",
				auth: "none",
				models: [{ id: "llama3.2" }],
			});
			await expect(
				store.upsertProvider(
					"ollama",
					{
						name: "Ollama 2",
						api: "openai-completions",
						baseUrl: "http://127.0.0.1:11434/v1",
						auth: "none",
						models: [{ id: "llama3.2" }],
					},
					{ createOnly: true },
				),
			).rejects.toThrow("already exists");
		} finally {
			store.close();
		}
	});

	it("redacts root/nested plaintext apiKey even when JSON is valid, and rejects un-restorable mask sentinel in upsert and saveRawJson", async () => {
		const withPlaintextKey = JSON.stringify({
			apiKey: "sk-root-leak",
			providers: {
				proxy: {
					name: "Proxy",
					api: "openai-completions",
					baseUrl: "https://proxy.example.com/v1",
					auth: "api-key",
					apiKeyEnv: "MY_PROXY_ENV",
					apiKey: "sk-plaintext-leak",
					options: { apiKey: "sk-nested-option-leak" },
					models: [{ id: "m1", apiKey: "sk-nested-model-leak" }],
				},
			},
		});
		const redacted = redactRawProvidersJson(withPlaintextKey);
		expect(redacted).not.toContain("sk-root-leak");
		expect(redacted).not.toContain("sk-plaintext-leak");
		expect(redacted).not.toContain("sk-nested-option-leak");
		expect(redacted).not.toContain("sk-nested-model-leak");
		expect(redacted).toContain("••••••••");
		expect(redacted).toContain('"auth": "api-key"');
		expect(redacted).toContain('"apiKeyEnv": "MY_PROXY_ENV"');

		const filePath = await makeTempPath();
		const store = new CustomProviderConfigStore(filePath);
		try {
			await store.upsertProvider("proxy", {
				name: "Proxy",
				api: "openai-completions",
				baseUrl: "https://proxy.example.com/v1",
				auth: "api-key",
				headers: { Authorization: "Bearer real-token" },
				models: [{ id: "m1" }],
			});
			// Renaming the sensitive header while keeping the mask sentinel must be rejected, not saved verbatim.
			await expect(
				store.upsertProvider("proxy", {
					name: "Proxy",
					api: "openai-completions",
					baseUrl: "https://proxy.example.com/v1",
					auth: "api-key",
					headers: { "X-Renamed-Auth": "••••••••" },
					models: [{ id: "m1" }],
				}),
			).rejects.toThrow("masked placeholder");
			// Copying a masked header to a brand-new provider id in saveRawJson must also be rejected.
			await expect(
				store.saveRawJson(
					JSON.stringify({
						providers: {
							"proxy-copy": {
								name: "Proxy Copy",
								api: "openai-completions",
								baseUrl: "https://proxy.example.com/v1",
								auth: "api-key",
								headers: { Authorization: "••••••••" },
								models: [{ id: "m1" }],
							},
						},
					}),
				),
			).rejects.toThrow("masked placeholder");
		} finally {
			store.close();
		}
	});
});
