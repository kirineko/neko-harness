/**
 * Browser-safe permission modes, rule grammar, limits, risk metadata and approval view types.
 * Exported as `@neko-harness/core/permissions` for shared use across core, gateway, Web and TUI.
 */

export const PERMISSION_MODES = ["ask", "auto-edit", "yolo"] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const DEFAULT_PERMISSION_MODE: PermissionMode = "yolo";

export const APPROVAL_DECISIONS = ["allow_once", "allow_session", "allow_always", "deny"] as const;

export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export const APPROVAL_RISKS = [
	"outside_workspace",
	"protected_path",
	"destructive_command",
	"mcp_destructive",
	"sensitive_app",
] as const;

export type ApprovalRisk = (typeof APPROVAL_RISKS)[number];

export const PERMISSION_RULE_TOOLS = ["bash", "job", "edit", "write", "mcp"] as const;

export type PermissionRuleTool = (typeof PERMISSION_RULE_TOOLS)[number];

export type PermissionRuleListKind = "allow" | "deny";
export type PermissionSettingsSource = "saved" | "config" | "default";
export type SessionPermissionSource = "session" | PermissionSettingsSource;

export const PERMISSION_LIMITS = {
	maxRuleChars: 256,
	maxGlobalRulesPerList: 200,
	maxSessionRules: 100,
	maxReasonChars: 500,
	maxSummaryChars: 240,
	maxPreviewChars: 16_384,
	maxCommandChars: 32_768,
	maxRecentSettled: 50,
} as const;

export type PermissionSettings = {
	readonly defaultMode?: PermissionMode;
	readonly allow?: readonly string[];
	readonly deny?: readonly string[];
};

export type EffectivePermissionSettings = {
	defaultMode: PermissionMode;
	allow: string[];
	deny: string[];
};

export type SavedPermissionSettings = {
	defaultMode: PermissionMode | null;
	allow: string[] | null;
	deny: string[] | null;
};

export type PermissionSettingsState = {
	effective: EffectivePermissionSettings;
	saved: SavedPermissionSettings;
	config: PermissionSettings;
	source: PermissionSettingsSource;
};

export type SessionPermissionView = {
	mode: PermissionMode;
	source: SessionPermissionSource;
	sessionRules: string[];
};

export type ApprovalPreview =
	| {
			readonly kind: "bash";
			readonly command: string;
			readonly cwd: string;
			readonly timeout: number | null;
	  }
	| {
			readonly kind: "job";
			readonly command: string;
			readonly cwd: string;
			readonly title: string | null;
			readonly timeout: number | null;
	  }
	| {
			readonly kind: "edit";
			readonly path: string;
			readonly resolvedPath: string;
			readonly diff: string;
			readonly truncated: boolean;
	  }
	| {
			readonly kind: "write";
			readonly path: string;
			readonly resolvedPath: string;
			readonly contentPreview: string;
			readonly bytes: number;
			readonly lines: number;
			readonly overwrite: boolean;
			readonly truncated: boolean;
	  }
	| {
			readonly kind: "mcp";
			readonly server: string;
			readonly tool: string;
			readonly argsJson: string;
			readonly truncated: boolean;
	  }
	| {
			readonly kind: "computer_app";
			readonly appId: string;
			readonly displayId: string;
			readonly appName: string;
			readonly sensitive: boolean;
	  };

export type ParsedPermissionRule =
	| { readonly tool: "bash" | "job"; readonly pattern: string; readonly raw: string }
	| { readonly tool: "edit" | "write"; readonly scope: string; readonly raw: string }
	| { readonly tool: "mcp"; readonly server: string; readonly toolPattern: string; readonly raw: string };

/** Quick-insert deny presets surfaced in Web/TUI permission settings. */
export const PRESET_DENY_RULES = [
	{ id: "protected_env", rule: "write(**/.env*)" },
	{ id: "edit_env", rule: "edit(**/.env*)" },
	{ id: "git_force_push", rule: "bash(git push --force *)" },
	{ id: "rm_rf", rule: "bash(rm -rf *)" },
] as const;

