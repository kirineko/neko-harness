import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { access, chmod, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { promisify } from "node:util";
import { DesktopUpdateError } from "./updater-errors.ts";

const execFileAsync = promisify(execFile);

/**
 * 跨平台无商业证书原地更新安装与重启辅助：
 * - macOS：检测只读挂载卷（/Volumes/）与可写权限、解压 .app.tar.gz、xattr -cr、独立 /bin/sh 脚本替换并 open -n 重启
 * - Windows：生成位于 os.tmpdir() 的独立 .cmd 脚本，由 cmd.exe /c（cwd=os.tmpdir()）等待原进程退出、执行 NSIS /S /D=<installDir> 并重启新版
 */

export const MAC_READONLY_MESSAGE = "The app runs from a read-only location or disk image and cannot update in place";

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

/** 传给 Windows 更新脚本的环境变量名；路径经环境变量（UTF-16）传递，脚本本身只含 ASCII。 */
export const WINDOWS_UPDATE_ENV = {
	pid: "NEKO_UPDATE_PID",
	installer: "NEKO_UPDATE_INSTALLER",
	installDir: "NEKO_UPDATE_INSTALL_DIR",
	exe: "NEKO_UPDATE_EXE",
} as const;

/**
 * cmd.exe 按 OEM 代码页读取批处理文件，脚本里出现非 ASCII 路径（如中文用户名下的 %TEMP%）会被解码错。
 * 因此脚本只含 ASCII，路径全部经环境变量传入，并用延迟展开（!VAR!）引用，避免 & ( ) % 等字符被 cmd 再次解析。
 */
export function buildWindowsNsisUpdateScript(): string {
	const sys = "%SystemRoot%\\System32";
	return [
		"@echo off",
		"setlocal EnableExtensions EnableDelayedExpansion",
		"set /a TRIES=0",
		":wait_loop",
		// 管道两侧在未开启延迟展开的子 cmd 里执行，只能用 %VAR%；PID 只有数字，百分号展开是安全的。
		`"${sys}\\tasklist.exe" /FI "PID eq %${WINDOWS_UPDATE_ENV.pid}%" /NH 2>NUL | "${sys}\\find.exe" "%${WINDOWS_UPDATE_ENV.pid}%" >NUL`,
		"if errorlevel 1 goto run_installer",
		"set /a TRIES+=1",
		// 原进程迟迟不退出时放弃安装：此时它仍持有安装目录内的文件锁，NSIS 覆盖必然失败。
		"if !TRIES! GEQ 120 goto cleanup",
		`"${sys}\\ping.exe" -n 2 127.0.0.1 >NUL`,
		"goto wait_loop",
		":run_installer",
		// NSIS 约定：/D= 必须是最后一个参数且不能加引号。
		`"!${WINDOWS_UPDATE_ENV.installer}!" /S /D=!${WINDOWS_UPDATE_ENV.installDir}!`,
		// 安装失败时旧版本仍在原位，同样重新拉起，避免用户停在没有窗口的状态。
		`start "" "!${WINDOWS_UPDATE_ENV.exe}!"`,
		":cleanup",
		`del /F /Q "!${WINDOWS_UPDATE_ENV.installer}!" >NUL 2>&1`,
		"endlocal",
		'(goto) 2>NUL & del /F /Q "%~f0"',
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
	await writeFile(scriptPath, buildWindowsNsisUpdateScript(), "ascii");
	const comspec = process.env.ComSpec || "cmd.exe";
	const child = spawn(comspec, ["/d", "/c", scriptPath], {
		cwd: dir,
		detached: true,
		windowsHide: true,
		stdio: "ignore",
		env: {
			...process.env,
			[WINDOWS_UPDATE_ENV.pid]: String(input.pid),
			[WINDOWS_UPDATE_ENV.installer]: input.installerPath,
			[WINDOWS_UPDATE_ENV.installDir]: installDir.replace(/[\\/]+$/, ""),
			[WINDOWS_UPDATE_ENV.exe]: input.exePath,
		},
	});
	child.unref();
	return { scriptPath };
}
