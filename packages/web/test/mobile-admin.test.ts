import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer as createNetServer, type Server as NetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rm } from "../../../test/temp-dir.ts";
import { type NekoGateway, startGateway } from "../../gateway/src/index.ts";
import { IS_WINDOWS } from "../../gateway/test/helpers.ts";
import { handleLocalApiRequest, type LocalApiContext, type LocalApiRequest } from "../src/local-api.ts";
import {
	GatewayUnsupportedError,
	MobileAdminAbortedError,
	type MobileAdminCaller,
	MobileAdminTimeoutError,
} from "../src/mobile-admin.ts";
import type { OpenService } from "../src/open-target.ts";
import { type NekoWebServer, startWebServer } from "../src/server.ts";

const CSRF = "C".repeat(43);
const ALLOWED_HOSTS = ["127.0.0.1:8322", "localhost:8322", "[::1]:8322"] as const;

type Calls = Array<{ readonly method: string; readonly params: unknown }>;

function makeRequest(init: {
	readonly method?: string;
	readonly pathname: string;
	readonly headers?: Record<string, string>;
	readonly remoteAddress?: string;
	readonly body?: string;
}): LocalApiRequest {
	const raw = init.body ?? "";
	return {
		method: init.method ?? "GET",
		pathname: init.pathname,
		headers: init.headers ?? {},
		remoteAddress: init.remoteAddress ?? "127.0.0.1",
		async readBody(limit) {
			const bytes = Buffer.byteLength(raw, "utf8");
			return { body: bytes <= limit ? raw : "", oversize: bytes > limit };
		},
	};
}

const openService: OpenService = {
	targets: () => [],
	open: () => Promise.resolve(),
};

function makeContext(caller: MobileAdminCaller): LocalApiContext {
	return {
		csrf: CSRF,
		allowedHosts: ALLOWED_HOSTS,
		gateway: null,
		workspaceRoot: "/work",
		storagePath: "/work/neko.sqlite",
		mobileCaller: caller,
		openService,
	};
}

function recordingCaller(calls: Calls, behavior?: "unsupported"): MobileAdminCaller {
	return (method, params) => {
		calls.push({ method, params });
		if (behavior === "unsupported") return Promise.reject(new GatewayUnsupportedError());
		return Promise.resolve({ ok: true, method });
	};
}

const VALID_WRITE_HEADERS = {
	host: "127.0.0.1:8322",
	origin: "http://127.0.0.1:8322",
	"content-type": "application/json",
	"x-neko-csrf": CSRF,
} as const;

function validWrite(overrides: { remoteAddress?: string; headers?: Record<string, string>; body?: string } = {}) {
	return makeRequest({
		method: "POST",
		pathname: "/api/mobile/enable",
		headers: { ...VALID_WRITE_HEADERS, ...overrides.headers },
		...(overrides.remoteAddress !== undefined ? { remoteAddress: overrides.remoteAddress } : {}),
		body: overrides.body ?? JSON.stringify({ address: "192.168.1.20" }),
	});
}

