import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
	calculateCost,
	createModels,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	getSupportedThinkingLevels,
	InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { followConversation } from "../src/conversation-follow.ts";
import {
	CREDENTIAL_PROVIDERS,
	DEFAULT_ENABLED_PROVIDERS,
	isModelProvider,
	MODEL_LOGIN_IDS,
	MODEL_PROVIDERS,
	normalizeEnabledProviders,
	providerEnvVars,
} from "../src/credential-providers.ts";
import { RESERVED_PI_IDS, validateCustomProviderId } from "../src/custom-providers.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { SessionMetadataDoc } from "../src/session-metadata.ts";
import { listDelegations } from "../src/subagents.ts";

const dirs: string[] = [];
const saved = new Map<string, string | undefined>();

beforeEach(() => {
	for (const name of ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN", "ANTHROPIC_FEDERATION_RULE_ID"]) {
		saved.set(name, process.env[name]);
		delete process.env[name];
	}
	for (const spec of MODEL_PROVIDERS) {
		for (const name of providerEnvVars(spec)) {
			saved.set(name, process.env[name]);
			delete process.env[name];
		}
	}
});

afterEach(async () => {
	for (const [name, value] of saved) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

it("keeps the catalog in sync with Pi's api-key providers and environment variables", async () => {
	const pi = new Map(builtinProviders().map((provider) => [provider.id, provider]));
	expect(MODEL_PROVIDERS).toHaveLength(34);
	expect(new Set(MODEL_PROVIDERS.map((item) => item.id)).size).toBe(34);
	for (const spec of MODEL_PROVIDERS) {
		const provider = pi.get(spec.id);
		expect(provider, spec.id).toBeDefined();
		expect(provider!.auth.apiKey, spec.id).toBeDefined();
		expect(provider!.getModels().length, spec.id).toBeGreaterThan(0);
		const models = createModels({ credentials: new InMemoryCredentialStore() });
		models.setProvider(provider!);
		expect(await models.checkAuth(spec.id), spec.id).toBeUndefined();
		for (const envName of providerEnvVars(spec)) {
			process.env[envName] = "test-env";
			try {
				expect(await models.checkAuth(spec.id), `${spec.id}:${envName}`).toMatchObject({
					type: "api_key",
					source: envName,
				});
			} finally {
				delete process.env[envName];
			}
		}
	}
	expect(CREDENTIAL_PROVIDERS.map((item) => item.id)).toContain("tavily");
	expect(isModelProvider("tavily")).toBe(false);
	expect(isModelProvider("anthropic")).toBe(true);
	expect(MODEL_LOGIN_IDS).toEqual(["openai", "openrouter", "kimi-coding"]);
	expect([...pi.keys(), "google-ai-ultra"].filter((id) => !isModelProvider(id)).sort()).toEqual(
		[...RESERVED_PI_IDS].sort(),
	);
	for (const id of [...pi.keys(), "google-ai-ultra"]) expect(validateCustomProviderId(id)).toContain("conflicts");
	expect(pi.has("google-ai-ultra")).toBe(false);
	expect(isModelProvider("google-ai-ultra")).toBe(false);
});

it("limits Anthropic credentials to explicit API keys", async () => {
	process.env.ANTHROPIC_AUTH_TOKEN = "test";
	process.env.ANTHROPIC_OAUTH_TOKEN = "test";
	const runtime = await createNekoRuntime({ storage: "memory" });
	try {
		await runtime.setProviderEnabled("anthropic", true);
		const available = async () =>
			(await runtime.listSelectableModels()).find((m) => m.provider === "anthropic")?.available;
		expect(await available()).toBe(false);
		await runtime.saveCredential("anthropic", "test-key");
		expect(await available()).toBe(true);
		await runtime.removeCredential("anthropic");
		expect(await available()).toBe(false);
		process.env.ANTHROPIC_API_KEY = "test-env";
		expect(await available()).toBe(true);
	} finally {
		await runtime.close();
	}
});

it("recognizes upstream fallback environment variables in credentialStatus and model availability", async () => {
	process.env.QWEN_TOKEN_PLAN_API_KEY = "legacy-shared-key";
	const runtime = await createNekoRuntime({ storage: "memory", credentials: new InMemoryCredentialStore() });
	try {
		await runtime.setProviderEnabled("qwen-token-plan", true);
		expect(await runtime.credentialStatus("qwen-token-plan")).toEqual({
			savedConfigured: false,
			environmentConfigured: true,
			source: "environment",
		});
		const models = await runtime.listSelectableModels();
		expect(models.filter((m) => m.provider === "qwen-token-plan").every((m) => m.available)).toBe(true);
		await runtime.saveCredential("qwen-token-plan", "saved-plan-key");
		expect(await runtime.credentialStatus("qwen-token-plan")).toEqual({
			savedConfigured: true,
			environmentConfigured: true,
			source: "saved",
		});
		await runtime.removeCredential("qwen-token-plan");
		expect(await runtime.credentialStatus("qwen-token-plan")).toEqual({
			savedConfigured: false,
			environmentConfigured: true,
			source: "environment",
		});
	} finally {
		await runtime.close();
	}
});

it("normalizes enabled providers to catalog members and always keeps DeepSeek", () => {
	expect(normalizeEnabledProviders(null)).toEqual([...DEFAULT_ENABLED_PROVIDERS]);
	expect(normalizeEnabledProviders(["openrouter", "bogus"])).toEqual(["deepseek", "openrouter"]);
	expect(normalizeEnabledProviders([])).toEqual(["deepseek"]);
});

it("defaults to DeepSeek, persists enablement, locks DeepSeek and keeps saved keys", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-providers-"));
	dirs.push(dir);
	const opts = { storagePath: join(dir, "db.sqlite"), credentialsPath: join(dir, "credentials.json") };
	let runtime = await createNekoRuntime(opts);
	try {
		expect(runtime.enabledProviders()).toEqual(["deepseek"]);
		expect(new Set((await runtime.listSelectableModels()).map((m) => m.provider))).toEqual(new Set(["deepseek"]));
		expect(runtime.listModels().some((model) => model.provider === "google-ai-ultra")).toBe(false);
		await expect(runtime.setProviderEnabled("deepseek", false)).rejects.toThrow("always enabled");
		await expect(runtime.setProviderEnabled("azure" as never, true)).rejects.toThrow("Unknown model provider");
		await expect(runtime.setProviderEnabled("openrouter", "yes" as never)).rejects.toThrow("boolean");
		await runtime.saveCredential("openrouter", "test-or");
		await runtime.setProviderEnabled("openrouter", true);
		expect(runtime.enabledProviders()).toEqual(["deepseek", "openrouter"]);
	} finally {
		await runtime.close();
	}
	runtime = await createNekoRuntime(opts);
	try {
		expect(runtime.enabledProviders()).toEqual(["deepseek", "openrouter"]);
		await runtime.setProviderEnabled("openrouter", false);
		expect(runtime.enabledProviders()).toEqual(["deepseek"]);
		expect((await runtime.credentialStatus("openrouter")).source).toBe("saved");
		expect((await runtime.listSelectableModels()).some((m) => m.provider === "openrouter")).toBe(false);
	} finally {
		await runtime.close();
	}
});

it("lists selectable models for enabled providers with availability and keeps OpenRouter ids intact", async () => {
	const runtime = await createNekoRuntime({ storage: "memory", credentials: new InMemoryCredentialStore() });
	try {
		await runtime.setProviderEnabled("openrouter", true);
		await runtime.setProviderEnabled("opencode-go", true);
		const list = await runtime.listSelectableModels();
		expect(new Set(list.map((m) => m.provider))).toEqual(new Set(["deepseek", "openrouter", "opencode-go"]));
		expect(list.filter((m) => m.provider === "openrouter").every((m) => !m.available)).toBe(true);
		expect(list.filter((m) => m.provider === "deepseek").every((m) => !m.available)).toBe(true);
		const target = list.find((m) => m.provider === "openrouter" && m.modelId.includes("/"))!;
		expect(target).toBeDefined();
		expect(runtime.listModels().some((m) => m.provider === "xai")).toBe(true);
		await runtime.saveCredential("openrouter", "test-or");
		const after = await runtime.listSelectableModels();
		expect(after.filter((m) => m.provider === "openrouter").every((m) => m.available)).toBe(true);
		await runtime.configureConversation(runtime.conversation.id, {
			model: { provider: "openrouter", modelId: target.modelId },
		});
		expect((await runtime.getAgent()).model).toEqual({ provider: "openrouter", modelId: target.modelId });
		const xai = runtime.listModels().find((m) => m.provider === "xai")!;
		await expect(
			runtime.configureConversation(runtime.conversation.id, { model: { provider: "xai", modelId: xai.modelId } }),
		).rejects.toThrow("PROVIDER_DISABLED");
		expect((await runtime.getAgent()).model?.provider).toBe("openrouter");
		await runtime.setProviderEnabled("openrouter", false);
		await runtime.configureConversation(runtime.conversation.id, { thinkingLevel: "off" });
	} finally {
		await runtime.close();
	}
});

it("rejects input for disabled providers without accepting it, and keeps history readable", async () => {
	const faux = fauxProvider({ provider: "openrouter" });
	faux.setResponses([fauxAssistantMessage([fauxText("first answer")])]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "openrouter", modelId: "faux-1" },
	});
	try {
		await expect(runtime.submit("hi")).rejects.toThrow("PROVIDER_DISABLED");
		await runtime.setProviderEnabled("openrouter", true);
		expect(await runtime.waitAnswer(await runtime.submit("hello"))).toEqual({ status: "done", text: "first answer" });
		await runtime.setProviderEnabled("openrouter", false);
		await expect(runtime.submit("zzq-rejected")).rejects.toThrow("PROVIDER_DISABLED");
		await expect(runtime.compact()).rejects.toThrow("PROVIDER_DISABLED");
		const view = await followConversation(runtime.conversation, runtime.context);
		expect(JSON.stringify(view.value.entries)).toContain("first answer");
		expect(JSON.stringify(view.value.entries)).not.toContain("zzq-rejected");
		view.dispose();
	} finally {
		await runtime.close();
	}
});

