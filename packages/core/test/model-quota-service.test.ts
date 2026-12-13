import { afterEach, expect, it, vi } from "vitest";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { ModelAuth } from "../src/model-auth.ts";
import { ModelLogin } from "../src/model-login.ts";
import { createModelQuota } from "../src/model-quota-service.ts";

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

async function setup() {
	vi.useFakeTimers();
	const auth = new ModelAuth(new InMemoryCredentialStore());
	for (const id of ["openai", "openrouter", "kimi-coding"] as const)
		await auth.records.updateLogin(id, async (r) => ({
			...r,
			mode: "oauth",
			credential: {
				type: "oauth",
				access: "fixture",
				refresh: "",
				expires: Number.MAX_SAFE_INTEGER,
				accountId: "acct",
			},
		}));
	const parse = () => ({ kind: "usd" as const, limit: 10, remaining: 1 });
	const service = createModelQuota(auth, { openai: parse, openrouter: parse, "kimi-coding": parse }, () => Date.now());
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
	return { auth, service, fetch };
}

it("deduplicates across listeners, respects both intervals and never polls", async () => {
	const { service, fetch } = await setup();
	const listener = vi.fn();
	service.subscribe(listener);
	service.request("deepseek");
	service.request("openai");
	service.request("openai", true);
	await vi.advanceTimersByTimeAsync(14999);
	service.request("openai", true);
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(listener).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(1);
	service.request("openai", true);
	await vi.advanceTimersByTimeAsync(299999);
	service.request("openai");
	expect(fetch).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(1);
	service.request("openai");
	await vi.advanceTimersByTimeAsync(86400000);
	expect(fetch).toHaveBeenCalledTimes(3);
});

it("caps concurrency and frees timed out slots without waiting for the network", async () => {
	const { service, fetch } = await setup();
	fetch.mockImplementation(() => new Promise(() => {}));
	service.request("openai");
	service.request("openrouter");
	await vi.advanceTimersByTimeAsync(4999);
	service.request("kimi-coding", true);
	expect(service.snapshot().items["kimi-coding"]?.busy).toBe(true);
	expect(fetch).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(1);
	expect(service.snapshot().items.openai).toMatchObject({ failed: true, reason: "timeout" });
	service.request("kimi-coding");
	await vi.advanceTimersByTimeAsync(0);
	expect(fetch).toHaveBeenCalledTimes(3);
	service.close();
});

it("withdraws results on logout, mode change and replacement, but keeps cooldown across renewal", async () => {
	const { service, auth, fetch } = await setup();
	const login = new ModelLogin(
		auth,
		async () => ({
			type: "oauth",
			access: "replacement",
			expires: Number.MAX_SAFE_INTEGER,
			refresh: "",
			accountId: "acct",
		}),
		service.authorizationChanged,
	);
	await auth.credentials.modify("openai", async () => ({
		type: "oauth",
		access: "fixture",
		refresh: "",
		expires: Number.MAX_SAFE_INTEGER,
		accountId: "acct",
	}));
	service.request("openai");
	await vi.advanceTimersByTimeAsync(0);
	expect(service.snapshot().items.openai?.quota).toBeDefined();
	await auth.credentials.modify("openai", async () => ({
		type: "oauth",
		access: "renewed",
		refresh: "",
		expires: Number.MAX_SAFE_INTEGER,
		accountId: "acct",
	}));
	service.request("openai");
	expect(fetch).toHaveBeenCalledTimes(1);
	const pending = Promise.withResolvers<Response>();
	fetch.mockReturnValueOnce(pending.promise);
	await vi.advanceTimersByTimeAsync(300000);
	service.request("openai");
	await vi.advanceTimersByTimeAsync(0);
	expect(fetch).toHaveBeenCalledTimes(2);
	const flow = login.interact("web", "openai", "start");
	await vi.advanceTimersByTimeAsync(0);
	expect(login.interact("web", "openai", "poll", flow.flowId).phase).toBe("done");
	expect(fetch).toHaveBeenCalledTimes(3);
	const current = service.snapshot();
	pending.resolve(Response.json({}));
	await vi.advanceTimersByTimeAsync(0);
	expect(service.snapshot()).toBe(current);
	await login.change("openai", "logout");
	expect(service.snapshot().items).toEqual({});
	login.close();
});

