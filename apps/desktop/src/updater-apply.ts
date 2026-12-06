import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, constants as fsConstants } from "node:fs";
import { access, chmod, copyFile, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { extractTarGzToDirectory } from "./tar-archive.ts";
import { DesktopUpdateError } from "./updater-errors.ts";

const execFileAsync = promisify(execFile);

/**
 * 跨平台无商业证书原地更新安装与重启辅助：
 * - macOS：检测只读挂载卷（/Volumes/）与可写权限、解压 .app.tar.gz、xattr -cr、独立 /bin/sh 脚本替换并 open -n 重启
 * - Windows（默认可写目录）：应用内流式解压 .win.tar.gz 至同盘旁路暂存目录，复制到 %TEMP% 的原生 GUI 替换器
 *   （neko-updater.exe，SUBSYSTEM:WINDOWS，零黑框）内核等待旧 PID 退出后执行同盘 O(1) 原子目录重命名并拉起新版
 * - Windows（不可写目录或旧格式清单）：直接 spawn 已验签的 NSIS GUI 安装器（--updated /D=<installDir>），零黑框展示进度条并自动重启
 */

export const MAC_READONLY_MESSAGE = "The app runs from a read-only location or disk image and cannot update in place";

export const WINDOWS_APP_EXE = "neko harness.exe";
export const WINDOWS_UNINSTALL_EXE = "Uninstall neko harness.exe";
export const WINDOWS_UPDATER_HELPER_REL = join("resources", "updater", "neko-updater.exe");
export const WINDOWS_STAGING_PREFIX = "neko harness.neko-staging-";
export const WINDOWS_BACKUP_PREFIX = "neko harness.neko-backup.";

/** 传给 Windows 原生 GUI 替换器（neko-updater.exe）的 UTF-16 环境变量名。 */
export const WINDOWS_SWAP_ENV = {
	pid: "NEKO_SWAP_PID",
	installDir: "NEKO_SWAP_INSTALL_DIR",
	stagingDir: "NEKO_SWAP_STAGING_DIR",
	backupDir: "NEKO_SWAP_BACKUP_DIR",
	exe: "NEKO_SWAP_EXE",
	version: "NEKO_SWAP_VERSION",
} as const;

/** 旧版 v0.6.4 及更早 .cmd 替换脚本遗留的环境变量名；新版启动时一并清理以防继承泄露。 */
export const LEGACY_WINDOWS_UPDATE_ENV = [
	"NEKO_UPDATE_PID",
	"NEKO_UPDATE_INSTALLER",
	"NEKO_UPDATE_INSTALL_DIR",
	"NEKO_UPDATE_EXE",
] as const;

export function resolveMacAppBundlePath(execPath: string): string | null {
	const marker = ".app/";
	const idx = execPath.indexOf(marker);
	if (idx <= 0) return null;
	return execPath.slice(0, idx + 4);
}

export async function assertMacAppWritable(
	appPath: string,
	checkAccess: (path: string, mode: number) => Promise<void> = access,
): Promise<void> {
	if (appPath.startsWith("/Volumes/")) {
		throw new DesktopUpdateError("mac-readonly", MAC_READONLY_MESSAGE);
	}
	try {
		await checkAccess(appPath, fsConstants.W_OK);
		await checkAccess(dirname(appPath), fsConstants.W_OK);
	} catch {
		throw new DesktopUpdateError("mac-readonly", MAC_READONLY_MESSAGE);
	}
}

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

export function buildMacReplaceScript(input: {
	readonly pid: number;
	readonly appPath: string;
	readonly extractedAppPath: string;
	readonly tempDir: string;
}): string {
	const backupPath = `${input.appPath}.neko-backup.${input.pid}`;
	return [
		"#!/bin/sh",
		"set -u",
		`TARGET_PID=${input.pid}`,
		`APP_PATH=${shellQuote(input.appPath)}`,
		`NEW_APP=${shellQuote(input.extractedAppPath)}`,
		`BACKUP_APP=${shellQuote(backupPath)}`,
		`TEMP_DIR=${shellQuote(input.tempDir)}`,
		"WAIT_COUNT=0",
		'while kill -0 "$TARGET_PID" 2>/dev/null; do',
		"  WAIT_COUNT=$((WAIT_COUNT + 1))",
		// 原进程迟迟不退出时不替换正在运行的应用，直接放弃本次更新。
		'  if [ "$WAIT_COUNT" -ge 120 ]; then rm -rf "$TEMP_DIR"; exit 1; fi',
		"  sleep 0.5",
		"done",
		'rm -rf "$BACKUP_APP"',
		'if ! mv "$APP_PATH" "$BACKUP_APP"; then',
		'  rm -rf "$TEMP_DIR"',
		'  /usr/bin/open -n "$APP_PATH" >/dev/null 2>&1 || true',
		"  exit 1",
		"fi",
		'if ! mv "$NEW_APP" "$APP_PATH"; then',
		'  mv "$BACKUP_APP" "$APP_PATH" 2>/dev/null || true',
		'  rm -rf "$TEMP_DIR"',
		'  /usr/bin/open -n "$APP_PATH" >/dev/null 2>&1 || true',
		"  exit 1",
		"fi",
		'rm -rf "$BACKUP_APP" "$TEMP_DIR"',
		'/usr/bin/open -n "$APP_PATH" >/dev/null 2>&1 || true',
		"",
	].join("\n");
}

export async function extractAndVerifyMacAppArchive(archivePath: string, extractDir: string): Promise<string> {
	await execFileAsync("/usr/bin/tar", ["-xzf", archivePath, "-C", extractDir], { timeout: 120_000 });
	const entries = await readdir(extractDir);
	const appEntry = entries.find((name) => name.endsWith(".app"));
	if (!appEntry) {
		throw new DesktopUpdateError("archive-invalid", "Update archive has no .app bundle");
	}
	const extractedAppPath = join(extractDir, appEntry);
	const macOsDir = join(extractedAppPath, "Contents", "MacOS");
	const binaries = await readdir(macOsDir).catch(() => []);
	if (binaries.length === 0) {
		throw new DesktopUpdateError("archive-invalid", "Update archive is missing Contents/MacOS executables");
	}
	const firstBin = join(macOsDir, binaries[0]!);
	const binStat = await stat(firstBin);
	if (!binStat.isFile()) {
		throw new DesktopUpdateError("archive-invalid", "Update archive has an invalid Contents/MacOS executable");
	}
	await execFileAsync("/usr/bin/xattr", ["-cr", extractedAppPath], { timeout: 30_000 }).catch(() => {});
	return extractedAppPath;
}

function waitForDetachedSpawn(child: ChildProcess, description: string): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		const onSpawn = () => {
			child.off("error", onError);
			resolve();
		};
		const onError = (error: Error) => {
			child.off("spawn", onSpawn);
			reject(
				new DesktopUpdateError("install-failed", `Failed to launch ${description}: ${error.message}`, { cause: error }),
			);
		};
		child.once("spawn", onSpawn);
		child.once("error", onError);
	});
}

