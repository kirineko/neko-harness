import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gatewayCommand } from "@neko-harness/gateway";
import { afterEach, describe, expect, it } from "vitest";
import { ensureNekoGateway } from "../src/gateway-spawn.ts";
import {
	createDesktopLocalApiContext,
	DESKTOP_APP_ORIGIN,
	handleLocalApiRequest,
	type LocalApiRequest,
} from "../src/local-api.ts";
import type { OpenService } from "../src/open-target.ts";
import { resolveStaticFile, STATIC_MIME } from "../src/static-files.ts";

function makeRequest(init: {
	method?: string;
	pathname: string;
	headers?: Record<string, string | undefined>;
	remoteAddress?: string;
	trustedDesktopOrigin?: string;
	body?: string;
}): LocalApiRequest {
	const raw = init.body ?? "";
	return {
		method: init.method ?? "GET",
		pathname: init.pathname,
		headers: init.headers ?? {},
		...(init.remoteAddress !== undefined ? { remoteAddress: init.remoteAddress } : {}),
		...(init.trustedDesktopOrigin !== undefined ? { trustedDesktopOrigin: init.trustedDesktopOrigin } : {}),
		async readBody(limit) {
			const bytes = Buffer.byteLength(raw, "utf8");
			return { body: bytes <= limit ? raw : "", oversize: bytes > limit };
		},
	};
}

function fakeOpenService(opened: { target: string; dir: string }[]): OpenService {
	return {
		targets: () => [
			{ id: "vscode", label: "VS Code", available: true },
			{ id: "file-manager", label: "Finder", available: true },
		],
		async open(target, dir) {
			opened.push({ target, dir });
		},
	};
}

