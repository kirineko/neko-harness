import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createTarGzFromDirectory } from "../apps/desktop/src/tar-archive.ts";
import { WINDOWS_UPDATER_HELPER_REL } from "../apps/desktop/src/updater-apply.ts";
import { ensureNekoGateway, type GatewayEnsureOptions, type GatewayHandle } from "../packages/web/src/gateway-spawn.ts";
import { removeDir } from "../test/temp-dir.ts";
import { buildDesktop } from "./build-desktop.ts";
import { buildWindowsUpdater, verifyWindowsUpdaterBinary } from "./build-windows-updater.ts";
import { generateDesktopIcons } from "./generate-desktop-icons.ts";
import { manifest } from "./manifest.ts";
import { stageDesktopRuntime, verifyStagedRuntime } from "./stage-desktop-runtime.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const APP_PRODUCT_NAME = "neko harness";

export type PackagedDesktopLayout = {
	readonly appDir: string;
	readonly runtimeDir: string;
	readonly binaryPath: string;
};

export function resolveTargetArch(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): "arm64" | "x64" {
	if (platform === "darwin") return "arm64";
	if (platform === "win32") return arch === "arm64" ? "arm64" : "x64";
	return "x64";
}

export function winUnpackedDirName(arch: string): string {
	return arch === "x64" ? "win-unpacked" : `win-${arch}-unpacked`;
}

export function resolvePackagedDesktopLayout(
	releaseDir: string,
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): PackagedDesktopLayout {
	if (platform === "darwin") {
		const macDir = arch === "x64" ? "mac" : `mac-${arch}`;
		const appDir = join(releaseDir, macDir, `${APP_PRODUCT_NAME}.app`);
		return {
			appDir,
			runtimeDir: join(appDir, "Contents", "Resources", "runtime"),
			binaryPath: join(appDir, "Contents", "MacOS", APP_PRODUCT_NAME),
		};
	}
	if (platform === "win32") {
		const appDir = join(releaseDir, winUnpackedDirName(arch));
		return {
			appDir,
			runtimeDir: join(appDir, "resources", "runtime"),
			binaryPath: join(appDir, `${APP_PRODUCT_NAME}.exe`),
		};
	}
	const appDir = join(releaseDir, "linux-unpacked");
	return {
		appDir,
		runtimeDir: join(appDir, "resources", "runtime"),
		binaryPath: join(appDir, APP_PRODUCT_NAME),
	};
}

/**
 * electron-builder 一旦在配置里写死多个架构，就会在单个 CI 任务里同时构建所有架构，
 * 并额外生成无架构后缀的合并安装包；运行时却只按宿主架构组装，其余架构的安装包会带着错误的原生二进制。
 * 这里在打包后直接检查输出目录，保证 Windows 任务只留下目标架构的一个安装包。
 */
export async function verifyInstallerOutputs(
	releaseDir: string,
	options: { readonly platform: NodeJS.Platform; readonly arch: string; readonly version: string },
): Promise<void> {
	if (options.platform !== "win32") return;
	const expectedInstaller = `neko-harness_${options.version}_${options.arch}-setup.exe`;
	const expectedUnpacked = winUnpackedDirName(options.arch);
	const entries = existsSync(releaseDir) ? await readdir(releaseDir) : [];
	const installers = entries.filter((name) => name.endsWith(".exe"));
	const unpackedDirs = entries.filter((name) => /^win(-[a-z0-9]+)?-unpacked$/.test(name));
	const problems: string[] = [];
	if (!installers.includes(expectedInstaller)) problems.push(`missing ${expectedInstaller}`);
	for (const name of installers) {
		if (name !== expectedInstaller) problems.push(`unexpected installer ${name}`);
	}
	for (const name of unpackedDirs) {
		if (name !== expectedUnpacked) problems.push(`unexpected unpacked directory ${name}`);
	}
	if (problems.length > 0) {
		throw new Error(`Windows ${options.arch} build must produce only ${expectedInstaller}: ${problems.join(", ")}`);
	}
}

export async function verifyPackagedDesktopRuntime(
	releaseDir: string,
	options: {
		readonly platform?: NodeJS.Platform;
		readonly arch?: string;
		readonly expectedDependencies?: Readonly<Record<string, string>>;
	} = {},
): Promise<PackagedDesktopLayout> {
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const layout = resolvePackagedDesktopLayout(releaseDir, platform, arch);
	if (!existsSync(layout.appDir)) {
		throw new Error(`Packaged desktop app directory not found: ${layout.appDir}`);
	}
	if (!existsSync(layout.binaryPath)) {
		throw new Error(`Packaged desktop executable not found: ${layout.binaryPath}`);
	}
	if (platform === "win32") {
		const helperPath = join(layout.appDir, WINDOWS_UPDATER_HELPER_REL);
		await verifyWindowsUpdaterBinary(helperPath, arch === "arm64" ? "arm64" : "x64");
	}
	await verifyStagedRuntime(layout.runtimeDir, {
		platform,
		arch,
		...(options.expectedDependencies !== undefined ? { expectedDependencies: options.expectedDependencies } : {}),
	});
	return layout;
}

async function allocateFreePort(): Promise<number> {
	return await new Promise<number>((resolvePort, rejectPort) => {
		const server = createServer();
		server.once("error", rejectPort);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (address === null || typeof address === "string") {
				server.close(() => rejectPort(new Error("Failed to allocate free loopback port")));
				return;
			}
			const { port } = address;
			server.close((error) => {
				if (error) rejectPort(error);
				else resolvePort(port);
			});
		});
	});
}

