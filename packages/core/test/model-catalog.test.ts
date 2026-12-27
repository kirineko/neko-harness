import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxToolCall, PI_AI_VERSION } from "@earendil-works/pi-ai";
import { builtinProviders, getBuiltinModelDataGeneratedAt } from "@earendil-works/pi-ai/providers/all";
import { Harness } from "@earendil-works/pi-durable";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { catalogModels, mergeCatalog } from "../src/catalog-models.ts";
import { catalogLimit, requestCatalog } from "../src/catalog-request.ts";
import { CatalogStore } from "../src/catalog-store.ts";
import { InMemoryCredentialStore, loginStore } from "../src/credentials.ts";
import { ModelCatalog } from "../src/model-catalog.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { listDelegations } from "../src/subagents.ts";

it("uses only the versioned public URL through gateway fetch and never retries direct", async () => {
	const signal = new AbortController().signal;
	const transport = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("proxy"));
	const timeout = vi.spyOn(AbortSignal, "timeout");
	try {
		await expect(requestCatalog("kimi-coding", signal)).rejects.toThrow("proxy");
		expect(transport).toHaveBeenCalledTimes(1);
		const [url, init] = transport.mock.calls[0]!;
		expect(String(url)).toBe(`https://pi.dev/api/models/providers/kimi-coding?types=chat&pi-version=${PI_AI_VERSION}`);
		expect(init).toMatchObject({ redirect: "error", credentials: "omit" });
		expect(init?.headers).toEqual({ accept: "application/json" });
		expect(timeout).toHaveBeenCalledWith(4000);
		transport.mockResolvedValueOnce(new Response(new Uint8Array(catalogLimit + 1)));
		await expect(requestCatalog("kimi-coding", signal)).rejects.toThrow("exceeded");
	} finally {
		transport.mockRestore();
		timeout.mockRestore();
	}
});

const kimi = builtinProviders().find((p) => p.id === "kimi-coding")!;
const base = kimi.getModels()[0]!;
const flash = { ...base, id: "test-remote-flash", name: "Test Remote Flash" };

it("offers built-in Kimi K3.2 Flash without a catalog update", async () => {
	const runtime = await createNekoRuntime({ storage: "memory", credentials: new InMemoryCredentialStore() });
	try {
		await runtime.setProviderEnabled(kimi.id, true);
		expect(await runtime.listSelectableModels()).toContainEqual(
			expect.objectContaining({
				provider: kimi.id,
				modelId: "k3.2-flash",
				contextWindow: 1048576,
				supportedThinkingLevels: ["low", "high", "max"],
			}),
		);
	} finally {
		await runtime.close();
	}
});

it("filters non-chat entries before checking chat IDs and preserves only trusted SDK headers", () => {
	const classifier = { type: "classifier", id: flash.id };
	const image = { type: "image", id: flash.id };
	expect(catalogModels(kimi, [classifier, { ...flash, type: undefined }, image])).toEqual([
		expect.objectContaining({ id: flash.id }),
	]);
	expect(() => catalogModels(kimi, [image, classifier])).toThrow();
	expect(() => catalogModels(kimi, [flash, image, flash])).toThrow();
	expect(() => catalogModels(kimi, [flash, { type: 42 }])).toThrow();
	const nvidia = builtinProviders().find((p) => p.id === "nvidia")!;
	const model = nvidia.getModels()[0]!;
	expect(model.headers).toBeDefined();
	const update = { ...model, name: "new", headers: { ...model.headers } };
	expect(catalogModels(nvidia, [update])[0]?.headers).toBe(model.headers);
	const ambiguous = { ...nvidia, getModels: () => [model, { ...model, id: "other", headers: { "X-Route": "other" } }] };
	expect(() => catalogModels(ambiguous, [{ ...update, id: "new" }])).toThrow();
	expect(catalogModels(nvidia, [{ ...update, headers: undefined }])[0]?.headers).toBe(model.headers);
	for (const headers of [{}, { ...model.headers, Authorization: "untrusted" }])
		expect(() => catalogModels(nvidia, [{ ...update, headers }])).toThrow();
});

