import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDesktop } from "./build-desktop.ts";
import { generateDesktopIcons } from "./generate-desktop-icons.ts";
import { manifest } from "./manifest.ts";
import { stageDesktopRuntime } from "./stage-desktop-runtime.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * 跨端桌面打包入口：
 * 1. 生成同源像素小鲸鱼 .icns / .ico / .png 图标
 * 2. 编译桌面主进程与 preload，校验 Electron 内置 Node 满足 engines.node
 * 3. 组装 extraResources/runtime/（无符号链接实体依赖 + 平台裁剪校验）
 * 4. 以根 package.json 版本号经 extraMetadata.version 调用 electron-builder
 * 5. macOS 额外打包保留符号链接与可执行位的 .app.tar.gz 更新包
 */

export async function packageDesktop(
	options: { readonly release?: boolean; readonly skipStage?: boolean } = {},
): Promise<void> {
	const desktopDir = resolve(REPO_ROOT, "apps/desktop");
	const releaseDir = join(desktopDir, "release");
	await rm(releaseDir, { recursive: true, force: true });

	await generateDesktopIcons(join(desktopDir, "build/icons"));
	await buildDesktop({
		release: options.release ?? process.env.NEKO_DESKTOP_RELEASE === "1",
		verifyElectronNode: true,
	});
	if (!options.skipStage) {
		await stageDesktopRuntime({ offline: true });
	}

	const pnpmExec = process.env.npm_execpath;
	const cmd = pnpmExec ? process.execPath : process.platform === "win32" ? "pnpm.cmd" : "pnpm";
	const platformFlag = process.platform === "darwin" ? "--mac" : process.platform === "win32" ? "--win" : "--linux";
	const archFlag = process.platform === "darwin" ? "--arm64" : "--x64";
	const builderArgs = [
		...(pnpmExec ? [pnpmExec] : []),
		"--filter",
		"@neko-harness/desktop",
		"exec",
		"electron-builder",
		"--config",
		"electron-builder.json",
		platformFlag,
		archFlag,
		`--config.extraMetadata.version=${manifest.version}`,
		"--publish",
		"never",
	];
	const result = spawnSync(cmd, builderArgs, {
		env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" },
		stdio: "inherit",
		shell: !pnpmExec && process.platform === "win32",
	});
	if (result.status !== 0) {
		throw new Error(`electron-builder exited with code ${String(result.status)}`);
	}

	if (process.platform === "darwin") {
		const appDir = join(releaseDir, "mac-arm64");
		const appName = "neko harness.app";
		if (!existsSync(join(appDir, appName))) {
			throw new Error(`Expected built macOS app at ${join(appDir, appName)}`);
		}
		const tarOut = join(releaseDir, `neko-harness_${manifest.version}_arm64.app.tar.gz`);
		const tarRes = spawnSync("/usr/bin/tar", ["-czf", tarOut, "-C", appDir, appName], { stdio: "inherit" });
		if (tarRes.status !== 0) {
			throw new Error(`tar failed creating ${tarOut} (exit ${String(tarRes.status)})`);
		}
		console.log(`Created macOS update archive: ${tarOut}`);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	await packageDesktop();
}
