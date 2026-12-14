import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";
import { defineExtension, defineTool, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { type ExecutionEnv, type FileError, getOrThrow } from "@earendil-works/pi-durable/env";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { braceExpand, Minimatch } from "minimatch";
import { RE2JS } from "re2js";

export const SEARCH_LIMITS = {
	entries: 10_000,
	fileBytes: 2 * 1024 * 1024,
	scanBytes: 32 * 1024 * 1024,
	outputBytes: 32 * 1024,
	timeoutMs: 10_000,
	globChars: 1024,
	globExpansions: 1024,
	globstarSegments: 32,
};

const path = opt(str({ description: "Directory (default: cwd) or a single file, relative to the cwd or absolute." }));

const globArg = opt(
	str({
		minLength: 1,
		maxLength: SEARCH_LIMITS.globChars,
		description:
			"Include glob on paths relative to path. Without '/' it matches basenames at any depth; with '/' it is anchored to path.",
	}),
);

const limit = opt(int({ minimum: 1, maximum: 500, description: "Maximum results (default 100)." }));
const text = (value: string) => ({ type: "text" as const, text: value });

async function search<T>(
	api: ToolExecutionApi,
	context: Context,
	run: (env: ExecutionEnv, ctx: Context) => Promise<T>,
) {
	if (!api.env) throw new Error("File environment unavailable");
	const timer = new AbortController();
	const timeout = setTimeout(
		() => timer.abort(new Error("File search timed out; narrow the directory.")),
		SEARCH_LIMITS.timeoutMs,
	);
	const signal = context.abortSignal ? AbortSignal.any([context.abortSignal, timer.signal]) : timer.signal;
	try {
		signal.throwIfAborted();
		return await run(api.env, withAbortSignal(signal, context));
	} finally {
		clearTimeout(timeout);
	}
}

/** A directory is enumerated (gitignore-aware); a regular file is a one-entry listing, so path may name either. */
async function listing(env: ExecutionEnv, path: string, ctx: Context) {
	if (!env.listFiles) throw new Error("File discovery unavailable. Retry.");
	const base = getOrThrow(await env.absolutePath(path, ctx));
	const info = await env.fileInfo(base, ctx);
	if (info.ok && info.value.kind === "file")
		return { base, single: true, entries: [{ path: info.value.name, kind: "file" as const }], truncated: false };
	const listed = await env.listFiles(
		base,
		{
			hidden: true,
			gitignore: true,
			maxEntries: SEARCH_LIMITS.entries,
			maxBytes: 1024 * 1024,
			timeoutMs: SEARCH_LIMITS.timeoutMs,
		},
		ctx,
	);
	if (!listed.ok) throw pathError(listed.error, path);
	return { base, single: false, ...listed.value };
}

function pathError(error: FileError, path: string) {
	if (error.code === "not_found")
		return new Error(`Path not found: ${path}. Pass an existing directory or file; find_files can locate it.`);
	if (error.code === "not_directory")
		return new Error(`Path is neither a directory nor a regular file: ${path}. Pass a directory or a regular file.`);
	return error;
}

async function absolutePathOf(
	env: ExecutionEnv,
	files: Awaited<ReturnType<typeof listing>>,
	file: { path: string },
	ctx: Context,
) {
	return files.single ? files.base : getOrThrow(await env.joinPath([files.base, file.path], ctx));
}

export function createGlobMatcher(pattern: string, platform: NodeJS.Platform = process.platform) {
	if (pattern.length === 0 || pattern.length > SEARCH_LIMITS.globChars)
		throw new Error(`Glob pattern must contain 1 to ${SEARCH_LIMITS.globChars} characters.`);
	const normalized = (platform === "win32" ? pattern.replaceAll("\\", "/") : pattern).replace(/^(?:\.\/)+/, "");
	if (normalized.length === 0) throw new Error("Glob pattern must not be empty.");
	if (normalized.split("/").filter((part) => part === "**").length > SEARCH_LIMITS.globstarSegments)
		throw new Error(`Glob pattern has too many globstar segments (maximum ${SEARCH_LIMITS.globstarSegments}).`);
	const options = {
		dot: true,
		matchBase: !normalized.includes("/"),
		noext: true,
		nonegate: true,
		nocomment: true,
		braceExpandMax: SEARCH_LIMITS.globExpansions + 1,
		maxGlobstarRecursion: SEARCH_LIMITS.globstarSegments,
		platform,
	} as const;
	if (braceExpand(normalized, options).length > SEARCH_LIMITS.globExpansions)
		throw new Error(`Glob pattern expands too many paths (maximum ${SEARCH_LIMITS.globExpansions}).`);
	const matcher = new Minimatch(normalized, options);
	if (matcher.set.length > SEARCH_LIMITS.globExpansions)
		throw new Error(`Glob pattern expands too many paths (maximum ${SEARCH_LIMITS.globExpansions}).`);
	if (matcher.globParts.some((parts) => parts.filter((part) => part === "**").length > SEARCH_LIMITS.globstarSegments))
		throw new Error(`Glob pattern has too many globstar segments (maximum ${SEARCH_LIMITS.globstarSegments}).`);
	return (path: string) => matcher.match(path);
}

function output(lines: string[], complete: boolean, skipped = 0) {
	const status = complete
		? "Search complete within Pi listing; unreadable entries may be omitted."
		: "Partial results; narrow the directory or filter and retry.";
	return {
		output: [text(`${lines.join("\n")}\n${status}${skipped ? ` Skipped/unreadable files: ${skipped}.` : ""}`)],
		details: { complete, skipped },
	};
}

export const FindFiles = defineTool({
	name: "find_files",
	description: "Discover files and directories without a shell, respecting gitignore. Returns absolute paths for read.",
	parameters: obj(
		{
			path,
			query: opt(str({ description: "Literal substring of the relative path. Not with glob." })),
			glob: globArg,
			limit,
		},
		{ open: true },
	),
	replay: "safe",
	execute: (args, api, context) =>
		search(api, context, async (env, ctx) => {
			if (args.query !== undefined && args.glob !== undefined)
				throw new Error("query and glob are mutually exclusive.");
			const matchesGlob = args.glob === undefined ? undefined : createGlobMatcher(args.glob);
			const files = await listing(env, args.path ?? ".", ctx);
			const lines: string[] = [];
			let bytes = 0;
			let complete = !files.truncated;
			for (const file of files.entries) {
				ctx.abortSignal?.throwIfAborted();
				if (args.query && !file.path.includes(args.query)) continue;
				if (matchesGlob && !matchesGlob(file.path)) continue;
				const absolute = (await absolutePathOf(env, files, file, ctx)).replace(/\\/g, "/");
				const line = `${file.kind}\t${absolute}`;
				bytes += Buffer.byteLength(line) + 1;
				if (lines.length >= (args.limit ?? 100) || bytes > SEARCH_LIMITS.outputBytes - 256) {
					complete = false;
					break;
				}
				lines.push(line);
			}
			return output(lines, complete);
		}),
});

export const SearchText = defineTool({
	name: "search_text",
	description:
		"Search UTF-8 file contents without a shell, respecting gitignore (a file given as path is always searched). Returns absolute paths, 1-based line numbers and context for read. Binary, large or unreadable files and exhausted budgets are reported as partial results.",
	parameters: obj(
		{
			query: str({
				minLength: 1,
				maxLength: 4096,
				description: "Text to find. Literal by default; an RE2 expression when regex is true.",
			}),
			regex: opt(bool({ description: "Match query as RE2 against each line. Default: literal." })),
			path,
			filePattern: opt(str({ description: "Only files whose relative path contains this literal. Not with glob." })),
			glob: globArg,
			caseSensitive: opt(bool({ description: "Default: true." })),
			contextLines: opt(int({ minimum: 0, maximum: 5, description: "Lines around each match (default 0)." })),
			limit,
		},
		{ open: true },
	),
	replay: "safe",
	execute: (args, api, context) =>
		search(api, context, async (env, ctx) => {
			if (args.filePattern !== undefined && args.glob !== undefined)
				throw new Error("filePattern and glob are mutually exclusive.");
			const matchesGlob = args.glob === undefined ? undefined : createGlobMatcher(args.glob);
			const regex = args.regex
				? RE2JS.compile(args.query, args.caseSensitive === false ? RE2JS.CASE_INSENSITIVE : 0)
				: undefined;
			const files = await listing(env, args.path ?? ".", ctx);
			const results: string[] = [];
			let complete = !files.truncated;
			let skipped = 0;
			let scanned = 0;
			let bytes = 0;
			const needle = args.caseSensitive === false ? args.query.toLowerCase() : args.query;
			outer: for (const file of files.entries) {
				ctx.abortSignal?.throwIfAborted();
				if (file.kind !== "file") continue;
				if (args.filePattern && !file.path.includes(args.filePattern)) continue;
				if (matchesGlob && !matchesGlob(file.path)) continue;
				const absolute = await absolutePathOf(env, files, file, ctx);
				const opened = await env.openBinaryReader(absolute, { noFollow: true }, ctx);
				if (!opened.ok) {
					ctx.abortSignal?.throwIfAborted();
					skipped++;
					complete = false;
					continue;
				}
				try {
					const info = getOrThrow(await opened.value.info(ctx));
					if (info.size > SEARCH_LIMITS.fileBytes) {
						skipped++;
						complete = false;
						continue;
					}
					if (scanned + info.size > SEARCH_LIMITS.scanBytes) {
						complete = false;
						break;
					}
					const data = getOrThrow(await opened.value.read(0, info.size + 1, ctx));
					scanned += data.length;
					if (data.length !== info.size || data.includes(0)) {
						skipped++;
						complete = false;
						continue;
					}
					const lines = new TextDecoder("utf-8", { fatal: true })
						.decode(data)
						.replace(/^\uFEFF/, "")
						.split(/\r?\n/);
					for (let i = 0; i < lines.length; i++) {
						ctx.abortSignal?.throwIfAborted();
						const value = lines[i]!;
						const matched = regex
							? regex.test(value)
							: (args.caseSensitive === false ? value.toLowerCase() : value).includes(needle);
						if (!matched) continue;
						const n = args.contextLines ?? 0;
						const block = lines
							.slice(Math.max(0, i - n), i + n + 1)
							.map((line, offset) => `${absolute.replace(/\\/g, "/")}:${Math.max(0, i - n) + offset + 1}:${line}`)
							.join("\n");
						bytes += Buffer.byteLength(block) + 1;
						if (results.length >= (args.limit ?? 100) || bytes > SEARCH_LIMITS.outputBytes - 256) {
							complete = false;
							break outer;
						}
						results.push(block);
					}
				} catch (error) {
					ctx.abortSignal?.throwIfAborted();
					if (!(error instanceof Error)) throw error;
					skipped++;
					complete = false;
				} finally {
					await opened.value.close(BACKGROUND_CONTEXT);
				}
			}
			return output(results, complete, skipped);
		}),
});

export const AgentFileSearch = defineExtension({ name: "neko-file-search", tools: [FindFiles, SearchText] });