it("starts with an unenabled --model and enforces enablement, then keys, at submit time", async () => {
	const modelId = builtinProviders()
		.find((provider) => provider.id === "openrouter")!
		.getModels()[0]!.id;
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		model: { provider: "openrouter", modelId },
	});
	try {
		const before = await runtime.listConversations();
		await expect(runtime.submit("hi")).rejects.toThrow("PROVIDER_DISABLED");
		await runtime.setProviderEnabled("openrouter", true);
		await expect(runtime.submit("hi")).rejects.toThrow("PROVIDER_KEY_REQUIRED");
		expect(await runtime.listConversations()).toEqual(before);
	} finally {
		await runtime.close();
	}
});

it("blocks subagent launches once the main model's provider is disabled", async () => {
	const faux = fauxProvider({ provider: "openrouter" });
	let runtimeRef: Awaited<ReturnType<typeof createNekoRuntime>> | undefined;
	faux.setResponses([
		async () => {
			await runtimeRef!.setProviderEnabled("openrouter", false);
			return fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Find" })], {
				stopReason: "toolUse",
			});
		},
		fauxAssistantMessage([fauxText("done")]),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "openrouter", modelId: "faux-1" },
	});
	runtimeRef = runtime;
	try {
		await runtime.setProviderEnabled("openrouter", true);
		expect(await runtime.waitAnswer(await runtime.submit("delegate"))).toEqual({ status: "done", text: "done" });
		expect(await listDelegations(runtime.harness, runtime.conversation.id, runtime.context)).toHaveLength(0);
		const view = await followConversation(runtime.conversation, runtime.context);
		expect(JSON.stringify(view.value.entries)).toContain("PROVIDER_DISABLED");
		view.dispose();
	} finally {
		await runtime.close();
	}
}, 30_000);

