/**
 * The built-in tools each subagent base role starts with. Pure module (subpath `@neko-harness/core/subagent-tools`)
 * shared by role validation, subagent creation and the Web role editor, so no consumer repeats the lists.
 */
import { CODEMODE_NAME } from "./codemode-mode.ts";

export const SUBAGENT_BASES = ["explore", "plan", "coder"] as const;

export type SubagentBase = (typeof SUBAGENT_BASES)[number];

/** What every subagent may use to read; a role's `tools` can only narrow its base. */
export const SUBAGENT_READ_TOOLS: readonly string[] = [
	"read",
	"find_files",
	"search_text",
	"search_history",
	"read_history",
	"web_search",
	"web_extract",
	CODEMODE_NAME,
];

/**
 * Built-in tools by base role. Coders also receive every enabled MCP tool, which depends on the installation, so
 * only an explicit allowlist can name those.
 */
export const SUBAGENT_BASE_TOOLS: Record<SubagentBase, readonly string[]> = {
	explore: [...SUBAGENT_READ_TOOLS, "bash"],
	plan: SUBAGENT_READ_TOOLS,
	coder: [...SUBAGENT_READ_TOOLS, "bash", "edit", "write", "job"],
};
