/**
 * Pure-TS POSIX shell tokenizer & command classifier shared by Plan mode and general Tool Approvals.
 * Zero external or native dependencies; conservative by design (unknown syntax never auto-allows).
 */

export type ShellPolicyProfile = "plan" | "approval";

export type ShellSegment = {
	/** Original segment text as written. */
	readonly raw: string;
	/** Segment with quoted contents stripped (keeps quotes as empty markers) for redirect checks. */
	readonly bare: string;
	/** Unquoted word tokens (quotes removed, backslash escapes resolved). */
	readonly tokens: readonly string[];
	/** Leading `KEY=VALUE` environment assignments stripped before `program`. */
	readonly envPrefixes: readonly string[];
	/** Effective command program name (or empty when none). */
	readonly program: string;
	/** Effective arguments after `program`. */
	readonly args: readonly string[];
	/** Normalized command text (`program args...`) after stripping env prefixes. */
	readonly normalized: string;
};

export type ShellAnalysis = {
	readonly parseOk: boolean;
	readonly hasSubstitution: boolean;
	readonly hasBackground: boolean;
	readonly hasGrouping: boolean;
	readonly hasExpansion: boolean;
	readonly hasWriteRedirect: boolean;
	/** Inner command snippets found inside `$(...)`, backticks, or `<(...)`/`>(...)` (inspected by deny rules). */
	readonly substitutions: readonly string[];
	readonly segments: readonly ShellSegment[];
	readonly destructive: boolean;
	readonly destructiveReasons: readonly string[];
};

const ENV_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]*)=/;

/**
 * Only display/mode environment variables that cannot redirect binaries, load code, or alter git/loader hooks.
 * Variables like `PATH`, `LD_PRELOAD`, `DYLD_*`, `NODE_OPTIONS`, `GIT_EXTERNAL_DIFF`, `PYTHONPATH`, etc.
 * are intentionally excluded and will never be auto-allowed.
 */
const SAFE_ENV_PREFIX_NAMES = new Set([
	"NODE_ENV",
	"CI",
	"NO_COLOR",
	"FORCE_COLOR",
	"CLICOLOR",
	"CLICOLOR_FORCE",
	"TERM",
	"LANG",
	"LC_ALL",
	"LC_CTYPE",
	"TZ",
]);

function hasOnlySafeEnvPrefixes(envPrefixes: readonly string[]): boolean {
	for (const entry of envPrefixes) {
		const match = ENV_ASSIGN_RE.exec(entry);
		const name = match?.[1];
		if (!name || !SAFE_ENV_PREFIX_NAMES.has(name)) return false;
	}
	return true;
}

const COMMON_SAFE_PATTERNS: readonly RegExp[] = [
	/^\s*(cat|head|tail|nl|tac|rev|cut|tr|paste|column|fold|comm|wc|sort|uniq|diff|file|stat|du|df|tree)\b/,
	/^\s*(grep|egrep|fgrep|rg|fd|find|jq|bat|eza|ls|pwd|echo|printf|true|cd)\b/,
	/^\s*(basename|dirname|realpath|readlink|which|whereis|type|sha256sum|shasum|md5sum)\b/,
	/^\s*(uname|whoami|id|date|cal|uptime|ps|free)\b/,
	/^\s*env\s*$/,
	/^\s*printenv\b/,
	/^\s*sed\s+-n\b/,
	/^\s*awk\b/,
	/^\s*git\s+(status|log|diff|show|blame|rev-parse|describe|shortlog|grep|cat-file|merge-base|name-rev|reflog|show-ref|for-each-ref|ls-[\w-]+)\b/,
	/^\s*git\s+config\s+--get\b/,
	/^\s*git\s+stash\s+list\b/,
	/^\s*git\s+branch(\s+(-a|-r|-v|-vv|-l|--all|--remotes|--list|--show-current))*\s*$/,
	/^\s*git\s+remote(\s+(-v|show\b.*|get-url\b.*))?\s*$/,
	/^\s*npm\s+(list|ls|view|info|search|outdated|audit)\b/,
	/^\s*(bun|pnpm)\s+(pm\s+ls|list|ls|why|outdated|info|view)\b/,
	/^\s*yarn\s+(list|info|why|audit)\b/,
];

const PLAN_SAFE_PATTERNS: readonly RegExp[] = [
	...COMMON_SAFE_PATTERNS,
	/^\s*curl\b/,
	/^\s*wget\s+-O\s*-/,
	/^\s*(node|python3?|bun|deno)\s+(-v|--version)\s*$/,
];

/**
 * Approval-mode read-only allowlist:
 * - Excludes `curl` and `wget` (network exfiltration / SSRF risk)
 * - Excludes `cargo check` (`build.rs` / proc-macros) and `mypy` (plugin execution)
 * - Includes local zero-execution static checks (`tsc --noEmit`, `biome check`, `ruff check`, `go vet`)
 * - Includes read-only platform CLIs (`gh`, `docker`, `kubectl` read queries)
 */
const APPROVAL_SAFE_PATTERNS: readonly RegExp[] = [
	...COMMON_SAFE_PATTERNS,
	/^\s*git\s+tag(\s+(-l|--list)\b.*)?\s*$/,
	/^\s*(node|python3?|bun|deno|go|rustc|cargo|flutter|dart|git|gh|docker|kubectl)\s+(-v|-V|--version|version)\s*$/,
	// Read-only static checks / typecheckers (mutating flags rejected in `hasDangerousFlagsOrScripts`)
	/^\s*(?:npx\s+|pnpm\s+(?:exec\s+)?)?tsc\b(?=.*--noEmit\b)/,
	/^\s*(?:npx\s+|pnpm\s+(?:exec\s+)?)?biome\s+check\b/,
	/^\s*ruff\s+check\b/,
	/^\s*go\s+vet\b/,
	// Read-only platform CLIs
	/^\s*gh\s+(pr|issue|run|release)\s+(view|list|diff|status|checks)\b/,
	/^\s*gh\s+repo\s+view\b/,
	/^\s*docker\s+(ps|images|logs|inspect|stats|info|version)\b/,
	/^\s*kubectl\s+(get|describe|logs|explain|api-resources|cluster-info|version)\b/,
];

