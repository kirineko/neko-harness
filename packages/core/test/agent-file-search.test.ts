import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context, withAbortSignal } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { createGlobMatcher, FindFiles, SEARCH_LIMITS, SearchText } from "../src/agent-file-search.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { WorkspaceFiles } from "../src/workspace-files.ts";

it("builds glob matchers with basename, anchored, brace and complexity semantics", () => {
	const basename = createGlobMatcher("*.ts");
	expect(basename("中文 dir/a.ts")).toBe(true);
	expect(basename(".hidden/a.ts")).toBe(true);
	expect(basename("a.tsx")).toBe(false);
	const anchored = createGlobMatcher("src/**/*.ts");
	expect(anchored("src/a.ts")).toBe(true);
	expect(anchored("src/nested/a.ts")).toBe(true);
	expect(anchored("other/src/a.ts")).toBe(false);
	const braces = createGlobMatcher("./src/*.{ts,tsx}");
	expect(braces("src/a.ts")).toBe(true);
	expect(braces("src/a.tsx")).toBe(true);
	expect(braces("src/a.js")).toBe(false);
	expect(createGlobMatcher("src\\**\\*.ts", "win32")("src/nested/a.ts")).toBe(true);
	expect(createGlobMatcher("!*.ts")("!a.ts")).toBe(true);
	expect(createGlobMatcher("!*.ts")("a.ts")).toBe(false);
	expect(createGlobMatcher("#*.ts")("#a.ts")).toBe(true);
	expect(createGlobMatcher("#*.ts")("a.ts")).toBe(false);
	expect(createGlobMatcher("+(a|b)")("+(a|b)")).toBe(true);
	expect(createGlobMatcher("+(a|b)")("a")).toBe(false);
	expect(() => createGlobMatcher("./")).toThrow("empty");
	expect(() => createGlobMatcher("x".repeat(SEARCH_LIMITS.globChars + 1))).toThrow("1 to 1024 characters");
	expect(() =>
		createGlobMatcher(Array.from({ length: SEARCH_LIMITS.globstarSegments + 1 }, () => "**").join("/")),
	).toThrow("globstar segments");
	expect(() =>
		createGlobMatcher(Array.from({ length: SEARCH_LIMITS.globstarSegments + 1 }, () => "**").join("\\a\\"), "win32"),
	).toThrow("globstar segments");
	expect(() =>
		createGlobMatcher(
			`${Array.from({ length: SEARCH_LIMITS.globstarSegments - 1 }, () => "**").join("/a/")}/a/{**,x}/a/{**,y}`,
		),
	).toThrow("globstar segments");
	expect(() => createGlobMatcher("{a,b,c,d,e,f,g,h,i,j}".repeat(4))).toThrow("expands too many paths");
	expect(() => createGlobMatcher(`{a,b}${"{c,c,c,c,c,c,c,c,c,c}".repeat(4)}`)).toThrow("expands too many paths");
	expect(createGlobMatcher("{a,b}".repeat(10))("abbbbbbbbb")).toBe(true);
});