it("overlays complete validated snapshots on the original routes", () => {
	const models = catalogModels(kimi, [flash, { ...base, name: "updated" }, { ...base, id: "a/b" }]);
	expect(mergeCatalog(kimi, models).find((m) => m.id === base.id)?.name).toBe("updated");
	expect(mergeCatalog(kimi, models)).toHaveLength(kimi.getModels().length + 2);
	expect(mergeCatalog(kimi, [base])).toEqual(kimi.getModels());
	expect(catalogModels(kimi, JSON.parse(JSON.stringify(kimi.getModels())))).toEqual(kimi.getModels());
	for (const patch of [
		{ api: "other" },
		{ baseUrl: "https://example.org" },
		{ provider: "other" },
		{ headers: {} },
		{ contextWindow: 0 },
		{ input: ["video"] },
		{ inputLimits: { images: { maxPerMessage: -1 } } },
		{ cost: { ...base.cost, input: -1 } },
		{ thinkingLevelMap: { low: "invalid" } },
		{ compat: { headers: {} } },
		{ id: flash.id },
	])
		expect(() => catalogModels(kimi, [flash, { ...base, ...patch }]), JSON.stringify(patch)).toThrow();
	expect(() => catalogModels(kimi, [])).toThrow();
});

it("persists only valid versioned data, restores offline and conditionally renews", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-catalog-"));
	const path = join(dir, "models-store.json");
	const stamp = getBuiltinModelDataGeneratedAt()! + 1000;
	vi.useFakeTimers({ toFake: ["Date"], now: stamp + 10000 });
	try {
		const store = new CatalogStore(path);
		const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 304 }));
		const provider = store.wrap(kimi, () => {}, transport);
		const other = builtinProviders().find((p) => p.id === "deepseek")!;
		store.wrap(other, () => {});
		const entry = { models: [flash], etag: '"abc"', checkedAt: stamp, lastModified: stamp };
		await Promise.all([store.write(kimi.id, entry), store.write(other.id, { ...entry, models: other.getModels() })]);
		const saved = await readFile(path, "utf8");
		expect(Object.keys(JSON.parse(saved).entries)).toHaveLength(2);
		await expect(store.write(kimi.id, { ...entry, lastModified: stamp - 1 })).rejects.toThrow();
		await expect(store.write(kimi.id, { ...entry, lastModified: stamp - 1000 })).rejects.toThrow();

		const broken = new CatalogStore(join(path, "bad"));
		broken.wrap(kimi, () => {});
		await expect(broken.write(kimi.id, entry)).rejects.toThrow();
		expect(await broken.read(kimi.id)).toBeUndefined();
		for (const raw of [
			"{",
			saved.replace(PI_AI_VERSION, "0.0.0"),
			saved.replace(flash.baseUrl, "https://other.invalid"),
		]) {
			await writeFile(path, raw);
			await store.load();
			expect(await store.read(kimi.id)).toBeUndefined();
		}
		await writeFile(path, saved);
		await store.load();
		const models = createModels({
			modelsStore: store,
			credentials: {
				read: async () => ({ type: "api_key", key: "mock" }),
				list: async () => [],
				modify: vi.fn(),
				delete: vi.fn(),
			},
		});
		models.setProvider(provider);
		await models.refresh({ allowNetwork: false });
		expect(models.getModel(kimi.id, flash.id)).toMatchObject({ id: flash.id });
		expect(transport).not.toHaveBeenCalled();
		expect((await models.refresh()).errors.size).toBe(0);
		expect(transport.mock.calls[0]?.[1]?.headers).toMatchObject({ "if-none-match": entry.etag });
		expect((await store.read(kimi.id))?.checkedAt).toBe(Date.now());
	} finally {
		vi.useRealTimers();
		await rm(dir, { recursive: true, force: true });
	}
});

