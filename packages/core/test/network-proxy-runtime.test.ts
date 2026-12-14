import { mkdtempSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import { createNekoRuntime, type NekoRuntimeOptions } from "../src/index.ts";
import { NETWORK_PROXY_CREDENTIAL_ID, networkTestTargets } from "../src/network-proxy.ts";

const SECRET = "sekret-runtime-value";
const model = { provider: "faux", modelId: "faux-1" };

const dirs: string[] = [];

const directory = () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "neko-network-proxy-")));
	dirs.push(dir);
	return dir;
};

afterEach(() => {
	for (const dir of dirs.splice(0)) removeDirSync(dir);
});

const custom = {
	url: "http://proxy.example:8080",
	username: "alice",
	password: { kind: "set" as const, value: SECRET },
	bypass: ["*.corp.example"],
};

function persistent(dir: string): NekoRuntimeOptions {
	return {
		storagePath: join(dir, "state.sqlite"),
		credentialsPath: join(dir, "credentials.json"),
		providers: [fauxProvider().provider],
		model,
		cwd: dir,
		promptHome: dir,
	};
}

describe("runtime network proxy settings", () => {
	it("starts in system mode without reading the developer's environment", async () => {
		const runtime = await createNekoRuntime({ storage: "memory", providers: [fauxProvider().provider], model });
		try {
			expect(runtime.networkProxy()).toMatchObject({
				mode: "system",
				modeSource: "default",
				custom: null,
				effective: { route: "direct", source: "none" },
			});
		} finally {
			await runtime.close();
		}
	});

	it("applies, announces and resets settings", async () => {
		const runtime = await createNekoRuntime({ storage: "memory", providers: [fauxProvider().provider], model });
		try {
			const seen: string[] = [];
			const stop = runtime.onNetworkProxyChange((state) => seen.push(state.mode));

			const saved = await runtime.setNetworkProxy({ mode: "custom", custom });
			expect(saved).toMatchObject({
				mode: "custom",
				effective: { route: "proxy", proxyUrl: "http://proxy.example:8080" },
			});
			expect(runtime.networkProxy()).toEqual(saved);

			const reset = await runtime.resetNetworkProxy();
			expect(reset).toMatchObject({ mode: "system", modeSource: "default", custom: null });
			stop();
			await runtime.setNetworkProxy({ mode: "direct" });

			expect(seen).toEqual(["custom", "system"]);
		} finally {
			await runtime.close();
		}
	});

	it("keeps the settings across a restart and the password out of the database", async () => {
		const dir = directory();
		const options = persistent(dir);
		let runtime = await createNekoRuntime(options);
		try {
			await runtime.setNetworkProxy({ mode: "custom", custom });
			await runtime.setNetworkProxy({ mode: "direct" });
		} finally {
			await runtime.close();
		}

		runtime = await createNekoRuntime(options);
		try {
			const state = runtime.networkProxy();
			expect(state).toMatchObject({
				mode: "direct",
				modeSource: "saved",
				custom: { url: "http://proxy.example:8080", username: "alice", hasPassword: true, bypass: ["*.corp.example"] },
			});
			expect(JSON.stringify(state)).not.toContain(SECRET);

			const again = await runtime.setNetworkProxy({ mode: "custom" });
			expect(again.effective).toMatchObject({ route: "proxy", source: "saved" });
		} finally {
			await runtime.close();
		}

		const credentials = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8")) as Record<string, unknown>;
		expect(credentials[NETWORK_PROXY_CREDENTIAL_ID]).toEqual({ type: "api_key", key: SECRET });
		for (const name of readdirSync(dir).filter((entry) => entry.startsWith("state.sqlite"))) {
			expect(readFileSync(join(dir, name)).includes(SECRET)).toBe(false);
		}
	});

	it("forgets everything on reset, including the saved password", async () => {
		const dir = directory();
		const options = persistent(dir);
		let runtime = await createNekoRuntime(options);
		try {
			await runtime.setNetworkProxy({ mode: "custom", custom });
			await runtime.resetNetworkProxy();
		} finally {
			await runtime.close();
		}

		runtime = await createNekoRuntime(options);
		try {
			expect(runtime.networkProxy()).toMatchObject({ mode: "system", modeSource: "default", custom: null });
		} finally {
			await runtime.close();
		}
		const credentials = JSON.parse(readFileSync(join(dir, "credentials.json"), "utf8")) as Record<string, unknown>;
		expect(credentials[NETWORK_PROXY_CREDENTIAL_ID]).toBeUndefined();
	});

	it("reads the environment and the system proxy through the injected sources", async () => {
		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [fauxProvider().provider],
			model,
			networkProxy: { env: { HTTPS_PROXY: "http://user:pw@env.proxy:3128" }, readSystem: async () => null },
		});
		try {
			const state = runtime.networkProxy();
			expect(state.effective).toMatchObject({ source: "environment", proxyUrl: "http://env.proxy:3128" });
			expect(JSON.stringify(state)).not.toContain("pw");
		} finally {
			await runtime.close();
		}
	});
});

describe("networkTestTargets", () => {
	it("lists the model service origin and the update source once each", () => {
		expect(networkTestTargets("https://api.deepseek.com/v1/").map((url) => url.href)).toEqual([
			"https://api.deepseek.com/",
			"https://registry.npmjs.org/",
		]);
	});

	it("drops a missing, unusable or duplicate model address", () => {
		const update = ["https://registry.npmjs.org/"];
		expect(networkTestTargets(undefined).map((url) => url.href)).toEqual(update);
		expect(networkTestTargets("").map((url) => url.href)).toEqual(update);
		expect(networkTestTargets("not a url").map((url) => url.href)).toEqual(update);
		expect(networkTestTargets("file:///etc/passwd").map((url) => url.href)).toEqual(update);
		expect(networkTestTargets("https://registry.npmjs.org/neko-harness").map((url) => url.href)).toEqual(update);
	});

	it("strips credentials and paths from the model address", () => {
		const [target] = networkTestTargets("http://user:secret@localhost:11434/v1?x=1");
		expect(target?.href).toBe("http://localhost:11434/");
	});
});