describe("mobile admin proxy checks", () => {
	it("passes same-origin writes through to the caller with parsed params", async () => {
		const calls: Calls = [];
		const res = await handleLocalApiRequest(validWrite(), makeContext(recordingCaller(calls)));
		expect(res?.status).toBe(200);
		expect(calls).toEqual([{ method: "enable", params: { address: "192.168.1.20" } }]);
		expect(res?.headers["access-control-allow-origin"]).toBeUndefined();
	});

	it("answers 504 for a timed-out gateway call and 503 for one cancelled by shutdown", async () => {
		const failing =
			(error: Error): MobileAdminCaller =>
			() =>
				Promise.reject(error);
		const timedOut = await handleLocalApiRequest(
			validWrite(),
			makeContext(failing(new MobileAdminTimeoutError("enable", 30_000))),
		);
		expect(timedOut?.status).toBe(504);
		expect(JSON.parse(timedOut!.body).code).toBe("gateway_timeout");

		const cancelled = await handleLocalApiRequest(validWrite(), makeContext(failing(new MobileAdminAbortedError())));
		expect(cancelled?.status).toBe(503);

		const session = await handleLocalApiRequest(
			makeRequest({ pathname: "/api/mobile/session", headers: { host: "127.0.0.1:8322" } }),
			makeContext(failing(new MobileAdminTimeoutError("state", 10_000))),
		);
		expect(session?.status).toBe(504);
	});

	it("rejects non-loopback peers even when X-Forwarded-For claims loopback", async () => {
		const calls: Calls = [];
		const cases: Record<string, string>[] = [{}, { "x-forwarded-for": "127.0.0.1" }];
		for (const extra of cases) {
			const res = await handleLocalApiRequest(
				validWrite({ remoteAddress: "10.0.0.5", headers: extra }),
				makeContext(recordingCaller(calls)),
			);
			expect(res?.status).toBe(403);
		}
		expect(calls).toEqual([]);
	});

	it("rejects wrong or rebinding-style Host headers before side effects", async () => {
		const calls: Calls = [];
		for (const host of [
			"127.0.0.1:9999",
			"localhost",
			"127.0.0.1.attacker.example",
			"localhost.attacker.example:8322",
			"8322",
		]) {
			const res = await handleLocalApiRequest(validWrite({ headers: { host } }), makeContext(recordingCaller(calls)));
			expect(res?.status).toBe(403);
		}
		expect(calls).toEqual([]);
	});

	it("rejects cross-origin and cross-site fetch metadata", async () => {
		const calls: Calls = [];
		const cases: Record<string, string>[] = [
			{ origin: "http://evil.example" },
			{ origin: "https://127.0.0.1:8322" },
			{ "sec-fetch-site": "cross-site" },
			{ "sec-fetch-site": "same-site" },
		];
		for (const headers of cases) {
			const res = await handleLocalApiRequest(validWrite({ headers }), makeContext(recordingCaller(calls)));
			expect(res?.status).toBe(403);
		}
		expect(calls).toEqual([]);
	});

	it("rejects missing, wrong, and malformed CSRF tokens before side effects", async () => {
		const calls: Calls = [];
		const missing = makeRequest({
			method: "POST",
			pathname: "/api/mobile/enable",
			headers: {
				host: VALID_WRITE_HEADERS.host,
				origin: VALID_WRITE_HEADERS.origin,
				"content-type": "application/json",
			},
			body: JSON.stringify({ address: "192.168.1.20" }),
		});
		for (const request of [
			missing,
			validWrite({ headers: { "x-neko-csrf": "D".repeat(43) } }),
			validWrite({ headers: { "x-neko-csrf": "short" } }),
		]) {
			const res = await handleLocalApiRequest(request, makeContext(recordingCaller(calls)));
			expect(res?.status).toBe(403);
		}
		expect(calls).toEqual([]);
	});

	it("rejects non-JSON bodies, oversized bodies, and invalid JSON before side effects", async () => {
		const calls: Calls = [];
		const context = makeContext(recordingCaller(calls));
		const nonJson = await handleLocalApiRequest(
			validWrite({ headers: { "content-type": "text/plain" }, body: "{}" }),
			context,
		);
		expect(nonJson?.status).toBe(415);
		const oversized = await handleLocalApiRequest(validWrite({ body: `{"pad":"${"x".repeat(5000)}"}` }), context);
		expect(oversized?.status).toBe(413);
		const invalid = await handleLocalApiRequest(validWrite({ body: "{ not json" }), context);
		expect(invalid?.status).toBe(400);
		expect(calls).toEqual([]);
	});

	it("answers session with a csrf token and supported flag", async () => {
		const res = await handleLocalApiRequest(
			makeRequest({ pathname: "/api/mobile/session", headers: { host: "127.0.0.1:8322" } }),
			makeContext(recordingCaller([])),
		);
		expect(res?.status).toBe(200);
		expect(JSON.parse(res!.body)).toEqual({ csrf: CSRF, supported: true });
	});

	it("maps old gateways to supported=false and 501 gateway_unsupported", async () => {
		const session = await handleLocalApiRequest(
			makeRequest({ pathname: "/api/mobile/session", headers: { host: "127.0.0.1:8322" } }),
			makeContext(recordingCaller([], "unsupported")),
		);
		expect(JSON.parse(session!.body)).toEqual({ csrf: CSRF, supported: false });

		const state = await handleLocalApiRequest(
			makeRequest({ pathname: "/api/mobile/state", headers: { host: "127.0.0.1:8322" } }),
			makeContext(recordingCaller([], "unsupported")),
		);
		expect(state?.status).toBe(501);
		expect((JSON.parse(state!.body) as { code: string }).code).toBe("gateway_unsupported");

		const write = await handleLocalApiRequest(validWrite(), makeContext(recordingCaller([], "unsupported")));
		expect(write?.status).toBe(501);
	});

	it("returns 404 for unknown mobile routes and null for non-API paths", async () => {
		const context = makeContext(recordingCaller([]));
		const unknown = await handleLocalApiRequest(
			makeRequest({ pathname: "/api/mobile/whatever", headers: { host: "127.0.0.1:8322" } }),
			context,
		);
		expect(unknown?.status).toBe(404);

		const other = await handleLocalApiRequest(makeRequest({ pathname: "/other" }), context);
		expect(other).toBeNull();
	});
});

async function freePort(): Promise<number> {
	const server: NetServer = createNetServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = server.address();
	if (typeof address !== "object" || address === null) throw new Error("no address assigned");
	const { port } = address;
	await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
	return port;
}

type RunningPair = { readonly dir: string; readonly gateway: NekoGateway; readonly web: NekoWebServer };