export async function launchMacReplaceScript(input: {
	readonly pid: number;
	readonly appPath: string;
	readonly extractedAppPath: string;
	readonly tempDir: string;
}): Promise<void> {
	const scriptPath = join(input.tempDir, "apply-update.sh");
	await writeFile(scriptPath, buildMacReplaceScript(input), { mode: 0o700 });
	await chmod(scriptPath, 0o700);
	const child = spawn("/bin/sh", [scriptPath], {
		cwd: tmpdir(),
		detached: true,
		stdio: "ignore",
	});
	await waitForDetachedSpawn(child, "macOS update script");
	child.unref();
}

async function canWriteInDir(dirPath: string): Promise<boolean> {
	const probe = join(dirPath, `.neko-write-probe-${randomUUID().slice(0, 8)}`);
	try {
		await writeFile(probe, "");
		await rm(probe, { force: true });
		return true;
	} catch {
		await rm(probe, { force: true }).catch(() => {});
		return false;
	}
}

/**
 * Windows 上 fs.access(W_OK) 对 NTFS ACL 不可靠，直接对安装目录及其父目录做写删探测：
 * 同盘原子切换需要对父目录（创建旁路目录与改名）及安装目录均有写权限。
 */
export async function checkWindowsInstallWritable(installDir: string): Promise<boolean> {
	const parentDir = dirname(installDir);
	if (!parentDir || parentDir === installDir) return false;
	const [dirOk, parentOk] = await Promise.all([canWriteInDir(installDir), canWriteInDir(parentDir)]);
	return dirOk && parentOk;
}

function assertTempOutsideInstallDir(tempDir: string, installDir: string): void {
	const normalizedInstall = installDir.toLowerCase().endsWith(sep)
		? installDir.toLowerCase()
		: `${installDir.toLowerCase()}${sep}`;
	if (tempDir.toLowerCase().startsWith(normalizedInstall)) {
		throw new Error("Temporary update directory must be outside the application install directory");
	}
}

