import { expect, it } from "vitest";
import {
	type DiffRow,
	diffPathFromSummary,
	languageFromPath,
	parseDiffLine,
	renderDiffRows,
} from "../src/client/lib/diff-highlight.ts";

const kind = (rows: DiffRow[], i: number): string => rows[i]?.kind ?? "";
const html = (rows: DiffRow[], i: number): string => rows[i]?.html ?? "";
const gutter = (rows: DiffRow[], i: number): string => rows[i]?.gutter ?? "";

// edit 上游格式（带行号）+ 跨行字符串：删除 var/新增 const，字符串跨第 2、3 行。
const TS_DIFF = [
	" 1 const a = 1;",
	'-2 var s = "alpha',
	'-3   beta";',
	'+2 const s = "alpha',
	'+3   beta";',
	" 4 const b = 2;",
].join("\n");

it("parses both diff line formats", () => {
	expect(parseDiffLine("+123 content")).toEqual({ prefix: "+", lineNum: "123", content: "content" });
	expect(parseDiffLine("-45 content")).toEqual({ prefix: "-", lineNum: "45", content: "content" });
	expect(parseDiffLine(" 12 content")).toEqual({ prefix: " ", lineNum: "12", content: "content" });
	expect(parseDiffLine("+ content", "write")).toEqual({ prefix: "+", lineNum: "", content: "content" });
	expect(parseDiffLine("not a diff line")).toBeNull();
	expect(parseDiffLine("")).toBeNull();
});

it("rebuilds new/old documents and maps tokens back to diff rows", () => {
	const { kind: mode, rows } = renderDiffRows(TS_DIFF, "ts");
	expect(mode).toBe("highlighted");
	expect(rows.map((r) => r.kind)).toEqual(["context", "removed", "removed", "added", "added", "context"]);
	expect(rows.map((r) => r.gutter)).toEqual([" 1", "-2", "-3", "+2", "+3", " 4"]);
	// context 行取新文件 token。
	expect(html(rows, 0)).toContain("hljs-keyword");
	expect(html(rows, 0)).toContain("const");
	// 删除行取旧文件 token（旧文档是 var，新文档是 const）。
	expect(html(rows, 1)).toContain("hljs-keyword");
	expect(html(rows, 1)).toContain("var");
	expect(html(rows, 3)).toContain("const");
	// 跨行字符串：新增第 3 行的开标签由标签栈延续（行首重新打开 hljs-string）。
	expect(html(rows, 4).startsWith('<span class="hljs-string">')).toBe(true);
	expect(html(rows, 4)).toContain("beta");
	// hljs 输出已转义，不出现原始脚本标记。
	expect(rows.map((r) => r.html).join("")).not.toContain("<script");
});

it("continues block comment highlighting across context and changed lines", () => {
	const diff = [" 1 /* header", "-2  old tail */ let x = 1;", "+2  new tail */ let x = 2;"].join("\n");
	const { kind: mode, rows } = renderDiffRows(diff, "ts");
	expect(mode).toBe("highlighted");
	expect(html(rows, 2).startsWith('<span class="hljs-comment">')).toBe(true);
	expect(html(rows, 2)).toContain("new tail");
});

it("renders write diffs as fully added highlighted rows", () => {
	const { kind: mode, rows } = renderDiffRows('+ const a = 1;\n+ const b = "x";', "ts", "write");
	expect(mode).toBe("highlighted");
	expect(rows.map((r) => r.kind)).toEqual(["added", "added"]);
	expect(rows.map((r) => r.gutter)).toEqual(["+", "+"]);
	expect(html(rows, 0)).toContain("hljs-keyword");
	expect(html(rows, 1)).toContain("hljs-string");
});

