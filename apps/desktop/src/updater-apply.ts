import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, chmod, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * 跨平台无商业证书原地更新安装与重启辅助：
 * - macOS：检测只读挂载卷（/Volumes/）与可写权限、解压 .app.tar.gz、xattr -cr、独立 /bin/sh 脚本替换并 open -n 重启
 * - Windows：生成位于 os.tmpdir() 的独立 .cmd 脚本，由 cmd.exe /c（cwd=os.tmpdir()）等待原进程退出、执行 NSIS /S /D=<installDir> 并重启新版
 */

export const MAC_READONLY_MESSAGE =
	"当前应用运行在只读目录或磁盘镜像（.dmg）中，无法原地更新。请先将 neko harness 拖入「应用程序」等可写目录后重试。";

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
		throw new Error(MAC_READONLY_MESSAGE);
	}
	try {
		await checkAccess(appPath, fsConstants.W_OK);
		await checkAccess(dirname(appPath), fsConstants.W_OK);
	} catch {
		throw new Error(MAC_READONLY_MESSAGE);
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
		"set -eu",
		`TARGET_PID=${input.pid}`,
		`APP_PATH=${shellQuote(input.appPath)}`,
		`NEW_APP=${shellQuote(input.extractedAppPath)}`,
		`BACKUP_APP=${shellQuote(backupPath)}`,
		`TEMP_DIR=${shellQuote(input.tempDir)}`,
		"WAIT_COUNT=0",
		'while kill -0 "$TARGET_PID" 2>/dev/null; do',
		"  WAIT_COUNT=$((WAIT_COUNT + 1))",
		'  if [ "$WAIT_COUNT" -ge 120 ]; then break; fi',
		"  sleep 0.5",
		"done",
		'rm -rf "$BACKUP_APP"',
		'mv "$APP_PATH" "$BACKUP_APP"',
		'if ! mv "$NEW_APP" "$APP_PATH"; then',
		'  mv "$BACKUP_APP" "$APP_PATH" 2>/dev/null || true',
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
		throw new Error("更新包归档损坏：未找到 .app 应用目录");
	}
	const extractedAppPath = join(extractDir, appEntry);
	const macOsDir = join(extractedAppPath, "Contents", "MacOS");
	const binaries = await readdir(macOsDir).catch(() => []);
	if (binaries.length === 0) {
		throw new Error("更新包归档损坏：缺少 Contents/MacOS 主可执行文件");
	}
	const firstBin = join(macOsDir, binaries[0]!);
	const binStat = await stat(firstBin);
	if (!binStat.isFile()) {
		throw new Error("更新包归档损坏：Contents/MacOS 主可执行文件无效");
	}
	await execFileAsync("/usr/bin/xattr", ["-cr", extractedAppPath], { timeout: 30_000 }).catch(() => {});
	return extractedAppPath;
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
	child.unref();
}

export function buildWindowsNsisUpdateScript(input: {
	readonly pid: number;
	readonly installerPath: string;
	readonly installDir: string;
	readonly exePath: string;
	readonly scriptPath: string;
}): string {
	// NSIS 约定：/D=<installDir> 必须是最后一个参数且路径不能加引号。
	const cleanInstallDir = input.installDir.replace(/[\\/]+$/, "");
	return [
		"@echo off",
		"setlocal",
		`set "TARGET_PID=${input.pid}"`,
		"set /a TRIES=0",
		":wait_loop",
		'tasklist /FI "PID eq %TARGET_PID%" 2>NUL | find /I "%TARGET_PID%" >NUL',
		"if errorlevel 1 goto run_installer",
		"set /a TRIES+=1",
		"if %TRIES% GEQ 120 goto run_installer",
		"ping -n 2 127.0.0.1 >NUL",
		"goto wait_loop",
		":run_installer",
		`"${input.installerPath}" /S /D=${cleanInstallDir}`,
		"set EXIT_CODE=%ERRORLEVEL%",
		`if "%EXIT_CODE%"=="0" start "" "${input.exePath}"`,
		`del /F /Q "${input.installerPath}" >NUL 2>&1`,
		`del /F /Q "${input.scriptPath}" >NUL 2>&1`,
		"exit /b %EXIT_CODE%",
		"",
	].join("\r\n");
}

export async function launchWindowsNsisUpdate(input: {
	readonly version: string;
	readonly pid: number;
	readonly installerPath: string;
	readonly exePath: string;
	readonly tempDir?: string;
}): Promise<{ readonly scriptPath: string }> {
	const dir = input.tempDir ?? tmpdir();
	const installDir = dirname(input.exePath);
	// 确认安装器与临时脚本都不在安装目录内，避免 Windows 锁文件阻止 NSIS 覆盖。
	const normalizedInstall = installDir.toLowerCase().endsWith(sep)
		? installDir.toLowerCase()
		: `${installDir.toLowerCase()}${sep}`;
	if (dir.toLowerCase().startsWith(normalizedInstall)) {
		throw new Error("Temporary update directory must be outside the application install directory");
	}
	const scriptPath = join(dir, `neko-harness-${input.version}-updater-${randomUUID().slice(0, 8)}.cmd`);
	const content = buildWindowsNsisUpdateScript({
		pid: input.pid,
		installerPath: input.installerPath,
		installDir,
		exePath: input.exePath,
		scriptPath,
	});
	await writeFile(scriptPath, content, "utf8");
	const comspec = process.env.ComSpec || "cmd.exe";
	const child = spawn(comspec, ["/c", scriptPath], {
		cwd: dir,
		detached: true,
		windowsHide: true,
		stdio: "ignore",
	});
	child.unref();
	return { scriptPath };
}
