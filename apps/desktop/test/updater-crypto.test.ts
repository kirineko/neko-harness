import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { desktopOssConfigProblem } from "../../../scripts/check-desktop-oss-config.ts";
import { buildLatestManifest, deriveOssBaseUrl } from "../../../scripts/generate-desktop-latest.ts";
import { signDesktopArtifact } from "../../../scripts/sign-desktop-artifact.ts";
import {
	computeFileSha512,
	currentDesktopPlatformKey,
	generateEd25519KeyPair,
	isDesktopPlatformKey,
	isValidEd25519PublicKey,
	signUpdatePayload,
	verifyUpdateFile,
	verifyUpdatePayload,
} from "../src/updater-crypto.ts";
import { DEFAULT_UPDATER_PUBLIC_KEY } from "../src/updater-key.ts";

describe("desktop updater Ed25519 signing, verification, and latest.json generation", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	it("verifies valid signatures and rejects tampering, cross-version, and cross-platform replays", async () => {
		expect(isValidEd25519PublicKey(DEFAULT_UPDATER_PUBLIC_KEY)).toBe(true);
		expect(isDesktopPlatformKey("win32-arm64")).toBe(true);
		expect(currentDesktopPlatformKey("win32", "arm64")).toBe("win32-arm64");
		expect(currentDesktopPlatformKey("win32", "x64")).toBe("win32-x64");
		expect(currentDesktopPlatformKey("darwin", "arm64")).toBe("darwin-arm64");

		const keys = generateEd25519KeyPair();
		const otherKeys = generateEd25519KeyPair();
		const dir = await mkdtemp(join(tmpdir(), "neko-sig-"));
		tempDirs.push(dir);

		const bundlePath = join(dir, "neko-harness_0.6.0_arm64.app.tar.gz");
		await writeFile(bundlePath, Buffer.from("release-binary-payload-v0.6.0"));

		const signed = await signDesktopArtifact({
			filePath: bundlePath,
			version: "0.6.0",
			platform: "darwin-arm64",
			privateKeyBase64: keys.privateKeyBase64,
			verifyPublicKeyBase64: keys.publicKeyBase64,
		});
		expect((await readFile(signed.sigPath, "utf8")).trim()).toBe(signed.signature);

		// Valid file + metadata passes
		const verified = await verifyUpdateFile({
			filePath: bundlePath,
			version: "0.6.0",
			platform: "darwin-arm64",
			signatureBase64: signed.signature,
			publicKeyBase64: keys.publicKeyBase64,
		});
		expect(verified.valid).toBe(true);
		expect(verified.size).toBe(signed.size);

		// Cross-version replay rejected
		expect(
			verifyUpdatePayload({
				version: "0.6.1",
				platform: "darwin-arm64",
				sha512Hex: verified.sha512Hex,
				signatureBase64: signed.signature,
				publicKeyBase64: keys.publicKeyBase64,
			}),
		).toBe(false);

		// Cross-platform replay rejected (including win32-x64 and win32-arm64)
		expect(
			verifyUpdatePayload({
				version: "0.6.0",
				platform: "win32-x64",
				sha512Hex: verified.sha512Hex,
				signatureBase64: signed.signature,
				publicKeyBase64: keys.publicKeyBase64,
			}),
		).toBe(false);
		expect(
			verifyUpdatePayload({
				version: "0.6.0",
				platform: "win32-arm64",
				sha512Hex: verified.sha512Hex,
				signatureBase64: signed.signature,
				publicKeyBase64: keys.publicKeyBase64,
			}),
		).toBe(false);

		// Wrong public key rejected
		expect(
			verifyUpdatePayload({
				version: "0.6.0",
				platform: "darwin-arm64",
				sha512Hex: verified.sha512Hex,
				signatureBase64: signed.signature,
				publicKeyBase64: otherKeys.publicKeyBase64,
			}),
		).toBe(false);

		// Corrupted signature rejected without throwing
		expect(
			verifyUpdatePayload({
				version: "0.6.0",
				platform: "darwin-arm64",
				sha512Hex: verified.sha512Hex,
				signatureBase64: "not-valid-base64!!!",
				publicKeyBase64: keys.publicKeyBase64,
			}),
		).toBe(false);

		// Tampered bytes on disk rejected
		await writeFile(bundlePath, Buffer.from("tampered-binary-payload-v0.6.0"));
		const tampered = await verifyUpdateFile({
			filePath: bundlePath,
			version: "0.6.0",
			platform: "darwin-arm64",
			signatureBase64: signed.signature,
			publicKeyBase64: keys.publicKeyBase64,
		});
		expect(tampered.valid).toBe(false);
	});

	it("builds latest.json with primary OSS and fallback GitHub Release URLs", async () => {
		const keys = generateEd25519KeyPair();
		const dir = await mkdtemp(join(tmpdir(), "neko-latest-"));
		tempDirs.push(dir);
		const macBundle = join(dir, "neko-harness_0.6.0_arm64.app.tar.gz");
		const winBundle = join(dir, "neko-harness_0.6.0_x64-setup.exe");
		const winArmBundle = join(dir, "neko-harness_0.6.0_arm64-setup.exe");
		await writeFile(macBundle, "mac-bytes");
		await writeFile(winBundle, "win-bytes");
		await writeFile(winArmBundle, "win-arm64-bytes");
		const macHash = await computeFileSha512(macBundle);
		const winHash = await computeFileSha512(winBundle);
		const winArmHash = await computeFileSha512(winArmBundle);
		const macSig = signUpdatePayload({
			version: "0.6.0",
			platform: "darwin-arm64",
			sha512Hex: macHash.sha512Hex,
			privateKeyBase64: keys.privateKeyBase64,
		});
		const winSig = signUpdatePayload({
			version: "0.6.0",
			platform: "win32-x64",
			sha512Hex: winHash.sha512Hex,
			privateKeyBase64: keys.privateKeyBase64,
		});
		const winArmSig = signUpdatePayload({
			version: "0.6.0",
			platform: "win32-arm64",
			sha512Hex: winArmHash.sha512Hex,
			privateKeyBase64: keys.privateKeyBase64,
		});
		expect(
			verifyUpdatePayload({
				version: "0.6.0",
				platform: "win32-arm64",
				sha512Hex: winArmHash.sha512Hex,
				signatureBase64: winArmSig,
				publicKeyBase64: keys.publicKeyBase64,
			}),
		).toBe(true);
		expect(
			verifyUpdatePayload({
				version: "0.6.0",
				platform: "win32-x64",
				sha512Hex: winArmHash.sha512Hex,
				signatureBase64: winArmSig,
				publicKeyBase64: keys.publicKeyBase64,
			}),
		).toBe(false);

		expect(deriveOssBaseUrl({ OSS_BUCKET: "neko-dl", OSS_REGION: "cn-shanghai" })).toBe(
			"https://neko-dl.oss-cn-shanghai.aliyuncs.com",
		);
		expect(deriveOssBaseUrl({ NEKO_OSS_BASE_URL: "https://dl.example.com/" })).toBe("https://dl.example.com");
		expect(deriveOssBaseUrl({})).toBeNull();

		// The app may only point at OSS when the release job will actually upload there.
		expect(desktopOssConfigProblem({})).toBeNull();
		expect(desktopOssConfigProblem({ OSS_BUCKET: "bucket", OSS_REGION: "region" })).toMatch(/partially configured/);
		expect(desktopOssConfigProblem({ NEKO_OSS_BASE_URL: "https://dl.example", HAS_OSS_CREDENTIALS: "true" })).toMatch(
			/partially configured/,
		);
		expect(
			desktopOssConfigProblem({ OSS_BUCKET: "bucket", OSS_REGION: "region", HAS_OSS_CREDENTIALS: "true" }),
		).toBeNull();

		const manifest = buildLatestManifest({
			version: "0.6.0",
			notes: "## Changes\n- Desktop app",
			pubDate: "2026-11-30T12:00:00.000Z",
			ossBaseUrl: "https://neko-dl.oss-cn-shanghai.aliyuncs.com",
			githubRepo: "kirineko/neko-harness",
			artifacts: [
				{
					platform: "darwin-arm64",
					fileName: "neko-harness_0.6.0_arm64.app.tar.gz",
					signature: macSig,
					size: macHash.size,
				},
				{
					platform: "win32-x64",
					fileName: "neko-harness_0.6.0_x64-setup.exe",
					signature: winSig,
					size: winHash.size,
					archive: {
						fileName: "neko-harness_0.6.0_x64.win.tar.gz",
						signature: winSig,
						size: 12345,
					},
				},
				{
					platform: "win32-arm64",
					fileName: "neko-harness_0.6.0_arm64-setup.exe",
					signature: winArmSig,
					size: winArmHash.size,
					archive: {
						fileName: "neko-harness_0.6.0_arm64.win.tar.gz",
						signature: winArmSig,
						size: 23456,
					},
				},
			],
		});

		expect(manifest.version).toBe("0.6.0");
		expect(manifest.platforms["darwin-arm64"]).toEqual({
			url: "https://neko-dl.oss-cn-shanghai.aliyuncs.com/releases/v0.6.0/neko-harness_0.6.0_arm64.app.tar.gz",
			fallbackUrl:
				"https://github.com/kirineko/neko-harness/releases/download/v0.6.0/neko-harness_0.6.0_arm64.app.tar.gz",
			signature: macSig,
			size: macHash.size,
		});
		expect(manifest.platforms["win32-x64"]).toEqual({
			url: "https://neko-dl.oss-cn-shanghai.aliyuncs.com/releases/v0.6.0/neko-harness_0.6.0_x64-setup.exe",
			fallbackUrl: "https://github.com/kirineko/neko-harness/releases/download/v0.6.0/neko-harness_0.6.0_x64-setup.exe",
			signature: winSig,
			size: winHash.size,
			archive: {
				url: "https://neko-dl.oss-cn-shanghai.aliyuncs.com/releases/v0.6.0/neko-harness_0.6.0_x64.win.tar.gz",
				fallbackUrl:
					"https://github.com/kirineko/neko-harness/releases/download/v0.6.0/neko-harness_0.6.0_x64.win.tar.gz",
				signature: winSig,
				size: 12345,
			},
		});
		expect(manifest.platforms["win32-arm64"]).toEqual({
			url: "https://neko-dl.oss-cn-shanghai.aliyuncs.com/releases/v0.6.0/neko-harness_0.6.0_arm64-setup.exe",
			fallbackUrl:
				"https://github.com/kirineko/neko-harness/releases/download/v0.6.0/neko-harness_0.6.0_arm64-setup.exe",
			signature: winArmSig,
			size: winArmHash.size,
			archive: {
				url: "https://neko-dl.oss-cn-shanghai.aliyuncs.com/releases/v0.6.0/neko-harness_0.6.0_arm64.win.tar.gz",
				fallbackUrl:
					"https://github.com/kirineko/neko-harness/releases/download/v0.6.0/neko-harness_0.6.0_arm64.win.tar.gz",
				signature: winArmSig,
				size: 23456,
			},
		});

		// Without OSS base URL, primary URL also points to GitHub Release
		const ghOnly = buildLatestManifest({
			version: "0.6.0",
			notes: "",
			ossBaseUrl: null,
			artifacts: [
				{
					platform: "darwin-arm64",
					fileName: "neko-harness_0.6.0_arm64.app.tar.gz",
					signature: macSig,
					size: macHash.size,
				},
			],
		});
		expect(ghOnly.platforms["darwin-arm64"]?.url).toBe(ghOnly.platforms["darwin-arm64"]?.fallbackUrl);
	});
});
