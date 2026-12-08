import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APPLICATION_PROTOCOL } from "@neko-harness/core/application-version";
import { afterEach, describe, expect, it } from "vitest";
import { rm } from "../../../test/temp-dir.ts";
import { startGateway } from "../src/index.ts";
import { connectTestClient, testSocketPath, waitFor } from "./helpers.ts";

describe("gateway custom model providers", () => {
	const dirs: string[] = [];

	afterEach(async () => {
		for (const dir of dirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("synchronizes custom providers, inline keys, models list, discovery, and PROVIDER_NOT_FOUND across clients", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-gw-custom-"));
		dirs.push(dir);
		let capturedDiscoverAuth = "";
		const gateway = await startGateway({
			socketPath: testSocketPath(dir),
			port: null,
			serverId: "test-custom-providers-server",
			storage: "memory",
			credentialsPath: join(dir, "credentials.json"),
			customProvidersPath: join(dir, "providers.json"),
			customProvidersDisableWatch: true,
			customProvidersDiscoveryDeps: {
				fetch: async (_url, init) => {
					const h = (init?.headers ?? {}) as Record<string, string>;
					capturedDiscoverAuth = h.authorization ?? "";
					return new Response(JSON.stringify({ data: [{ id: "qwen2.5-coder:32b", context_length: 32768 }] }), {
						status: 200,
						headers: { "content-type": "application/json" },
					});
				},
			},
		});

		const clientA = await connectTestClient(gateway);
		const clientB = await connectTestClient(gateway);
		try {
			expect(clientA.application.info.value.protocolVersion).toBe(APPLICATION_PROTOCOL);
			expect(APPLICATION_PROTOCOL).toBe(15);

			// Discover models with transient key (must not persist key)
			const discovered = await clientA.customProviders.discoverModels({
				api: "openai-completions",
				baseUrl: "http://127.0.0.1:11434/v1",
				auth: "api-key",
				apiKey: "sk-transient-probe",
			});
			expect(capturedDiscoverAuth).toBe("Bearer sk-transient-probe");
			expect(discovered.models).toEqual([{ id: "qwen2.5-coder:32b", contextWindow: 32768 }]);

			// Upsert with inline apiKey and sensitive header -> both clients sync, zero secret leak
			const secretKey = "sk-custom-live-secret";
			const snap = await clientA.customProviders.upsertProvider({
				id: "my-proxy",
				config: {
					name: "My Proxy",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:11434/v1",
					auth: "api-key",
					headers: [{ key: "X-Gateway-Token", value: "plain-header-secret" }],
					models: [{ id: "qwen2.5-coder:32b", name: "Qwen Coder 32B", contextWindow: 32768 }],
				},
				apiKey: secretKey,
			});
			expect(JSON.stringify(snap)).not.toContain(secretKey);
			expect(JSON.stringify(snap)).not.toContain("plain-header-secret");
			expect(snap.providers[0]?.headers?.["X-Gateway-Token"]).toBe("••••••••");

			await waitFor(
				() => clientB.customProviders.snapshot.value.providers.some((p) => p.id === "my-proxy"),
				"clientB customProviders sync",
			);
			await waitFor(
				() => clientB.credentials.snapshot.value.statuses["my-proxy"]?.source === "saved",
				"clientB credentials sync",
			);

			const models = await clientB.models.list();
			const customModel = models.find((m) => m.provider === "my-proxy" && m.modelId === "qwen2.5-coder:32b");
			expect(customModel).toBeDefined();
			expect(customModel?.providerName).toBe("My Proxy");
			expect(customModel?.available).toBe(true);

			// Create session with custom model and set as default
			await clientA.defaultModel.set({ provider: "my-proxy", modelId: "qwen2.5-coder:32b" });
			const created = await clientA.management.create({
				model: { provider: "my-proxy", modelId: "qwen2.5-coder:32b" },
			});
			const chat = await clientA.attach(created.id);

			// Disable via NekoCredentials.setEnabled -> PROVIDER_DISABLED
			await clientB.credentials.setEnabled({ provider: "my-proxy", enabled: false });
			await waitFor(() => clientA.customProviders.snapshot.value.providers[0]?.enabled === false, "disable sync");
			await expect(chat.submit({ content: "hi" })).rejects.toThrow(/PROVIDER_DISABLED/);

			// Remove custom provider -> PROVIDER_NOT_FOUND & credential cleaned up
			await clientA.customProviders.removeProvider({ id: "my-proxy" });
			await waitFor(() => clientB.customProviders.snapshot.value.providers.length === 0, "remove sync");
			await waitFor(
				() => clientB.credentials.snapshot.value.statuses["my-proxy"] === undefined,
				"credential removed sync",
			);
			await expect(chat.submit({ content: "hi again" })).rejects.toThrow(/PROVIDER_NOT_FOUND/);
		} finally {
			await clientA.close();
			await clientB.close();
			await gateway.close();
		}
	});
});