it("discovers paths by glob while preserving literal queries and bounded results", async () => {
	const root = await mkdtemp(join(tmpdir(), "neko-find-glob-"));
	const files = new WorkspaceFiles();
	try {
		await mkdir(join(root, ".git"));
		await writeFile(join(root, ".gitignore"), "ignored/\n");
		await mkdir(join(root, "src/nested"), { recursive: true });
		await mkdir(join(root, "other/src"), { recursive: true });
		await mkdir(join(root, ".hidden"));
		await mkdir(join(root, "ignored"));
		await writeFile(join(root, "src/nested/a.ts"), "needle\n");
		await writeFile(join(root, "src/a.tsx"), "needle\n");
		await writeFile(join(root, "other/src/a.ts"), "needle\n");
		await writeFile(join(root, "other/src/binary"), new Uint8Array([0, 1, 2]));
		await writeFile(join(root, "other/src/large"), "x".repeat(SEARCH_LIMITS.fileBytes + 1));
		await writeFile(join(root, ".hidden/b.ts"), "needle\n");
		await writeFile(join(root, "ignored/no.ts"), "needle\n");
		const api = { env: files.env(root) } as unknown as ToolExecutionApi;
		const basename = JSON.stringify(await FindFiles.execute({ glob: "*.ts" }, api, context));
		expect(basename).toContain("src/nested/a.ts");
		expect(basename).toContain(".hidden/b.ts");
		expect(basename).not.toContain("a.tsx");
		expect(basename).not.toContain("ignored/no.ts");
		const anchored = JSON.stringify(await FindFiles.execute({ glob: "src/**/*.ts" }, api, context));
		expect(anchored).toContain("src/nested/a.ts");
		expect(anchored).not.toContain("other/src/a.ts");
		const braces = JSON.stringify(await FindFiles.execute({ glob: "./src/*.{ts,tsx}" }, api, context));
		expect(braces).toContain("src/a.tsx");
		expect(braces).not.toContain("src/nested/a.ts");
		expect(braces).toContain('"complete":true');
		const legacy = JSON.stringify(await FindFiles.execute({ query: "a.ts" }, api, context));
		expect(legacy).toContain("other/src/a.ts");
		expect(legacy).toContain("src/nested/a.ts");
		const limited = await FindFiles.execute({ glob: "*.ts", limit: 1 }, api, context);
		expect(limited.details).toMatchObject({ complete: false });
		const contentResult = await SearchText.execute({ query: "needle", glob: "src/**/*.ts" }, api, context);
		const content = JSON.stringify(contentResult);
		expect(contentResult.details).toEqual({ complete: true, skipped: 0 });
		expect(content).toContain("src/nested/a.ts:1:needle");
		expect(content).not.toContain("other/src/a.ts");
		expect(content).not.toContain("src/a.tsx");
		const legacyContent = JSON.stringify(
			await SearchText.execute({ query: "needle", filePattern: "other" }, api, context),
		);
		expect(legacyContent).toContain("other/src/a.ts:1:needle");
		expect(legacyContent).not.toContain("src/nested/a.ts");
		const noMatch = JSON.stringify(await SearchText.execute({ query: "absent", glob: "*.ts" }, api, context));
		expect(noMatch).toContain("Search complete");
		expect(noMatch).not.toContain("a.ts:1:needle");
		await expect(FindFiles.execute({ query: "a", glob: "*.ts" }, api, context)).rejects.toThrow("mutually exclusive");
		await expect(SearchText.execute({ query: "needle", filePattern: "a", glob: "*.ts" }, api, context)).rejects.toThrow(
			"mutually exclusive",
		);
	} finally {
		await files.close();
		await rm(root, { recursive: true, force: true });
	}
}, 30_000);

it("searches RE2 patterns line by line with case control and explicit syntax failures", async () => {
	const root = await mkdtemp(join(tmpdir(), "neko-search-regex-"));
	const files = new WorkspaceFiles();
	const source = `Alpha\r\nanswer 42\r\nERROR\r\n${"a".repeat(2000)}!\r\n`;
	try {
		await writeFile(join(root, "a.ts"), source);
		const api = { env: files.env(root) } as unknown as ToolExecutionApi;
		const result = JSON.stringify(
			await SearchText.execute({ query: "answer\\s+\\d+|ERROR", regex: true, contextLines: 1 }, api, context),
		);
		expect(result).toContain("a.ts:2:answer 42");
		expect(result).toContain("a.ts:3:ERROR");
		expect(result).toContain("a.ts:1:Alpha");
		expect(JSON.stringify(await SearchText.execute({ query: "answer\\s+\\d+" }, api, context))).not.toContain(
			"a.ts:2:answer 42",
		);
		expect(JSON.stringify(await SearchText.execute({ query: "error", regex: true }, api, context))).not.toContain(
			"a.ts:3:ERROR",
		);
		expect(
			JSON.stringify(await SearchText.execute({ query: "error", regex: true, caseSensitive: false }, api, context)),
		).toContain("a.ts:3:ERROR");
		expect(JSON.stringify(await SearchText.execute({ query: "^Alpha$", regex: true }, api, context))).toContain(
			"a.ts:1:Alpha",
		);
		expect(JSON.stringify(await SearchText.execute({ query: "([a-z]+)+$", regex: true }, api, context))).toContain(
			'"complete":true',
		);
		await expect(SearchText.execute({ query: "[", regex: true }, api, context)).rejects.toThrow();
		await expect(SearchText.execute({ query: "a(?=b)", regex: true }, api, context)).rejects.toThrow();
		expect(await readFile(join(root, "a.ts"), "utf8")).toBe(source);
	} finally {
		await files.close();
		await rm(root, { recursive: true, force: true });
	}
}, 30_000);

