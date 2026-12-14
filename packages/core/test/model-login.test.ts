import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { expect, it, vi } from "vitest";
import { rm } from "../../../test/temp-dir.ts";
import { FileCredentialStore, InMemoryCredentialStore, loginStore } from "../src/credentials.ts";
import { ModelAuth, modelProvider } from "../src/model-auth.ts";
import { ModelLogin } from "../src/model-login.ts";
import { createNekoRuntime } from "../src/runtime.ts";

const token = { type: "oauth", access: "fixture", refresh: "", expires: Number.MAX_SAFE_INTEGER } as const;

it("isolates login records from saved keys and rejects damaged selections", async () => {
	const dir = await mkdtemp(join(tmpdir(), "login-"));
	const path = join(dir, "credentials.json");
	try {
		for (const store of [new InMemoryCredentialStore(), new FileCredentialStore(path)]) {
			await store.modify("openai", async () => ({ type: "api_key", key: "fixture-key" }));
			const db = loginStore(store);
			expect(await db.readLogin("openai")).toBeUndefined();
			const original = store instanceof FileCredentialStore ? await readFile(path) : undefined;
			const value = await db.updateLogin("openai", async (r) => ({ ...r, credential: token, mode: "oauth" }));
			expect(await store.list()).toEqual([{ providerId: "openai", type: "api_key" }]);
			await expect(
				db.updateLogin("openai", async () => {
					throw new Error("failed");
				}),
			).rejects.toThrow("failed");
			expect(await db.readLogin("openai")).toEqual(value);
			expect(await store.read("openai")).toMatchObject({ key: "fixture-key" });
			if (original) {
				const upgraded = await readFile(path);
				await writeFile(path, original);
				expect(await db.readLogin("openai")).toBeUndefined();
				expect(await store.read("openai")).toMatchObject({ key: "fixture-key" });
				await writeFile(path, upgraded);
			}
		}
		expect((await new FileCredentialStore(path).readLogin("openai"))?.mode).toBe("oauth");
		if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
		await writeFile(path, JSON.stringify({ "neko:login:openai": { type: "model_login", mode: "bogus" } }));
		await expect(new FileCredentialStore(path).readLogin("openai")).rejects.toThrow("Cannot read");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

const provider = modelProvider(builtinProviders().find((p) => p.id === "openai")!);

it("never resolves a stored or ambient key on logout, even for compaction", async () => {
	vi.stubEnv("OPENAI_API_KEY", "ambient");
	const keys = new InMemoryCredentialStore();
	const auth = new ModelAuth(keys);
	const models = createModels({ credentials: auth.credentials });
	models.setProvider(provider);
	const runtime = await createNekoRuntime({
		storage: "memory",
		credentials: keys,
		model: { provider: "openai", modelId: provider.getModels()[0]!.id },
	});
	try {
		await runtime.setProviderEnabled("openai", true);
		expect((await models.getAuth("openai"))?.auth.apiKey).toBe("ambient");
		await runtime.saveCredential("openai", "saved");
		await auth.records.updateLogin("openai", async (r) => ({ ...r, mode: "oauth", credential: token }));
		expect((await models.getAuth("openai"))?.auth.apiKey).toBe("fixture");
		expect((await runtime.listSelectableModels()).find((m) => m.provider === "openai")?.available).toBe(true);
		expect(await runtime.credentialStatus("openai")).toMatchObject({ source: "oauth", savedConfigured: true });
		await auth.logout("openai");
		expect(await models.getAuth("openai")).toBeUndefined();
		expect(await runtime.credentialStatus("openai")).toMatchObject({ source: "none", mode: "oauth" });
		await expect(runtime.submit("blocked")).rejects.toThrow("PROVIDER_KEY_REQUIRED");
		await expect(runtime.compact()).rejects.toThrow("PROVIDER_KEY_REQUIRED");
		await expect(auth.select("openai", "oauth")).rejects.toThrow("Configure");
		await auth.select("openai", "key");
		expect((await models.getAuth("openai"))?.auth.apiKey).toBe("saved");
	} finally {
		vi.unstubAllEnvs();
		await runtime.close();
	}
});

it("reads only selected, sufficiently long-lived quota authorizations without entering a transaction", async () => {
	const store = new InMemoryCredentialStore();
	const auth = new ModelAuth(store);
	const now = 10_000;
	const login = (expires: number, access = "fixture") =>
		auth.records.updateLogin("openai", async (r) => ({
			...r,
			mode: "oauth",
			revision: r.revision + 1,
			credential: { ...token, expires, access },
		}));
	const update = vi.spyOn(auth.records, "updateLogin");
	for (const expires of [now - 1, now + 60_000]) {
		await login(expires);
		update.mockClear();
		expect(await auth.quotaAuthorization("openai", now)).toBeUndefined();
		expect(update).not.toHaveBeenCalled();
	}
	await login(now + 60_001);
	update.mockClear();
	const first = await auth.quotaAuthorization("openai", now);
	expect(await first?.isCurrent()).toBe(true);
	expect(update).not.toHaveBeenCalled();
	await login(token.expires, "another");
	expect(await first?.isCurrent()).toBe(false);
	const second = await auth.quotaAuthorization("openai", now);
	expect(second?.access).toBe("another");
	await store.modify("openai", async () => ({ type: "api_key", key: "fixture" }));
	await auth.select("openai", "key");
	expect(await second?.isCurrent()).toBe(false);
	expect(await auth.quotaAuthorization("openai", now)).toBeUndefined();
	await auth.select("openai", "oauth");
	const third = await auth.quotaAuthorization("openai", now);
	await auth.logout("openai");
	expect(await third?.isCurrent()).toBe(false);
	expect(await auth.quotaAuthorization("openai", now)).toBeUndefined();
	await auth.records.updateLogin("openrouter", async (r) => ({ ...r, mode: "oauth", credential: token }));
	expect(await auth.quotaAuthorization("openrouter")).toMatchObject({ id: "openrouter", access: token.access });
});

it("serializes refresh and never restores a logged out credential", async () => {
	const keys = new InMemoryCredentialStore();
	const auth = new ModelAuth(keys);
	const models = createModels({ credentials: auth.credentials });
	const refresh = vi.fn(async () => ({ ...token, access: "new" }));
	models.setProvider({ ...provider, auth: { ...provider.auth, oauth: { ...provider.auth.oauth!, refresh } } });
	const expire = () =>
		auth.records.updateLogin("openai", async (r) => ({ ...r, mode: "oauth", credential: { ...token, expires: 1 } }));
	await expire();
	await keys.modify("openai", async () => ({ type: "api_key", key: "other" }));
	refresh.mockRejectedValueOnce(new Error("expired"));
	await expect(models.getAuth("openai")).rejects.toThrow("refresh");
	expect((await auth.records.readLogin("openai"))?.credential?.access).toBe("fixture");
	refresh.mockClear();
	const results = await Promise.all([models.getAuth("openai"), models.getAuth("openai")]);
	expect(results.map((r) => r?.auth.apiKey)).toEqual(["new", "new"]);
	expect(refresh).toHaveBeenCalledTimes(1);
	await expire();
	const gate = Promise.withResolvers<void>();
	refresh.mockImplementationOnce(async () => {
		await gate.promise;
		return { ...token, access: "rotated" };
	});
	const pending = models.getAuth("openai");
	await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
	const logout = auth.logout("openai");
	gate.resolve();
	await Promise.all([pending, logout]);
	expect(await models.getAuth("openai")).toBeUndefined();
});

it("does not replay quota failures against a saved API key", async () => {
	const keys = new InMemoryCredentialStore();
	const auth = new ModelAuth(keys);
	const models = createModels({ credentials: auth.credentials });
	const router = modelProvider(builtinProviders().find((p) => p.id === "openrouter")!);
	models.setProvider(router);
	await keys.modify("openrouter", async () => ({ type: "api_key", key: "other" }));
	await auth.records.updateLogin("openrouter", async (r) => ({ ...r, mode: "oauth", credential: token }));
	const seen: string[] = [];
	const result = await models.completeSimple(
		router.getModels()[0]!,
		{ messages: [{ role: "user", content: "test", timestamp: 0 }] },
		{
			maxRetries: 0,
			fetch: async (input, init) => {
				const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
				seen.push(headers.get("x-api-key") ?? headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
				return Response.json({ error: { message: "quota" } }, { status: 402 });
			},
		},
	);
	expect(result.stopReason).toBe("error");
	expect(seen).toEqual(["fixture"]);
});

it("bridges browser prompts privately and persists only successful authorization", async () => {
	const auth = new ModelAuth(new InMemoryCredentialStore());
	const devices = new Set<string>();
	const login = new ModelLogin(auth, async (_id, io, options) => {
		expect(options.agentName).toBe("Neko");
		devices.add(options.getDeviceId!());
		io.notify({ type: "auth_url", url: "https://example.org/signin" });
		expect(await io.prompt({ type: "manual_code", message: "test" })).toBe("input");
		return token;
	});
	try {
		for (const id of ["openai", "openai", "openrouter"] as const) {
			const { flowId } = login.interact("web", id, "start");
			const poll = () => login.interact("web", id, "poll", flowId);
			await vi.waitFor(() => expect(poll().manual).toBe(true));
			expect(() => login.interact("other", id, "poll", flowId)).toThrow();
			expect(() => login.interact("other", id, "start")).toThrow();
			login.interact("web", id, "answer", flowId, "input");
			expect(() => login.interact("web", id, "answer", flowId, "again")).toThrow();
			await vi.waitFor(() => expect(poll()).toEqual({ flowId, phase: "done" }));
			expect((await auth.records.readLogin(id))?.credential).toEqual(token);
		}
		expect(devices.size).toBe(2);
	} finally {
		login.close();
	}
});

it("expires device flows, drops late results after cancellation and redacts errors", async () => {
	const auth = new ModelAuth(new InMemoryCredentialStore());
	const gate = Promise.withResolvers<typeof token>();
	const login = new ModelLogin(auth, async (id, io) => {
		if (id === "openai") throw new Error("Port 1455 is in use private");
		io.notify({
			type: "device_code",
			verificationUri: "https://example.org",
			userCode: "temporary",
			expiresInSeconds: 0.05,
		});
		return gate.promise;
	});
	try {
		const port = login.interact("web", "openai", "start");
		await vi.waitFor(() =>
			expect(login.interact("web", "openai", "poll", port.flowId)).toEqual({ ...port, phase: "port" }),
		);
		const device = login.interact("web", "kimi-coding", "start");
		const poll = () => login.interact("web", "kimi-coding", "poll", device.flowId);
		await vi.waitFor(() => expect(poll().code).toBe("temporary"), { interval: 1 });
		await vi.waitFor(() => expect(poll()).toEqual({ ...device, phase: "expired" }));
		const next = login.interact("web", "kimi-coding", "start");
		login.interact("web", "kimi-coding", "cancel", next.flowId);
		login.interact("web", "kimi-coding", "start");
		login.disconnect("web");
		gate.resolve(token);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect((await auth.records.readLogin("kimi-coding"))?.credential).toBeUndefined();
		expect(login.busy("kimi-coding")).toBe(false);
	} finally {
		login.close();
	}
});