it.each([0, -1000])("renews an older catalog without overriding SDK data (offset %i)", async (offset) => {
	const dir = await mkdtemp(join(tmpdir(), "neko-sdk-"));
	const path = join(dir, "models-store.json");
	const transport = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(
			Response.json([flash], {
				headers: {
					"last-modified": new Date(getBuiltinModelDataGeneratedAt()! + offset).toUTCString(),
					etag: '"old"',
				},
			}),
		)
		.mockResolvedValueOnce(new Response(null, { status: 304 }));
	const credentials = new InMemoryCredentialStore();
	const open = () =>
		createNekoRuntime({
			storage: "memory",
			credentials,
			catalogPath: path,
			catalogTransport: transport,
			providers: [builtinProviders().find((p) => p.id === "deepseek")!],
		});
	const runtime = await open();
	try {
		await runtime.saveCredential("kimi-coding", "fixture");
		await runtime.setProviderEnabled("kimi-coding", true);
		await vi.waitFor(() => expect(runtime.modelCatalog.snapshot().items[0]?.state).toBe("unchanged"));
		expect(runtime.listModels().some((m) => m.modelId === flash.id)).toBe(false);
		const restored = await open();
		try {
			await restored.setProviderEnabled("kimi-coding", true);
			expect(restored.modelCatalog.snapshot().items[0]?.state).toBe("unchanged");
			expect(transport).toHaveBeenCalledTimes(1);
			expect(restored.modelCatalog.request(kimi.id)).toBe(true);
			await vi.waitFor(() => expect(restored.modelCatalog.snapshot().items[0]?.state).toBe("unchanged"));
			expect(transport.mock.calls[1]?.[1]?.headers).toMatchObject({ "if-none-match": '"old"' });
			expect(restored.listModels().some((m) => m.modelId === flash.id)).toBe(false);
		} finally {
			await restored.close();
		}
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
});

it("coalesces, limits concurrency and drops cancelled work", async () => {
	vi.useFakeTimers();
	const refresh = vi.fn(
		async (_id: string, signal: AbortSignal) =>
			new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve())),
	);
	const catalog = new ModelCatalog(false, refresh);
	const yes = async () => true;
	try {
		for (const id of ["a", "b", "c", "d", "e"]) await catalog.configure(id, true, yes);
		expect(catalog.request("a")).toBe(true);
		expect(refresh).toHaveBeenCalledTimes(4);
		await catalog.configure("a", false, yes);
		expect(refresh.mock.calls[0]![1].aborted).toBe(true);
		expect(catalog.request("a")).toBe(false);
		expect(refresh).toHaveBeenCalledTimes(5);
		await vi.advanceTimersByTimeAsync(15000);
		expect(catalog.snapshot().items.every((i) => i.state === "failed")).toBe(true);
		await vi.advanceTimersByTimeAsync(299999);
		expect(refresh).toHaveBeenCalledTimes(5);
		await vi.advanceTimersByTimeAsync(1);
		expect(refresh).toHaveBeenCalledTimes(9);
		catalog.close();
		expect(refresh.mock.calls.every((c) => c[1].aborted)).toBe(true);
	} finally {
		catalog.close();
		vi.useRealTimers();
	}
});

it("respects successful check times unless explicitly forced", async () => {
	vi.useFakeTimers();
	const refresh = vi.fn(async () => {});
	const catalog = new ModelCatalog(false, refresh);
	try {
		catalog.restore("a", Date.now());
		await catalog.configure("a", true, async () => true);
		await vi.advanceTimersByTimeAsync(14400000 - 1);
		expect(refresh).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(refresh).toHaveBeenCalledTimes(1);
		catalog.request("a");
		expect(refresh).toHaveBeenCalledTimes(2);
	} finally {
		catalog.close();
		vi.useRealTimers();
	}
});

const ref = { provider: kimi.id, modelId: flash.id };

function response(models: unknown[]) {
	return Response.json(models, {
		headers: { "last-modified": new Date(getBuiltinModelDataGeneratedAt()! + 5000).toUTCString() },
	});
}

it("refreshes configured builtins without resolving expired OAuth, ignores injected providers", async () => {
	const credentials = new InMemoryCredentialStore();
	const login = loginStore(credentials);
	const credential = { type: "oauth" as const, access: "fixture", refresh: "fixture", expires: 1 };
	await login.updateLogin("kimi-coding", async (r) => ({ ...r, mode: "oauth", credential }));
	const transport = vi.fn<typeof fetch>(async () => response([flash]));
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials,
		catalogTransport: transport,
		providers: [builtinProviders().find((p) => p.id === "deepseek")!],
	});
	try {
		expect(runtime.modelCatalog.request("deepseek")).toBe(false);
		expect(runtime.modelCatalog.request("custom")).toBe(false);
		expect(transport).not.toHaveBeenCalled();
		await runtime.setProviderEnabled("kimi-coding", true);
		await vi.waitFor(() => expect(runtime.modelCatalog.snapshot().items[0]?.state).toBe("updated"));
		expect((await login.readLogin("kimi-coding"))?.credential).toEqual(credential);
		expect(transport.mock.calls[0]?.[1]?.headers).toEqual({ accept: "application/json" });
		await runtime.setProviderEnabled("kimi-coding", false);
		expect(runtime.modelCatalog.request(kimi.id)).toBe(false);
	} finally {
		await runtime.close();
	}
});

