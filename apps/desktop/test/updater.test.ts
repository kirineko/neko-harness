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
		expect(events).toEqual(["preflight", "stop-gateway", "apply", "quit"]);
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

		const winScript = buildWindowsNsisUpdateScript({
			pid: 8888,
			installerPath: "C:\\Temp\\neko-harness_0.6.0_x64-setup.exe",
			installDir: "D:\\Custom Apps\\neko harness\\",
			exePath: "D:\\Custom Apps\\neko harness\\neko harness.exe",
			scriptPath: "C:\\Temp\\neko-harness-0.6.0-updater-1234.cmd",
		});
		expect(winScript).toContain('"C:\\Temp\\neko-harness_0.6.0_x64-setup.exe" /S /D=D:\\Custom Apps\\neko harness');
		expect(winScript).toContain('start "" "D:\\Custom Apps\\neko harness\\neko harness.exe"');
		expect(winScript).toContain('del /F /Q "C:\\Temp\\neko-harness-0.6.0-updater-1234.cmd"');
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
		const recentDir = join(dir, "neko-harness-0.5.9-updater-recent1");
		const unrelated = join(dir, "other-program-old.tmp");

		await mkdir(oldDir);
		await writeFile(join(oldDir, "payload.bin"), "old");
		await writeFile(oldCmd, "@echo off");
		await writeFile(oldExe, "exe");
		await mkdir(recentDir);
		await writeFile(unrelated, "keep");

		for (const p of [oldDir, oldCmd, oldExe, unrelated]) {
			await utimes(p, oldTime, oldTime);
		}
		await utimes(recentDir, recentTime, recentTime);

		expect(isDesktopUpdaterTempName("neko-harness-0.5.8-updater-abc123")).toBe(true);
		expect(isDesktopUpdaterTempName("neko-harness-0.5.8-updater-abc123.cmd")).toBe(true);
		expect(isDesktopUpdaterTempName("neko-harness_0.5.8_x64-setup.exe")).toBe(true);
		expect(isDesktopUpdaterTempName("other-program-old.tmp")).toBe(false);

		const removed = await cleanupStaleUpdateTempFiles({ tempDir: dir, now });
		expect(removed.sort()).toEqual([
			"neko-harness-0.5.8-updater-abc123",
			"neko-harness-0.5.8-updater-abc123.cmd",
			"neko-harness_0.5.8_x64-setup.exe",
		]);
		expect(existsSync(recentDir)).toBe(true);
		expect(existsSync(unrelated)).toBe(true);
	});
});