it("falls back to the first-question title when the provider is disabled before naming", async () => {
	const faux = fauxProvider({ provider: "openrouter" });
	let runtimeRef: Awaited<ReturnType<typeof createNekoRuntime>> | undefined;
	faux.setResponses([
		async () => {
			await runtimeRef!.setProviderEnabled("openrouter", false);
			return fauxAssistantMessage([fauxText("answer")]);
		},
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "openrouter", modelId: "faux-1" },
	});
	runtimeRef = runtime;
	try {
		await runtime.setProviderEnabled("openrouter", true);
		await runtime.waitAnswer(await runtime.submit("What is the title?"));
		for (let i = 0; i < 300; i++) {
			const doc = await runtime.harness.snapshot(SessionMetadataDoc, runtime.conversation.id, runtime.context);
			if (doc?.naming === "fallback") return;
			expect(doc?.naming).not.toBe("ready");
			await sleep(20);
		}
		throw new Error("naming did not fall back");
	} finally {
		await runtime.close();
	}
}, 30_000);

it("projects Astra availability and uses Pi pricing on both sides of the long-context boundary", async () => {
	const runtime = await createNekoRuntime({ storage: "memory", credentials: new InMemoryCredentialStore() });
	try {
		await runtime.setProviderEnabled("openai", true);
		const id = "gpt-6.3-astra";
		const models = createModels({ credentials: new InMemoryCredentialStore() });
		models.setProvider(builtinProviders().find((p) => p.id === "openai")!);
		const model = models.getModels().find((m) => m.id === id)!;
		expect(
			(await runtime.listSelectableModels()).find((m) => m.provider === "openai" && m.modelId === id),
		).toMatchObject({
			available: false,
			contextWindow: model.contextWindow,
			supportedThinkingLevels: getSupportedThinkingLevels(model),
		});
		for (const [input, rate, outputRate] of [
			[272000, 8, 40],
			[272001, 16, 60],
		] as const) {
			const usage = {
				input,
				output: 1000,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: input + 1000,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			};
			expect(calculateCost(model, usage).total).toBeCloseTo((input * rate + 1000 * outputRate) / 1e6, 8);
		}
	} finally {
		await runtime.close();
	}
});