it("accepts a single file as path in find_files and search_text and explains unusable paths", async () => {
	const root = await mkdtemp(join(tmpdir(), "neko-file-path-"));
	const files = new WorkspaceFiles();
	try {
		await mkdir(join(root, ".git"));
		await writeFile(join(root, ".gitignore"), "ignored/\n");
		await mkdir(join(root, "src"));
		await mkdir(join(root, "ignored"));
		await writeFile(join(root, "src/a.ts"), "needle one\nplain\n");
		await writeFile(join(root, "src/b.ts"), "needle two\n");
		await writeFile(join(root, "ignored/c.ts"), "needle three\n");
		await writeFile(join(root, "src/bin"), new Uint8Array([0, 1, 2]));
		const api = { env: files.env(root) } as unknown as ToolExecutionApi;
		const absolute = join(root, "src/a.ts");
		// Tool output always uses forward slashes, also on Windows.
		const shown = absolute.replaceAll("\\", "/");

		for (const path of ["src/a.ts", absolute]) {
			const found = await FindFiles.execute({ path }, api, context);
			expect(JSON.stringify(found)).toContain(`file\\t${shown}`);
			expect(JSON.stringify(found)).not.toContain("b.ts");
			expect(found.details).toEqual({ complete: true, skipped: 0 });
			const searched = await SearchText.execute({ query: "needle", path, contextLines: 1 }, api, context);
			expect(JSON.stringify(searched)).toContain(`${shown}:1:needle one`);
			expect(JSON.stringify(searched)).toContain(`${shown}:2:plain`);
			expect(JSON.stringify(searched)).not.toContain("b.ts");
			expect(searched.details).toEqual({ complete: true, skipped: 0 });
		}

		const ignored = await SearchText.execute({ query: "needle", path: "ignored/c.ts" }, api, context);
		expect(JSON.stringify(ignored)).toContain("ignored/c.ts:1:needle three");
		const regex = await SearchText.execute({ query: "ne+dle \\w+", regex: true, path: "src/b.ts" }, api, context);
		expect(JSON.stringify(regex)).toContain("src/b.ts:1:needle two");

		const mismatch = await SearchText.execute({ query: "needle", path: "src/a.ts", glob: "*.py" }, api, context);
		expect(JSON.stringify(mismatch)).not.toContain("needle one");
		expect(mismatch.details).toEqual({ complete: true, skipped: 0 });
		const noQuery = await FindFiles.execute({ path: "src/a.ts", query: "zzz" }, api, context);
		expect(JSON.stringify(noQuery)).not.toContain("a.ts");

		const binary = await SearchText.execute({ query: "needle", path: "src/bin" }, api, context);
		expect(binary.details).toEqual({ complete: false, skipped: 1 });

		const directory = JSON.stringify(await SearchText.execute({ query: "needle", path: "src" }, api, context));
		expect(directory).toContain("src/a.ts:1:needle one");
		expect(directory).toContain("src/b.ts:1:needle two");

		await expect(SearchText.execute({ query: "x", path: "missing.ts" }, api, context)).rejects.toThrow(
			"Path not found: missing.ts",
		);
		await expect(FindFiles.execute({ path: "missing" }, api, context)).rejects.toThrow("Path not found: missing");
	} finally {
		await files.close();
		await rm(root, { recursive: true, force: true });
	}
}, 30_000);