it("cancels outstanding requests on key removal and OAuth logout, respecting the selected mode", async () => {
	vi.stubEnv("KIMI_API_KEY", undefined);
	const credentials = new InMemoryCredentialStore();
	const credential = { type: "oauth" as const, access: "fixture", refresh: "fixture", expires: 1 };
	await loginStore(credentials).updateLogin("kimi-coding", async (r) => ({ ...r, mode: "key", credential }));
	const pending = Promise.withResolvers<void>();
	const transport = vi.fn<typeof fetch>(async () => {
		await pending.promise;
		return response([flash]);
	});
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials,
		catalogTransport: transport,
		providers: [builtinProviders().find((p) => p.id === "deepseek")!],
	});
	try {
		await runtime.setProviderEnabled("kimi-coding", true);
		expect(runtime.modelCatalog.request(kimi.id)).toBe(false);
		await runtime.saveCredential("kimi-coding", "fixture");
		await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
		await runtime.removeCredential("kimi-coding");
		expect(transport.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
		expect(runtime.modelCatalog.request(kimi.id)).toBe(false);
		await runtime.modelLogin.change(kimi.id, "oauth");
		await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
		await runtime.saveCredential("kimi-coding", "fixture");
		await runtime.modelLogin.change(kimi.id, "logout");
		await vi.waitFor(() => expect(transport.mock.calls[1]?.[1]?.signal?.aborted).toBe(true));
		expect(runtime.modelCatalog.request(kimi.id)).toBe(false);
		pending.resolve();
		await new Promise((resolve) => setImmediate(resolve));
		expect(runtime.listModels().some((m) => m.modelId === flash.id)).toBe(false);
		await runtime.modelLogin.change(kimi.id, "key");
		await vi.waitFor(() => expect(runtime.modelCatalog.snapshot().items[0]?.state).toBe("updated"));
		expect(transport).toHaveBeenCalledTimes(3);
	} finally {
		pending.resolve();
		await runtime.close();
		vi.unstubAllEnvs();
	}
});

it("keeps requested thinking for a remote default across cold start", async () => {
	const runtime = await createNekoRuntime({
		storage: "memory",
		model: ref,
		thinkingLevel: "max",
		catalogTransport: async () => response([flash]),
		providers: [builtinProviders().find((p) => p.id === "deepseek")!],
	});
	try {
		const session = await runtime.createConversation();
		const low = await runtime.createConversation({ thinkingLevel: "off" });
		expect((await runtime.getAgent(low.id)).thinkingLevel).toBe("off");
		expect((await runtime.getAgent()).thinkingLevel).toBe("max");
		expect((await runtime.getAgent(session.id)).thinkingLevel).toBe("max");
		await runtime.saveCredential("kimi-coding", "fixture");
		await runtime.setProviderEnabled("kimi-coding", true);
		await vi.waitFor(() => expect(runtime.listModels().some((m) => m.modelId === flash.id)).toBe(true));
		expect((await runtime.getAgent(session.id)).thinkingLevel).toBe("max");
		expect((await runtime.getAgent(low.id)).thinkingLevel).toBe("low");
	} finally {
		await runtime.close();
	}
});