it("keeps Qwen Token Plan thinking off in the actual outgoing request", async () => {
	const provider = builtinProviders().find((p) => p.id === "qwen-token-plan")!;
	const model = { provider: provider.id, modelId: "qwen3.8-flash" };
	const bodies: unknown[] = [];
	const transport = async (_input: unknown, init?: RequestInit) => {
		bodies.push(JSON.parse(String(init?.body)));
		const chunk = {
			id: "test",
			object: "chat.completion.chunk",
			created: 1,
			model: model.modelId,
			choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
		};
		return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
			headers: { "content-type": "text/event-stream" },
		});
	};
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: new InMemoryCredentialStore(),
		model,
		thinkingLevel: "off",
		providers: [
			{
				...provider,
				streamSimple: (m, c, o) =>
					provider.streamSimple(m, c, { ...o, fetch: Object.assign(transport, { preconnect: () => {} }) }),
			},
		],
	});
	try {
		await runtime.setProviderEnabled("qwen-token-plan", true);
		await runtime.saveCredential("qwen-token-plan", "test");
		expect(
			(await runtime.listSelectableModels()).find((m) => m.provider === model.provider && m.modelId === model.modelId)
				?.thinkingLevelAdjustments.off,
		).toBe("off");
		expect(await runtime.waitAnswer(await runtime.submit("hello"))).toMatchObject({ status: "done", text: "ok" });
		expect(bodies).toContainEqual(expect.objectContaining({ model: model.modelId, enable_thinking: false }));
	} finally {
		await runtime.close();
	}
});