/**
 * Remove redirections that cannot write to a file: `2>&1`, `>&2`, `>/dev/null`, `2>/dev/null`, `&>/dev/null`.
 * Right-boundary assertions ensure tokens like `>&2foo` (which writes file `2foo`) are never stripped.
 */
const stripHarmlessRedirects = (text: string) =>
	text
		.replace(/(?:^|(?<=[\s;|&(]))[0-9]?>&(?:[0-9]|-)(?=$|[\s;|&)])/g, " ")
		.replace(/(?:^|(?<=[\s;|&(]))(?:[0-9]|&)?>>?\s*\/dev\/null(?=$|[\s;|&)])/g, " ");

function isVarStart(ch: string | undefined): boolean {
	if (!ch) return false;
	return /[A-Za-z_0-9@*?$!#{-]/.test(ch);
}

/**
 * Extract the body of a `$(...)` / `<(...)` / `>(...)` starting at `openParenIndex` (pointing at `(`).
 * Returns `{ body, endIndex }` (where `endIndex` points at the closing `)`), or `null` if unclosed.
 */
function readParenBody(command: string, openParenIndex: number): { body: string; endIndex: number } | null {
	let depth = 1;
	let quote: "'" | '"' | "$'" | null = null;
	for (let i = openParenIndex + 1; i < command.length; i++) {
		const ch = command[i] as string;
		if (quote === "$'") {
			if (ch === "\\" && i + 1 < command.length) {
				i++;
				continue;
			}
			if (ch === "'") quote = null;
			continue;
		}
		if (quote === "'") {
			if (ch === "'") quote = null;
			continue;
		}
		if (quote === '"') {
			if (ch === "\\" && i + 1 < command.length) {
				i++;
				continue;
			}
			if (ch === '"') quote = null;
			continue;
		}
		if (ch === "\\" && i + 1 < command.length) {
			i++;
			continue;
		}
		if (ch === "$" && command[i + 1] === "'") {
			quote = "$'";
			i++;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === "(") {
			depth++;
		} else if (ch === ")") {
			depth--;
			if (depth === 0) {
				return { body: command.slice(openParenIndex + 1, i), endIndex: i };
			}
		}
	}
	return null;
}

/**
 * Quote-aware linear scanner for command/process substitution (`$(...)`, backticks, `<(...)`, `>(...)`),
 * ANSI-C quoting (`$'...'`), parameter/variable expansion (`$VAR`, `${VAR}`), and unquoted brace expansion (`{a,b}`).
 */
function scanShellSpecials(command: string): {
	hasSubstitution: boolean;
	hasExpansion: boolean;
	substitutions: string[];
} {
	let quote: "'" | '"' | "$'" | null = null;
	let hasSubstitution = false;
	let hasExpansion = false;
	const substitutions: string[] = [];

	for (let i = 0; i < command.length; i++) {
		const ch = command[i] as string;
		if (quote === "$'") {
			if (ch === "\\" && i + 1 < command.length) {
				i++;
				continue;
			}
			if (ch === "'") quote = null;
			continue;
		}
		if (quote === "'") {
			if (ch === "'") quote = null;
			continue;
		}
		if (quote === '"') {
			if (ch === "\\" && i + 1 < command.length) {
				i++;
				continue;
			}
			if (ch === '"') {
				quote = null;
				continue;
			}
			if (ch === "`") {
				hasSubstitution = true;
				const close = command.indexOf("`", i + 1);
				if (close > i + 1) {
					substitutions.push(command.slice(i + 1, close));
					i = close;
				}
				continue;
			}
			if (ch === "$" && command[i + 1] === "(") {
				hasSubstitution = true;
				const paren = readParenBody(command, i + 1);
				if (paren) {
					substitutions.push(paren.body);
					i = paren.endIndex;
				}
				continue;
			}
			if (ch === "$" && isVarStart(command[i + 1])) {
				hasExpansion = true;
			}
			continue;
		}
		// Unquoted context
		if (ch === "\\" && i + 1 < command.length) {
			i++;
			continue;
		}
		if (ch === "$" && command[i + 1] === "'") {
			quote = "$'";
			hasExpansion = true;
			i++;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			continue;
		}
		if (ch === "`") {
			hasSubstitution = true;
			const close = command.indexOf("`", i + 1);
			if (close > i + 1) {
				substitutions.push(command.slice(i + 1, close));
				i = close;
			}
			continue;
		}
		if (ch === "$" && command[i + 1] === "(") {
			hasSubstitution = true;
			const paren = readParenBody(command, i + 1);
			if (paren) {
				substitutions.push(paren.body);
				i = paren.endIndex;
			}
			continue;
		}
		if ((ch === "<" || ch === ">") && command[i + 1] === "(") {
			hasSubstitution = true;
			const paren = readParenBody(command, i + 1);
			if (paren) {
				substitutions.push(paren.body);
				i = paren.endIndex;
			}
			continue;
		}
		if (ch === "$" && isVarStart(command[i + 1])) {
			hasExpansion = true;
			continue;
		}
		if (ch === "{") {
			// Standalone `{` followed by whitespace is command grouping (handled via `hasGrouping`).
			// Any attached `{...}` (e.g. `-{delete,print}`, `{a..z}`) is brace expansion -> refuse auto-allow.
			const prev = command[i - 1];
			const next = command[i + 1];
			const standaloneGroup =
				(prev === undefined || /[\s;|&(\n]/.test(prev)) && (next === undefined || /\s/.test(next));
			if (!standaloneGroup) {
				hasExpansion = true;
			}
		}
	}
	return { hasSubstitution, hasExpansion, substitutions };
}

function decodeAnsiCEscape(next: string): string {
	switch (next) {
		case "n":
			return "\n";
		case "r":
			return "\r";
		case "t":
			return "\t";
		case "'":
			return "'";
		case '"':
			return '"';
		case "\\":
			return "\\";
		default:
			return next;
	}
}

function tokenizeSegment(raw: string): string[] {
	const tokens: string[] = [];
	let current = "";
	let hasToken = false;
	let quote: "'" | '"' | "$'" | null = null;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i] as string;
		if (quote === "$'") {
			if (ch === "\\" && i + 1 < raw.length) {
				current += decodeAnsiCEscape(raw[++i] as string);
				hasToken = true;
			} else if (ch === "'") {
				quote = null;
			} else {
				current += ch;
				hasToken = true;
			}
			continue;
		}
		if (quote) {
			if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
				current += raw[++i] as string;
				hasToken = true;
			} else if (ch === quote) {
				quote = null;
			} else {
				current += ch;
				hasToken = true;
			}
			continue;
		}
		if (ch === "\\" && i + 1 < raw.length) {
			current += raw[++i] as string;
			hasToken = true;
			continue;
		}
		if (ch === "$" && raw[i + 1] === "'") {
			quote = "$'";
			hasToken = true;
			i++;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			hasToken = true;
			continue;
		}
		if (/\s/.test(ch)) {
			if (hasToken) {
				tokens.push(current);
				current = "";
				hasToken = false;
			}
			continue;
		}
		current += ch;
		hasToken = true;
	}
	if (hasToken) tokens.push(current);
	return tokens;
}

