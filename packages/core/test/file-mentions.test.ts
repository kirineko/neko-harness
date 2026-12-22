import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { rm, trySymlink } from "../../../test/temp-dir.ts";
import { anchoredMention, mentionAt, replaceMention } from "../src/file-mentions.ts";
import { WorkspaceFiles, workspaceTarget } from "../src/workspace-files.ts";

it("replaces only the active reference and preserves quoted directory cursors", () => {
	expect(mentionAt("mail@example.com", 16)).toBeNull();
	const text = '查看 @"my fi 后文';
	const token = mentionAt(text, 10)!;
	const result = replaceMention(text, token, "my files/a.ts", false);
	expect(result.text).toBe('查看 "my files/a.ts"  后文');
	const directory = replaceMention("@src", mentionAt("@src", 4)!, "my files", true);
	expect(directory.text).toBe('"my files/"');
	expect(directory.cursor).toBe(directory.text.length - 1);
});

it.each([
	{ name: "a plain path", path: "src/a.ts", expected: "src/a.ts " },
	{ name: "a space", path: "my files/a.ts", expected: '"my files/a.ts" ' },
	{ name: "Chinese punctuation", path: "笔记，草稿.md", expected: '"笔记，草稿.md" ' },
	{ name: "Chinese letters only", path: "文档/说明.md", expected: "文档/说明.md " },
	{ name: "a leading !", path: "!notes.md", expected: "./!notes.md " },
	{ name: "a leading ! with a space", path: "!my notes.md", expected: '"./!my notes.md" ' },
	{ name: "a leading @", path: "@scope/a.ts", expected: "@scope/a.ts " },
])("inserts the path without the @ trigger: $name", ({ path, expected }) => {
	expect(replaceMention("@", mentionAt("@", 1)!, path, false).text).toBe(expected);
});

it("keeps completing inside a directory whose name starts with @", () => {
	const text = "看 @@scope/";
	expect(mentionAt(text, text.length)).toEqual({ start: 2, end: text.length, query: "@scope/" });
	expect(mentionAt("a mail@example.com", 18)).toBeNull();
});

it("keeps typed quotes and replaces the closing quote after the cursor", () => {
	const text = '@"src/" rest';
	const result = replaceMention(text, mentionAt(text, 6)!, "src/a.ts", false);
	expect(result).toEqual({ text: '"src/a.ts"  rest', cursor: 11, end: 7, inserted: '"src/a.ts"' });
});

it("continues an inserted directory until the path is left", () => {
	const directory = replaceMention("see @", mentionAt("see @", 5)!, "my dir", true);
	const anchor = { before: "see ", inserted: directory.inserted };
	expect(anchoredMention(directory.text, directory.cursor, anchor)).toEqual({
		start: 4,
		end: directory.cursor,
		query: "my dir/",
	});
	expect(anchoredMention('see "my dir/a b', 15, anchor)?.query).toBe("my dir/a b");
	expect(anchoredMention(directory.text, directory.text.length, anchor)).toBeNull();
	expect(anchoredMention('Saw "my dir/"', 12, anchor)).toBeNull();
	expect(anchoredMention("see src/a b", 11, { before: "see ", inserted: "src/" })).toBeNull();
});

it("scopes discovery, honors ignores and never returns outside symlinks", async () => {
	const root = await mkdtemp(join(tmpdir(), "neko-files-"));
	const files = new WorkspaceFiles();
	try {
		await mkdir(join(root, ".git"));
		await writeFile(join(root, ".git/HEAD"), "ref: refs/heads/main\n");
		await mkdir(join(root, "src"));
		await mkdir(join(root, "my files"));
		await writeFile(join(root, "my files/example.ts"), "example");
		await mkdir(join(root, "ignored"));
		await writeFile(join(root, ".gitignore"), "ignored/\n");
		await writeFile(join(root, ".hidden"), "h");
		await writeFile(join(root, "src/runtime.ts"), "secret body");
		await writeFile(join(root, "ignored/runtime.ts"), "no");
		const linked = trySymlink(tmpdir(), join(root, "outside"));
		const signal = new AbortController().signal;
		const result = await files.search(root, "runtime", signal);
		expect(result.entries.map((e) => e.path)).toEqual(["src/runtime.ts"]);
		const top = await files.search(root, "", signal);
		expect(top.entries).toContainEqual({ name: "src", path: "src", kind: "directory" });
		expect(top.entries).toContainEqual({ name: "my files", path: "my files", kind: "directory" });
		expect((await files.search(root, "example", signal)).entries).toEqual([
			{ name: "example.ts", path: "my files/example.ts", kind: "file" },
		]);
		expect((await files.search(root, "my files/", signal)).entries).toEqual([
			{ name: "example.ts", path: "my files/example.ts", kind: "file" },
		]);
		expect(JSON.stringify(result)).not.toContain("secret body");
		expect((await files.search(root, "", signal)).entries.some((e) => e.path === ".hidden")).toBe(true);
		if (linked) await expect(workspaceTarget(root, "outside")).rejects.toThrow("outside");
		await expect(files.search(root, "../", signal)).rejects.toThrow("relative");
		const abort = new AbortController();
		abort.abort();
		await expect(files.search(root, "", abort.signal)).rejects.toThrow();
	} finally {
		await files.close();
		await rm(root, { recursive: true, force: true });
	}
});