it("discovers ignored-aware paths and searches literal UTF-8/CRLF without modifying files", async () => {
	const root = await mkdtemp(join(tmpdir(), "neko-agent-search-"));
	const files = new WorkspaceFiles();
	try {
		await mkdir(join(root, ".git"));
		await writeFile(join(root, ".git/HEAD"), "ref: refs/heads/main\n");
		await writeFile(join(root, ".gitignore"), "ignored/\n");
		await mkdir(join(root, "ignored"));
		await writeFile(join(root, "ignored/secret"), "needle");
		await mkdir(join(root, "中文 dir"));
		const target = join(root, "中文 dir/a.ts");
		const source = "before\r\nneedle $(touch NO) `echo`\r\nafter\r\n";
		await writeFile(target, source);
		const api = { env: files.env(root) } as unknown as ToolExecutionApi;
		const found = await FindFiles.execute({ query: "a.ts" }, api, context);
		expect(JSON.stringify(found)).toContain("中文 dir/a.ts");
		expect(JSON.stringify(await FindFiles.execute({}, api, context))).not.toContain("secret");
		const result = await SearchText.execute({ query: "needle $(touch NO) `echo`", contextLines: 1 }, api, context);
		expect(JSON.stringify(result)).toContain("a.ts:2:needle");
		expect(JSON.stringify(result)).toContain("a.ts:1:before");
		expect(JSON.stringify(result)).toContain('"complete":true');
		expect(await readFile(target, "utf8")).toBe(source);
		await writeFile(join(root, "binary"), new Uint8Array([0, 1, 2]));
		await writeFile(join(root, "large"), "x".repeat(SEARCH_LIMITS.fileBytes + 1));
		const partial = await SearchText.execute({ query: "absent" }, api, context);
		expect(JSON.stringify(partial)).toContain('"complete":false');
		expect(JSON.stringify(partial)).toContain('"skipped":2');
		const controller = new AbortController();
		controller.abort();
		await expect(FindFiles.execute({}, api, withAbortSignal(controller.signal, context))).rejects.toThrow();
		await expect(SearchText.execute({ query: "x", path: "missing" }, api, context)).rejects.toThrow();
	} finally {
		await files.close();
		await rm(root, { recursive: true, force: true });
	}
}, 30_000);

it("reports partial listings and bounded output instead of claiming absence", async () => {
	const files = new WorkspaceFiles();
	const env = files.env(process.cwd());
	env.listFiles = async () => ({
		ok: true,
		value: {
			entries: [
				{ path: "中文/a.ts", kind: "file" },
				{ path: "b.ts", kind: "file" },
			],
			truncated: true,
		},
	});
	try {
		const api = { env } as unknown as ToolExecutionApi;
		expect(JSON.stringify(await FindFiles.execute({ query: "missing" }, api, context))).toContain('"complete":false');
		expect(JSON.stringify(await FindFiles.execute({ limit: 1 }, api, context))).not.toContain("b.ts");
	} finally {
		await files.close();
	}
});