it("discovers Flash, sends the selected model and preserves history and default on removal", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-catalog-"));
	const catalogPath = join(dir, "models-store.json");
	const transport = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(response([flash]))
		.mockResolvedValueOnce(response([base]));
	const credentials = new InMemoryCredentialStore();
	const runtime = await createNekoRuntime({
		storage: "memory",
		providers: [builtinProviders().find((p) => p.id === "deepseek")!],
		credentials,
		catalogTransport: transport,
		catalogPath,
		contextSettings: { compaction: { triggerPercent: 75 } },
	});
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	let body: unknown;
	const inference = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		body = JSON.parse(input instanceof Request ? await input.text() : String(init?.body));
		started.resolve();
		await release.promise;
		const chunk = {
			id: "test",
			object: "chat.completion.chunk",
			created: 1,
			model: flash.id,
			choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
		};
		return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
			headers: { "content-type": "text/event-stream" },
		});
	});
	try {
		expect(runtime.listModels().some((m) => m.modelId === flash.id)).toBe(false);
		await runtime.saveCredential("kimi-coding", "fixture-key");
		await runtime.setProviderEnabled("kimi-coding", true);
		await vi.waitFor(() => expect(runtime.modelCatalog.snapshot().items[0]?.state).toBe("updated"));
		expect((await runtime.listSelectableModels()).find((m) => m.modelId === flash.id)).toMatchObject({
			contextWindow: 1048576,
			supportedThinkingLevels: ["low", "high", "max"],
			available: true,
		});
		await runtime.setDefaultModel(ref);
		const session = await runtime.createConversation();
		expect((await runtime.getAgent(session.id)).model).toEqual(ref);
		vi.stubEnv("NEKO_MODEL_CATALOG_OFFLINE", "1");
		const offline = await createNekoRuntime({
			storage: "memory",
			catalogPath,
			credentials,
			model: ref,
			catalogTransport: transport,
		}).finally(() => vi.unstubAllEnvs());
		try {
			expect(offline.listModels().some((m) => m.modelId === flash.id)).toBe(true);
			expect(offline.modelCatalog.request(kimi.id)).toBe(false);
		} finally {
			await offline.close();
		}
		const data = (
			await sharp({ create: { width: 4, height: 4, channels: 3, background: "red" } })
				.png()
				.toBuffer()
		).toString("base64");
		const answer = session.waitAnswer(
			await session.submit([
				{ type: "image", mimeType: "image/png", data },
				{ type: "text", text: "what?" },
			]),
		);
		await Promise.race([
			started.promise,
			answer.then((v) => {
				throw new Error(JSON.stringify(v));
			}),
		]);
		expect(body).toMatchObject({ model: flash.id, reasoning_effort: "high" });
		expect(await readFile(catalogPath, "utf8")).not.toContain("fixture-key");
		runtime.modelCatalog.request(kimi.id);
		await vi.waitFor(() => expect(runtime.modelCatalog.snapshot().items[0]?.state).toBe("updated"));
		release.resolve();
		expect(await answer).toMatchObject({ status: "done", text: "ok" });
		await expect(session.submit("again")).rejects.toThrow("PROVIDER_NOT_FOUND");
		expect((await runtime.defaultModel()).effective).toEqual(ref);
		expect(
			(await session.conversation.entries({}, 10, undefined, runtime.context)).items.some(
				(e) => e.kind === "pi.assistant",
			),
		).toBe(true);
	} finally {
		release.resolve();
		inference.mockRestore();
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
});

it("rebuilds compression thresholds and admits a role using the newly discovered model", async () => {
	const spy = vi.spyOn(Harness, "open");
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		model: { provider: "faux", modelId: "faux-1" },
		providers: [faux.provider, builtinProviders().find((p) => p.id === "deepseek")!],
		catalogTransport: async () => response([flash]),
		contextSettings: { compaction: { triggerPercent: 75 } },
	});
	const settings = spy.mock.calls[0]![1].settings;
	spy.mockRestore();
	const inference = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation(
			async () =>
				new Response(
					'data: {"id":"test","object":"chat.completion.chunk","created":1,"model":"test-remote-flash","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
					{ headers: { "content-type": "text/event-stream" } },
				),
		);
	try {
		if (!settings || typeof settings === "function") throw new Error("missing settings");
		const key = "kimi-coding/test-remote-flash";
		expect(settings.compaction?.modelOverrides?.[key]).toBeUndefined();
		await runtime.setProviderEnabled("kimi-coding", true);
		await runtime.saveCredential("kimi-coding", "fixture");
		await vi.waitFor(() => expect(settings.compaction?.modelOverrides?.[key]?.reserveTokens).toBe(262144));
		await runtime.roles.change(
			{
				action: "save",
				version: "",
				id: "user:flash",
				profile: {
					base: "explore",
					enabled: true,
					description: "inspect",
					prompt: "inspect",
					tools: ["read"],
					model: ref,
				},
			},
			process.cwd(),
		);
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("subagent", { type: "user:flash", title: "Test", task: "Verify" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		]);
		await runtime.waitAnswer(await runtime.submit("Go"));
		expect(await listDelegations(runtime.harness, runtime.root.id, runtime.context)).toHaveLength(1);
		await vi.waitFor(() => expect(inference).toHaveBeenCalled());
	} finally {
		await runtime.close();
		inference.mockRestore();
	}
});