function splitSegments(
	command: string,
): { segments: { raw: string; bare: string }[]; hasBackground: boolean; hasGrouping: boolean } | null {
	const result: { raw: string; bare: string }[] = [];
	let raw = "";
	let bare = "";
	let quote: "'" | '"' | "$'" | null = null;
	let hasBackground = false;
	let hasGrouping = false;
	const flush = () => {
		if (raw.trim() !== "") result.push({ raw, bare });
		raw = "";
		bare = "";
	};
	for (let i = 0; i < command.length; i++) {
		const char = command[i] as string;
		if (quote === "$'") {
			raw += char;
			if (char === "\\" && i + 1 < command.length) {
				raw += command[++i];
			} else if (char === "'") {
				quote = null;
				bare += "'";
			}
			continue;
		}
		if (quote) {
			raw += char;
			if (char === "\\" && quote === '"' && i + 1 < command.length) raw += command[++i];
			else if (char === quote) {
				quote = null;
				bare += char;
			}
			continue;
		}
		if (char === "\\" && i + 1 < command.length) {
			raw += char + command[++i];
			bare += " ";
			continue;
		}
		if (char === "$" && command[i + 1] === "'") {
			quote = "$'";
			raw += "$'";
			bare += "$'";
			i++;
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			raw += char;
			bare += char;
			continue;
		}
		const two = command.slice(i, i + 2);
		if (two === "&&" || two === "||") {
			flush();
			i++;
			continue;
		}
		if (char === ";" || char === "|" || char === "\n") {
			flush();
			continue;
		}
		if (char === "(" || char === ")") {
			hasGrouping = true;
			flush();
			continue;
		}
		if (char === "&") {
			// Check harmless fd redirection like `2>&1` or `&>/dev/null`
			const prev = command[i - 1];
			const next = command[i + 1];
			if (prev !== ">" && next !== ">") {
				hasBackground = true;
				flush();
				continue;
			}
		}
		raw += char;
		bare += char;
	}
	if (quote) return null;
	flush();
	return { segments: result, hasBackground, hasGrouping };
}

function stripEnvPrefixText(text: string): string {
	let rest = text.trimStart();
	while (rest.length > 0) {
		const match = /^[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|[^\s]+)\s+/.exec(rest);
		if (!match) break;
		rest = rest.slice(match[0].length);
	}
	return rest;
}

const GIT_VALUE_FLAGS = new Set([
	"-C",
	"-c",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--super-prefix",
	"--config-env",
]);

function extractGitSubcommand(args: readonly string[]): {
	subcommand: string | undefined;
	subArgs: readonly string[];
	hasGlobalFlags: boolean;
} {
	let i = 0;
	let hasGlobalFlags = false;
	while (i < args.length) {
		const arg = args[i] as string;
		if (arg === "--") return { subcommand: undefined, subArgs: [], hasGlobalFlags };
		if (!arg.startsWith("-")) {
			return { subcommand: arg, subArgs: args.slice(i + 1), hasGlobalFlags };
		}
		hasGlobalFlags = true;
		if (GIT_VALUE_FLAGS.has(arg)) {
			i += 2;
			continue;
		}
		i += 1;
	}
	return { subcommand: undefined, subArgs: [], hasGlobalFlags };
}

function isGitForcePush(subArgs: readonly string[]): boolean {
	for (const arg of subArgs) {
		if (arg === "-f" || arg === "--force" || arg.startsWith("--force-with-lease") || arg === "--mirror") {
			return true;
		}
		// Force refspec syntax: `git push origin +main` / `git push origin +HEAD:main`
		if (!arg.startsWith("-") && arg.length > 1 && arg.startsWith("+")) {
			return true;
		}
	}
	return false;
}

const FIND_DANGEROUS_FLAGS = new Set([
	"-delete",
	"-exec",
	"-execdir",
	"-ok",
	"-okdir",
	"-fprint",
	"-fprint0",
	"-fprintf",
	"-fls",
]);

const SED_SAFE_COMMANDS = new Set([
	"p",
	"P",
	"d",
	"D",
	"n",
	"N",
	"q",
	"Q",
	"=",
	"l",
	"h",
	"H",
	"g",
	"G",
	"x",
	"b",
	"t",
	"T",
	":",
	"s",
	"y",
	"#",
]);

