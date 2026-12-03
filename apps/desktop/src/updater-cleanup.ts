import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 启动后后台异步清理系统临时目录中超过 24 小时的残留桌面更新目录、临时脚本与 Windows 安装包。
 */

export const STALE_UPDATE_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_CLEANUP_SCAN_ENTRIES = 512;

const UPDATER_TEMP_DIR_OR_SCRIPT = /^neko-harness-\d+\.\d+\.\d+-updater-[A-Za-z0-9._-]+(?:\.cmd)?$/;
const WINDOWS_SETUP_ARTIFACT = /^neko-harness_\d+\.\d+\.\d+_(?:x64|arm64)-setup\.exe$/;

export function isDesktopUpdaterTempName(name: string): boolean {
	return UPDATER_TEMP_DIR_OR_SCRIPT.test(name) || WINDOWS_SETUP_ARTIFACT.test(name);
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
