import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DESKTOP_THEMES, type DesktopThemeId } from "./window-chrome.ts";

/**
 * 窗口位置、尺寸与最大化状态的原子持久化（~/.neko/desktop-window.json），
 * 恢复时校验与当前可用显示器工作区交集，防止外接显示器断开后窗口落到屏外。
 */

export type WindowRect = {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
};

export type PersistedWindowState = {
	readonly x?: number;
	readonly y?: number;
	readonly width: number;
	readonly height: number;
	readonly maximized?: boolean;
	readonly theme?: DesktopThemeId;
};

export type WindowDefaults = {
	readonly width: number;
	readonly height: number;
	readonly minWidth: number;
	readonly minHeight: number;
};

export const DEFAULT_WINDOW_DIMENSIONS: WindowDefaults = {
	width: 1280,
	height: 840,
	minWidth: 900,
	minHeight: 600,
};

const MIN_VISIBLE_OVERLAP_W = 80;
const MIN_VISIBLE_OVERLAP_H = 60;

export function windowStatePath(nekoDir: string): string {
	return join(nekoDir, "desktop-window.json");
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

export function intersectsDisplayWorkArea(rect: WindowRect, workArea: WindowRect): boolean {
	const left = Math.max(rect.x, workArea.x);
	const right = Math.min(rect.x + rect.width, workArea.x + workArea.width);
	const top = Math.max(rect.y, workArea.y);
	const bottom = Math.min(rect.y + rect.height, workArea.y + workArea.height);
	return right - left >= MIN_VISIBLE_OVERLAP_W && bottom - top >= MIN_VISIBLE_OVERLAP_H;
}

export function resolveWindowBounds(
	saved: PersistedWindowState | null,
	workAreas: readonly WindowRect[],
	defaults: WindowDefaults = DEFAULT_WINDOW_DIMENSIONS,
): PersistedWindowState {
	if (saved === null) {
		return { width: defaults.width, height: defaults.height, maximized: false };
	}
	const width = Math.max(defaults.minWidth, Math.round(saved.width));
	const height = Math.max(defaults.minHeight, Math.round(saved.height));
	const maximized = saved.maximized === true;
	if (!isFiniteNumber(saved.x) || !isFiniteNumber(saved.y) || workAreas.length === 0) {
		return { width, height, maximized };
	}
	const candidate: WindowRect = {
		x: Math.round(saved.x),
		y: Math.round(saved.y),
		width,
		height,
	};
	const visible = workAreas.some((area) => intersectsDisplayWorkArea(candidate, area));
	if (!visible) {
		return { width: defaults.width, height: defaults.height, maximized: false };
	}
	return { ...candidate, maximized };
}

export async function readWindowState(filePath: string): Promise<PersistedWindowState | null> {
	try {
		const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
		if (typeof raw !== "object" || raw === null) return null;
		const obj = raw as Record<string, unknown>;
		if (!isFiniteNumber(obj.width) || !isFiniteNumber(obj.height)) return null;
		const theme =
			typeof obj.theme === "string" && (DESKTOP_THEMES as readonly string[]).includes(obj.theme)
				? (obj.theme as DesktopThemeId)
				: undefined;
		return {
			...(isFiniteNumber(obj.x) ? { x: obj.x } : {}),
			...(isFiniteNumber(obj.y) ? { y: obj.y } : {}),
			width: obj.width,
			height: obj.height,
			maximized: obj.maximized === true,
			...(theme !== undefined ? { theme } : {}),
		};
	} catch {
		return null;
	}
}

export async function writeWindowState(filePath: string, state: PersistedWindowState): Promise<void> {
	const dir = dirname(filePath);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const tempPath = join(dir, `.desktop-window.${randomUUID()}.tmp`);
	try {
		await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
		await rename(tempPath, filePath);
	} catch (error) {
		await rm(tempPath, { force: true }).catch(() => {});
		throw error;
	}
}
