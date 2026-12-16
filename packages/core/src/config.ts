import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { type CodemodeSettings, parseCodemodeSettings } from "./codemode-mode.ts";
import { type NekoComputerUseConfig, parseComputerUseConfig } from "./computer-use/types.ts";
import { type ContextSettings, mergeContextSettings, parseContextSettings } from "./context-settings.ts";
import { type PermissionSettings, parsePermissionSettings } from "./permissions.ts";
import type { NekoModelRef } from "./runtime.ts";
import { isSearchProvider, SEARCH_PROVIDERS, type SearchProviderId } from "./search-providers.ts";

export type NekoTheme = "light" | "dark" | "auto";

/** Skill market settings. */
export type NekoSkillsConfig = {
	/** Base URL of the skill market API; defaults to the official market. */
	readonly marketUrl?: string;
};

/** Web search settings. */
export type NekoWebSearchConfig = {
	/** Initial search provider, used until the user saves a choice; defaults to "tavily". */
	readonly provider?: SearchProviderId;
};

/** Gateway listen addresses, consumed by the gateway change (v1 core only carries them). */
export type NekoGatewayConfig = {
	readonly host?: string;
	readonly port?: number;
	/** Unix socket path for the TUI frontend; null disables the Unix transport. */
	readonly socketPath?: string | null;
};

/** Command shell settings; only read on Windows. */
export type NekoShellConfig = {
	/** Git for Windows `bash.exe` used by the bash tool, `job` and subagents; WSL's bash.exe is rejected. */
	readonly path?: string;
};

/** Resolved neko-harness configuration: every field optional, merged from defaults < file < CLI. */
export type NekoConfig = {
	readonly defaultModel?: NekoModelRef;
	readonly thinkingLevel?: ModelThinkingLevel;
	readonly storagePath?: string;
	readonly gateway?: NekoGatewayConfig;
	readonly theme?: NekoTheme;
	readonly skills?: NekoSkillsConfig;
	readonly webSearch?: NekoWebSearchConfig;
	/** Context management: compaction trigger and tool result pruning. Unset keeps the native behaviour. */
	readonly context?: ContextSettings;
	/** Codemode mode for new sessions: off (default), on or only. */
	readonly codemode?: CodemodeSettings;
	/** Global permission defaults and explicit allow/deny rules. */
	readonly permissions?: PermissionSettings;
	/** Global Computer Use settings (driver binary path); ignored in project-level configs. */
	readonly computerUse?: NekoComputerUseConfig;
	readonly shell?: NekoShellConfig;
	/** Tool rounds one run may take in new main sessions and their sub-agents; unset means no limit. */
	readonly maxTurns?: number;
};

export const DEFAULT_SKILL_MARKET_URL = "https://skill.kirineko.tech";

export const NEKO_CONFIG_BASENAME = "neko.config.json";

/** Defaults below CLI flags and config files: only what the code falls back to anyway. */
export const DEFAULT_NEKO_CONFIG: NekoConfig = {
	defaultModel: { provider: "deepseek", modelId: "deepseek-flash" },
	theme: "auto",
	thinkingLevel: "high",
};

/**
 * Walk from `startDir` (default `process.cwd()`) up to the filesystem root looking for
 * `neko.config.json`; fall back to `~/.neko/config.json`. Returns the file path, or
 * `undefined` when neither exists.
 */
