import type { NekoSkillInfo } from "@neko-harness/core";
import { PERMISSION_MODES } from "@neko-harness/core/permissions";
import { getT } from "./i18n/index.ts";
import { PERMISSION_MODE_TEXT, permissionModeQuery } from "./permission-ui.ts";

export const isCommandQuery = (text: string): boolean => /^\/[^\s]*$/.test(text);

/** Whether the suggestion menu applies: a command name, or the mode argument of `/permission`. */
export const isCommandMenuQuery = (text: string): boolean => isCommandQuery(text) || permissionModeQuery(text) !== null;

export interface CommandSuggestion {
	readonly key: string;
	readonly label: string;
	readonly description: string;
	readonly badge?: string;
}

/** `plan`: the gateway supports plan mode; without it `/plan` is not offered. */
export function commandSuggestions(
	text: string,
	skills: readonly NekoSkillInfo[],
	options: { plan?: boolean; permissions?: boolean } = {},
): CommandSuggestion[] {
	const t = getT();
	const modeQuery = options.permissions !== false ? permissionModeQuery(text) : null;
	if (modeQuery !== null) {
		return PERMISSION_MODES.filter((mode) => mode.startsWith(modeQuery.toLowerCase())).map((mode) => ({
			key: `permission:${mode}`,
			label: `/permission ${mode}`,
			description: t(PERMISSION_MODE_TEXT[mode].description),
		}));
	}
	const query = isCommandQuery(text) ? text : "/";
	return [
		{ key: "compact", label: "/compact", description: t("command.compact") },
		...(options.plan === true ? [{ key: "plan", label: "/plan", description: t("command.plan") }] : []),
		...(options.permissions !== false
			? [{ key: "permission", label: "/permission", description: t("command.permission") }]
			: []),
		...skills.map((skill) => ({
			key: `skill:${skill.name}`,
			label: `/skill:${skill.name}`,
			description: skill.description,
			...(skill.level === "builtin" ? { badge: t("command.builtin") } : {}),
		})),
	].filter((item) => item.label.startsWith(query));
}
