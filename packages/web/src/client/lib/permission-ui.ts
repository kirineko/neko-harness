import { isPermissionMode, type PermissionMode } from "@neko-harness/core/permissions";
import type { PlainKey } from "./i18n/index.ts";

export const PERMISSION_MODE_TEXT: Record<
	PermissionMode,
	{ readonly short: PlainKey; readonly label: PlainKey; readonly description: PlainKey }
> = {
	yolo: {
		short: "permission.mode.yolo.short",
		label: "permission.mode.yolo.label",
		description: "permission.mode.yolo.description",
	},
	"auto-edit": {
		short: "permission.mode.auto-edit.short",
		label: "permission.mode.auto-edit.label",
		description: "permission.mode.auto-edit.description",
	},
	ask: {
		short: "permission.mode.ask.short",
		label: "permission.mode.ask.label",
		description: "permission.mode.ask.description",
	},
};

/**
 * Matches `/permission` (complete word only, never `/perm`) or `/permission <one word>`.
 * Returns `null` when the input is not such a command, so a message that merely starts with `/permission` followed
 * by several words (or lines) is sent as ordinary text. A single word is always treated as a mode argument, so a typo
 * like `/permission ak` shows the usage hint instead of reaching the model.
 */
export function permissionCommandArgs(text: string): string | null {
	const trimmed = text.trim();
	if (trimmed === "/permission") return "";
	return /^\/permission[ \t]+(\S+)$/.exec(trimmed)?.[1] ?? null;
}

/** Matches `/permission <partial mode>` while the user is still choosing a mode; returns the partial word. */
export function permissionModeQuery(text: string): string | null {
	return /^\/permission[ \t]+(\S*)$/.exec(text)?.[1] ?? null;
}

export function parsePermissionCommandMode(args: string): PermissionMode | null {
	const normalized = args.trim().toLowerCase();
	return isPermissionMode(normalized) ? normalized : null;
}
