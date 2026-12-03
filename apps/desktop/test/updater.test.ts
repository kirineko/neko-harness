import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DesktopUpdater, type DesktopUpdateSnapshot, UPDATER_FOCUS_THROTTLE_MS } from "../src/updater.ts";
import {
	assertMacAppWritable,
	buildMacReplaceScript,
	buildWindowsNsisUpdateScript,
	MAC_READONLY_MESSAGE,
	resolveMacAppBundlePath,
} from "../src/updater-apply.ts";
import { cleanupStaleUpdateTempFiles, isDesktopUpdaterTempName } from "../src/updater-cleanup.ts";
import { generateEd25519KeyPair, signUpdatePayload } from "../src/updater-crypto.ts";

function makeStreamResponse(payload: Buffer, options: { status?: number; includeLength?: boolean } = {}): Response {
	const status = options.status ?? 200;
	const headers: Record<string, string> = {};
	if (options.includeLength !== false) {
		headers["content-length"] = String(payload.byteLength);
	}
	const mid = Math.max(1, Math.floor(payload.byteLength / 2));
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array(payload.subarray(0, mid)));
			if (mid < payload.byteLength) {
				controller.enqueue(new Uint8Array(payload.subarray(mid)));
			}
			controller.close();
		},
	});
	return new Response(stream, { status, headers });
}