it("preserves write indentation, leading numbers, and empty rows outside the gutter", () => {
	for (const content of ["    return 1", "123 + 4", "  7 padded", "\t123", "", "  "]) {
		expect(parseDiffLine(`+ ${content}`, "write")).toEqual({ prefix: "+", lineNum: "", content });
		for (const lang of ["ts", undefined]) {
			const { rows } = renderDiffRows(`+ ${content}`, lang, "write");
			expect(rows[0]?.gutter).toBe("+");
			expect(rows[0]?.html.replace(/<[^>]*>/g, "")).toBe(content);
		}
	}
	// 相同文本在 edit 中确实含有 padded 行号。
	expect(parseDiffLine("+   7 padded", "edit")).toEqual({ prefix: "+", lineNum: "   7", content: "padded" });
});

it("falls back to add/remove-only coloring for unknown languages", () => {
	expect(languageFromPath("file.weird")).toBeUndefined();
	const { kind: mode, rows } = renderDiffRows(TS_DIFF, undefined);
	expect(mode).toBe("plain");
	expect(rows).toHaveLength(6);
	// 内容不缺失、已转义、无语法类名。
	expect(html(rows, 1)).toBe("var s = &quot;alpha");
	expect(html(rows, 4)).toBe("  beta&quot;;");
	expect(rows.map((r) => r.html).join("")).not.toContain("hljs-");
	expect(rows.map((r) => r.gutter)).toEqual([" 1", "-2", "-3", "+2", "+3", " 4"]);
});

it("keeps unparseable lines without breaking row mapping", () => {
	const { kind: mode, rows } = renderDiffRows("+++ b/foo.ts\n 1 const a = 1;", "ts");
	expect(mode).toBe("highlighted");
	expect(rows).toHaveLength(2);
	expect(kind(rows, 0)).toBe("context");
	expect(html(rows, 0)).toBe("+++ b/foo.ts");
	expect(html(rows, 1)).toContain("hljs-keyword");
});

it("tolerates a trailing newline", () => {
	const { rows } = renderDiffRows("+ const a = 1;\n", "ts", "write");
	expect(rows).toHaveLength(2);
	expect(kind(rows, 1)).toBe("context");
	expect(gutter(rows, 1)).toBe("");
});

it("infers highlight languages from file paths", () => {
	expect(languageFromPath("src/foo.ts")).toBe("ts");
	expect(languageFromPath("a/b/c.py")).toBe("py");
	expect(languageFromPath("x.sh")).toBe("sh");
	expect(languageFromPath("README.md")).toBe("md");
	expect(languageFromPath("noext")).toBeUndefined();
	expect(languageFromPath(".env")).toBeUndefined();
	expect(languageFromPath("file.weird")).toBeUndefined();
	expect(languageFromPath(null)).toBeUndefined();
});

it("extracts the target path from tool summaries", () => {
	expect(diffPathFromSummary("write", "src/a.ts")).toBe("src/a.ts");
	expect(diffPathFromSummary("write", "")).toBeNull();
	expect(diffPathFromSummary("edit", "src/a.ts (3 edits)")).toBe("src/a.ts");
	expect(diffPathFromSummary("edit", "很長的前綴…中間截斷名稱.ts (1 edits)")).toBe("很長的前綴…中間截斷名稱.ts");
	expect(diffPathFromSummary("edit", "no suffix")).toBeNull();
	expect(diffPathFromSummary("bash", "ls -la")).toBeNull();
});