describe("shared local API router, desktop origin guard, and static files", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	it("enforces HTTP loopback, host, origin, sec-fetch-site, and CSRF checks", async () => {
		const workspace = await mkdtemp(join(tmpdir(), "neko-local-api-"));
		tempDirs.push(workspace);
		const opened: { target: string; dir: string }[] = [];
		const context = {
			csrf: "secret-csrf-token",
			allowedHosts: ["127.0.0.1:8322", "localhost:8322"],
			gateway: null,
			workspaceRoot: workspace,
			storagePath: join(workspace, "neko.sqlite"),
			mobileCaller: null,
			openService: fakeOpenService(opened),
		};

		// Non-loopback peer -> 403
		const nonLoopback = await handleLocalApiRequest(
			makeRequest({
				pathname: "/api/local/session",
				remoteAddress: "192.168.1.50",
				headers: { host: "127.0.0.1:8322" },
			}),
			context,
		);
		expect(nonLoopback?.status).toBe(403);

		// Cross-site Origin -> 403
		const crossOrigin = await handleLocalApiRequest(
			makeRequest({
				pathname: "/api/local/session",
				remoteAddress: "127.0.0.1",
				headers: { host: "127.0.0.1:8322", origin: "https://evil.example" },
			}),
			context,
		);
		expect(crossOrigin?.status).toBe(403);

		// Cross-site Sec-Fetch-Site -> 403
		const crossSite = await handleLocalApiRequest(
			makeRequest({
				pathname: "/api/local/session",
				remoteAddress: "127.0.0.1",
				headers: { host: "127.0.0.1:8322", "sec-fetch-site": "cross-site" },
			}),
			context,
		);
		expect(crossSite?.status).toBe(403);

		// POST /api/open without CSRF -> 403
		const noCsrf = await handleLocalApiRequest(
			makeRequest({
				method: "POST",
				pathname: "/api/open",
				remoteAddress: "127.0.0.1",
				headers: {
					host: "127.0.0.1:8322",
					origin: "http://127.0.0.1:8322",
					"sec-fetch-site": "same-origin",
					"content-type": "application/json",
				},
				body: JSON.stringify({ target: "vscode", path: workspace }),
			}),
			context,
		);
		expect(noCsrf?.status).toBe(403);
		expect(opened).toHaveLength(0);

		// Valid loopback POST /api/open -> 200
		const ok = await handleLocalApiRequest(
			makeRequest({
				method: "POST",
				pathname: "/api/open",
				remoteAddress: "127.0.0.1",
				headers: {
					host: "127.0.0.1:8322",
					origin: "http://127.0.0.1:8322",
					"sec-fetch-site": "same-origin",
					"x-neko-csrf": "secret-csrf-token",
					"content-type": "application/json",
				},
				body: JSON.stringify({ target: "vscode", path: workspace }),
			}),
			context,
		);
		expect(ok?.status).toBe(200);
		expect(opened).toHaveLength(1);
	});

	it("accepts trusted desktop origin neko-app://app while rejecting untrusted origins and missing CSRF", async () => {
		const workspace = await mkdtemp(join(tmpdir(), "neko-desktop-api-"));
		tempDirs.push(workspace);
		const opened: { target: string; dir: string }[] = [];
		const context = createDesktopLocalApiContext({
			gateway: null,
			gatewayIncompatible: true,
			fallbackWsUrl: "ws://127.0.0.1:8321",
			fallbackServerId: "ext-srv",
			workspaceRoot: workspace,
			storagePath: join(workspace, "neko.sqlite"),
			openService: fakeOpenService(opened),
		});

		// /api/info reports incompatible external gateway cleanly without crashing
		const infoRes = await handleLocalApiRequest(
			makeRequest({ pathname: "/api/info", trustedDesktopOrigin: DESKTOP_APP_ORIGIN }),
			context,
		);
		expect(infoRes?.status).toBe(200);
		expect(JSON.parse(infoRes!.body)).toMatchObject({
			gatewayWs: "ws://127.0.0.1:8321",
			protocolCompatible: false,
			gatewayIncompatible: true,
			serverId: "ext-srv",
			gatewaySpawned: false,
		});

		// GET /api/local/session with empty Origin (typical same-origin GET) -> 200
		const sessionRes = await handleLocalApiRequest(
			makeRequest({
				pathname: "/api/local/session",
				trustedDesktopOrigin: DESKTOP_APP_ORIGIN,
				headers: { "sec-fetch-site": "same-origin" },
			}),
			context,
		);
		expect(sessionRes?.status).toBe(200);
		const { csrf } = JSON.parse(sessionRes!.body) as { csrf: string };
		expect(csrf).toBe(context.csrf);

		// Missing trustedDesktopOrigin -> 403
		const untrusted = await handleLocalApiRequest(makeRequest({ pathname: "/api/local/session" }), context);
		expect(untrusted?.status).toBe(403);

		// Foreign Origin header even on desktop route -> 403
		const badOrigin = await handleLocalApiRequest(
			makeRequest({
				pathname: "/api/local/session",
				trustedDesktopOrigin: DESKTOP_APP_ORIGIN,
				headers: { origin: "https://attacker.example" },
			}),
			context,
		);
		expect(badOrigin?.status).toBe(403);

		// POST /api/open without CSRF -> 403
		const missingCsrf = await handleLocalApiRequest(
			makeRequest({
				method: "POST",
				pathname: "/api/open",
				trustedDesktopOrigin: DESKTOP_APP_ORIGIN,
				headers: {
					origin: DESKTOP_APP_ORIGIN,
					"sec-fetch-site": "same-origin",
					"content-type": "application/json",
				},
				body: JSON.stringify({ target: "file-manager", path: workspace }),
			}),
			context,
		);
		expect(missingCsrf?.status).toBe(403);

		// Valid POST /api/open from neko-app://app with CSRF -> 200
		const validOpen = await handleLocalApiRequest(
			makeRequest({
				method: "POST",
				pathname: "/api/open",
				trustedDesktopOrigin: DESKTOP_APP_ORIGIN,
				headers: {
					origin: DESKTOP_APP_ORIGIN,
					"sec-fetch-site": "same-origin",
					"x-neko-csrf": csrf,
					"content-type": "application/json",
				},
				body: JSON.stringify({ target: "file-manager", path: workspace }),
			}),
			context,
		);
		expect(validOpen?.status).toBe(200);
		expect(opened).toHaveLength(1);
	});

	it("serves static files with complete MIME mappings including .woff and .ttf and blocks traversal", async () => {
		const staticDir = await mkdtemp(join(tmpdir(), "neko-static-"));
		tempDirs.push(staticDir);
		await writeFile(join(staticDir, "index.html"), "<!doctype html>");
		await mkdir(join(staticDir, "fonts"), { recursive: true });
		await writeFile(join(staticDir, "fonts", "katex.woff"), "woff");
		await writeFile(join(staticDir, "fonts", "katex.ttf"), "ttf");

		expect(await resolveStaticFile(staticDir, "/fonts/katex.woff")).toMatchObject({
			kind: "ok",
			contentType: "font/woff",
		});
		expect(await resolveStaticFile(staticDir, "/fonts/katex.ttf")).toMatchObject({
			kind: "ok",
			contentType: "font/ttf",
		});
		expect(await resolveStaticFile(staticDir, "/settings/about")).toMatchObject({
			kind: "ok",
			contentType: "text/html; charset=utf-8",
			cacheControl: "no-store",
		});
		expect(await resolveStaticFile(staticDir, "/../etc/passwd")).toEqual({ kind: "forbidden" });

		// If dist/client is built, every emitted asset extension must exist in STATIC_MIME.
		const builtClient = fileURLToPath(new URL("../dist/client", import.meta.url));
		if (existsSync(builtClient)) {
			const collect = async (dir: string): Promise<string[]> => {
				const entries = await readdir(dir, { withFileTypes: true });
				const out: string[] = [];
				for (const entry of entries) {
					const full = join(dir, entry.name);
					if (entry.isDirectory()) out.push(...(await collect(full)));
					else out.push(extname(entry.name).toLowerCase());
				}
				return out;
			};
			for (const ext of new Set(await collect(builtClient))) {
				if (ext !== "") expect(STATIC_MIME[ext], `missing MIME for ${ext}`).toBeDefined();
			}
		}
	});

	it("supports custom command and env overrides in ensureNekoGateway without mutating process.env", async () => {
		const root = await mkdtemp(join(tmpdir(), "neko-gw-env-"));
		tempDirs.push(root);
		const prevMarker = process.env.NEKO_CUSTOM_SPAWN_ENV;
		const prevElectron = process.env.ELECTRON_RUN_AS_NODE;
		delete process.env.NEKO_CUSTOM_SPAWN_ENV;
		delete process.env.ELECTRON_RUN_AS_NODE;

		const freePort = await new Promise<number>((resolvePort, rejectPort) => {
			const server = createServer();
			server.once("error", rejectPort);
			server.listen(0, "127.0.0.1", () => {
				const addr = server.address();
				const port = typeof addr === "object" && addr !== null ? addr.port : 0;
				server.close(() => resolvePort(port));
			});
		});

		let invokedArgs: readonly string[] | undefined;
		const handle = await ensureNekoGateway({
			storagePath: join(root, "neko.sqlite"),
			credentialsPath: join(root, "credentials.json"),
			cwd: root,
			port: freePort,
			command(args) {
				invokedArgs = args;
				return gatewayCommand(args);
			},
			env: {
				...process.env,
				NEKO_CUSTOM_SPAWN_ENV: "isolated-child",
				ELECTRON_RUN_AS_NODE: "1",
			},
		});
		try {
			expect(invokedArgs).toBeDefined();
			expect(process.env.NEKO_CUSTOM_SPAWN_ENV).toBeUndefined();
			expect(process.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
			expect(handle.spawned).not.toBeNull();
		} finally {
			await handle.close();
			if (prevMarker !== undefined) process.env.NEKO_CUSTOM_SPAWN_ENV = prevMarker;
			if (prevElectron !== undefined) process.env.ELECTRON_RUN_AS_NODE = prevElectron;
		}
	}, 40_000);
});
