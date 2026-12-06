import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DESKTOP_PLATFORM_KEYS, type DesktopPlatformKey } from "../apps/desktop/src/updater-crypto.ts";

/**
 * 每个桌面构建任务上传到各自目录里的文件必须恰好是下列清单，各平台清单互不相交，
 * 所以别的平台带来的同名文件会作为「多余文件」和「同名冲突」失败，而不是被后下载的覆盖。
 * 曾经 arm64 任务的 x64 安装包就这样替换了 x64 任务的安装包。
 */
export function expectedDesktopFiles(platform: DesktopPlatformKey, version: string): readonly string[] {
	const prefix = `neko-harness_${version}`;
	switch (platform) {
		case "darwin-arm64":
			return [`${prefix}_arm64.dmg`, `${prefix}_arm64.app.tar.gz`, `${prefix}_arm64.app.tar.gz.sig`];
		case "win32-x64":
			return [
				`${prefix}_x64-setup.exe`,
				`${prefix}_x64-setup.exe.sig`,
				`${prefix}_x64.win.tar.gz`,
				`${prefix}_x64.win.tar.gz.sig`,
			];
		case "win32-arm64":
			return [
				`${prefix}_arm64-setup.exe`,
				`${prefix}_arm64-setup.exe.sig`,
				`${prefix}_arm64.win.tar.gz`,
				`${prefix}_arm64.win.tar.gz.sig`,
			];
	}
}

export async function assembleDesktopRelease(options: {
	readonly partsDir: string;
	readonly outDir: string;
	readonly version: string;
}): Promise<readonly string[]> {
	const problems: string[] = [];
	const copies: { from: string; to: string }[] = [];
	const seenTargets = new Map<string, DesktopPlatformKey>();

	for (const platform of DESKTOP_PLATFORM_KEYS) {
		const dir = join(options.partsDir, platform);
		const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
		const files: string[] = [];
		for (const entry of entries) {
			if (!entry.isFile()) {
				problems.push(`${platform}: unexpected non-file entry ${entry.name}`);
				continue;
			}
			files.push(entry.name);
		}
		const expected = expectedDesktopFiles(platform, options.version);
		for (const name of expected) {
			if (!files.includes(name)) problems.push(`${platform}: missing ${name}`);
		}
		for (const name of files) {
			const previousOwner = seenTargets.get(name);
			if (previousOwner !== undefined) {
				problems.push(`duplicate file ${name} (${previousOwner} and ${platform})`);
			} else {
				seenTargets.set(name, platform);
			}
			if (!expected.includes(name)) {
				problems.push(`${platform}: unexpected file ${name}`);
				continue;
			}
			if (previousOwner === undefined) {
				copies.push({ from: join(dir, name), to: join(options.outDir, name) });
			}
		}
	}

	if (problems.length > 0) {
		throw new Error(`Desktop release assets are inconsistent:\n- ${problems.join("\n- ")}`);
	}
	await rm(options.outDir, { recursive: true, force: true });
	await mkdir(options.outDir, { recursive: true });
	for (const copy of copies) await copyFile(copy.from, copy.to);
	return copies.map((copy) => copy.to);
}

function readFlag(args: readonly string[], name: string): string | undefined {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const args = process.argv.slice(2);
	const version = readFlag(args, "--version");
	if (!version) throw new Error("--version is required");
	const files = await assembleDesktopRelease({
		partsDir: resolve(readFlag(args, "--parts") ?? "desktop-parts"),
		outDir: resolve(readFlag(args, "--out") ?? "desktop-release"),
		version,
	});
	console.log(`Assembled ${files.length} desktop release files`);
}