const SED_SAFE_S_FLAGS = new Set(["g", "p", "I", "i", "m", "M", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);

/**
 * Strictly O(n) single-pass linear validator for `sed -n` scripts (zero regex backtracking).
 * Only permits known read-only sed commands (`p`, `d`, `q`, `n`, `s` without `e`/`w`/`W`, etc.).
 * Any write/execute command (`wout`, `1wout`, `w file`, `1e id`, `s/.../.../e`, `r`, `R`) or
 * malformed/unclosed substitution fails closed (`true`).
 */
function hasDangerousSedScript(script: string): boolean {
	let i = 0;
	const n = script.length;
	const skipDelimited = (delim: string): boolean => {
		while (i < n) {
			const ch = script[i] as string;
			if (ch === "\\" && i + 1 < n) {
				i += 2;
				continue;
			}
			if (ch === delim) {
				i++;
				return true;
			}
			i++;
		}
		return false;
	};

	while (i < n) {
		while (i < n && /[\s;{}]/.test(script[i] as string)) i++;
		if (i >= n) break;

		// Skip optional address(es): numbers, `$`, `,`, `+`, `~`, `!`, whitespace, `/regex/`, `\<delim>regex<delim>`
		while (i < n) {
			const ch = script[i] as string;
			if (/[0-9$,+~!\s]/.test(ch)) {
				i++;
				continue;
			}
			if (ch === "/") {
				i++;
				if (!skipDelimited("/")) return true;
				continue;
			}
			if (ch === "\\" && i + 1 < n) {
				const delim = script[i + 1] as string;
				i += 2;
				if (!skipDelimited(delim)) return true;
				continue;
			}
			break;
		}
		if (i >= n) break;
		const cmd = script[i] as string;
		if (cmd === ";" || cmd === "\n" || cmd === "{" || cmd === "}") {
			i++;
			continue;
		}
		if (!SED_SAFE_COMMANDS.has(cmd)) return true;

		if (cmd === "#") {
			while (i < n && script[i] !== "\n") i++;
			continue;
		}
		if (cmd === "s" || cmd === "y") {
			i++;
			if (i >= n || script[i] === "\n") return true;
			const delim = script[i++] as string;
			if (!skipDelimited(delim)) return true;
			if (!skipDelimited(delim)) return true;
			if (cmd === "s") {
				while (i < n && !/[\s;}\n]/.test(script[i] as string)) {
					if (!SED_SAFE_S_FLAGS.has(script[i] as string)) return true;
					i++;
				}
			}
			continue;
		}
		if (cmd === "b" || cmd === "t" || cmd === "T" || cmd === ":") {
			i++;
			while (i < n && !/[;}\n]/.test(script[i] as string)) i++;
			continue;
		}
		i++;
	}
	return false;
}

