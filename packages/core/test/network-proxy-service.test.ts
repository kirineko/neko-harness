import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { RoutingDispatcher } from "../src/network-dispatcher.ts";
import {
	NETWORK_PROXY_CREDENTIAL_ID,
	NetworkProxyService,
	type NetworkProxyServiceOptions,
	type NetworkProxyStore,
	type SavedNetworkProxy,
} from "../src/network-proxy.ts";
import type { NetworkProxyCustomInput, NetworkProxyState } from "../src/network-proxy-mode.ts";
import { type ProxyPlan, resolveProxyPlan, type SystemProxyInfo } from "../src/network-proxy-plan.ts";

const SECRET = "s3cr3t-pa55w0rd";

class MemoryStore implements NetworkProxyStore {
	saved: SavedNetworkProxy = { mode: null, custom: null };
	saves = 0;
	failSaves = false;

	async load(): Promise<SavedNetworkProxy> {
		return structuredClone(this.saved);
	}

	async save(next: SavedNetworkProxy): Promise<void> {
		if (this.failSaves) throw new Error(`disk is full (${SECRET})`);
		this.saves++;
		this.saved = structuredClone(next);
	}
}

class FlakyCredentials extends InMemoryCredentialStore {
	unreadable = false;

	override async read(id: string) {
		if (this.unreadable) throw new Error(`credentials.json is corrupt (${SECRET})`);
		return super.read(id);
	}
}

const closers: Array<() => void | Promise<void>> = [];

afterEach(async () => {
	for (const close of closers.splice(0).reverse()) await close();
});

const directPlan = (): ProxyPlan => resolveProxyPlan({ mode: "direct", env: {}, system: null });

function newDispatcher(): RoutingDispatcher {
	const dispatcher = new RoutingDispatcher(directPlan());
	closers.push(() => dispatcher.destroy());
	return dispatcher;
}

type Harness = {
	store: MemoryStore;
	credentials: FlakyCredentials;
	dispatcher: RoutingDispatcher;
	service: NetworkProxyService;
	/** What the system proxy reader returns next. */
	system: { value: SystemProxyInfo | null; reads: number };
};

async function open(
	overrides: Partial<NetworkProxyServiceOptions> & { store?: MemoryStore; credentials?: FlakyCredentials } = {},
): Promise<Harness> {
	const store = overrides.store ?? new MemoryStore();
	const credentials = overrides.credentials ?? new FlakyCredentials();
	const dispatcher = overrides.dispatcher ?? newDispatcher();
	const system: Harness["system"] = { value: null, reads: 0 };
	const service = await NetworkProxyService.open({
		env: {},
		pollIntervalMs: 3_600_000,
		readSystem: async () => {
			system.reads++;
			return system.value;
		},
		...overrides,
		store,
		credentials,
		dispatcher,
	});
	closers.push(() => service.close());
	return { store, credentials, dispatcher, service, system };
}

const custom = (overrides: Partial<NetworkProxyCustomInput> = {}): NetworkProxyCustomInput => ({
	url: "http://proxy.example:8080",
	username: "alice",
	password: { kind: "set", value: SECRET },
	bypass: ["*.corp.example"],
	...overrides,
});