export function isPermissionMode(value: unknown): value is PermissionMode {
	return typeof value === "string" && (PERMISSION_MODES as readonly string[]).includes(value);
}

export function parsePermissionMode(value: unknown): PermissionMode {
	if (!isPermissionMode(value)) {
		throw new Error(`Permission mode must be one of ${PERMISSION_MODES.map((m) => `"${m}"`).join(", ")}.`);
	}
	return value;
}

const MCP_NAME_RE = /^[A-Za-z0-9._-]+$/;
const MCP_TOOL_RE = /^(\*|[A-Za-z0-9._:*?-]+)$/;

/**
 * Parse and normalize a permission rule string:
 * - `bash(<pattern>)` / `job(<pattern>)`
 * - `edit(<scope>)` / `write(<scope>)` (or shorthand `edit` / `write` -> `edit(workspace)`)
 * - `mcp(<server>:<tool>)` (tool may be `*`)
 */
export function parsePermissionRule(input: string): ParsedPermissionRule {
	if (typeof input !== "string") throw new Error("Permission rule must be a string.");
	const trimmed = input.trim();
	if (!trimmed) throw new Error("Permission rule cannot be empty.");
	if (trimmed.length > PERMISSION_LIMITS.maxRuleChars) {
		throw new Error(`Permission rule cannot exceed ${PERMISSION_LIMITS.maxRuleChars} characters.`);
	}
	if (/[\r\n\0]/.test(trimmed)) {
		throw new Error("Permission rule cannot contain newlines or control characters.");
	}
	if (trimmed === "edit" || trimmed === "write") {
		return { tool: trimmed, scope: "workspace", raw: `${trimmed}(workspace)` };
	}
	const match = /^([a-z]+)\((.+)\)$/.exec(trimmed);
	if (!match) {
		throw new Error(
			"Invalid permission rule syntax. Use bash(<pattern>), job(<pattern>), edit(<scope>), write(<scope>), or mcp(<server>:<tool>).",
		);
	}
	const tool = match[1] as string;
	const inner = (match[2] as string).trim();
	if (!inner) throw new Error(`Permission rule "${tool}(...)" requires a non-empty pattern.`);
	if (tool === "bash" || tool === "job") {
		const normalized = inner.replace(/\s+/g, " ");
		const tokens = normalized.split(" ").filter(Boolean);
		if (tokens.length === 0 || tokens.every((t) => t === "*")) {
			throw new Error(`Overly broad "${tool}(*)" is not allowed; specify a command prefix or switch to yolo mode.`);
		}
		return { tool, pattern: normalized, raw: `${tool}(${normalized})` };
	}
	if (tool === "edit" || tool === "write") {
		const normalized = inner.replace(/\\/g, "/");
		return { tool, scope: normalized, raw: `${tool}(${normalized})` };
	}
	if (tool === "mcp") {
		const colon = inner.indexOf(":");
		if (colon <= 0 || colon === inner.length - 1) {
			throw new Error('MCP rule must use "mcp(<server>:<tool>)" or "mcp(<server>:*)".');
		}
		const server = inner.slice(0, colon).trim();
		const toolPattern = inner.slice(colon + 1).trim();
		if (!MCP_NAME_RE.test(server) || !MCP_TOOL_RE.test(toolPattern)) {
			throw new Error('MCP rule contains invalid characters; use "mcp(<server>:<tool>)".');
		}
		return { tool: "mcp", server, toolPattern, raw: `mcp(${server}:${toolPattern})` };
	}
	throw new Error(`Unknown permission rule tool "${tool}". Expected one of ${PERMISSION_RULE_TOOLS.join(", ")}.`);
}

export function normalizeRuleList(
	rules: readonly string[],
	limit: number = PERMISSION_LIMITS.maxGlobalRulesPerList,
): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const raw of rules) {
		const normalized = parsePermissionRule(raw).raw;
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		out.push(normalized);
		if (out.length > limit) throw new Error(`Too many permission rules (maximum ${limit}).`);
	}
	return out;
}

