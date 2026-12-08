import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { createNekoRuntime } from "../src/runtime.ts";

describe("runtime custom model providers integration", () => {
	const tempDirs: string[] = [];

	async function makeRuntime() {
		const dir = await mkdtemp(join(tmpdir(), "neko-custom-rt-"));
		tempDirs.push(dir);
		return createNekoRuntime({
			storage: "memory",
			credentials: new InMemoryCredentialStore(),
			customProvidersPath: join(dir, "providers.json"),
			customProvidersDisableWatch: true,
		});
	}

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("registers custom providers dynamically, refreshes model cache, supports default model and guardProvider", async () => {
		const runtime = await makeRuntime();
		try {
			await runtime.upsertCustomProvider({
				id: "ollama",
				config: {
					name: "Ollama Local",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:11434/v1",
					auth: "none",
					models: [{ id: "qwen2.5-coder:32b", contextWindow: 32768, reasoning: false }],
				},
			});

			let selectable = await runtime.listSelectableModels();
			const ollamaModel = selectable.find((m) => m.provider === "ollama" && m.modelId === "qwen2.5-coder:32b");
			expect(ollamaModel).toBeDefined();
			expect(ollamaModel?.providerName).toBe("Ollama Local");
			expect(ollamaModel?.available).toBe(true);
			expect(ollamaModel?.contextWindow).toBe(32768);

			// Update model metadata and verify modelInfoCache invalidation
			await runtime.upsertCustomProvider({
				id: "ollama",
				config: {
					name: "Ollama Local",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:11434/v1",
					auth: "none",
					models: [{ id: "qwen2.5-coder:32b", contextWindow: 65536, reasoning: true }],
				},
			});
			selectable = await runtime.listSelectableModels();
			const updated = selectable.find((m) => m.provider === "ollama" && m.modelId === "qwen2.5-coder:32b");
			expect(updated?.contextWindow).toBe(65536);
			expect(updated?.reasoning).toBe(true);

			// Set custom model as default and create a new session
			await runtime.setDefaultModel({ provider: "ollama", modelId: "qwen2.5-coder:32b" });
			const session = await runtime.createConversation();
			expect((await runtime.getAgent(session.id)).model).toEqual({
				provider: "ollama",
				modelId: "qwen2.5-coder:32b",
			});

			// Disable custom provider -> PROVIDER_DISABLED on submit
			await runtime.setProviderEnabled("ollama", false);
			await expect(session.submit("hello")).rejects.toThrow(/^PROVIDER_DISABLED:/);

			// Remove custom provider -> PROVIDER_NOT_FOUND on submit, while session stays readable
			await runtime.removeCustomProvider("ollama");
			await expect(session.submit("hello")).rejects.toThrow(/^PROVIDER_NOT_FOUND:/);
			const follow = await session.follow();
			try {
				expect(follow.value.entries).toBeDefined();
			} finally {
				follow.dispose();
			}
		} finally {
			await runtime.close();
		}
	});

	it("enforces PROVIDER_KEY_REQUIRED for api-key custom providers and cleans up key on removal", async () => {
		const runtime = await makeRuntime();
		try {
			await runtime.upsertCustomProvider({
				id: "my-proxy",
				config: {
					name: "My Proxy",
					api: "anthropic-messages",
					baseUrl: "https://proxy.example.com",
					auth: "api-key",
					models: [{ id: "claude-sonnet-4-5", reasoning: true, input: ["text", "image"] }],
				},
			});

			const listBefore = await runtime.listSelectableModels();
			const itemBefore = listBefore.find((m) => m.provider === "my-proxy");
			expect(itemBefore?.available).toBe(false);

			const session = await runtime.createConversation({
				model: { provider: "my-proxy", modelId: "claude-sonnet-4-5" },
			});
			await expect(session.submit("hi")).rejects.toThrow(/^PROVIDER_KEY_REQUIRED:/);

			await runtime.saveCredential("my-proxy", "sk-custom-123");
			const status = await runtime.credentialStatus("my-proxy");
			expect(status.source).toBe("saved");
			const listAfter = await runtime.listSelectableModels();
			expect(listAfter.find((m) => m.provider === "my-proxy")?.available).toBe(true);

			await runtime.removeCustomProvider("my-proxy");
			await expect(runtime.credentialStatus("my-proxy")).rejects.toThrow();
		} finally {
			await runtime.close();
		}
	});

	it("keeps MCP isolated in memory runtimes with customProvidersPath and allows creating sessions when saved default was deleted", async () => {
		const runtime = await makeRuntime();
		try {
			// Memory runtime with customProvidersPath must NOT point MCP at the developer's real ~/.neko/mcp.json.
			expect(runtime.mcpSnapshot().configPath).not.toContain("/.neko/");

			await runtime.upsertCustomProvider({
				id: "ollama",
				config: {
					name: "Local Ollama",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:11434/v1",
					auth: "none",
					models: [{ id: "qwen2.5-coder:32b", contextWindow: 32_768 }],
				},
			});
			await runtime.setDefaultModel({ provider: "ollama", modelId: "qwen2.5-coder:32b" });
			await runtime.removeCustomProvider("ollama");

			// New session creation still takes the saved default and rejects on submit with PROVIDER_NOT_FOUND.
			const created = await runtime.createConversation();
			expect((await runtime.getAgent(created.id)).model).toEqual({
				provider: "ollama",
				modelId: "qwen2.5-coder:32b",
			});
			await expect(created.submit("hello")).rejects.toThrow(/^PROVIDER_NOT_FOUND:/);
		} finally {
			await runtime.close();
		}
	});
});