it("parses unified git diff with hunks, dual line numbers, meta lines, and intra-line word diff", () => {
	const unified = [
		"diff --git a/src/app.ts b/src/app.ts",
		"index 1111111..2222222 100644",
		"--- a/src/app.ts",
		"+++ b/src/app.ts",
		"@@ -10,4 +10,4 @@ export function greet() {",
		" const prefix = 'hi';",
		"-const target = 'oldName';",
		"+const target = 'newName';",
		" return prefix + target;",
		"\\ No newline at end of file",
	].join("\n");

	const { kind: mode, rows } = renderDiffRows(unified, "ts", "git");
	expect(mode).toBe("highlighted");
	expect(rows.map((r) => r.kind)).toEqual(["hunk", "context", "removed", "added", "context", "meta"]);
	expect(rows[0]?.html).toContain("@@ -10,4 +10,4 @@");
	expect(rows[1]).toMatchObject({ oldLine: "10", newLine: "10", sign: " " });
	expect(rows[2]).toMatchObject({ oldLine: "11", newLine: "", sign: "-" });
	expect(rows[3]).toMatchObject({ oldLine: "", newLine: "11", sign: "+" });
	expect(rows[4]).toMatchObject({ oldLine: "12", newLine: "12", sign: " " });
	expect(rows[5]?.kind).toBe("meta");
	expect(rows[2]?.html).toContain('<mark class="diff-word-del">');
	expect(rows[2]?.html).toContain("old");
	expect(rows[3]?.html).toContain('<mark class="diff-word-add">');
	expect(rows[3]?.html).toContain("new");
	// Tags stay properly nested: every opening <mark> has a matching </mark>.
	expect((rows[2]?.html.match(/<mark /g) ?? []).length).toBe((rows[2]?.html.match(/<\/mark>/g) ?? []).length);
	expect((rows[3]?.html.match(/<mark /g) ?? []).length).toBe((rows[3]?.html.match(/<\/mark>/g) ?? []).length);
});

it("skips intra-line word diff on overlong lines to stay responsive", () => {
	const longOld = `-${"a".repeat(1200)}old`;
	const longNew = `+${"a".repeat(1200)}new`;
	const unified = `@@ -1,1 +1,1 @@\n${longOld}\n${longNew}`;
	const { rows } = renderDiffRows(unified, undefined, "git");
	expect(rows[1]?.html).not.toContain("diff-word-del");
	expect(rows[2]?.html).not.toContain("diff-word-add");
});

it("renders metadata-only git changes as meta rows instead of an empty diff", () => {
	const modeDiff = ["diff --git a/run.sh b/run.sh", "old mode 100644", "new mode 100755"].join("\n");
	const modeResult = renderDiffRows(modeDiff, "sh", "git");
	expect(modeResult.rows.map((r) => r.kind)).toEqual(["meta", "meta"]);
	expect(modeResult.rows.map((r) => r.html)).toEqual(["old mode 100644", "new mode 100755"]);

	const emptyNewDiff = ["diff --git a/empty.txt b/empty.txt", "new file mode 100644", "index 0000000..e69de29"].join(
		"\n",
	);
	const emptyResult = renderDiffRows(emptyNewDiff, undefined, "git");
	expect(emptyResult.rows.map((r) => r.kind)).toEqual(["meta"]);
	expect(emptyResult.rows[0]?.html).toBe("new file mode 100644");

	const pureRename = ["diff --git a/a.ts b/b.ts", "similarity index 100%", "rename from a.ts", "rename to b.ts"].join(
		"\n",
	);
	const renameResult = renderDiffRows(pureRename, "ts", "git");
	expect(renameResult.rows.map((r) => r.kind)).toEqual(["meta", "meta", "meta"]);
	expect(renameResult.rows.map((r) => r.html)).toEqual(["similarity index 100%", "rename from a.ts", "rename to b.ts"]);
});

it("keeps Unicode surrogate pairs intact in intra-line word highlights", () => {
	const unified = ["@@ -1,1 +1,1 @@", "-hello 😀", "+hello 😃"].join("\n");
	const { rows } = renderDiffRows(unified, undefined, "git");
	expect(rows[1]?.html).toBe('hello <mark class="diff-word-del">😀</mark>');
	expect(rows[2]?.html).toBe('hello <mark class="diff-word-add">😃</mark>');
	// Ensure no lone UTF-16 surrogates exist anywhere in the rendered HTML
	const hasLoneSurrogate = (s: string) =>
		/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);
	expect(hasLoneSurrogate(rows[1]?.html ?? "")).toBe(false);
	expect(hasLoneSurrogate(rows[2]?.html ?? "")).toBe(false);
});