export function parsePermissionSettings(raw: unknown): PermissionSettings {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error('"permissions" must be an object.');
	}
	const record = raw as Record<string, unknown>;
	const out: { defaultMode?: PermissionMode; allow?: string[]; deny?: string[] } = {};
	if (record.defaultMode !== undefined) out.defaultMode = parsePermissionMode(record.defaultMode);
	if (record.allow !== undefined) {
		if (!Array.isArray(record.allow) || !record.allow.every((x) => typeof x === "string")) {
			throw new Error('"permissions.allow" must be an array of rule strings.');
		}
		out.allow = normalizeRuleList(record.allow, PERMISSION_LIMITS.maxGlobalRulesPerList);
	}
	if (record.deny !== undefined) {
		if (!Array.isArray(record.deny) || !record.deny.every((x) => typeof x === "string")) {
			throw new Error('"permissions.deny" must be an array of rule strings.');
		}
		out.deny = normalizeRuleList(record.deny, PERMISSION_LIMITS.maxGlobalRulesPerList);
	}
	return out;
}

export function emptySavedPermissionSettings(): SavedPermissionSettings {
	return { defaultMode: null, allow: null, deny: null };
}

export function resolvePermissionSettings(
	saved: SavedPermissionSettings | undefined,
	config: PermissionSettings | undefined,
): PermissionSettingsState {
	const safeSaved: SavedPermissionSettings = {
		defaultMode: saved?.defaultMode && isPermissionMode(saved.defaultMode) ? saved.defaultMode : null,
		allow: saved?.allow ? [...saved.allow] : null,
		deny: saved?.deny ? [...saved.deny] : null,
	};
	const safeConfig: PermissionSettings = {
		...(config?.defaultMode ? { defaultMode: config.defaultMode } : {}),
		...(config?.allow ? { allow: [...config.allow] } : {}),
		...(config?.deny ? { deny: [...config.deny] } : {}),
	};
	const hasSaved = safeSaved.defaultMode !== null || safeSaved.allow !== null || safeSaved.deny !== null;
	const hasConfig =
		safeConfig.defaultMode !== undefined || safeConfig.allow !== undefined || safeConfig.deny !== undefined;
	const source: PermissionSettingsSource = hasSaved ? "saved" : hasConfig ? "config" : "default";
	const effective: EffectivePermissionSettings = {
		defaultMode: safeSaved.defaultMode ?? safeConfig.defaultMode ?? DEFAULT_PERMISSION_MODE,
		allow: [...(safeSaved.allow ?? safeConfig.allow ?? [])],
		deny: [...(safeSaved.deny ?? safeConfig.deny ?? [])],
	};
	return { effective, saved: safeSaved, config: safeConfig, source };
}