it("clears on explicit key choice even if a response is pending", async () => {
	const store = new InMemoryCredentialStore();
	await store.modify("openrouter", async () => ({ type: "api_key", key: "fixture" }));
	const auth = new ModelAuth(store);
	await auth.records.updateLogin("openrouter", async (r) => ({
		...r,
		mode: "oauth",
		credential: { type: "oauth", access: "fixture", refresh: "", expires: Number.MAX_SAFE_INTEGER },
	}));
	const service = createModelQuota(auth, { openrouter: () => undefined });
	const login = new ModelLogin(auth, undefined, service.authorizationChanged);
	const pending = Promise.withResolvers<Response>();
	const request = vi.spyOn(globalThis, "fetch").mockReturnValue(pending.promise);
	service.request("openrouter");
	await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
	await login.change("openrouter", "key");
	expect(service.snapshot().items).toEqual({});
	pending.resolve(Response.json({}));
	await new Promise((resolve) => setImmediate(resolve));
	expect(service.snapshot().items).toEqual({});
});

it("skips an expiring authorization locally without counting it as a service failure", async () => {
	const { service, auth, fetch } = await setup();
	const expires = (value: number) =>
		auth.records.updateLogin("openai", async (r) => ({
			...r,
			credential: { type: "oauth", access: "fixture", refresh: "", expires: value, accountId: "acct" },
		}));
	await expires(Date.now() + 30_000);
	service.request("openai");
	await vi.advanceTimersByTimeAsync(0);
	expect(fetch).not.toHaveBeenCalled();
	expect(service.snapshot().items.openai).toEqual({ failed: true, reason: "expired", refreshing: false, busy: false });
	await vi.advanceTimersByTimeAsync(300_000);
	service.request("openai");
	await vi.advanceTimersByTimeAsync(0);
	expect(fetch).not.toHaveBeenCalled();
	await expires(Number.MAX_SAFE_INTEGER);
	await vi.advanceTimersByTimeAsync(300_000);
	service.request("openai");
	await vi.advanceTimersByTimeAsync(0);
	expect(fetch).toHaveBeenCalledTimes(1);
	expect(service.snapshot().items.openai).toMatchObject({ quota: { remaining: 1 } });
	expect(service.snapshot().items.openai?.failed).toBeUndefined();
	expect(service.snapshot().items.openai?.reason).toBeUndefined();
});

it("reports a Sign in with ChatGPT login as unsupported without a request or a backoff", async () => {
	const { service, auth, fetch } = await setup();
	await auth.records.updateLogin("openai", async (r) => ({
		...r,
		credential: {
			type: "oauth",
			access: "fixture",
			refresh: "",
			expires: Number.MAX_SAFE_INTEGER,
			clientId: "issued",
			scopes: ["chatgpt.tokens.use.direct"],
		},
	}));
	service.request("openai");
	await vi.advanceTimersByTimeAsync(0);
	expect(fetch).not.toHaveBeenCalled();
	expect(service.snapshot().items.openai).toEqual({ failed: true, reason: "unsupported", refreshing: false });
	// No failure was recorded, so the next permitted manual refresh is not held back by a backoff.
	await vi.advanceTimersByTimeAsync(15_000);
	service.request("openai", true);
	await vi.advanceTimersByTimeAsync(0);
	expect(service.snapshot().items.openai).toEqual({ failed: true, reason: "unsupported", refreshing: false });
	await vi.advanceTimersByTimeAsync(300_000);
	service.request("openai");
	await vi.advanceTimersByTimeAsync(0);
	expect(fetch).not.toHaveBeenCalled();
});

it("backs off on failures, enforces server delay even for manual refresh and resets on success", async () => {
	const { service, fetch } = await setup();
	fetch.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "900" } }));
	service.request("openai");
	await vi.advanceTimersByTimeAsync(899999);
	expect(service.snapshot().items.openai).toMatchObject({ failed: true, reason: "limited" });
	service.request("openai", true);
	expect(fetch).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	let count = 1;
	for (const minutes of [10, 20, 30, 30, 0, 5]) {
		if (minutes) fetch.mockRejectedValueOnce(new Error("private"));
		service.request("openai");
		await vi.advanceTimersByTimeAsync((minutes || 5) * 60000 - 1);
		service.request("openai");
		await vi.advanceTimersByTimeAsync(1);
		expect(fetch).toHaveBeenCalledTimes(++count);
	}
	expect(service.snapshot().items.openai).toMatchObject({ failed: true, reason: "network", quota: { remaining: 1 } });
});