function hasDangerousAwkScript(script: string): boolean {
	return /(?:system\s*\(|\bgetline\b|\|\s*["']|\bprintf?\b[^}]*>|>>)/.test(script);
}

const UNIQ_VALUE_FLAGS = new Set(["-f", "-s", "-w", "--skip-fields", "--skip-chars", "--check-chars"]);

/**
 * Inspect parsed, unquoted/unescaped tokens for flags or embedded scripts that write, upload, or execute.
 * Operating on parsed tokens guarantees quoting/escaping (`"-delete"`, `-\delete`, `"-i"`) cannot bypass checks.
 */
function hasDangerousFlagsOrScripts(segment: ShellSegment): boolean {
	let prog = segment.program;
	let args = segment.args;
	if (!prog) return true;

	// Normalize `npx <tool>` and `pnpm [exec] <tool>` wrappers for static checkers
	if (prog === "npx" && args[0]) {
		prog = args[0];
		args = args.slice(1);
	} else if (prog === "pnpm" && args[0] === "exec" && args[1]) {
		prog = args[1];
		args = args.slice(2);
	} else if (prog === "pnpm" && (args[0] === "tsc" || args[0] === "biome")) {
		prog = args[0];
		args = args.slice(1);
	}

	// Universal mutating flags on any allowlisted read-only command
	for (const arg of args) {
		if (/^--(?:output|write|fix)(?:=|$)/.test(arg)) return true;
	}

	if (prog === "find") {
		for (const arg of args) {
			if (FIND_DANGEROUS_FLAGS.has(arg)) return true;
		}
		return false;
	}

	if (prog === "sed") {
		const scripts: string[] = [];
		let sawExplicitScript = false;
		let positionalScriptTaken = false;
		for (let i = 0; i < args.length; i++) {
			const arg = args[i] as string;
			if (arg === "--") {
				if (!sawExplicitScript && !positionalScriptTaken && args[i + 1]) {
					scripts.push(args[i + 1] as string);
				}
				break;
			}
			if (arg === "--in-place" || arg.startsWith("--in-place=")) return true;
			if (arg === "--file" || arg.startsWith("--file=")) return true;
			if (arg === "-e" || arg === "--expression") {
				sawExplicitScript = true;
				if (args[i + 1] !== undefined) scripts.push(args[++i] as string);
				continue;
			}
			if (arg.startsWith("--expression=")) {
				sawExplicitScript = true;
				scripts.push(arg.slice("--expression=".length));
				continue;
			}
			if (arg.startsWith("-") && !arg.startsWith("--")) {
				const flags = arg.slice(1);
				for (let k = 0; k < flags.length; k++) {
					const ch = flags[k] as string;
					if (ch === "i" || ch === "f") return true;
					if (ch === "e") {
						sawExplicitScript = true;
						const inline = flags.slice(k + 1);
						if (inline) scripts.push(inline);
						else if (args[i + 1] !== undefined) scripts.push(args[++i] as string);
						break;
					}
				}
				continue;
			}
			if (!sawExplicitScript && !positionalScriptTaken) {
				positionalScriptTaken = true;
				scripts.push(arg);
			}
		}
		return scripts.some(hasDangerousSedScript);
	}

	if (prog === "awk") {
		let script: string | undefined;
		for (let i = 0; i < args.length; i++) {
			const arg = args[i] as string;
			if (
				arg === "--file" ||
				arg.startsWith("--file=") ||
				arg === "--include" ||
				arg.startsWith("--include=") ||
				arg === "--load" ||
				arg.startsWith("--load=") ||
				/^-[A-Za-z]*[fil]/.test(arg)
			) {
				return true;
			}
			if (arg === "-F" || arg === "-v") {
				i++;
				continue;
			}
			if (arg.startsWith("-")) continue;
			script = arg;
			break;
		}
		if (script && hasDangerousAwkScript(script)) return true;
		return false;
	}

	if (prog === "sort") {
		for (const arg of args) {
			if (arg === "--compress-program" || arg.startsWith("--compress-program=") || /^-[A-Za-z]*o/.test(arg)) {
				return true;
			}
		}
		return false;
	}

	if (prog === "uniq") {
		// `uniq <in> <out>` writes the second positional argument as an output file.
		let positionals = 0;
		for (let i = 0; i < args.length; i++) {
			const arg = args[i] as string;
			if (arg === "--") {
				positionals += args.length - (i + 1);
				break;
			}
			if (arg.startsWith("-") && arg !== "-") {
				if (UNIQ_VALUE_FLAGS.has(arg)) i++;
				continue;
			}
			positionals++;
		}
		return positionals >= 2;
	}

	if (prog === "tree") {
		for (const arg of args) {
			if (/^-[A-Za-z]*o/.test(arg)) return true;
		}
		return false;
	}

	if (prog === "rg") {
		for (const arg of args) {
			if (arg === "--pre" || arg.startsWith("--pre=")) return true;
		}
		return false;
	}

	if (prog === "fd") {
		for (const arg of args) {
			if (/^-[A-Za-z]*[xX]/.test(arg) || arg === "--exec" || arg.startsWith("--exec=") || arg === "--exec-batch") {
				return true;
			}
		}
		return false;
	}

	if (prog === "curl") {
		for (const arg of args) {
			if (
				/^-[A-Za-z]*[oOdXTFK]/.test(arg) ||
				/^--(?:remote-name|data[\w-]*|request|upload-file|form|json|config)(?:=|$)/.test(arg)
			) {
				return true;
			}
		}
		return false;
	}

	if (prog === "git") {
		const { subcommand, subArgs, hasGlobalFlags } = extractGitSubcommand(args);
		if (hasGlobalFlags) return true;
		for (const arg of subArgs) {
			if (/^--(?:upload-pack|receive-pack|exec|ext-diff|textconv|open-files-in-pager)(?:=|$)/.test(arg)) return true;
		}
		if (subcommand === "ls-remote" && subArgs.some((a) => a === "-u" || a.startsWith("-u"))) return true;
		if (subcommand === "grep" && subArgs.some((a) => /^-[A-Za-z]*O/.test(a))) return true;
		if (subcommand === "reflog" && subArgs.some((a) => a === "expire" || a === "delete")) return true;
		return false;
	}

	if (prog === "go") {
		if (args[0] === "vet") {
			for (const arg of args.slice(1)) {
				if (/^--?(?:vettool|toolexec)(?:=|$)/.test(arg)) return true;
			}
		}
		return false;
	}

	if (prog === "npm") {
		if (args[0] === "audit" && args.includes("fix")) return true;
		return false;
	}

	if (prog === "biome") {
		for (const arg of args) {
			if (arg === "--unsafe" || arg === "--apply" || arg === "--apply-unsafe") return true;
		}
		return false;
	}

	if (prog === "ruff") {
		for (const arg of args) {
			if (
				arg === "--unsafe-fixes" ||
				arg === "--fix-only" ||
				arg === "--add-noqa" ||
				arg === "--watch" ||
				arg === "-w" ||
				arg === "--output-file" ||
				arg.startsWith("--output-file=") ||
				/^-[A-Za-z]*o/.test(arg)
			) {
				return true;
			}
		}
		return false;
	}

	return false;
}

const SUDO_VALUE_FLAGS = new Set(["-u", "-g", "-h", "-p", "-r", "-t", "-C", "-T", "-D"]);
const ENV_VALUE_FLAGS = new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]);
const XARGS_VALUE_FLAGS = new Set(["-n", "-L", "-I", "-P", "-d", "-E", "-s", "-a", "--max-args", "--max-procs"]);
const SHELL_PREFIX_KEYWORDS = new Set(["!", "if", "then", "elif", "else", "do", "while", "until"]);

function programBaseName(prog: string): string {
	const slash = Math.max(prog.lastIndexOf("/"), prog.lastIndexOf("\\"));
	return slash >= 0 ? prog.slice(slash + 1) : prog;
}

/**
 * Unwrap transparent command wrappers (`sudo`, `doas`, `env`, `command`, `nohup`, `time`, `builtin`, `exec`, `xargs`)
 * and shell control-flow prefix keywords (`!`, `if`, `then`, `do`, `else`, `while`, `until`)
 * to inspect the underlying command for `deny` rules and destructive-command risk checks.
 */
function unwrapWrapperTokens(tokens: readonly string[], depth = 0): readonly string[] | null {
	if (tokens.length === 0 || depth >= 6) return null;
	const prog = programBaseName(tokens[0] as string);
	const args = tokens.slice(1);
	if (SHELL_PREFIX_KEYWORDS.has(prog)) {
		return args.length > 0 ? args : null;
	}
	if (prog === "exec") {
		let i = 0;
		while (i < args.length) {
			const arg = args[i] as string;
			if (arg === "--") {
				i++;
				break;
			}
			if (arg === "-a") {
				i += 2;
				continue;
			}
			if (arg.startsWith("-")) {
				i++;
				continue;
			}
			break;
		}
		const inner = args.slice(i);
		return inner.length > 0 ? inner : null;
	}
	if (prog === "sudo" || prog === "doas") {
		let i = 0;
		while (i < args.length) {
			const arg = args[i] as string;
			if (arg === "--") {
				i++;
				break;
			}
			if (!arg.startsWith("-")) break;
			if (SUDO_VALUE_FLAGS.has(arg)) i += 2;
			else i += 1;
		}
		const inner = args.slice(i);
		return inner.length > 0 ? inner : null;
	}
	if (prog === "env") {
		let i = 0;
		while (i < args.length) {
			const arg = args[i] as string;
			if (arg === "--") {
				i++;
				break;
			}
			if (ENV_ASSIGN_RE.test(arg)) {
				i++;
				continue;
			}
			if (arg.startsWith("-")) {
				if (ENV_VALUE_FLAGS.has(arg)) i += 2;
				else i += 1;
				continue;
			}
			break;
		}
		const inner = args.slice(i);
		return inner.length > 0 ? inner : null;
	}
	if (prog === "command" || prog === "builtin" || prog === "nohup" || prog === "time") {
		let i = 0;
		while (i < args.length) {
			const arg = args[i] as string;
			if (arg === "--") {
				i++;
				break;
			}
			if (arg.startsWith("-")) {
				i++;
				continue;
			}
			break;
		}
		const inner = args.slice(i);
		return inner.length > 0 ? inner : null;
	}
	if (prog === "xargs") {
		let i = 0;
		while (i < args.length) {
			const arg = args[i] as string;
			if (arg === "--") {
				i++;
				break;
			}
			if (!arg.startsWith("-")) break;
			if (XARGS_VALUE_FLAGS.has(arg)) i += 2;
			else i += 1;
		}
		const inner = args.slice(i);
		return inner.length > 0 ? inner : null;
	}
	return null;
}

function collectTokenCandidates(tokens: readonly string[]): readonly (readonly string[])[] {
	const out: (readonly string[])[] = [];
	const pushTokens = (candidate: readonly string[]) => {
		if (candidate.length === 0) return;
		out.push(candidate);
		const rawProg = candidate[0] as string;
		const prog = programBaseName(rawProg);
		const args = candidate.slice(1);
		if (prog !== rawProg && prog) {
			out.push([prog, ...args]);
		}
		// Canonicalize `git <global-flags> <subcommand> ...`, `git push -f`, and `git push origin +main`
		if (prog === "git") {
			const { subcommand, subArgs, hasGlobalFlags } = extractGitSubcommand(args);
			if (subcommand) {
				if (hasGlobalFlags) {
					out.push(["git", subcommand, ...subArgs]);
				}
				if (subcommand === "push" && isGitForcePush(subArgs)) {
					const rest = subArgs.filter((a) => a !== "-f" && a !== "--force" && !a.startsWith("--force-with-lease"));
					out.push(["git", "push", "--force", ...rest]);
				}
			}
		}
		// Canonicalize `rm -fr` / `rm -r -f` / `rm --recursive --force` -> `rm -rf ...`
		if (prog === "rm") {
			const hasRecursive = args.some((a) => a === "--recursive" || (/^-[A-Za-z]+$/.test(a) && /[rR]/.test(a)));
			const hasForce = args.some((a) => a === "--force" || (/^-[A-Za-z]+$/.test(a) && a.includes("f")));
			if (hasRecursive && hasForce) {
				const targets = args.filter((a) => !a.startsWith("-"));
				out.push(["rm", "-rf", ...targets]);
			}
		}
	};

	let current: readonly string[] | null = tokens;
	let depth = 0;
	while (current && current.length > 0 && depth < 6) {
		// Strip any leading env assignments exposed after unwrapping `do`/`then`/`!`
		let idx = 0;
		while (idx < current.length && ENV_ASSIGN_RE.test(current[idx] as string)) idx++;
		const trimmed = idx > 0 ? current.slice(idx) : current;
		pushTokens(trimmed);
		current = unwrapWrapperTokens(trimmed, depth);
		depth++;
	}
	return out;
}

function extractShellDashCScript(tokens: readonly string[]): string | null {
	const prog = tokens[0] ? programBaseName(tokens[0]) : "";
	if (prog !== "sh" && prog !== "bash" && prog !== "zsh" && prog !== "dash") return null;
	for (let i = 1; i < tokens.length; i++) {
		const arg = tokens[i] as string;
		if (arg === "--") break;
		if (arg === "-c" || /^-[A-Za-z]*c$/.test(arg)) {
			return tokens[i + 1] ?? null;
		}
	}
	return null;
}

function detectTokensDanger(tokens: readonly string[]): string[] {
	const reasons: string[] = [];
	const rawProg = tokens[0];
	if (!rawProg) return reasons;
	const prog = programBaseName(rawProg);
	const args = tokens.slice(1);
	if (prog === "sudo" || prog === "doas" || prog === "su") {
		reasons.push(`elevated privilege (${prog})`);
	}
	if (prog === "eval") {
		reasons.push("dynamic shell eval");
	}
	if (
		(prog === "sh" || prog === "bash" || prog === "zsh" || prog === "dash") &&
		args.some((a) => a === "-c" || /^-[A-Za-z]*c$/.test(a))
	) {
		reasons.push("nested shell execution");
	}
	if (prog === "dd" || prog === "mkfs" || /^mkfs\./.test(prog) || prog === "fdisk" || prog === "diskutil") {
		reasons.push(`disk operation (${prog})`);
	}
	if (prog === "rm") {
		const hasRecursive = args.some((a) => a === "--recursive" || (/^-[A-Za-z]+$/.test(a) && /[rR]/.test(a)));
		const hasForce = args.some((a) => a === "--force" || (/^-[A-Za-z]+$/.test(a) && a.includes("f")));
		const targetsRootOrHome = args.some((a) => a === "/" || a === "/*" || a === "~" || a === "~/" || a === "$HOME");
		if ((hasRecursive && hasForce) || targetsRootOrHome) {
			reasons.push("destructive rm");
		}
	}
	if (prog === "git") {
		const { subcommand: sub, subArgs } = extractGitSubcommand(args);
		if (sub === "push" && isGitForcePush(subArgs)) {
			reasons.push("git force push");
		}
		if (sub === "reset" && subArgs.includes("--hard")) {
			reasons.push("git reset --hard");
		}
		if (sub === "clean" && subArgs.some((a) => /^-[A-Za-z]*f/.test(a) || a === "--force")) {
			reasons.push("git clean -f");
		}
		if (sub === "branch" && subArgs.includes("-D")) {
			reasons.push("git branch -D");
		}
	}
	if (
		prog === "chmod" &&
		args.some((a) => a === "777" || a === "a+rwx") &&
		args.some((a) => a === "-R" || a === "--recursive")
	) {
		reasons.push("recursive chmod 777");
	}
	return reasons;
}

function detectSegmentDanger(segment: ShellSegment): string[] {
	if (!segment.program) return [];
	const reasons: string[] = [];
	const base = [segment.program, ...segment.args];
	for (const candidate of collectTokenCandidates(base)) {
		for (const reason of detectTokensDanger(candidate)) {
			if (!reasons.includes(reason)) reasons.push(reason);
		}
	}
	return reasons;
}

export function analyzeShellCommand(command: string): ShellAnalysis {
	const split = splitSegments(command);
	const specials = scanShellSpecials(command);
	if (!split || split.segments.length === 0) {
		return {
			parseOk: false,
			hasSubstitution: specials.hasSubstitution,
			hasBackground: false,
			hasGrouping: false,
			hasExpansion: specials.hasExpansion,
			hasWriteRedirect: false,
			substitutions: specials.substitutions,
			segments: [],
			destructive: specials.hasSubstitution,
			destructiveReasons: specials.hasSubstitution ? ["command substitution"] : [],
		};
	}
	let hasWriteRedirect = false;
	let hasGrouping = split.hasGrouping;
	const segments: ShellSegment[] = [];
	const destructiveReasons: string[] = [];

	for (const part of split.segments) {
		const cleanedBare = stripHarmlessRedirects(part.bare);
		if (/[>&]|<</.test(cleanedBare)) hasWriteRedirect = true;
		let tokens = tokenizeSegment(part.raw);
		while (tokens[0] === "{") {
			hasGrouping = true;
			tokens = tokens.slice(1);
		}
		while (tokens.at(-1) === "}") {
			hasGrouping = true;
			tokens = tokens.slice(0, -1);
		}
		if (tokens.length === 0) continue;
		const envPrefixes: string[] = [];
		let idx = 0;
		while (idx < tokens.length && ENV_ASSIGN_RE.test(tokens[idx] as string)) {
			envPrefixes.push(tokens[idx] as string);
			idx++;
		}
		const program = tokens[idx] ?? "";
		const args = tokens.slice(idx + 1);
		const normalized = [program, ...args].filter(Boolean).join(" ");
		const seg: ShellSegment = {
			raw: part.raw,
			bare: part.bare,
			tokens,
			envPrefixes,
			program,
			args,
			normalized,
		};
		segments.push(seg);
		for (const reason of detectSegmentDanger(seg)) {
			if (!destructiveReasons.includes(reason)) destructiveReasons.push(reason);
		}
	}

	if (segments.length === 0) {
		return {
			parseOk: false,
			hasSubstitution: specials.hasSubstitution,
			hasBackground: split.hasBackground,
			hasGrouping,
			hasExpansion: specials.hasExpansion,
			hasWriteRedirect,
			substitutions: specials.substitutions,
			segments: [],
			destructive: specials.hasSubstitution,
			destructiveReasons: specials.hasSubstitution ? ["command substitution"] : [],
		};
	}

	// Detect cross-segment pipe to shell, e.g. `curl ... | bash`
	for (let i = 1; i < segments.length; i++) {
		const prevRaw = segments[i - 1]?.raw ?? "";
		const cur = segments[i]!;
		const curBase = programBaseName(cur.program);
		if (
			(curBase === "sh" || curBase === "bash" || curBase === "zsh") &&
			cur.args.length === 0 &&
			/\|\s*$/.test(command.slice(0, command.indexOf(cur.raw, Math.max(0, command.indexOf(prevRaw)))))
		) {
			if (!destructiveReasons.includes("pipe to shell")) destructiveReasons.push("pipe to shell");
		}
	}
	if (specials.hasSubstitution) {
		destructiveReasons.push("command substitution");
	}

	return {
		parseOk: true,
		hasSubstitution: specials.hasSubstitution,
		hasBackground: split.hasBackground,
		hasGrouping,
		hasExpansion: specials.hasExpansion,
		hasWriteRedirect,
		substitutions: specials.substitutions,
		segments,
		destructive: destructiveReasons.length > 0,
		destructiveReasons,
	};
}

/** Check whether a single parsed segment is read-only under the given policy profile. */
export function isSegmentReadOnly(segment: ShellSegment, profile: ShellPolicyProfile): boolean {
	const patterns = profile === "plan" ? PLAN_SAFE_PATTERNS : APPROVAL_SAFE_PATTERNS;
	const bareClean = stripHarmlessRedirects(segment.bare);
	if (/[>&]|<</.test(bareClean)) return false;
	if (segment.envPrefixes.length > 0) {
		if (profile === "plan") return false;
		if (!hasOnlySafeEnvPrefixes(segment.envPrefixes)) return false;
	}
	const matchTarget = profile === "plan" ? bareClean : stripEnvPrefixText(bareClean);
	return patterns.some((pattern) => pattern.test(matchTarget)) && !hasDangerousFlagsOrScripts(segment);
}

/** Check whether an entire command is read-only under `"plan"` or `"approval"` policy profile. */
export function isReadOnlyShellCommand(command: string, profile: ShellPolicyProfile): boolean {
	const analysis = analyzeShellCommand(command);
	if (
		!analysis.parseOk ||
		analysis.hasSubstitution ||
		analysis.hasBackground ||
		analysis.hasGrouping ||
		analysis.hasExpansion ||
		analysis.hasWriteRedirect
	) {
		return false;
	}
	return analysis.segments.every((segment) => isSegmentReadOnly(segment, profile));
}

/**
 * Linear O(n*m) wildcard matcher for a single token (`*` matches 0+ chars) with zero regex backtracking.
 */
function matchWildcardToken(pattern: string, text: string): boolean {
	let p = 0;
	let t = 0;
	let star = -1;
	let match = 0;
	while (t < text.length) {
		if (p < pattern.length && pattern[p] === text[t]) {
			p++;
			t++;
		} else if (p < pattern.length && pattern[p] === "*") {
			star = p++;
			match = t;
		} else if (star !== -1) {
			p = star + 1;
			t = ++match;
		} else {
			return false;
		}
	}
	while (p < pattern.length && pattern[p] === "*") p++;
	return p === pattern.length;
}

function matchTokens(patternTokens: readonly string[], segTokens: readonly string[]): boolean {
	const memo = new Map<number, boolean>();
	const width = segTokens.length + 1;
	const dfs = (p: number, s: number): boolean => {
		if (p === patternTokens.length) return s === segTokens.length;
		const key = p * width + s;
		const cached = memo.get(key);
		if (cached !== undefined) return cached;
		const pTok = patternTokens[p] as string;
		let matched = false;
		if (pTok === "*") {
			matched = dfs(p + 1, s) || (s < segTokens.length && dfs(p, s + 1));
		} else if (s < segTokens.length) {
			const sTok = segTokens[s] as string;
			const tokenMatches = pTok.includes("*") ? matchWildcardToken(pTok, sTok) : pTok === sTok;
			matched = tokenMatches && dfs(p + 1, s + 1);
		}
		memo.set(key, matched);
		return matched;
	};
	return dfs(0, 0);
}

function matchShellPatternDepth(
	patternTokens: readonly string[],
	segment: ShellSegment,
	forDeny: boolean,
	depth: number,
): boolean {
	if (!segment.program || depth > 3) return false;
	if (!forDeny && segment.envPrefixes.length > 0 && !hasOnlySafeEnvPrefixes(segment.envPrefixes)) {
		return false;
	}
	const baseTokens = [segment.program, ...segment.args];
	if (!forDeny) {
		return matchTokens(patternTokens, baseTokens);
	}
	const candidates = collectTokenCandidates(baseTokens);
	for (const candidate of candidates) {
		if (matchTokens(patternTokens, candidate)) return true;
		const nestedScript = extractShellDashCScript(candidate);
		if (nestedScript) {
			const nested = analyzeShellCommand(nestedScript);
			if (matchAnalysisForDenyDepth(patternTokens, nested, depth + 1)) return true;
		}
	}
	return false;
}

function matchAnalysisForDenyDepth(patternTokens: readonly string[], analysis: ShellAnalysis, depth: number): boolean {
	if (depth > 3) return false;
	for (const seg of analysis.segments) {
		if (matchShellPatternDepth(patternTokens, seg, true, depth)) return true;
	}
	for (const sub of analysis.substitutions) {
		const nested = analyzeShellCommand(sub);
		if (matchAnalysisForDenyDepth(patternTokens, nested, depth + 1)) return true;
	}
	return false;
}

/**
 * Match a bash/job rule pattern (e.g. `pnpm test *`, `git * --force *`, `npm run build`) against one parsed segment.
 * Supports standalone `*` (zero or more tokens) and inline `*` within tokens (linear O(n*m), no ReDoS).
 * When `forDeny` is true, also unwraps command wrappers (`sudo`, `env`, `exec`, `xargs`, `!`, `do`, `sh -c`),
 * strips absolute binary paths (`/bin/rm` -> `rm`), normalizes `rm -fr`/`git push -f`/`git push +ref`/`git -C`,
 * and ignores env prefixes so deny rules are harder to evade.
 */
export function matchShellPattern(
	pattern: string,
	segment: ShellSegment,
	options?: { readonly forDeny?: boolean },
): boolean {
	if (!segment.program) return false;
	const patternTokens = pattern.trim().split(/\s+/).filter(Boolean);
	if (patternTokens.length === 0 || patternTokens.every((t) => t === "*")) return false;
	return matchShellPatternDepth(patternTokens, segment, options?.forDeny === true, 0);
}

/**
 * Match a deny rule pattern against a full `ShellAnalysis`, including commands nested inside
 * `$(...)`, backticks, or `<(...)`/`>(...)` substitutions.
 */
export function matchShellAnalysisForDeny(pattern: string, analysis: ShellAnalysis): boolean {
	const patternTokens = pattern.trim().split(/\s+/).filter(Boolean);
	if (patternTokens.length === 0 || patternTokens.every((t) => t === "*")) return false;
	return matchAnalysisForDenyDepth(patternTokens, analysis, 0);
}

const TWO_TOKEN_PROGRAMS = new Set([
	"git",
	"pnpm",
	"npm",
	"yarn",
	"bun",
	"cargo",
	"go",
	"docker",
	"kubectl",
	"gh",
	"flutter",
	"dart",
	"uv",
	"pip",
	"pip3",
	"poetry",
	"brew",
	"apt",
	"systemctl",
	"make",
]);

const RUN_SUBCOMMANDS = new Set(["run", "exec", "dlx", "x", "pr", "issue", "compose"]);

/** Git subcommands that should never receive a wildcard allow suggestion. */
const NO_SUGGEST_GIT_SUBCOMMANDS = new Set(["push", "reset", "clean", "rebase", "filter-branch"]);

/** Programs whose wildcard allow rule (`<prog> *`) would effectively permit arbitrary code execution, data exfiltration, or destructive file ops. */
const NO_SUGGEST_PROGRAMS = new Set([
	"sh",
	"bash",
	"zsh",
	"dash",
	"fish",
	"ksh",
	"csh",
	"eval",
	"exec",
	"sudo",
	"doas",
	"su",
	"rm",
	"env",
	"xargs",
	"find",
	"sed",
	"awk",
	"gawk",
	"python",
	"python3",
	"node",
	"bun",
	"deno",
	"ruby",
	"perl",
	"php",
	"npx",
	"pnpx",
	"bunx",
	"cmd",
	"powershell",
	"pwsh",
	"curl",
	"wget",
	"ln",
	"cp",
	"mv",
	"tee",
	"ssh",
	"scp",
	"rsync",
	"sftp",
	"chmod",
	"chown",
	"chgrp",
	"dd",
	"mkfs",
	"mount",
	"umount",
	"kill",
	"killall",
	"pkill",
	"tar",
	"unzip",
]);

/**
 * Suggest a narrow, human-readable `bash(...)` or `job(...)` allow rule for a non-high-risk command.
 * Returns `null` when the command is unparseable, high-risk, has write redirections, expansions, unsafe env prefixes,
 * uses grouping/interpreters/network/file-mutation tools/path binaries, or spans multiple distinct mutating segments.
 */
export function suggestShellRule(tool: "bash" | "job", command: string): string | null {
	const analysis = analyzeShellCommand(command);
	if (
		!analysis.parseOk ||
		analysis.destructive ||
		analysis.hasSubstitution ||
		analysis.hasBackground ||
		analysis.hasGrouping ||
		analysis.hasExpansion ||
		analysis.hasWriteRedirect
	) {
		return null;
	}
	const nonReadOnly = analysis.segments.filter((seg) => !isSegmentReadOnly(seg, "approval"));
	if (nonReadOnly.length !== 1) return null;
	const seg = nonReadOnly[0]!;
	if (!seg.program) return null;
	if (!hasOnlySafeEnvPrefixes(seg.envPrefixes)) return null;
	// Never suggest broad rules for path-qualified executables like `./run.sh` or `/tmp/tool`
	if (seg.program.includes("/") || seg.program.includes("\\")) return null;
	if (NO_SUGGEST_PROGRAMS.has(seg.program)) {
		return null;
	}
	const parts: string[] = [seg.program];
	const firstArg = seg.args[0];
	if (TWO_TOKEN_PROGRAMS.has(seg.program)) {
		if (!firstArg || firstArg.startsWith("-")) return null;
		if (seg.program === "git" && NO_SUGGEST_GIT_SUBCOMMANDS.has(firstArg)) return null;
		parts.push(firstArg);
		const secondArg = seg.args[1];
		if (RUN_SUBCOMMANDS.has(firstArg) && secondArg && !secondArg.startsWith("-")) {
			parts.push(secondArg);
		}
	}
	const prefix = parts.join(" ");
	if (prefix.length > 180) return null;
	return `${tool}(${prefix} *)`;
}
