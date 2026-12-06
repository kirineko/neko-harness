import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DESKTOP_PLATFORM_KEYS } from "../apps/desktop/src/updater-crypto.ts";
import { assembleDesktopRelease, expectedDesktopFiles } from "./assemble-desktop-release.ts";

const VERSION = "1.2.3";
const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
});

async function layout(
	overrides: Partial<Record<(typeof DESKTOP_PLATFORM_KEYS)[number], readonly string[]>> = {},
): Promise<{ partsDir: string; outDir: string }> {
	const root = await mkdtemp(join(tmpdir(), "neko-assemble-"));
	tempDirs.push(root);
	const partsDir = join(root, "parts");
	for (const platform of DESKTOP_PLATFORM_KEYS) {
		await mkdir(join(partsDir, platform), { recursive: true });
		for (const name of overrides[platform] ?? expectedDesktopFiles(platform, VERSION)) {
			await writeFile(join(partsDir, platform, name), platform);
		}
	}
	return { partsDir, outDir: join(root, "out") };
}

describe("assembleDesktopRelease", () => {
	it("merges exactly the expected files of every platform", async () => {
		const { partsDir, outDir } = await layout();
		await assembleDesktopRelease({ partsDir, outDir, version: VERSION });
		const merged = await readdir(outDir);
		expect(merged.sort()).toEqual(
			DESKTOP_PLATFORM_KEYS.flatMap((platform) => expectedDesktopFiles(platform, VERSION)).sort(),
		);
	});

	it("fails when another platform brings a same-named installer instead of letting it overwrite", async () => {
		const { partsDir, outDir } = await layout({
			"win32-arm64": [...expectedDesktopFiles("win32-arm64", VERSION), `neko-harness_${VERSION}_x64-setup.exe`],
		});
		const error = await assembleDesktopRelease({ partsDir, outDir, version: VERSION }).catch((err: unknown) => err);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(/win32-arm64: unexpected file neko-harness_1\.2\.3_x64-setup\.exe/);
		expect((error as Error).message).toMatch(
			/duplicate file neko-harness_1\.2\.3_x64-setup\.exe \(win32-x64 and win32-arm64\)/,
		);
		await expect(readdir(outDir)).rejects.toThrow();
	});

	it("fails when an expected file or Windows update archive is missing", async () => {
		const { partsDir, outDir } = await layout({ "win32-x64": [`neko-harness_${VERSION}_x64-setup.exe`] });
		const error = await assembleDesktopRelease({ partsDir, outDir, version: VERSION }).catch((err: unknown) => err);
		expect(error).toBeInstanceOf(Error);
		expect((error as Error).message).toMatch(/win32-x64: missing neko-harness_1\.2\.3_x64-setup\.exe\.sig/);
		expect((error as Error).message).toMatch(/win32-x64: missing neko-harness_1\.2\.3_x64\.win\.tar\.gz/);
		expect((error as Error).message).toMatch(/win32-x64: missing neko-harness_1\.2\.3_x64\.win\.tar\.gz\.sig/);
	});

	it("fails when a Windows platform brings another architecture's .win.tar.gz archive", async () => {
		const { partsDir, outDir } = await layout({
			"win32-arm64": [...expectedDesktopFiles("win32-arm64", VERSION), `neko-harness_${VERSION}_x64.win.tar.gz`],
		});
		await expect(assembleDesktopRelease({ partsDir, outDir, version: VERSION })).rejects.toThrow(
			/win32-arm64: unexpected file neko-harness_1\.2\.3_x64\.win\.tar\.gz/,
		);
	});

	it("fails when a platform directory is absent", async () => {
		const { partsDir, outDir } = await layout();
		await rm(join(partsDir, "win32-arm64"), { recursive: true, force: true });
		await expect(assembleDesktopRelease({ partsDir, outDir, version: VERSION })).rejects.toThrow(
			/win32-arm64: missing neko-harness_1\.2\.3_arm64-setup\.exe/,
		);
	});

	it("rejects extra files, including an architecture-less merged installer", async () => {
		const { partsDir, outDir } = await layout({
			"win32-x64": [...expectedDesktopFiles("win32-x64", VERSION), `neko-harness_${VERSION}-setup.exe`],
		});
		await expect(assembleDesktopRelease({ partsDir, outDir, version: VERSION })).rejects.toThrow(
			/win32-x64: unexpected file neko-harness_1\.2\.3-setup\.exe/,
		);
	});

	it("rejects unexpected subdirectories inside a platform artifact directory", async () => {
		const { partsDir, outDir } = await layout();
		await mkdir(join(partsDir, "win32-x64", "win-arm64-unpacked"), { recursive: true });
		await expect(assembleDesktopRelease({ partsDir, outDir, version: VERSION })).rejects.toThrow(
			/win32-x64: unexpected non-file entry win-arm64-unpacked/,
		);
		await expect(readdir(outDir)).rejects.toThrow();
	});

	it("replaces any stale files already present in the output directory", async () => {
		const { partsDir, outDir } = await layout();
		await mkdir(outDir, { recursive: true });
		await writeFile(join(outDir, "stale-old-installer.exe"), "stale");
		await assembleDesktopRelease({ partsDir, outDir, version: VERSION });
		const merged = await readdir(outDir);
		expect(merged).not.toContain("stale-old-installer.exe");
		expect(merged.sort()).toEqual(
			DESKTOP_PLATFORM_KEYS.flatMap((platform) => expectedDesktopFiles(platform, VERSION)).sort(),
		);
	});
});
