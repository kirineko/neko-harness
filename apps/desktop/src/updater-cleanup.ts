import { existsSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WINDOWS_BACKUP_PREFIX, WINDOWS_STAGING_PREFIX } from "./updater-apply.ts";

/**
 * 桌面更新残留清理：
 * - cleanupStaleUpdateTempFiles：启动后后台异步扫描系统临时目录，删除超过 24 小时的孤立更新目录、临时脚本、替换器与安装包
 * - cleanupCompletedWindowsUpdate：Windows 启动后立即后台清理已完成原子切换留下的旁路备份/暂存目录与旧替换器
 */

export const STALE_UPDATE_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_CLEANUP_SCAN_ENTRIES = 512;

const UPDATER_TEMP_DIR_OR_HELPER = /^neko-harness-\d+\.\d+\.\d+-updater-[A-Za-z0-9._-]+(?:\.(?:cmd|exe))?$/;
const WINDOWS_UPDATE_ARTIFACT = /^neko-harness_\d+\.\d+\.\d+_(?:x64|arm64)(?:-setup\.exe|\.win\.tar\.gz)$/;
const WINDOWS_UPDATER_HELPER_EXE = /^neko-harness-\d+\.\d+\.\d+-updater-[A-Za-z0-9._-]+\.exe$/;

export function isDesktopUpdaterTempName(name: string): boolean {
	return UPDATER_TEMP_DIR_OR_HELPER.test(name) || WINDOWS_UPDATE_ARTIFACT.test(name);
}

export async function cleanupStaleUpdateTempFiles(
	options: {
		readonly tempDir?: string;
		readonly now?: number;
		readonly maxAgeMs?: number;
		readonly maxEntries?: number;
	} = {},
): Promise<string[]> {
	const dir = options.tempDir ?? tmpdir();
	const now = options.now ?? Date.now();
	const maxAgeMs = options.maxAgeMs ?? STALE_UPDATE_AGE_MS;
	const maxEntries = options.maxEntries ?? MAX_CLEANUP_SCAN_ENTRIES;
	const removed: string[] = [];

	let names: string[];
	try {
		names = await readdir(dir);
	} catch {
		return removed;
	}

	const limit = Math.min(names.length, maxEntries);
	for (let i = 0; i < limit; i++) {
		const name = names[i];
		if (!name || !isDesktopUpdaterTempName(name)) continue;
		const target = join(dir, name);
		try {
			const info = await stat(target);
			const referenceTime = info.birthtimeMs > 0 && info.birthtimeMs <= info.mtimeMs ? info.birthtimeMs : info.mtimeMs;
			if (now - referenceTime <= maxAgeMs) continue;
			await rm(target, { recursive: true, force: true });
			removed.push(name);
		} catch {
			// 清理失败静默忽略，绝不影响启动。
		}
	}
	return removed;
}

export async function cleanupCompletedWindowsUpdate(options: {
	readonly installDir: string;
	readonly tempDir?: string;
	readonly maxEntries?: number;
}): Promise<string[]> {
	const removed: string[] = [];
	const parentDir = dirname(options.installDir);
	const maxEntries = options.maxEntries ?? MAX_CLEANUP_SCAN_ENTRIES;

	if (parentDir && parentDir !== options.installDir && existsSync(parentDir)) {
		try {
			const siblingNames = await readdir(parentDir);
			const limit = Math.min(siblingNames.length, maxEntries);
			for (let i = 0; i < limit; i++) {
				const name = siblingNames[i];
				if (!name) continue;
				if (!name.startsWith(WINDOWS_BACKUP_PREFIX) && !name.startsWith(WINDOWS_STAGING_PREFIX)) continue;
				const target = join(parentDir, name);
				try {
					await rm(target, { recursive: true, force: true });
					removed.push(name);
				} catch {
					// 仍被占用则留待下次启动清理。
				}
			}
		} catch {
			// 忽略父目录不可读。
		}
	}

	const dir = options.tempDir ?? tmpdir();
	if (existsSync(dir)) {
		try {
			const tempNames = await readdir(dir);
			const limit = Math.min(tempNames.length, maxEntries);
			for (let i = 0; i < limit; i++) {
				const name = tempNames[i];
				if (!name || !WINDOWS_UPDATER_HELPER_EXE.test(name)) continue;
				const target = join(dir, name);
				try {
					await rm(target, { force: true });
					removed.push(name);
				} catch {
					// 替换器尚未完全退出时忽略。
				}
			}
		} catch {
			// 忽略临时目录不可读。
		}
	}

	return removed;
}