// Linear O(g*t) path glob matcher (`*`, `**`, `**/`, `?`) over `/`-normalized paths.
// Uses bounded dynamic programming rather than regex backtracking so multi-`*` user rules cannot ReDoS.
export function matchGlob(glob: string, text: string): boolean {
	const g = glob
		.replace(/\\/g, "/")
		.replace(/^\.\//, "")
		.replace(/\*{3,}/g, "**");
	const gLen = g.length;
	const tLen = text.length;
	const width = tLen + 1;
	// 0 = unvisited, 1 = false, 2 = true
	const memo = new Uint8Array((gLen + 1) * width);

	const solve = (gi: number, ti: number): boolean => {
		if (gi === gLen) return ti === tLen;
		const key = gi * width + ti;
		const cached = memo[key];
		if (cached !== 0) return cached === 2;
		let matched = false;
		const ch = g[gi] as string;
		if (ch === "*") {
			if (g[gi + 1] === "*") {
				if (g[gi + 2] === "/") {
					// `**/` matches zero segments OR consumes up to and including the next `/`
					matched = solve(gi + 3, ti);
					if (!matched) {
						const slash = text.indexOf("/", ti);
						if (slash !== -1) matched = solve(gi, slash + 1);
					}
				} else {
					// `**` matches zero or more characters including `/`
					matched = solve(gi + 2, ti) || (ti < tLen && solve(gi, ti + 1));
				}
			} else {
				// `*` matches zero or more non-`/` characters
				matched = solve(gi + 1, ti) || (ti < tLen && text[ti] !== "/" && solve(gi, ti + 1));
			}
		} else if (ch === "?") {
			matched = ti < tLen && text[ti] !== "/" && solve(gi + 1, ti + 1);
		} else {
			matched = ti < tLen && ch === text[ti] && solve(gi + 1, ti + 1);
		}
		memo[key] = matched ? 2 : 1;
		return matched;
	};
	return solve(0, 0);
}

/** Match an `edit(...)` or `write(...)` rule scope against a workspace-relative (or absolute) path. */
export function matchPathRule(
	scope: string,
	target: { readonly relativePath: string | null; readonly resolvedPath: string; readonly insideWorkspace: boolean },
	options: { readonly isProtected: boolean; readonly forDeny: boolean },
): boolean {
	const normalizedScope = scope.replace(/\\/g, "/");
	if (normalizedScope === "workspace") {
		if (!target.insideWorkspace) return false;
		// For allow rules, `workspace` never swallows protected credential files; deny rules still match everything.
		return options.forDeny || !options.isProtected;
	}
	if (normalizedScope === "*") {
		return options.forDeny || (!options.isProtected && target.insideWorkspace);
	}
	const resolvedSlash = target.resolvedPath.replace(/\\/g, "/");
	const relSlash = target.relativePath?.replace(/\\/g, "/") ?? null;
	if (relSlash !== null && matchGlob(normalizedScope, relSlash)) return true;
	if (matchGlob(normalizedScope, resolvedSlash)) return true;
	return false;
}

export function matchMcpRule(
	rule: Extract<ParsedPermissionRule, { tool: "mcp" }>,
	server: string,
	tool: string,
	options: { readonly isDestructive: boolean; readonly forDeny: boolean },
): boolean {
	if (rule.server !== server) return false;
	if (isBroadRule(rule) && !options.forDeny && options.isDestructive) {
		// Broad wildcard MCP rules (e.g. `mcp(server:*)`, `mcp(server:delete_*)`) never auto-allow destructive tools.
		return false;
	}
	if (rule.toolPattern === "*") return true;
	return matchGlob(rule.toolPattern, tool);
}

/** Whether a rule pattern is a wildcard (broad) pattern rather than an exact single target. */
export function isBroadRule(rule: ParsedPermissionRule): boolean {
	if (rule.tool === "mcp") {
		return rule.toolPattern.includes("*") || rule.toolPattern.includes("?");
	}
	if ("scope" in rule) {
		return rule.scope === "workspace" || rule.scope.includes("*") || rule.scope.includes("?");
	}
	return rule.pattern.includes("*");
}

export function isHighRisk(risks: readonly ApprovalRisk[]): boolean {
	return risks.length > 0;
}

export function allowedDecisionsForApproval(
	preview: ApprovalPreview | undefined,
	risks: readonly ApprovalRisk[],
	suggestedRule: string | null,
): readonly ApprovalDecision[] {
	if (preview?.kind === "computer_app") {
		return preview.sensitive || risks.includes("sensitive_app")
			? ["allow_once", "allow_session", "deny"]
			: ["allow_once", "allow_session", "allow_always", "deny"];
	}
	return !isHighRisk(risks) && suggestedRule
		? ["allow_once", "allow_session", "allow_always", "deny"]
		: ["allow_once", "deny"];
}

export function clipApprovalText(text: string, limit: number): { text: string; truncated: boolean } {
	if (text.length <= limit) return { text, truncated: false };
	return { text: `${text.slice(0, Math.max(0, limit - 1))}…`, truncated: true };
}
