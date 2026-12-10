import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApplicationProtocolError } from "@neko-harness/core/application-version";
import {
	createDesktopLocalApiContext,
	DESKTOP_APP_ORIGIN,
	type GatewayHandle,
	type OpenService,
} from "@neko-harness/web";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopLifecycleController, startDesktopGateway } from "../src/gateway-host.ts";
import { classifyNavigation, installNavigationGuard } from "../src/navigation-guard.ts";
import { createNekoAppRequestHandler } from "../src/protocol-handler.ts";
import { loadLoginShellEnv, parseDelimitedEnvOutput } from "../src/shell-env.ts";
import {
	buildWindowChromeOptions,
	DEFAULT_DESKTOP_THEME,
	DESKTOP_THEME_PALETTES,
	DESKTOP_TITLEBAR_HEIGHT,
	desktopTitleBarOverlay,
	parseDesktopTheme,
} from "../src/window-chrome.ts";
import {
	DEFAULT_WINDOW_DIMENSIONS,
	readWindowState,
	resolveWindowBounds,
	writeWindowState,
} from "../src/window-state.ts";
import { DEFAULT_DESKTOP_WORKSPACE_DIR_NAME, resolveDesktopWorkspaceRoot } from "../src/workspace-root.ts";

describe("desktop host core modules", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	describe("login shell environment probe", () => {
		it("parses NUL-delimited env output strictly between markers and strips ELECTRON_RUN_AS_NODE", () => {
			const start = "__START__";
			const end = "__END__";
			const raw = Buffer.from(
				`welcome banner\n${start}PATH=/opt/homebrew/bin:/usr/bin\0API_KEY=a=b=c\0ELECTRON_RUN_AS_NODE=1\0${end}trailing noise`,
				"utf8",
			);
			expect(parseDelimitedEnvOutput(raw, start, end)).toEqual({
				PATH: "/opt/homebrew/bin:/usr/bin",
				API_KEY: "a=b=c",
			});
			expect(parseDelimitedEnvOutput(Buffer.from("no markers"), start, end)).toBeNull();
		});

		it("extracts env from a POSIX shell and falls back cleanly on timeout", async () => {
			if (process.platform === "win32") return;
			const dir = await mkdtemp(join(tmpdir(), "neko-shell-probe-"));
			tempDirs.push(dir);

			const fastShell = join(dir, "fast-sh.sh");
			await writeFile(
				fastShell,
				`#!/bin/sh\necho "noisy rc banner"\nexport NEKO_PROBED_VAR="from-login-shell"\neval "$2"\n`,
			);
			await chmod(fastShell, 0o755);

			const env = await loadLoginShellEnv({
				platform: "darwin",
				shell: fastShell,
				baseEnv: { PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" },
				force: true,
			});
			expect(env.NEKO_PROBED_VAR).toBe("from-login-shell");
			expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();

			const slowShell = join(dir, "slow-sh.sh");
			await writeFile(slowShell, "#!/bin/sh\nsleep 10\n");
			await chmod(slowShell, 0o755);

			const started = Date.now();
			const fallback = await loadLoginShellEnv({
				platform: "darwin",
				shell: slowShell,
				baseEnv: { PATH: "/usr/bin", KEEP_ME: "yes" },
				timeoutMs: 150,
				force: true,
			});
			expect(Date.now() - started).toBeLessThan(2_000);
			expect(fallback.KEEP_ME).toBe("yes");
		});
	});

	describe("network proxy variables", () => {
		it("carries login shell proxy variables into the gateway child environment", async () => {
			if (process.platform === "win32") return;
			const dir = await mkdtemp(join(tmpdir(), "neko-shell-proxy-"));
			tempDirs.push(dir);
			const shell = join(dir, "proxy-sh.sh");
			await writeFile(
				shell,
				`#!/bin/sh\nexport HTTPS_PROXY="http://127.0.0.1:7890"\nexport NO_PROXY="internal.test"\nexport https_proxy="http://127.0.0.1:7890"\neval "$2"\n`,
			);
			await chmod(shell, 0o755);

			const env = await loadLoginShellEnv({ platform: "darwin", shell, baseEnv: { PATH: "/usr/bin" }, force: true });
			let received: NodeJS.ProcessEnv | undefined;
			await startDesktopGateway({
				storagePath: join(dir, "neko.sqlite"),
				cwd: dir,
				env,
				launch: { kind: "bundled", entry: "/app/resources/runtime/gateway.js", electronBinary: "/app/neko harness" },
				ensureGateway: async (opts) => {
					received = opts.env;
					throw new Error("stop after capturing the child environment");
				},
			});
			expect(received).toMatchObject({
				HTTPS_PROXY: "http://127.0.0.1:7890",
				https_proxy: "http://127.0.0.1:7890",
				NO_PROXY: "internal.test",
			});
		});
	});

	describe("window state persistence and off-screen reset", () => {
		it("round-trips state atomically and resets bounds when external monitor is gone", async () => {
			const dir = await mkdtemp(join(tmpdir(), "neko-win-state-"));
			tempDirs.push(dir);
			const file = join(dir, "desktop-window.json");

			await writeWindowState(file, { x: 100, y: 120, width: 1400, height: 900, maximized: true, theme: "dark" });
			const loaded = await readWindowState(file);
			expect(loaded).toEqual({ x: 100, y: 120, width: 1400, height: 900, maximized: true, theme: "dark" });

			// Unknown theme strings are ignored cleanly without discarding bounds
			await writeFile(
				file,
				JSON.stringify({ x: 100, y: 120, width: 1400, height: 900, maximized: false, theme: "bogus" }),
			);
			expect(await readWindowState(file)).toEqual({ x: 100, y: 120, width: 1400, height: 900, maximized: false });

			const primary = [{ x: 0, y: 0, width: 1920, height: 1080 }];
			expect(resolveWindowBounds(loaded, primary)).toEqual({
				x: 100,
				y: 120,
				width: 1400,
				height: 900,
				maximized: true,
			});

			// Off-screen rectangle (disconnected display at x=3000) resets to defaults
			const offscreen = { x: 3000, y: 200, width: 1200, height: 800, maximized: false };
			expect(resolveWindowBounds(offscreen, primary)).toEqual({
				width: DEFAULT_WINDOW_DIMENSIONS.width,
				height: DEFAULT_WINDOW_DIMENSIONS.height,
				maximized: false,
			});
		});
	});

	describe("navigation security boundary", () => {
		it("allows neko-app://app, routes http/https externally, and denies other schemes", () => {
			expect(classifyNavigation("neko-app://app/settings")).toEqual({ action: "allow" });
			expect(classifyNavigation("https://example.com/docs")).toEqual({
				action: "open-external",
				url: "https://example.com/docs",
			});
			expect(classifyNavigation("http://localhost:3000")).toEqual({
				action: "open-external",
				url: "http://localhost:3000/",
			});
			expect(classifyNavigation("file:///etc/passwd")).toEqual({ action: "deny" });
			expect(classifyNavigation("javascript:alert(1)")).toEqual({ action: "deny" });
			expect(classifyNavigation("neko-app://evil/")).toEqual({ action: "deny" });
			expect(classifyNavigation("not a url")).toEqual({ action: "deny" });

			const opened: string[] = [];
			let willNavigate: ((event: { preventDefault(): void }, url: string) => void) | undefined;
			let windowOpen: ((details: { url: string }) => { action: "deny" | "allow" }) | undefined;
			installNavigationGuard(
				{
					on(_event, listener) {
						willNavigate = listener;
					},
					setWindowOpenHandler(handler) {
						windowOpen = handler;
					},
				},
				(url) => {
					opened.push(url);
				},
			);

			let prevented = false;
			willNavigate?.(
				{
					preventDefault: () => {
						prevented = true;
					},
				},
				"https://github.com/kirineko/neko-harness",
			);
			expect(prevented).toBe(true);
			expect(opened).toEqual(["https://github.com/kirineko/neko-harness"]);

			expect(windowOpen?.({ url: "file:///tmp/x" })).toEqual({ action: "deny" });
			expect(opened).toEqual(["https://github.com/kirineko/neko-harness"]);
		});
	});

	describe("neko-app://app privileged protocol handler", () => {
		it("serves SPA assets and routes /api/* in-memory with origin and CSRF enforcement", async () => {
			const dir = await mkdtemp(join(tmpdir(), "neko-proto-"));
			tempDirs.push(dir);
			await writeFile(join(dir, "index.html"), "<html><body>neko</body></html>");
			const opened: string[] = [];
			const openService: OpenService = {
				targets: () => [{ id: "vscode", label: "VS Code", available: true }],
				async open(_target, targetDir) {
					opened.push(targetDir);
				},
			};
			const context = createDesktopLocalApiContext({
				gateway: null,
				gatewayIncompatible: true,
				fallbackWsUrl: "ws://127.0.0.1:8321",
				fallbackServerId: "srv-1",
				workspaceRoot: dir,
				storagePath: join(dir, "neko.sqlite"),
				openService,
			});
			const handler = createNekoAppRequestHandler({
				staticDir: dir,
				getLocalApiContext: () => context,
			});

			// Reject foreign host under neko-app://
			const badHost = await handler(new Request("neko-app://evil/api/info"));
			expect(badHost.status).toBe(403);

			// SPA fallback returns index.html with no-store
			const spa = await handler(new Request(`${DESKTOP_APP_ORIGIN}/settings/about`));
			expect(spa.status).toBe(200);
			expect(spa.headers.get("cache-control")).toBe("no-store");
			expect(await spa.text()).toContain("neko");

			// /api/info reports incompatible external gateway
			const infoRes = await handler(new Request(`${DESKTOP_APP_ORIGIN}/api/info`));
			expect(infoRes.status).toBe(200);
			expect(await infoRes.json()).toMatchObject({
				protocolCompatible: false,
				gatewayIncompatible: true,
				gatewayWs: "ws://127.0.0.1:8321",
			});

			// /api/local/session & /api/open CSRF roundtrip
			const sessionRes = await handler(
				new Request(`${DESKTOP_APP_ORIGIN}/api/local/session`, {
					headers: { "sec-fetch-site": "same-origin" },
				}),
			);
			expect(sessionRes.status).toBe(200);
			const { csrf } = (await sessionRes.json()) as { csrf: string };

			const deniedOpen = await handler(
				new Request(`${DESKTOP_APP_ORIGIN}/api/open`, {
					method: "POST",
					headers: { "content-type": "application/json", origin: DESKTOP_APP_ORIGIN },
					body: JSON.stringify({ target: "vscode", path: dir }),
				}),
			);
			expect(deniedOpen.status).toBe(403);

			const allowedOpen = await handler(
				new Request(`${DESKTOP_APP_ORIGIN}/api/open`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						origin: DESKTOP_APP_ORIGIN,
						"sec-fetch-site": "same-origin",
						"x-neko-csrf": csrf,
					},
					body: JSON.stringify({ target: "vscode", path: dir }),
				}),
			);
			expect(allowedOpen.status).toBe(200);
			expect(opened).toHaveLength(1);

			// Real Electron 45 Chromium omits both Origin and Sec-Fetch-Site on same-origin neko-app:// fetch.
			const electronStyleOpen = await handler(
				new Request(`${DESKTOP_APP_ORIGIN}/api/open`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-neko-csrf": csrf,
					},
					body: JSON.stringify({ target: "vscode", path: dir }),
				}),
			);
			expect(electronStyleOpen.status).toBe(200);
			expect(opened).toHaveLength(2);
		});
	});

	describe("gateway startup resilience and desktop lifecycle", () => {
		it("catches ApplicationProtocolError and startup errors without crashing so window still opens", async () => {
			const dir = await mkdtemp(join(tmpdir(), "neko-gw-host-"));
			tempDirs.push(dir);
			await writeFile(join(dir, "gateway-server-id"), "ext-server-id\n");

			const incompatible = await startDesktopGateway({
				storagePath: join(dir, "neko.sqlite"),
				cwd: dir,
				env: { PATH: "/usr/bin" },
				launch: {
					kind: "bundled",
					entry: "/app/resources/runtime/gateway.js",
					electronBinary: "/app/neko harness",
				},
				ensureGateway: async (opts) => {
					expect(opts.env?.ELECTRON_RUN_AS_NODE).toBe("1");
					// Anything else injected here reaches bash / job / MCP children of the gateway.
					expect(opts.env).toEqual({ PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" });
					expect(opts.command?.(["--serve"])).toEqual({
						binary: "/app/neko harness",
						args: ["/app/resources/runtime/gateway.js", "--serve"],
					});
					expect(process.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
					throw new ApplicationProtocolError();
				},
			});
			expect(incompatible.status).toBe("incompatible");
			expect(incompatible.gateway).toBeNull();
			if (incompatible.status === "incompatible") {
				expect(incompatible.fallbackServerId).toBe("ext-server-id");
			}

			const failed = await startDesktopGateway({
				storagePath: join(dir, "neko.sqlite"),
				cwd: dir,
				env: { PATH: "/usr/bin" },
				launch: { kind: "source", entry: "/repo/packages/gateway/src/main.ts" },
				ensureGateway: async (opts) => {
					// Development must not relaunch Electron (process.execPath) with the desktop main bundle.
					expect(opts.env).toEqual({ PATH: "/usr/bin" });
					expect(opts.command?.(["--serve"])).toEqual({
						binary: "node",
						args: ["--conditions=neko-source", "/repo/packages/gateway/src/main.ts", "--serve"],
					});
					throw new Error("port busy");
				},
			});
			expect(failed.status).toBe("error");
			expect(failed.gateway).toBeNull();
		});

		it("handles macOS dock retention vs Windows/Linux quit and awaits owned gateway shutdown once", async () => {
			let quitCount = 0;
			let closedOwned = 0;
			const ownedGateway: GatewayHandle = {
				serverId: "s1",
				socketPath: "/tmp/s1.sock",
				wsUrl: "ws://127.0.0.1:8321",
				spawned: {} as GatewayHandle["spawned"],
				async close() {
					closedOwned++;
				},
			};

			const mac = new DesktopLifecycleController({
				platform: "darwin",
				async stopResources() {
					if (ownedGateway.spawned !== null) await ownedGateway.close();
				},
				quit: () => {
					quitCount++;
				},
			});
			mac.onWindowAllClosed();
			expect(quitCount).toBe(0);

			let created = 0;
			mac.onActivate(false, () => created++);
			mac.onActivate(true, () => created++);
			expect(created).toBe(1);

			let prevented = 0;
			mac.onBeforeQuit({ preventDefault: () => prevented++ });
			expect(prevented).toBe(1);
			await new Promise((r) => setTimeout(r, 10));
			expect(closedOwned).toBe(1);
			expect(quitCount).toBe(1);

			// Second before-quit after cleanup is NOT prevented
			mac.onBeforeQuit({ preventDefault: () => prevented++ });
			expect(prevented).toBe(1);

			// Windows quits on window-all-closed
			let winQuit = 0;
			const win = new DesktopLifecycleController({
				platform: "win32",
				stopResources: async () => {},
				quit: () => {
					winQuit++;
				},
			});
			win.onWindowAllClosed();
			expect(winQuit).toBe(1);
		});
	});

	describe("integrated desktop window chrome configuration", () => {
		it("builds hidden titlebar options per platform and aligns theme palettes", () => {
			expect(DEFAULT_DESKTOP_THEME).toBe("light");
			expect(parseDesktopTheme("sakura")).toBe("sakura");
			expect(parseDesktopTheme("light")).toBe("light");
			expect(parseDesktopTheme("dark")).toBe("dark");
			expect(parseDesktopTheme("unknown")).toBe("light");
			expect(parseDesktopTheme(null)).toBe("light");

			expect(buildWindowChromeOptions("darwin")).toEqual({
				backgroundColor: DESKTOP_THEME_PALETTES.light.backgroundColor,
				titleBarStyle: "hidden",
				trafficLightPosition: { x: 16, y: 16 },
			});

			expect(buildWindowChromeOptions("win32", "dark")).toEqual({
				backgroundColor: DESKTOP_THEME_PALETTES.dark.backgroundColor,
				titleBarStyle: "hidden",
				autoHideMenuBar: true,
				titleBarOverlay: {
					color: "#00000000",
					symbolColor: DESKTOP_THEME_PALETTES.dark.symbolColor,
					height: DESKTOP_TITLEBAR_HEIGHT,
				},
			});

			expect(buildWindowChromeOptions("linux", "light")).toEqual({
				backgroundColor: DESKTOP_THEME_PALETTES.light.backgroundColor,
				autoHideMenuBar: true,
			});

			expect(desktopTitleBarOverlay("light")).toEqual({
				color: "#00000000",
				symbolColor: DESKTOP_THEME_PALETTES.light.symbolColor,
				height: 44,
			});
			expect(DESKTOP_THEME_PALETTES.dark.nativeThemeSource).toBe("dark");
			expect(DESKTOP_THEME_PALETTES.sakura.nativeThemeSource).toBe("light");
		});
	});

	describe("default isolated desktop workspace root", () => {
		it("creates ~/neko_workspace when absent, reuses it when present, honors NEKO_DESKTOP_CWD, and fails on file conflict", async () => {
			const fakeHome = await mkdtemp(join(tmpdir(), "neko-desk-home-"));
			const customDir = await mkdtemp(join(tmpdir(), "neko-desk-custom-"));
			tempDirs.push(fakeHome, customDir);

			const expectedDefault = join(fakeHome, DEFAULT_DESKTOP_WORKSPACE_DIR_NAME);
			expect(existsSync(expectedDefault)).toBe(false);

			// First launch creates ~/neko_workspace automatically instead of using fakeHome directly
			const first = resolveDesktopWorkspaceRoot({ homeDir: fakeHome, env: {} });
			expect(existsSync(expectedDefault)).toBe(true);
			expect(first).toBe(realpathSync(expectedDefault));
			expect(first).not.toBe(realpathSync(fakeHome));

			// Subsequent launch reuses existing directory idempotently
			const second = resolveDesktopWorkspaceRoot({ homeDir: fakeHome, env: {} });
			expect(second).toBe(first);

			// Explicit NEKO_DESKTOP_CWD overrides default without creating neko_workspace in another home
			const anotherHome = await mkdtemp(join(tmpdir(), "neko-desk-home2-"));
			tempDirs.push(anotherHome);
			const overridden = resolveDesktopWorkspaceRoot({
				homeDir: anotherHome,
				env: { NEKO_DESKTOP_CWD: customDir },
			});
			expect(overridden).toBe(realpathSync(customDir));
			expect(existsSync(join(anotherHome, DEFAULT_DESKTOP_WORKSPACE_DIR_NAME))).toBe(false);

			// Regular file occupying ~/neko_workspace must fail cleanly instead of falling back to homeDir
			const conflictHome = await mkdtemp(join(tmpdir(), "neko-desk-conflict-"));
			tempDirs.push(conflictHome);
			await writeFile(join(conflictHome, DEFAULT_DESKTOP_WORKSPACE_DIR_NAME), "not a directory");
			expect(() => resolveDesktopWorkspaceRoot({ homeDir: conflictHome, env: {} })).toThrow(
				/Default desktop workspace is not available/,
			);

			// Also ensure an existing nested workspace passed via env works cleanly
			const nested = join(customDir, "project-a");
			await mkdir(nested, { recursive: true });
			expect(resolveDesktopWorkspaceRoot({ homeDir: anotherHome, env: { NEKO_DESKTOP_CWD: nested } })).toBe(
				realpathSync(nested),
			);
		});
	});
});