describe("desktop updater core, fallback, signature verification, platform scripts, and cleanup", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	it("falls back from failing OSS primary to GitHub Release for both manifest and download, verifies Ed25519, stops gateway, and applies update", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-updater-ok-"));
		tempDirs.push(dir);
		const keys = generateEd25519KeyPair();
		const bundleBytes = Buffer.from("signed-desktop-bundle-0.6.0-payload".repeat(200));
		const sha512Hex = createHash("sha512").update(bundleBytes).digest("hex");
		const signature = signUpdatePayload({
			version: "0.6.0",
			platform: "darwin-arm64",
			sha512Hex,
			privateKeyBase64: keys.privateKeyBase64,
		});

		const manifest = {
			version: "0.6.0",
			notes: "Release 0.6.0",
			pub_date: "2026-11-30T12:00:00Z",
			platforms: {
				"darwin-arm64": {
					url: "https://oss.example/releases/v0.6.0/neko-harness_0.6.0_arm64.app.tar.gz",
					fallbackUrl: "https://gh.example/releases/download/v0.6.0/neko-harness_0.6.0_arm64.app.tar.gz",
					signature,
					size: bundleBytes.byteLength,
				},
			},
		};

		const requestedUrls: string[] = [];
		const fakeFetch: typeof fetch = async (input) => {
			const url = String(input);
			requestedUrls.push(url);
			if (url.startsWith("https://oss.example/")) {
				return new Response("OSS down", { status: 503 });
			}
			if (url === "https://gh.example/latest.json") {
				return new Response(JSON.stringify(manifest), {
					status: 200,
					headers: { "content-type": "application/json" },
				});
			}
			if (url === manifest.platforms["darwin-arm64"].fallbackUrl) {
				return makeStreamResponse(bundleBytes);
			}
			return new Response("Not Found", { status: 404 });
		};

		const events: string[] = [];
		const snapshots: DesktopUpdateSnapshot[] = [];
		let appliedFile = "";
		const updater = new DesktopUpdater({
			currentVersion: "0.5.9",
			enabled: true,
			platformKey: "darwin-arm64",
			publicKeyBase64: keys.publicKeyBase64,
			manifestEndpoints: ["https://oss.example/latest.json", "https://gh.example/latest.json"],
			tempDir: dir,
			fetchImpl: fakeFetch,
			preflightPlatform: async () => {
				events.push("preflight");
			},
			stopOwnedGateway: async () => {
				events.push("stop-gateway");
			},
			applyPlatformUpdate: async ({ downloadedPath }) => {
				events.push("apply");
				appliedFile = downloadedPath;
			},
			quitApp: () => {
				events.push("quit");
			},
		});

		updater.subscribe((snap) => snapshots.push(snap));

		const checked = await updater.checkForUpdates();
		expect(checked.checkState).toBe("available");
		expect(checked.latestVersion).toBe("0.6.0");

		await updater.startUpdate();

		expect(requestedUrls).toEqual([
			"https://oss.example/latest.json",
			"https://gh.example/latest.json",
			manifest.platforms["darwin-arm64"].url,
			manifest.platforms["darwin-arm64"].fallbackUrl,
		]);
		expect(events).toEqual(["preflight", "apply", "stop-gateway", "quit"]);
		expect(existsSync(appliedFile)).toBe(true);
		expect(snapshots.some((s) => s.phase === "downloading" && s.downloadedBytes > 0)).toBe(true);
		expect(snapshots.some((s) => s.phase === "installing")).toBe(true);
	});

	it("aborts installation, cleans up temp files, and preserves gateway when signature verification fails", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-updater-bad-sig-"));
		tempDirs.push(dir);
		const keys = generateEd25519KeyPair();
		const originalBytes = Buffer.from("legit-bytes");
		const tamperedBytes = Buffer.from("tampered-bytes");
		const signature = signUpdatePayload({
			version: "0.6.0",
			platform: "win32-x64",
			sha512Hex: createHash("sha512").update(originalBytes).digest("hex"),
			privateKeyBase64: keys.privateKeyBase64,
		});

		const fakeFetch: typeof fetch = async (input) => {
			const url = String(input);
			if (url.endsWith("latest.json")) {
				return new Response(
					JSON.stringify({
						version: "0.6.0",
						notes: "",
						pub_date: "2026-11-30T12:00:00Z",
						platforms: {
							"win32-x64": {
								url: "https://gh.example/neko-harness_0.6.0_x64-setup.exe",
								fallbackUrl: "https://gh.example/neko-harness_0.6.0_x64-setup.exe",
								signature,
								size: tamperedBytes.byteLength,
							},
						},
					}),
					{ status: 200 },
				);
			}
			return makeStreamResponse(tamperedBytes);
		};

		let stopped = false;
		let quit = false;
		const updater = new DesktopUpdater({
			currentVersion: "0.5.9",
			enabled: true,
			platformKey: "win32-x64",
			publicKeyBase64: keys.publicKeyBase64,
			manifestEndpoints: ["https://gh.example/latest.json"],
			tempDir: dir,
			fetchImpl: fakeFetch,
			stopOwnedGateway: async () => {
				stopped = true;
			},
			quitApp: () => {
				quit = true;
			},
		});

		await updater.checkForUpdates();
		await expect(updater.startUpdate()).rejects.toThrow(/Ed25519/);
		expect(updater.getState().errorCode).toBe("signature-invalid");
		expect(stopped).toBe(false);
		expect(quit).toBe(false);
		expect(updater.getState().phase).toBe("error");
		// Temp directory and setup.exe must be cleaned up immediately on verification failure.
		expect(await readdir(dir)).toEqual([]);
	});

	it("blocks updates from macOS read-only /Volumes DMG before downloading and does not downgrade", async () => {
		expect(resolveMacAppBundlePath("/Volumes/neko harness/neko harness.app/Contents/MacOS/neko harness")).toBe(
			"/Volumes/neko harness/neko harness.app",
		);
		await expect(assertMacAppWritable("/Volumes/neko harness/neko harness.app")).rejects.toThrow(MAC_READONLY_MESSAGE);

		let downloaded = false;
		let nowMs = 1_000_000;
		const updater = new DesktopUpdater({
			currentVersion: "0.6.0",
			enabled: true,
			platformKey: "darwin-arm64",
			manifestEndpoints: ["https://gh.example/latest.json"],
			execPath: "/Volumes/neko harness/neko harness.app/Contents/MacOS/neko harness",
			now: () => nowMs,
			fetchImpl: async (input) => {
				if (String(input).endsWith("latest.json")) {
					return new Response(
						JSON.stringify({
							version: "0.6.1",
							notes: "",
							pub_date: "2026-11-30T12:00:00Z",
							platforms: {
								"darwin-arm64": {
									url: "https://gh.example/bundle.tar.gz",
									fallbackUrl: "https://gh.example/bundle.tar.gz",
									signature: "sig",
									size: 10,
								},
							},
						}),
					);
				}
				downloaded = true;
				return new Response("data");
			},
			stopOwnedGateway: async () => {},
			quitApp: () => {},
		});

		await updater.checkForUpdates();
		await expect(updater.startUpdate()).rejects.toThrow(MAC_READONLY_MESSAGE);
		expect(updater.getState().errorCode).toBe("mac-readonly");
		expect(downloaded).toBe(false);

		// Focus throttle avoids re-checking before 30m
		let checks = 0;
		const throttled = new DesktopUpdater({
			currentVersion: "0.6.0",
			enabled: true,
			platformKey: "darwin-arm64",
			manifestEndpoints: ["https://gh.example/latest.json"],
			now: () => nowMs,
			fetchImpl: async () => {
				checks++;
				return new Response(
					JSON.stringify({
						version: "0.5.9",
						notes: "",
						pub_date: "",
						platforms: {
							"darwin-arm64": {
								url: "https://gh.example/a",
								fallbackUrl: "https://gh.example/a",
								signature: "s",
								size: 1,
							},
						},
					}),
				);
			},
			stopOwnedGateway: async () => {},
			quitApp: () => {},
		});
		const state = await throttled.checkForUpdates();
		expect(state.checkState).toBe("up-to-date");
		expect(checks).toBe(1);
		throttled.onWindowFocus();
		expect(checks).toBe(1);
		nowMs += UPDATER_FOCUS_THROTTLE_MS + 1;
		throttled.onWindowFocus();
		await new Promise((r) => setTimeout(r, 10));
		expect(checks).toBe(2);
	});

	it("keeps the gateway running when the platform script cannot start, and still quits when stopping the gateway fails", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-updater-order-"));
		tempDirs.push(dir);
		const keys = generateEd25519KeyPair();
		const bytes = Buffer.from("bundle");
		const signature = signUpdatePayload({
			version: "0.6.0",
			platform: "darwin-arm64",
			sha512Hex: createHash("sha512").update(bytes).digest("hex"),
			privateKeyBase64: keys.privateKeyBase64,
		});
		const fetchImpl: typeof fetch = async (input) =>
			String(input).endsWith("latest.json")
				? new Response(
						JSON.stringify({
							version: "0.6.0",
							platforms: { "darwin-arm64": { url: "https://gh.example/b.tar.gz", signature } },
						}),
					)
				: makeStreamResponse(bytes);
		const events: string[] = [];
		const make = (apply: () => Promise<void>, stop: () => Promise<void>) =>
			new DesktopUpdater({
				currentVersion: "0.5.9",
				enabled: true,
				platformKey: "darwin-arm64",
				publicKeyBase64: keys.publicKeyBase64,
				manifestEndpoints: ["https://gh.example/latest.json"],
				tempDir: dir,
				fetchImpl,
				preflightPlatform: async () => {},
				applyPlatformUpdate: apply,
				stopOwnedGateway: stop,
				quitApp: () => events.push("quit"),
			});

		const failingApply = make(
			async () => {
				throw new Error("spawn failed");
			},
			async () => {
				events.push("stop");
			},
		);
		await expect(failingApply.startUpdate()).rejects.toThrow("spawn failed");
		expect(events).toEqual([]);
		expect(failingApply.getState()).toMatchObject({ phase: "error", errorCode: "install-failed" });

		const failingStop = make(
			async () => {
				events.push("apply");
			},
			async () => {
				events.push("stop");
				throw new Error("gateway did not stop");
			},
		);
		await failingStop.startUpdate();
		expect(events).toEqual(["apply", "stop", "quit"]);
	});

	it("reports download failures with an error code instead of crashing, and aborts stalled downloads", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-updater-dl-"));
		tempDirs.push(dir);
		const manifest = JSON.stringify({
			version: "0.6.0",
			platforms: { "win32-x64": { url: "https://gh.example/setup.exe", signature: "sig" } },
		});
		const stalled = new DesktopUpdater({
			currentVersion: "0.5.9",
			enabled: true,
			platformKey: "win32-x64",
			manifestEndpoints: ["https://gh.example/latest.json"],
			tempDir: dir,
			downloadIdleTimeoutMs: 50,
			fetchImpl: async (input, init) => {
				if (String(input).endsWith("latest.json")) return new Response(manifest);
				const signal = (init as RequestInit).signal;
				const body = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new Uint8Array([1, 2, 3]));
						signal?.addEventListener("abort", () => controller.error(signal.reason));
					},
				});
				return new Response(body);
			},
			stopOwnedGateway: async () => {},
			quitApp: () => {},
		});
		await expect(stalled.startUpdate()).rejects.toThrow(/No download progress/);
		expect(stalled.getState()).toMatchObject({ phase: "error", errorCode: "download-failed" });
		expect(await readdir(dir)).toEqual([]);

		// A destination that cannot be written (here: the temp dir disappears) must reject, not emit an unhandled error.
		const missing = join(dir, "gone");
		const unwritable = new DesktopUpdater({
			currentVersion: "0.5.9",
			enabled: true,
			platformKey: "win32-x64",
			manifestEndpoints: ["https://gh.example/latest.json"],
			tempDir: missing,
			fetchImpl: async (input) => {
				if (String(input).endsWith("latest.json")) return new Response(manifest);
				await rm(missing, { recursive: true, force: true });
				return makeStreamResponse(Buffer.from("payload"));
			},
			stopOwnedGateway: async () => {},
			quitApp: () => {},
		});
		await expect(unwritable.startUpdate()).rejects.toThrow(/Failed to download update package/);
		expect(unwritable.getState().errorCode).toBe("download-failed");
	});

	it("deduplicates concurrent startUpdate calls during initial check and preserves manifest-unavailable errorCode", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-updater-race-"));
		tempDirs.push(dir);
		const keys = generateEd25519KeyPair();
		const bytes = Buffer.from("bundle-once");
		const signature = signUpdatePayload({
			version: "0.6.0",
			platform: "win32-x64",
			sha512Hex: createHash("sha512").update(bytes).digest("hex"),
			privateKeyBase64: keys.privateKeyBase64,
		});
		let downloads = 0;
		let applies = 0;
		const concurrent = new DesktopUpdater({
			currentVersion: "0.5.9",
			enabled: true,
			platformKey: "win32-x64",
			publicKeyBase64: keys.publicKeyBase64,
			manifestEndpoints: ["https://gh.example/latest.json"],
			tempDir: dir,
			fetchImpl: async (input) => {
				if (String(input).endsWith("latest.json")) {
					await new Promise((resolve) => setTimeout(resolve, 20));
					return new Response(
						JSON.stringify({
							version: "0.6.0",
							platforms: { "win32-x64": { url: "https://gh.example/setup.exe", signature } },
						}),
					);
				}
				downloads++;
				return makeStreamResponse(bytes);
			},
			applyPlatformUpdate: async () => {
				applies++;
			},
			stopOwnedGateway: async () => {},
			quitApp: () => {},
		});
		await Promise.all([concurrent.startUpdate(), concurrent.startUpdate()]);
		expect(downloads).toBe(1);
		expect(applies).toBe(1);

		const offline = new DesktopUpdater({
			currentVersion: "0.5.9",
			enabled: true,
			platformKey: "win32-x64",
			manifestEndpoints: ["https://gh.example/latest.json"],
			tempDir: dir,
			fetchImpl: async () => new Response("down", { status: 503 }),
			stopOwnedGateway: async () => {},
			quitApp: () => {},
		});
		await expect(offline.startUpdate()).rejects.toThrow(/HTTP 503/);
		expect(offline.getState().errorCode).toBe("manifest-unavailable");
	});

	it("generates safe macOS replace script and Windows NSIS /S /D= detached relaunch script", () => {
		const macScript = buildMacReplaceScript({
			pid: 4242,
			appPath: "/Applications/neko harness.app",
			extractedAppPath: "/tmp/neko-harness-0.6.0-updater-abc/extracted/neko harness.app",
			tempDir: "/tmp/neko-harness-0.6.0-updater-abc",
		});
		expect(macScript).toContain("TARGET_PID=4242");
		expect(macScript).toContain("/usr/bin/open -n");
		expect(macScript).toContain(".neko-backup.4242");
		// Every failure branch after the app was moved away reopens whatever sits at APP_PATH.
		const rollback = macScript.slice(macScript.indexOf('if ! mv "$NEW_APP"'));
		expect(rollback.indexOf("/usr/bin/open -n")).toBeLessThan(rollback.indexOf("exit 1"));

		const winScript = buildWindowsNsisUpdateScript();
		// cmd.exe decodes batch files with the OEM code page, so the script must stay ASCII and take paths from env.
		expect(/^[\x20-\x7e\r\n]*$/.test(winScript)).toBe(true);
		expect(winScript).toContain('"!NEKO_UPDATE_INSTALLER!" /S /D=!NEKO_UPDATE_INSTALL_DIR!');
		expect(winScript).toContain('start "" "!NEKO_UPDATE_EXE!"');
		expect(winScript).toContain("EnableDelayedExpansion");
		expect(winScript.indexOf("endlocal")).toBeGreaterThan(winScript.indexOf(":cleanup"));
		expect(winScript.indexOf("endlocal")).toBeLessThan(winScript.indexOf('"%~f0"'));
	});

	it("cleans up stale (>24h) updater temp files while preserving recent and unrelated files", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-cleanup-"));
		tempDirs.push(dir);
		const now = Date.now();
		const oldTime = new Date(now - 30 * 60 * 60 * 1000);
		const recentTime = new Date(now - 60 * 60 * 1000);

		const oldDir = join(dir, "neko-harness-0.5.8-updater-abc123");
		const oldCmd = join(dir, "neko-harness-0.5.8-updater-abc123.cmd");
		const oldExe = join(dir, "neko-harness_0.5.8_x64-setup.exe");
		const oldArm64Exe = join(dir, "neko-harness_0.5.8_arm64-setup.exe");
		const recentDir = join(dir, "neko-harness-0.5.9-updater-recent1");
		const unrelated = join(dir, "other-program-old.tmp");

		await mkdir(oldDir);
		await writeFile(join(oldDir, "payload.bin"), "old");
		await writeFile(oldCmd, "@echo off");
		await writeFile(oldExe, "exe");
		await writeFile(oldArm64Exe, "arm64-exe");
		await mkdir(recentDir);
		await writeFile(unrelated, "keep");

		for (const p of [oldDir, oldCmd, oldExe, oldArm64Exe, unrelated]) {
			await utimes(p, oldTime, oldTime);
		}
		await utimes(recentDir, recentTime, recentTime);

		expect(isDesktopUpdaterTempName("neko-harness-0.5.8-updater-abc123")).toBe(true);
		expect(isDesktopUpdaterTempName("neko-harness-0.5.8-updater-abc123.cmd")).toBe(true);
		expect(isDesktopUpdaterTempName("neko-harness_0.5.8_x64-setup.exe")).toBe(true);
		expect(isDesktopUpdaterTempName("neko-harness_0.5.8_arm64-setup.exe")).toBe(true);
		expect(isDesktopUpdaterTempName("other-program-old.tmp")).toBe(false);

		const removed = await cleanupStaleUpdateTempFiles({ tempDir: dir, now });
		expect(removed.sort()).toEqual([
			"neko-harness-0.5.8-updater-abc123",
			"neko-harness-0.5.8-updater-abc123.cmd",
			"neko-harness_0.5.8_arm64-setup.exe",
			"neko-harness_0.5.8_x64-setup.exe",
		]);
		expect(existsSync(recentDir)).toBe(true);
		expect(existsSync(unrelated)).toBe(true);
	});

	it("checks, verifies, installs, and cleans up failed downloads for win32-arm64", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-updater-win-arm64-"));
		tempDirs.push(dir);
		const keys = generateEd25519KeyPair();
		const bundleBytes = Buffer.from("signed-win32-arm64-setup-0.6.3".repeat(50));
		const sha512Hex = createHash("sha512").update(bundleBytes).digest("hex");
		const signature = signUpdatePayload({
			version: "0.6.3",
			platform: "win32-arm64",
			sha512Hex,
			privateKeyBase64: keys.privateKeyBase64,
		});

		const manifest = {
			version: "0.6.3",
			notes: "Release 0.6.3",
			pub_date: "2026-12-03T12:00:00Z",
			platforms: {
				"win32-arm64": {
					url: "https://oss.example/releases/v0.6.3/neko-harness_0.6.3_arm64-setup.exe",
					fallbackUrl: "https://gh.example/releases/download/v0.6.3/neko-harness_0.6.3_arm64-setup.exe",
					signature,
					size: bundleBytes.byteLength,
				},
			},
		};

		let appliedPath = "";
		const events: string[] = [];
		const updater = new DesktopUpdater({
			currentVersion: "0.6.2",
			enabled: true,
			platformKey: "win32-arm64",
			publicKeyBase64: keys.publicKeyBase64,
			manifestEndpoints: ["https://oss.example/latest.json"],
			tempDir: dir,
			fetchImpl: async (input) =>
				String(input).endsWith("latest.json")
					? new Response(JSON.stringify(manifest), { status: 200 })
					: makeStreamResponse(bundleBytes),
			applyPlatformUpdate: async ({ platform, downloadedPath }) => {
				expect(platform).toBe("win32-arm64");
				appliedPath = downloadedPath;
				events.push("apply");
			},
			stopOwnedGateway: async () => {
				events.push("stop-gateway");
			},
			quitApp: () => {
				events.push("quit");
			},
		});

		const checked = await updater.checkForUpdates();
		expect(checked.checkState).toBe("available");
		expect(checked.latestVersion).toBe("0.6.3");
		await updater.startUpdate();
		expect(appliedPath).toBe(join(dir, "neko-harness_0.6.3_arm64-setup.exe"));
		expect(existsSync(appliedPath)).toBe(true);
		expect(events).toEqual(["apply", "stop-gateway", "quit"]);

		// Signature mismatch on win32-arm64 removes the downloaded arm64 setup.exe immediately.
		const failDir = await mkdtemp(join(tmpdir(), "neko-updater-win-arm64-bad-"));
		tempDirs.push(failDir);
		const failing = new DesktopUpdater({
			currentVersion: "0.6.2",
			enabled: true,
			platformKey: "win32-arm64",
			publicKeyBase64: keys.publicKeyBase64,
			manifestEndpoints: ["https://oss.example/latest.json"],
			tempDir: failDir,
			fetchImpl: async (input) =>
				String(input).endsWith("latest.json")
					? new Response(JSON.stringify(manifest), { status: 200 })
					: makeStreamResponse(Buffer.from("tampered-arm64-installer")),
			stopOwnedGateway: async () => {},
			quitApp: () => {},
		});
		await expect(failing.startUpdate()).rejects.toThrow(/Ed25519/);
		expect(failing.getState().errorCode).toBe("signature-invalid");
		expect(await readdir(failDir)).toEqual([]);
	});
});