async function until(check: () => boolean, ms = 3000): Promise<void> {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("timed out waiting for the condition");
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

const failure = (promise: Promise<unknown>): Promise<Error> =>
	promise.then(
		() => {
			throw new Error("expected a rejection");
		},
		(error: unknown) => error as Error,
	);

async function storedPassword(credentials: FlakyCredentials): Promise<string | undefined> {
	const credential = await InMemoryCredentialStore.prototype.read.call(credentials, NETWORK_PROXY_CREDENTIAL_ID);
	return credential?.type === "api_key" ? credential.key : undefined;
}

describe("NetworkProxyService defaults", () => {
	it("starts in system mode and follows the environment", async () => {
		const { service, dispatcher } = await open({ env: { HTTPS_PROXY: "http://env.proxy:3128" } });

		const state = service.state();
		expect(state.mode).toBe("system");
		expect(state.modeSource).toBe("default");
		expect(state.custom).toBeNull();
		expect(state.effective).toMatchObject({ route: "proxy", source: "environment", proxyUrl: "http://env.proxy:3128" });
		expect(state.lastProxyError).toBeNull();
		expect(state.test).toEqual({ state: "idle", results: [] });
		expect(dispatcher.plan.https?.url).toBe("http://env.proxy:3128");
	});

	it("goes direct when neither the environment nor the system names a proxy", async () => {
		const { service } = await open();

		expect(service.state().effective).toMatchObject({ route: "direct", source: "none" });
	});

	it("takes the proxy from the operating system when the environment has none", async () => {
		const harness = await open({ readSystem: async () => ({ https: "http://sys.proxy:7890", bypass: [] }) });

		expect(harness.service.state().effective).toMatchObject({ source: "system", proxyUrl: "http://sys.proxy:7890" });
	});

	it("treats a damaged saved document as never saved", async () => {
		const store = new MemoryStore();
		store.saved = { mode: "bogus", custom: { url: "socks5://x", username: 3, bypass: "no" } } as never;

		const { service } = await open({ store });

		expect(service.state()).toMatchObject({ mode: "system", modeSource: "default", custom: null });

		const brokenCustomStore = new MemoryStore();
		brokenCustomStore.saved = { mode: "custom", custom: { url: "socks5://x", username: null, bypass: [] } } as never;
		const broken = await open({ store: brokenCustomStore });
		expect(broken.service.state()).toMatchObject({ mode: "system", modeSource: "default", custom: null });

		const oversizedStore = new MemoryStore();
		oversizedStore.saved = {
			mode: "custom",
			custom: {
				url: "http://proxy.example:8080",
				username: null,
				bypass: ["a".repeat(300), ...Array.from({ length: 250 }, (_, i) => `h${i}.test`)],
			},
		};
		const bounded = await open({ store: oversizedStore });
		expect(bounded.service.state().custom?.bypass).toHaveLength(200);
		expect(bounded.service.state().custom?.bypass[0]).toBe("h0.test");
	});
});

describe("NetworkProxyService set / reset", () => {
	it("saves a custom proxy, applies it, and keeps the password out of the document", async () => {
		const { service, store, dispatcher, credentials } = await open();

		const state = await service.set({ mode: "custom", custom: custom() });

		expect(state).toMatchObject({
			mode: "custom",
			modeSource: "saved",
			custom: { url: "http://proxy.example:8080", username: "alice", hasPassword: true, bypass: ["*.corp.example"] },
			effective: { route: "proxy", source: "saved", proxyUrl: "http://proxy.example:8080" },
		});
		expect(dispatcher.plan.https).toEqual({
			url: "http://proxy.example:8080",
			auth: { username: "alice", password: SECRET },
		});
		expect(JSON.stringify(store.saved)).not.toContain(SECRET);
		expect(store.saved).toEqual({
			mode: "custom",
			custom: { url: "http://proxy.example:8080", username: "alice", bypass: ["*.corp.example"] },
		});
		expect(await storedPassword(credentials)).toBe(SECRET);
	});

	it("restores the settings and the plan after a restart", async () => {
		const first = await open();
		await first.service.set({ mode: "custom", custom: custom() });
		first.service.close();

		const second = await open({ store: first.store, credentials: first.credentials });

		expect(second.service.state()).toMatchObject({ mode: "custom", custom: { hasPassword: true } });
		expect(second.dispatcher.plan.https?.auth).toEqual({ username: "alice", password: SECRET });
	});

	it("keeps the custom configuration when the mode switches away and back", async () => {
		const { service, store, dispatcher } = await open();
		await service.set({ mode: "custom", custom: custom() });

		const direct = await service.set({ mode: "direct" });
		expect(direct).toMatchObject({ mode: "direct", effective: { route: "direct" }, custom: { hasPassword: true } });
		expect(store.saved.custom?.url).toBe("http://proxy.example:8080");
		expect(dispatcher.plan.https).toBeUndefined();

		const system = await service.set({ mode: "system" });
		expect(system.custom?.url).toBe("http://proxy.example:8080");

		const again = await service.set({ mode: "custom" });
		expect(again.effective).toMatchObject({ route: "proxy", source: "saved" });
		expect(dispatcher.plan.https?.auth?.password).toBe(SECRET);
	});

	it("reset forgets the mode, the custom configuration and the password", async () => {
		const { service, store, credentials, dispatcher } = await open({ env: {} });
		await service.set({ mode: "custom", custom: custom() });

		const state = await service.reset();

		expect(state).toMatchObject({ mode: "system", modeSource: "default", custom: null });
		expect(store.saved).toEqual({ mode: null, custom: null });
		expect(await storedPassword(credentials)).toBeUndefined();
		expect(dispatcher.plan.https).toBeUndefined();
	});

	it("rejects invalid input without changing anything", async () => {
		const { service, store, dispatcher } = await open();
		const before = service.state();

		for (const input of [
			{ mode: "custom" as const },
			{ mode: "custom" as const, custom: custom({ url: "socks5://127.0.0.1:1080" }) },
			{ mode: "custom" as const, custom: custom({ url: "http://user:pw@proxy.example:8080" }) },
			{ mode: "custom" as const, custom: custom({ bypass: ["bad entry!!"] }) },
			{ mode: "custom" as const, custom: custom({ username: "a:b" }) },
			{ mode: "nope" as never },
		]) {
			const error = await failure(service.set(input));
			expect(error.message).toMatch(/^NETWORK_PROXY_INVALID: /);
			expect(error.message).not.toContain(SECRET);
		}

		expect(service.state()).toEqual(before);
		expect(store.saves).toBe(0);
		expect(dispatcher.plan.https).toBeUndefined();
	});

	it("saves the proxy address with the credentials stripped to the origin form", async () => {
		const { service } = await open();

		const state = await service.set({ mode: "custom", custom: custom({ url: " http://Proxy.Example:8080 " }) });

		expect(state.custom?.url).toBe("http://proxy.example:8080");
	});
});

describe("NetworkProxyService password handling", () => {
	it("keeps, replaces and clears the password with the three password kinds", async () => {
		const { service, credentials, dispatcher } = await open();
		await service.set({ mode: "custom", custom: custom() });

		await service.set({ mode: "custom", custom: custom({ password: { kind: "keep" }, bypass: [] }) });
		expect(await storedPassword(credentials)).toBe(SECRET);
		expect(dispatcher.plan.https?.auth?.password).toBe(SECRET);

		await service.set({ mode: "custom", custom: custom({ password: { kind: "set", value: "n3w" } }) });
		expect(await storedPassword(credentials)).toBe("n3w");
		expect(dispatcher.plan.https?.auth?.password).toBe("n3w");

		const cleared = await service.set({ mode: "custom", custom: custom({ password: { kind: "clear" } }) });
		expect(await storedPassword(credentials)).toBeUndefined();
		expect(cleared.custom?.hasPassword).toBe(false);
		// The account name stays, so the proxy is still asked for it with an empty password.
		expect(dispatcher.plan.https?.auth).toEqual({ username: "alice", password: "" });
	});

	it("drops the saved password when the account name is removed", async () => {
		const { service, credentials, dispatcher, store } = await open();
		await service.set({ mode: "custom", custom: custom() });

		const state = await service.set({
			mode: "custom",
			custom: custom({ username: "", password: { kind: "keep" } }),
		});

		expect(await storedPassword(credentials)).toBeUndefined();
		expect(state.custom).toMatchObject({ hasPassword: false });
		expect(state.custom).not.toHaveProperty("username");
		expect(store.saved.custom?.username).toBeNull();
		expect(dispatcher.plan.https?.auth).toBeUndefined();
	});

	it("requires an account name before a password can be set", async () => {
		const { service } = await open();

		const error = await failure(
			service.set({ mode: "custom", custom: custom({ username: undefined, password: { kind: "set", value: "x" } }) }),
		);

		expect(error.message).toMatch(/^NETWORK_PROXY_INVALID: /);
	});

	it("never shows the password in the state, in broadcasts or in errors", async () => {
		const { service, store, credentials } = await open();
		const seen: NetworkProxyState[] = [];
		service.subscribe((state) => seen.push(state));

		const state = await service.set({ mode: "custom", custom: custom() });
		store.failSaves = true;
		const saveError = await failure(
			service.set({ mode: "custom", custom: custom({ password: { kind: "set", value: `${SECRET}2` } }) }),
		);
		store.failSaves = false;
		const invalid = await failure(service.set({ mode: "custom", custom: custom({ url: "bad" }) }));
		const after = await service.test();

		expect(seen.length).toBeGreaterThan(0);
		for (const text of [
			JSON.stringify(state),
			JSON.stringify(seen),
			JSON.stringify(after),
			saveError.message,
			invalid.message,
		]) {
			expect(text).not.toContain(SECRET);
		}
		expect(await storedPassword(credentials)).toBe(SECRET);
	});
});

describe("NetworkProxyService failures", () => {
	it("leaves state, plan and password untouched when the document cannot be saved", async () => {
		const { service, store, credentials, dispatcher } = await open();
		await service.set({ mode: "custom", custom: custom() });
		const before = service.state();
		const plan = dispatcher.plan;
		const savedBefore = structuredClone(store.saved);
		store.failSaves = true;

		const error = await failure(
			service.set({ mode: "custom", custom: custom({ username: "bob", password: { kind: "set", value: "other" } }) }),
		);

		expect(error.message).toMatch(/^NETWORK_PROXY_STORAGE: /);
		expect(error.message).not.toContain("other");
		expect(service.state()).toEqual(before);
		expect(dispatcher.plan).toBe(plan);
		expect(store.saved).toEqual(savedBefore);
		expect(await storedPassword(credentials)).toBe(SECRET);
	});

	it("removes a password that was written for a save that failed", async () => {
		const { service, store, credentials } = await open();
		store.failSaves = true;

		await failure(service.set({ mode: "custom", custom: custom() }));

		expect(await storedPassword(credentials)).toBeUndefined();
		expect(service.state().custom).toBeNull();
	});

	it("restores the previous password when a reset cannot be saved", async () => {
		const { service, store, credentials } = await open();
		await service.set({ mode: "custom", custom: custom() });
		store.failSaves = true;

		await failure(service.reset());

		expect(await storedPassword(credentials)).toBe(SECRET);
		expect(service.state()).toMatchObject({ mode: "custom", custom: { hasPassword: true } });
	});

	it("starts without authentication and says so when the credential store cannot be read", async () => {
		const first = await open();
		await first.service.set({ mode: "custom", custom: custom() });
		first.service.close();
		first.credentials.unreadable = true;

		const second = await open({ store: first.store, credentials: first.credentials });

		const state = second.service.state();
		expect(state.mode).toBe("custom");
		expect(state.effective.credentialsUnavailable).toBe(true);
		expect(second.dispatcher.plan.https).toEqual({ url: "http://proxy.example:8080" });
		expect(JSON.stringify(state)).not.toContain(SECRET);
	});

	it("runs overlapping changes one after another", async () => {
		const { service, store } = await open();

		const [a, b] = await Promise.all([
			service.set({ mode: "custom", custom: custom({ url: "http://one.example:1" }) }),
			service.set({ mode: "custom", custom: custom({ url: "http://two.example:2", password: { kind: "keep" } }) }),
		]);

		expect(a.custom?.url).toBe("http://one.example:1");
		expect(b.custom?.url).toBe("http://two.example:2");
		expect(store.saved.custom?.url).toBe("http://two.example:2");
		expect(service.state().effective.proxyUrl).toBe("http://two.example:2");
	});
});

describe("NetworkProxyService subscriptions", () => {
	it("tells subscribers about every change and stops after unsubscribe", async () => {
		const { service } = await open();
		const seen: string[] = [];
		const stop = service.subscribe((state) => seen.push(state.mode));

		await service.set({ mode: "direct" });
		await service.set({ mode: "system" });
		stop();
		await service.set({ mode: "direct" });

		expect(seen).toEqual(["direct", "system"]);
	});

	it("does not let a throwing subscriber break the others or the change", async () => {
		const { service } = await open();
		const seen: string[] = [];
		service.subscribe(() => {
			throw new Error("boom");
		});
		service.subscribe((state) => seen.push(state.mode));

		await expect(service.set({ mode: "direct" })).resolves.toMatchObject({ mode: "direct" });

		expect(seen).toEqual(["direct"]);
	});

	it("forwards a proxy failure noticed by the dispatcher", async () => {
		const { service, dispatcher } = await open();
		const seen: Array<NetworkProxyState["lastProxyError"]> = [];
		service.subscribe((state) => seen.push(state.lastProxyError));
		// A closed local port stands in for a dead proxy.
		await service.set({
			mode: "custom",
			custom: custom({ url: "http://127.0.0.1:1", username: undefined, password: { kind: "keep" }, bypass: [] }),
		});

		await expect(fetchVia(dispatcher, "http://upstream.invalid/")).rejects.toThrow();

		await until(() => service.state().lastProxyError !== null);
		expect(service.state().lastProxyError).toMatchObject({ code: "connection-refused", host: "127.0.0.1:1" });
		expect(seen.at(-1)).not.toBeNull();
	});
});

async function fetchVia(dispatcher: RoutingDispatcher, url: string): Promise<unknown> {
	const { fetch } = await import("undici");
	return fetch(url, { dispatcher, signal: AbortSignal.timeout(3000) });
}

describe("NetworkProxyService system polling", () => {
	it("notices a changed system proxy and rebuilds the plan", async () => {
		const { service, dispatcher, system } = await open({ pollIntervalMs: 15 });
		const seen: Array<string | undefined> = [];
		service.subscribe((state) => seen.push(state.effective.proxyUrl));
		expect(dispatcher.plan.https).toBeUndefined();

		system.value = { https: "http://sys.proxy:7890", bypass: [] };
		await until(() => dispatcher.plan.https?.url === "http://sys.proxy:7890");

		expect(service.state().effective).toMatchObject({ source: "system", proxyUrl: "http://sys.proxy:7890" });
		expect(seen).toContain("http://sys.proxy:7890");
	});

	it("does not rebuild the plan or notify while nothing changes", async () => {
		const { service, dispatcher, system } = await open({ pollIntervalMs: 10 });
		const plan = dispatcher.plan;
		let notified = 0;
		service.subscribe(() => notified++);

		const reads = system.reads;
		await until(() => system.reads >= reads + 3);

		expect(dispatcher.plan).toBe(plan);
		expect(notified).toBe(0);
	});

	it("stops polling when the mode leaves system and starts again when it returns", async () => {
		const { service, system } = await open({ pollIntervalMs: 10 });
		await service.set({ mode: "direct" });
		const reads = system.reads;

		await new Promise((resolve) => setTimeout(resolve, 80));
		expect(system.reads).toBe(reads);

		await service.set({ mode: "system" });
		const resumed = system.reads;
		await until(() => system.reads >= resumed + 2);
	});

	it("stops polling after close", async () => {
		const { service, system } = await open({ pollIntervalMs: 10 });
		await until(() => system.reads >= 2);

		service.close();
		const reads = system.reads;
		await new Promise((resolve) => setTimeout(resolve, 80));

		expect(system.reads).toBe(reads);
	});

	it("keeps a custom plan out of the polling result", async () => {
		const { service, dispatcher, system } = await open({ pollIntervalMs: 10 });
		await service.set({ mode: "custom", custom: custom() });

		system.value = { https: "http://sys.proxy:7890", bypass: [] };
		await new Promise((resolve) => setTimeout(resolve, 60));

		expect(dispatcher.plan.https?.url).toBe("http://proxy.example:8080");
	});
});