export async function smokeTestPackagedGateway(
	layout: PackagedDesktopLayout,
	options: {
		readonly platform?: NodeJS.Platform;
		readonly spawnTimeoutMs?: number;
		readonly ensureGateway?: (opts: GatewayEnsureOptions) => Promise<GatewayHandle>;
		readonly port?: number;
	} = {},
): Promise<void> {
	const platform = options.platform ?? process.platform;
	const ensure = options.ensureGateway ?? ensureNekoGateway;
	// macOS Unix socket 路径受 sockaddr_un 103 字节上限约束，POSIX 宿主上统一放在短路径 /tmp 下。
	const tempRoot = process.platform === "win32" ? tmpdir() : "/tmp";
	const tempDir = await mkdtemp(join(tempRoot, "neko-desktop-smoke-"));
	const homeDir = join(tempDir, "home");
	const workspaceDir = join(tempDir, "workspace");
	const storagePath = join(tempDir, "neko.sqlite");
	const credentialsPath = join(tempDir, "credentials.json");
	const gatewayEntry = join(layout.runtimeDir, "gateway.js");
	const logs: string[] = [];
	let gateway: GatewayHandle | null = null;
	try {
		await Promise.all([mkdir(homeDir, { recursive: true }), mkdir(workspaceDir, { recursive: true })]);
		const port = platform === "win32" ? undefined : (options.port ?? (await allocateFreePort()));
		const env: NodeJS.ProcessEnv = {
			...process.env,
			HOME: homeDir,
			USERPROFILE: homeDir,
			DEEPSEEK_API_KEY: "",
			TAVILY_API_KEY: "",
			ELECTRON_RUN_AS_NODE: "1",
		};
		gateway = await ensure({
			storagePath,
			credentialsPath,
			cwd: workspaceDir,
			host: "127.0.0.1",
			...(port !== undefined ? { port } : {}),
			command: (args) => ({ binary: layout.binaryPath, args: [gatewayEntry, ...args] }),
			env,
			spawnTimeoutMs: options.spawnTimeoutMs ?? 30_000,
			onLog: (line) => {
				logs.push(line);
				if (logs.length > 40) logs.shift();
			},
		});
		if (gateway.spawned === null) {
			throw new Error(
				"Packaged desktop gateway smoke test reused an existing gateway instead of spawning the packaged binary",
			);
		}
		await gateway.close();
		gateway = null;
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		const logTail = logs.length > 0 ? `\nGateway logs:\n${logs.slice(-15).join("\n")}` : "";
		throw new Error(`Packaged desktop gateway smoke test failed: ${detail}${logTail}`, { cause: error });
	} finally {
		if (gateway !== null) {
			await gateway.close().catch(() => {});
		}
		await removeDir(tempDir).catch(() => {});
	}
}

/**
 * 跨端桌面打包入口：
 * 1. 生成同源像素小鲸鱼 .icns / .ico / .png 图标
 * 2. 编译桌面主进程与 preload，校验 Electron 内置 Node 满足 engines.node
 * 3. 组装 extraResources/runtime/（无符号链接实体依赖 + 平台裁剪校验）
 * 4. 以根 package.json 版本号经 extraMetadata.version 调用 electron-builder
 * 5. 对最终打包产物内的 runtime 做完整性复检，并用打包二进制真实启停冒烟内置网关
 * 6. macOS 额外打包保留符号链接与可执行位的 .app.tar.gz 更新包
 */

export async function packageDesktop(
	options: { readonly release?: boolean; readonly skipStage?: boolean; readonly arch?: "arm64" | "x64" } = {},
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
	const targetArch = options.arch ?? resolveTargetArch(process.platform, process.arch);
	if (process.platform === "win32") {
		const helperOut = await buildWindowsUpdater({
			arch: targetArch,
			outFile: join(desktopDir, "build", "updater", "neko-updater.exe"),
		});
		console.log(`Built native Windows updater helper (${targetArch}) -> ${helperOut}`);
	}
	const archFlag = `--${targetArch}`;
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

	await verifyInstallerOutputs(releaseDir, {
		platform: process.platform,
		arch: targetArch,
		version: manifest.version,
	});
	const packagedLayout = await verifyPackagedDesktopRuntime(releaseDir, {
		platform: process.platform,
		arch: targetArch,
	});
	console.log(`Verified packaged desktop runtime -> ${packagedLayout.runtimeDir}`);
	await smokeTestPackagedGateway(packagedLayout);
	console.log(`Passed packaged desktop gateway smoke test -> ${packagedLayout.binaryPath}`);

	if (process.platform === "darwin") {
		const appDir = join(releaseDir, `mac-${targetArch}`);
		const appName = `${APP_PRODUCT_NAME}.app`;
		if (!existsSync(join(appDir, appName))) {
			throw new Error(`Expected built macOS app at ${join(appDir, appName)}`);
		}
		const tarOut = join(releaseDir, `neko-harness_${manifest.version}_arm64.app.tar.gz`);
		const tarRes = spawnSync("/usr/bin/tar", ["-czf", tarOut, "-C", appDir, appName], { stdio: "inherit" });
		if (tarRes.status !== 0) {
			throw new Error(`tar failed creating ${tarOut} (exit ${String(tarRes.status)})`);
		}
		console.log(`Created macOS update archive: ${tarOut}`);
	} else if (process.platform === "win32") {
		const archiveOut = join(releaseDir, `neko-harness_${manifest.version}_${targetArch}.win.tar.gz`);
		await createTarGzFromDirectory(packagedLayout.appDir, archiveOut);
		console.log(`Created Windows update archive: ${archiveOut}`);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	await packageDesktop();
}