it("runs discover -> search -> native read through the actual runtime", async () => {
	const root = await mkdtemp(join(tmpdir(), "neko-search-chain-"));
	await writeFile(join(root, "evidence.ts"), "export const answer = 42;\n");
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("find_files", { query: "evidence" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("find_files", { glob: "evidence*" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("search_text", { query: "answer", filePattern: "evidence" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("search_text", { query: "answer\\s+\\d+", regex: true, glob: "evidence*" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("read", { path: "evidence.ts", offset: 1, limit: 1 })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxText("evidence.ts:1 defines answer = 42")]),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: root,
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
		providers: [faux.provider],
	});
	try {
		const answer = await runtime.waitAnswer(await runtime.submit("Find the answer definition"));
		expect(answer).toEqual({ status: "done", text: "evidence.ts:1 defines answer = 42" });
		const view = await runtime.follow();
		const saved = JSON.stringify(view.value.entries);
		expect(saved).toContain("Search complete");
		expect(saved).toContain("export const answer = 42");
		expect(saved).not.toMatch(/"type":"toolCall".*?"name":"bash"/);
		expect(await readFile(join(root, "evidence.ts"), "utf8")).toBe("export const answer = 42;\n");
		view.dispose();
	} finally {
		await runtime.close();
		await rm(root, { recursive: true, force: true });
	}
}, 30_000);

it("declares query as the first required search_text parameter and no longer accepts pattern", async () => {
	const schema = JSON.parse(JSON.stringify(SearchText.parameters)) as {
		properties: Record<string, unknown>;
		required: string[];
	};
	expect(Object.keys(schema.properties)[0]).toBe("query");
	expect(schema.required).toEqual(["query"]);
	expect(schema.properties).not.toHaveProperty("pattern");

	const root = await mkdtemp(join(tmpdir(), "neko-search-legacy-"));
	await writeFile(join(root, "evidence.ts"), "export const answer = 42;\n");
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("search_text", { pattern: "answer" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("search_text", { query: "answer" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("done")]),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: root,
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
		providers: [faux.provider],
	});
	try {
		expect(await runtime.waitAnswer(await runtime.submit("Find the answer"))).toEqual({ status: "done", text: "done" });
		const view = await runtime.follow();
		const results = view.value.entries.flatMap((entry) =>
			entry.kind === "pi.tool-result" ? [JSON.stringify(entry)] : [],
		);
		expect(results).toHaveLength(2);
		const [rejected, found] = results as [string, string];
		expect(rejected).toContain("invalid_arguments");
		expect(rejected).toContain("query: missing");
		expect(rejected).not.toContain("export const answer");
		expect(found).toContain("export const answer = 42");
		view.dispose();
	} finally {
		await runtime.close();
		await rm(root, { recursive: true, force: true });
	}
}, 30_000);

it("uses environment path semantics for Windows paths and marks read failures/byte truncation", async () => {
	const files = new WorkspaceFiles();
	const env = files.env(process.cwd());
	env.absolutePath = async () => ({ ok: true, value: "C:\\work dir" });
	env.joinPath = async (parts) => ({ ok: true, value: parts.join("\\") });
	env.listFiles = async () => ({
		ok: true,
		value: { entries: [{ path: "中文/a.ts", kind: "file" }], truncated: false },
	});
	try {
		const api = { env } as unknown as ToolExecutionApi;
		expect(JSON.stringify(await FindFiles.execute({}, api, context))).toContain("C:/work dir/中文/a.ts");
		env.openBinaryReader = async () => {
			throw new Error("access denied");
		};
		// Native env methods return tagged errors; an adapter throwing remains an explicit tool failure.
		await expect(SearchText.execute({ query: "x" }, api, context)).rejects.toThrow("access denied");
		env.openBinaryReader = async () =>
			({ ok: false, error: { code: "permission-denied", message: "access denied" } }) as never;
		const failed = await SearchText.execute({ query: "x" }, api, context);
		expect(failed.details).toEqual({ complete: false, skipped: 1 });
		env.listFiles = async () => ({
			ok: true,
			value: { entries: [{ path: "x".repeat(SEARCH_LIMITS.outputBytes), kind: "file" }], truncated: false },
		});
		const bounded = await FindFiles.execute({}, api, context);
		expect(bounded.details).toMatchObject({ complete: false });
		expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThan(SEARCH_LIMITS.outputBytes);
	} finally {
		await files.close();
	}
});

it("aborts a slow environment on the deadline", async () => {
	const files = new WorkspaceFiles();
	const env = files.env(process.cwd());
	env.listFiles = async (_path, _options, ctx) =>
		new Promise((_resolve, reject) => {
			const abort = () => reject(ctx.abortSignal?.reason);
			ctx.abortSignal?.addEventListener("abort", abort, { once: true });
			if (ctx.abortSignal?.aborted) abort();
		});
	const original = SEARCH_LIMITS.timeoutMs;
	SEARCH_LIMITS.timeoutMs = 50;
	try {
		await expect(SearchText.execute({ query: "x" }, { env } as unknown as ToolExecutionApi, context)).rejects.toThrow(
			"timed out",
		);
	} finally {
		SEARCH_LIMITS.timeoutMs = original;
		await files.close();
	}
}, 5000);