export async function extractAndStageWindowsArchive(input: {
	readonly archivePath: string;
	readonly installDir: string;
	readonly version: string;
	readonly onProgress?: (percent: number) => void;
}): Promise<{ readonly stagingDir: string }> {
	const parentDir = dirname(input.installDir);
	const stagingDir = join(parentDir, `${WINDOWS_STAGING_PREFIX}${input.version}-${randomUUID().slice(0, 8)}`);
	await mkdir(stagingDir, { recursive: true });
	try {
		await extractTarGzToDirectory(input.archivePath, stagingDir, {
			...(input.onProgress ? { onProgress: input.onProgress } : {}),
		});
		const stagedExe = join(stagingDir, WINDOWS_APP_EXE);
		const stagedGateway = join(stagingDir, "resources", "runtime", "gateway.js");
		if (!existsSync(stagedExe) || !(await stat(stagedExe)).isFile()) {
			throw new DesktopUpdateError("archive-invalid", `Windows update archive is missing ${WINDOWS_APP_EXE}`);
		}
		if (!existsSync(stagedGateway) || !(await stat(stagedGateway)).isFile()) {
			throw new DesktopUpdateError("archive-invalid", "Windows update archive is missing resources/runtime/gateway.js");
		}
		// 保留既有 NSIS 卸载程序，使控制面板「应用与功能」卸载入口继续可用。
		const existingUninstaller = join(input.installDir, WINDOWS_UNINSTALL_EXE);
		const stagedUninstaller = join(stagingDir, WINDOWS_UNINSTALL_EXE);
		if (existsSync(existingUninstaller) && !existsSync(stagedUninstaller)) {
			await copyFile(existingUninstaller, stagedUninstaller);
		}
		return { stagingDir };
	} catch (error) {
		await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
		throw error;
	}
}

export async function launchWindowsSwapHelper(input: {
	readonly version: string;
	readonly pid: number;
	readonly installDir: string;
	readonly stagingDir: string;
	readonly exePath: string;
	readonly helperSourcePath?: string;
	readonly tempDir?: string;
	readonly spawnImpl?: typeof spawn;
}): Promise<{ readonly helperPath: string; readonly backupDir: string }> {
	const dir = input.tempDir ?? tmpdir();
	assertTempOutsideInstallDir(dir, input.installDir);
	const helperSource = input.helperSourcePath ?? join(input.installDir, WINDOWS_UPDATER_HELPER_REL);
	if (!existsSync(helperSource)) {
		throw new DesktopUpdateError("install-failed", `Windows updater helper not found: ${helperSource}`);
	}
	const helperPath = join(dir, `neko-harness-${input.version}-updater-${randomUUID().slice(0, 8)}.exe`);
	await copyFile(helperSource, helperPath);
	const backupDir = join(dirname(input.installDir), `${WINDOWS_BACKUP_PREFIX}${input.pid}-${randomUUID().slice(0, 4)}`);
	const doSpawn = input.spawnImpl ?? spawn;
	const child = doSpawn(helperPath, [], {
		cwd: dir,
		detached: true,
		stdio: "ignore",
		env: {
			...process.env,
			[WINDOWS_SWAP_ENV.pid]: String(input.pid),
			[WINDOWS_SWAP_ENV.installDir]: input.installDir.replace(/[\\/]+$/, ""),
			[WINDOWS_SWAP_ENV.stagingDir]: input.stagingDir.replace(/[\\/]+$/, ""),
			[WINDOWS_SWAP_ENV.backupDir]: backupDir,
			[WINDOWS_SWAP_ENV.exe]: input.exePath,
			[WINDOWS_SWAP_ENV.version]: input.version,
		},
	});
	try {
		await waitForDetachedSpawn(child, "Windows updater helper");
	} catch (error) {
		await rm(helperPath, { force: true }).catch(() => {});
		throw error;
	}
	child.unref();
	return { helperPath, backupDir };
}

/**
 * 不可写目录（如 C:\Program Files 需 UAC）或旧格式清单的回退路径：
 * 直接 spawn NSIS GUI 安装器（不经过 cmd.exe，永不弹黑框），以 --updated /D=<installDir>
 * 跳过向导页直接展示原生安装进度条，完成后自动关闭并拉起新版。
 */
export async function launchWindowsDirectNsisUpdate(input: {
	readonly installerPath: string;
	readonly exePath: string;
	readonly tempDir?: string;
	readonly spawnImpl?: typeof spawn;
}): Promise<void> {
	const dir = input.tempDir ?? tmpdir();
	const installDir = dirname(input.exePath);
	assertTempOutsideInstallDir(dir, installDir);
	const cleanInstallDir = installDir.replace(/[\\/]+$/, "");
	const doSpawn = input.spawnImpl ?? spawn;
	// NSIS 约定 /D= 必须是最后一个参数且不能被引号包裹，因此开启 windowsVerbatimArguments；
	// 该选项下 libuv 也不会给 argv[0] 加引号，需显式把 argv0 引起来，避免用户名带空格时命令行错位。
	const child = doSpawn(input.installerPath, ["--updated", `/D=${cleanInstallDir}`], {
		argv0: `"${input.installerPath}"`,
		cwd: dir,
		detached: true,
		stdio: "ignore",
		windowsVerbatimArguments: true,
	});
	await waitForDetachedSpawn(child, "Windows NSIS installer");
	child.unref();
}