export function findNekoConfigFile(startDir: string = process.cwd()): string | undefined {
	let dir = resolve(startDir);
	for (;;) {
		const candidate = join(dir, NEKO_CONFIG_BASENAME);
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	const fallback = join(homedir(), ".neko", NEKO_CONFIG_BASENAME);
	return existsSync(fallback) ? fallback : undefined;
}

/**
 * Load and validate the configuration. `$NAME` and `${NAME}` references in string values
 * are interpolated from `env` (default `process.env`); a reference to an unset variable
 * throws. A missing file yields `{}` so callers can merge with defaults.
 */
export function loadNekoConfig(startDir?: string, env: NodeJS.ProcessEnv = process.env): NekoConfig {
	const file = findNekoConfigFile(startDir);
	if (file === undefined) return {};
	const readAndParse = (target: string): NekoConfig => {
		let raw: string;
		try {
			raw = readFileSync(target, "utf8");
		} catch (error) {
			throw new Error(`neko config: cannot read ${target}: ${error instanceof Error ? error.message : String(error)}`);
		}
		return parseNekoConfig(raw, target, env);
	};
	const globalFile = resolve(join(homedir(), ".neko", NEKO_CONFIG_BASENAME));
	const parsed = readAndParse(file);
	if (resolve(file) === globalFile) return parsed;
	// Project-level `neko.config.json` cannot inject or override `permissions` or `computerUse` (global-only).
	const { permissions: _ignoredProjectPermissions, computerUse: _ignoredProjectComputerUse, ...projectConfig } = parsed;
	if (!existsSync(globalFile)) return projectConfig;
	// Only extract and validate `permissions` and `computerUse` from global config so unrelated errors in other global fields do not break project startup.
	let globalRaw: string;
	try {
		globalRaw = readFileSync(globalFile, "utf8");
	} catch {
		return projectConfig;
	}
	let globalJson: unknown;
	try {
		globalJson = JSON.parse(globalRaw);
	} catch {
		return projectConfig;
	}
	if (globalJson === null || typeof globalJson !== "object" || Array.isArray(globalJson)) return projectConfig;
	const globalObj = globalJson as Record<string, unknown>;
	const rawPermissions = globalObj.permissions;
	const rawComputerUse = globalObj.computerUse;
	let merged: NekoConfig = projectConfig;
	if (rawPermissions !== undefined) {
		try {
			merged = { ...merged, permissions: parsePermissionSettings(rawPermissions) };
		} catch (error) {
			throw new Error(`neko config: ${globalFile}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (rawComputerUse !== undefined) {
		try {
			const interpolated = interpolate(rawComputerUse, globalFile, env, false);
			merged = { ...merged, computerUse: parseComputerUseConfig(interpolated) };
		} catch (error) {
			throw new Error(
				error instanceof Error && error.message.startsWith("neko config:")
					? error.message
					: `neko config: ${globalFile}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	return merged;
}

/** Parse one config document (exported for tests). `source` labels error messages. */
export function parseNekoConfig(raw: string, source: string, env: NodeJS.ProcessEnv = process.env): NekoConfig {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		throw new Error(
			`neko config: ${source} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`neko config: ${source} must hold a JSON object.`);
	}
	const config = interpolate(parsed, source, env, true) as Record<string, unknown>;
	validate(config, source);
	return config as NekoConfig;
}

/**
 * Merge `overrides` onto `base` with `undefined` meaning "keep the base value"
 * (CLI flags > config file > defaults). `gateway` merges field by field.
 */
export function mergeNekoConfig(base: NekoConfig, overrides: NekoConfig): NekoConfig {
	return {
		...(base.defaultModel !== undefined || overrides.defaultModel !== undefined
			? { defaultModel: overrides.defaultModel ?? base.defaultModel }
			: {}),
		...(base.thinkingLevel !== undefined || overrides.thinkingLevel !== undefined
			? { thinkingLevel: overrides.thinkingLevel ?? base.thinkingLevel }
			: {}),
		...(base.storagePath !== undefined || overrides.storagePath !== undefined
			? { storagePath: overrides.storagePath ?? base.storagePath }
			: {}),
		...(base.theme !== undefined || overrides.theme !== undefined ? { theme: overrides.theme ?? base.theme } : {}),
		...(base.gateway !== undefined || overrides.gateway !== undefined
			? {
					gateway: mergeGateway(base.gateway, overrides.gateway),
				}
			: {}),
		...(base.skills !== undefined || overrides.skills !== undefined
			? { skills: { ...base.skills, ...overrides.skills } }
			: {}),
		...(base.webSearch !== undefined || overrides.webSearch !== undefined
			? { webSearch: { ...base.webSearch, ...overrides.webSearch } }
			: {}),
		...(base.context !== undefined || overrides.context !== undefined
			? { context: mergeContextSettings(base.context, overrides.context) }
			: {}),
		...(base.codemode !== undefined || overrides.codemode !== undefined
			? { codemode: { ...base.codemode, ...overrides.codemode } }
			: {}),
		...(base.permissions !== undefined || overrides.permissions !== undefined
			? { permissions: { ...base.permissions, ...overrides.permissions } }
			: {}),
		...(base.computerUse !== undefined || overrides.computerUse !== undefined
			? { computerUse: { ...base.computerUse, ...overrides.computerUse } }
			: {}),
		...(base.shell !== undefined || overrides.shell !== undefined
			? { shell: { ...base.shell, ...overrides.shell } }
			: {}),
		...(base.maxTurns !== undefined || overrides.maxTurns !== undefined
			? { maxTurns: overrides.maxTurns ?? base.maxTurns }
			: {}),
	};
}

function mergeGateway(
	base: NekoGatewayConfig | undefined,
	overrides: NekoGatewayConfig | undefined,
): NekoGatewayConfig | undefined {
	if (overrides === undefined) return base;
	if (base === undefined) return overrides;
	return {
		...(base.host !== undefined || overrides.host !== undefined ? { host: overrides.host ?? base.host } : {}),
		...(base.port !== undefined || overrides.port !== undefined ? { port: overrides.port ?? base.port } : {}),
		// null 是显式禁用 Unix 传输的取值，不能被 ?? 吞掉。
		...(base.socketPath !== undefined || overrides.socketPath !== undefined
			? { socketPath: overrides.socketPath !== undefined ? overrides.socketPath : base.socketPath }
			: {}),
	};
}

const ENV_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

function interpolate(value: unknown, source: string, env: NodeJS.ProcessEnv, isRoot = false): unknown {
	if (typeof value === "string") {
		return value.replace(ENV_REFERENCE, (whole: string, braced: string | undefined, bare: string | undefined) => {
			const name = braced ?? bare ?? whole;
			const replacement = env[name];
			if (replacement === undefined) {
				throw new Error(`neko config: ${source} references $${name}, but that environment variable is not set.`);
			}
			return replacement;
		});
	}
	if (Array.isArray(value)) return value.map((item) => interpolate(item, source, env, false));
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value)) {
			// Keep permission rules literal so `$HOME` / `$VAR` inside shell patterns are not rewritten or rejected.
			out[key] = isRoot && key === "permissions" ? item : interpolate(item, source, env, false);
		}
		return out;
	}
	return value;
}

function validate(config: Record<string, unknown>, source: string): void {
	const model = config.defaultModel;
	if (model !== undefined) {
		if (typeof model !== "object" || model === null) {
			throw new Error(`neko config: ${source}: "defaultModel" must be an object with provider and modelId.`);
		}
		const { provider, modelId } = model as Record<string, unknown>;
		if (typeof provider !== "string" || typeof modelId !== "string" || provider === "" || modelId === "") {
			throw new Error(`neko config: ${source}: "defaultModel" needs non-empty string provider and modelId.`);
		}
	}
	const level = config.thinkingLevel;
	if (level !== undefined && typeof level !== "string") {
		throw new Error(`neko config: ${source}: "thinkingLevel" must be a string.`);
	}
	const maxTurns = config.maxTurns;
	if (maxTurns !== undefined && !(Number.isSafeInteger(maxTurns) && (maxTurns as number) >= 1)) {
		throw new Error(`neko config: ${source}: "maxTurns" must be an integer of 1 or more.`);
	}
	const storagePath = config.storagePath;
	if (storagePath !== undefined && typeof storagePath !== "string") {
		throw new Error(`neko config: ${source}: "storagePath" must be a string.`);
	}
	const gateway = config.gateway;
	if (gateway !== undefined) {
		if (typeof gateway !== "object" || gateway === null) {
			throw new Error(`neko config: ${source}: "gateway" must be an object.`);
		}
		const { host, port, socketPath } = gateway as Record<string, unknown>;
		if (host !== undefined && typeof host !== "string") {
			throw new Error(`neko config: ${source}: "gateway.host" must be a string.`);
		}
		if (port !== undefined && (!Number.isInteger(port) || (port as number) < 0 || (port as number) > 65535)) {
			throw new Error(`neko config: ${source}: "gateway.port" must be an integer between 0 and 65535.`);
		}
		if (socketPath !== undefined && socketPath !== null && typeof socketPath !== "string") {
			throw new Error(`neko config: ${source}: "gateway.socketPath" must be a string or null.`);
		}
	}
	const theme = config.theme;
	if (theme !== undefined && theme !== "light" && theme !== "dark" && theme !== "auto") {
		throw new Error(`neko config: ${source}: "theme" must be "light", "dark", or "auto".`);
	}
	const skills = config.skills;
	if (skills !== undefined) {
		if (typeof skills !== "object" || skills === null) {
			throw new Error(`neko config: ${source}: "skills" must be an object.`);
		}
		const { marketUrl } = skills as Record<string, unknown>;
		if (marketUrl !== undefined && typeof marketUrl !== "string") {
			throw new Error(`neko config: ${source}: "skills.marketUrl" must be a string.`);
		}
	}
	const shell = config.shell;
	if (shell !== undefined) {
		if (typeof shell !== "object" || shell === null || Array.isArray(shell)) {
			throw new Error(`neko config: ${source}: "shell" must be an object.`);
		}
		const { path } = shell as Record<string, unknown>;
		if (path !== undefined && typeof path !== "string") {
			throw new Error(`neko config: ${source}: "shell.path" must be a string.`);
		}
	}
	const webSearch = config.webSearch;
	if (webSearch !== undefined) {
		if (typeof webSearch !== "object" || webSearch === null || Array.isArray(webSearch)) {
			throw new Error(`neko config: ${source}: "webSearch" must be an object.`);
		}
		const { provider } = webSearch as Record<string, unknown>;
		if (provider !== undefined && !isSearchProvider(provider)) {
			throw new Error(
				`neko config: ${source}: "webSearch.provider" must be one of ${SEARCH_PROVIDERS.map((item) => `"${item}"`).join(", ")}.`,
			);
		}
	}
	if (config.context !== undefined) {
		try {
			parseContextSettings(config.context);
		} catch (error) {
			throw new Error(`neko config: ${source}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (config.codemode !== undefined) {
		try {
			parseCodemodeSettings(config.codemode);
		} catch (error) {
			throw new Error(`neko config: ${source}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (config.permissions !== undefined) {
		try {
			parsePermissionSettings(config.permissions);
		} catch (error) {
			throw new Error(`neko config: ${source}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (config.computerUse !== undefined) {
		try {
			parseComputerUseConfig(config.computerUse);
		} catch (error) {
			throw new Error(`neko config: ${source}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
}
