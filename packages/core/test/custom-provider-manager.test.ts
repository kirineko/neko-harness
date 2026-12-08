import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { CustomProviderManager } from "../src/custom-provider-manager.ts";

describe("CustomProviderManager", () => {
	const tempDirs: string[] = [];

	async function makeConfigPath() {
		const dir = await mkdtemp(join(tmpdir(), "neko-custom-mgr-"));
		tempDirs.push(dir);
		return join(dir, "providers.json");
	}

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("registers keyless local providers with placeholder key and exposes models in MutableModels", async () => {
		const configPath = await makeConfigPath();
		const credentials = new InMemoryCredentialStore();
		const models = createModels({ credentials });
		const manager = new CustomProviderManager(models, credentials, { configPath, watch: false });
		try {
			await manager.start();
			await manager.upsertProvider({
				id: "ollama",
				config: {
					name: "Ollama Local",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:11434/v1",
					auth: "none",
					compat: { supportsStore: false, maxTokensField: "max_tokens" },
					models: [{ id: "qwen2.5-coder:32b", contextWindow: 32768 }],
				},
			});

			const registered = models.getModel("ollama", "qwen2.5-coder:32b");
			expect(registered).toBeDefined();
			expect(registered?.baseUrl).toBe("http://127.0.0.1:11434/v1");
			expect(registered?.contextWindow).toBe(32768);
			expect(await models.checkAuth("ollama")).toBeTruthy();

			const status = await manager.credentialStatus("ollama");
			expect(status).toEqual({
				savedConfigured: false,
				environmentConfigured: false,
				source: "keyless",
			});

			const provider = models.getProvider("ollama");
			const resolved = await provider?.auth.apiKey?.resolve({
				ctx: { env: async () => undefined, fileExists: async () => false },
				credential: undefined,
				signal: new AbortController().signal,
			});
			expect(resolved?.auth.apiKey).toBe("local");
		} finally {
			manager.close();
		}
	});

	it("resolves saved key over apiKeyEnv, injects Bearer authHeader, expands env headers, and cleans up key on remove", async () => {
		const configPath = await makeConfigPath();
		const credentials = new InMemoryCredentialStore();
		const models = createModels({ credentials });
		const envVars: NodeJS.ProcessEnv = { MY_PROXY_KEY: "env-secret", GW_TOKEN: "gw-123" };
		const manager = new CustomProviderManager(models, credentials, {
			configPath,
			watch: false,
			env: () => envVars,
		});
		try {
			await manager.start();
			await manager.upsertProvider({
				id: "my-claude",
				config: {
					name: "Claude Proxy",
					api: "anthropic-messages",
					baseUrl: "https://proxy.example.com",
					auth: "api-key",
					apiKeyEnv: "MY_PROXY_KEY",
					authHeader: true,
					headers: { "X-Gateway": "${GW_TOKEN}" },
					models: [{ id: "claude-sonnet-4-5", reasoning: true, input: ["text", "image"] }],
				},
				apiKey: "saved-secret",
			});

			expect(await manager.credentialStatus("my-claude")).toEqual({
				savedConfigured: true,
				environmentConfigured: true,
				source: "saved",
			});

			const provider = models.getProvider("my-claude");
			const resolvedSaved = await provider?.auth.apiKey?.resolve({
				ctx: { env: async (name) => envVars[name], fileExists: async () => false },
				credential: { type: "api_key", key: "saved-secret" },
				signal: new AbortController().signal,
			});
			expect(resolvedSaved?.auth.apiKey).toBe("saved-secret");
			expect(resolvedSaved?.auth.headers).toEqual({
				"X-Gateway": "gw-123",
				Authorization: "Bearer saved-secret",
			});

			// Removing saved key falls back to env
			await manager.upsertProvider({
				id: "my-claude",
				config: manager.getEntry("my-claude")!.config,
				removeApiKey: true,
			});
			expect(await manager.credentialStatus("my-claude")).toEqual({
				savedConfigured: false,
				environmentConfigured: true,
				source: "environment",
			});

			// Save a key again and then remove provider — credential must be cleaned up
			await credentials.modify("my-claude", async () => ({ type: "api_key", key: "temp-key" }));
			await manager.removeProvider("my-claude");
			expect(models.getProvider("my-claude")).toBeUndefined();
			expect(await credentials.read("my-claude")).toBeUndefined();
		} finally {
			manager.close();
		}
	});

	it("discovers models using transient key or existing saved key without persisting transient key", async () => {
		const configPath = await makeConfigPath();
		const credentials = new InMemoryCredentialStore();
		const models = createModels({ credentials });
		let seenAuth = "";
		const manager = new CustomProviderManager(models, credentials, {
			configPath,
			watch: false,
			discoveryDeps: {
				fetch: async (_url, init) => {
					const h = (init?.headers ?? {}) as Record<string, string>;
					seenAuth = h.authorization ?? "";
					return new Response(JSON.stringify({ data: [{ id: "model-a" }] }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				},
			},
		});
		try {
			await manager.start();
			const discovered = await manager.discoverModels({
				api: "openai-completions",
				baseUrl: "https://proxy.example.com/v1",
				auth: "api-key",
				apiKey: "transient-key",
			});
			expect(seenAuth).toBe("Bearer transient-key");
			expect(discovered.models).toEqual([{ id: "model-a" }]);
			expect(await credentials.list()).toEqual([]);
		} finally {
			manager.close();
		}
	});

	it("never deletes saved credentials on hot-reload entry errors or file deletion, and omits keys when discovering with auth none", async () => {
		const configPath = await makeConfigPath();
		const credentials = new InMemoryCredentialStore();
		const models = createModels({ credentials });
		const seenHeaders: Array<Record<string, string>> = [];
		const manager = new CustomProviderManager(models, credentials, {
			configPath,
			watch: false,
			env: () => ({ MY_PROXY_ENV: "env-secret-should-not-leak" }),
			discoveryDeps: {
				fetch: async (_url, init) => {
					seenHeaders.push({ ...((init?.headers ?? {}) as Record<string, string>) });
					return new Response(JSON.stringify({ data: [{ id: "local-1" }] }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				},
			},
		});
		try {
			await manager.start();
			await manager.upsertProvider({
				id: "my-proxy",
				config: {
					name: "My Proxy",
					api: "openai-completions",
					baseUrl: "https://proxy.example.com/v1",
					auth: "api-key",
					apiKeyEnv: "MY_PROXY_ENV",
					models: [{ id: "gpt-4o" }],
				},
				apiKey: "saved-secret-key",
			});

			// Probing with auth: "none" must NEVER send the saved key or apiKeyEnv even when id is supplied.
			await manager.discoverModels({
				id: "my-proxy",
				api: "openai-completions",
				baseUrl: "http://127.0.0.1:11434/v1",
				auth: "none",
			});
			expect(seenHeaders[0]?.authorization).toBeUndefined();

			// External edit breaking an entry's baseUrl or deleting providers.json must NOT wipe saved credentials.
			const { writeFile, unlink } = await import("node:fs/promises");
			await writeFile(
				configPath,
				JSON.stringify({
					providers: {
						"my-proxy": {
							name: "My Proxy",
							api: "openai-completions",
							baseUrl: "not-a-valid-url",
							auth: "api-key",
							models: [{ id: "gpt-4o" }],
						},
					},
				}),
				"utf8",
			);
			await manager.start();
			expect(await credentials.read("my-proxy")).toEqual({ type: "api_key", key: "saved-secret-key" });

			await unlink(configPath);
			await manager.start();
			expect(await credentials.read("my-proxy")).toEqual({ type: "api_key", key: "saved-secret-key" });
		} finally {
			manager.close();
		}
	});

	it("does not fall back to old apiKeyEnv when cleared, and rejects whitespace-only apiKey", async () => {
		const configPath = await makeConfigPath();
		const credentials = new InMemoryCredentialStore();
		const models = createModels({ credentials });
		const seenHeaders: Array<Record<string, string>> = [];
		const manager = new CustomProviderManager(models, credentials, {
			configPath,
			watch: false,
			env: () => ({ OLD_ENV_KEY: "old-env-secret" }),
			discoveryDeps: {
				fetch: async (_url, init) => {
					seenHeaders.push({ ...((init?.headers ?? {}) as Record<string, string>) });
					return new Response(JSON.stringify({ data: [{ id: "m1" }] }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				},
			},
		});
		try {
			await manager.start();
			await manager.upsertProvider({
				id: "env-proxy",
				config: {
					name: "Env Proxy",
					api: "openai-completions",
					baseUrl: "https://proxy.example.com/v1",
					auth: "api-key",
					apiKeyEnv: "OLD_ENV_KEY",
					models: [{ id: "m1" }],
				},
			});

			// Explicitly clearing apiKeyEnv ("") must not fall back to OLD_ENV_KEY.
			await manager.discoverModels({
				id: "env-proxy",
				api: "openai-completions",
				baseUrl: "https://other.example.com/v1",
				auth: "api-key",
				apiKeyEnv: "",
			});
			expect(seenHeaders[0]?.authorization).toBeUndefined();

			// Whitespace-only apiKey is rejected instead of silently ignored.
			await expect(
				manager.upsertProvider({
					id: "env-proxy",
					config: {
						name: "Env Proxy",
						api: "openai-completions",
						baseUrl: "https://proxy.example.com/v1",
						auth: "api-key",
						models: [{ id: "m1" }],
					},
					apiKey: "   ",
				}),
			).rejects.toThrow("blank");
		} finally {
			manager.close();
		}
	});
});