async function startPair(): Promise<RunningPair> {
	const dir = await mkdtemp(join(tmpdir(), "neko-web-mobile-admin-"));
	const serverId = randomUUID();
	await writeFile(join(dir, "gateway-server-id"), `${serverId}\n`, { mode: 0o600 });
	const faux = fauxProvider();
	faux.setResponses([fauxAssistantMessage([fauxText("pong")])]);
	const gateway = await startGateway({
		storage: "memory",
		storagePath: join(dir, "neko.sqlite"),
		socketPath: IS_WINDOWS ? null : join(dir, `${serverId}.sock`),
		port: 0,
		serverId,
		mobileNetwork: { wsl: null },
		model: { provider: "faux", modelId: "faux-1" },
		providers: [faux.provider],
	});
	const wsPort = Number(new URL(gateway.wsUrl ?? "ws://127.0.0.1:0").port);
	const web = await startWebServer({
		port: 0,
		staticDir: dir,
		gateway: {
			storagePath: join(dir, "neko.sqlite"),
			serverId,
			...(IS_WINDOWS ? {} : { socketPath: join(dir, `${serverId}.sock`) }),
			port: wsPort,
			spawnTimeoutMs: 5_000,
		},
	});
	return { dir, gateway, web };
}

describe("mobile admin proxy over a live gateway", () => {
	let pair: RunningPair;
	beforeEach(async () => {
		pair = await startPair();
	});
	afterEach(async () => {
		await pair.web.close();
		await pair.gateway.close();
		await rm(pair.dir, { recursive: true, force: true });
	});

	it("serves a session, proxies the full workflow, and never leaks the token", async () => {
		const sessionResponse = await fetch(`${pair.web.url}/api/mobile/session`);
		expect(sessionResponse.status).toBe(200);
		// 管理令牌在首次使用时创建。
		const token = (await readFile(join(pair.dir, "mobile", "admin-token"), "utf8")).trim();
		const info = await fetch(`${pair.web.url}/api/info`);
		expect(info.status).toBe(200);
		expect(await info.text()).not.toContain(token);
		const session = (await sessionResponse.json()) as { csrf: string; supported: boolean };
		expect(session.supported).toBe(true);
		expect(session.csrf).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(JSON.stringify(session)).not.toContain(token);

		const headers = {
			origin: pair.web.url,
			"x-neko-csrf": session.csrf,
			"content-type": "application/json",
		};
		const port = await freePort();
		const enabled = await fetch(`${pair.web.url}/api/mobile/enable`, {
			method: "POST",
			headers,
			body: JSON.stringify({ address: "127.0.0.1", port }),
		});
		expect(enabled.status).toBe(200);
		expect(await enabled.json()).toEqual({ status: "listening", address: "127.0.0.1", port });
		expect(pair.gateway.mobile.state).toEqual({ status: "listening", address: "127.0.0.1", port });

		const state = await fetch(`${pair.web.url}/api/mobile/state`);
		expect(state.status).toBe(200);
		const stateBody = (await state.json()) as {
			state: { status: string };
			certificate: { fingerprint: string } | null;
		};
		expect(stateBody.state.status).toBe("listening");
		expect(stateBody.certificate?.fingerprint).toMatch(/^[0-9a-f]{64}$/);

		const pairing = await fetch(`${pair.web.url}/api/mobile/pairing`, { method: "POST", headers, body: "null" });
		expect(pairing.status).toBe(200);
		expect(((await pairing.json()) as { pairingText: string }).pairingText.startsWith("nekopair:1:")).toBe(true);

		const cancelled = await fetch(`${pair.web.url}/api/mobile/pairing/cancel`, {
			method: "POST",
			headers,
			body: "null",
		});
		expect(cancelled.status).toBe(200);
		const disabled = await fetch(`${pair.web.url}/api/mobile/disable`, { method: "POST", headers, body: "null" });
		expect(disabled.status).toBe(200);
		expect(((await disabled.json()) as { status: string }).status).toBe("disabled");
		expect((await fetch(`${pair.web.url}/api/mobile/state`)).status).toBe(200);

		const badCsrf = await fetch(`${pair.web.url}/api/mobile/pairing`, {
			method: "POST",
			headers: { ...headers, "x-neko-csrf": "wrong" },
			body: "null",
		});
		expect(badCsrf.status).toBe(403);
	});

	it("rejects cross-origin writes even with a valid csrf token", async () => {
		const session = (await (await fetch(`${pair.web.url}/api/mobile/session`)).json()) as { csrf: string };
		const response = await fetch(`${pair.web.url}/api/mobile/disable`, {
			method: "POST",
			headers: {
				origin: "http://evil.example",
				"x-neko-csrf": session.csrf,
				"content-type": "application/json",
			},
			body: "null",
		});
		expect(response.status).toBe(403);
		expect(pair.gateway.mobile.state.status).toBe("disabled");
	});
});
