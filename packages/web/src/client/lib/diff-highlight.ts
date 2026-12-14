import hljs from "highlight.js/lib/core";
import { escapeHtml, isHighlightable } from "./highlight.ts";

export type DiffFormat = "edit" | "write" | "git";

/** 一条待渲染的 diff 行：增删/hunk/meta 种类、行号列、符号列、行内容 HTML。 */
export type DiffRow = {
	kind: "added" | "removed" | "context" | "hunk" | "meta";
	/** 原始行号文本（"+123"/"-45"/" 12"；write 行仅 "+"；git 模式供单列回退），渲染时弱化显示。 */
	gutter: string;
	/** Unified Git diff 旧文件行号。 */
	oldLine?: string;
	/** Unified Git diff 新文件行号。 */
	newLine?: string;
	/** Unified Git diff 符号列（+ / - / 空格）。 */
	sign?: "+" | "-" | " ";
	/** 行内容 HTML：语法高亮 span 与词级 mark 标记或转义纯文本；注入前需经 DOMPurify 消毒。 */
	html: string;
};

/** highlighted=两层着色（语法 token + 增删底色）；plain=仅增删着色（语言不可识别/高亮失败回退）。 */
export type DiffRows = { kind: "highlighted" | "plain"; rows: DiffRow[] };

export type RenderDiffOptions = {
	/** Enable lightweight intra-line change emphasis on paired removed/added lines. Defaults to true for `"git"`. */
	readonly wordDiff?: boolean;
};

const MAX_WORD_DIFF_LINE_LEN = 1000;
const MAX_WORD_DIFF_PAIR_BLOCK = 24;

/**
 * 解析单条 diff 行："+123 content"/"-45 content"/" 12 content"（edit 上游格式）
 * write 投影合成仅移除单个 "+ " 前缀；必须按工具名指定格式，避免把内容识别为行号。
 */
export function parseDiffLine(
	line: string,
	format: "edit" | "write" = "edit",
): { prefix: "+" | "-" | " "; lineNum: string; content: string } | null {
	if (format === "write") {
		return line.startsWith("+ ") ? { prefix: "+", lineNum: "", content: line.slice(2) } : null;
	}
	const match = line.match(/^([+\- ])( *\d+) (.*)$/);
	const prefix = match?.[1];
	if (prefix !== "+" && prefix !== "-" && prefix !== " ") return null;
	return { prefix, lineNum: match?.[2] ?? "", content: match?.[3] ?? "" };
}

/** 从工具名与参数摘要取目标文件路径（edit/write）；其余工具或取不到返回 null。 */
export function diffPathFromSummary(name: string, summary: string): string | null {
	if (name === "write") {
		const path = summary.trim();
		return path === "" ? null : path;
	}
	if (name === "edit") {
		const match = summary.match(/^(.*) \(\d+ edits\)$/);
		const path = (match?.[1] ?? "").trim();
		return path === "" ? null : path;
	}
	return null;
}

/** 按文件路径扩展名推断 hljs 语言（已注册别名如 ts/py/sh 可解析）；不可识别返回 undefined。 */
export function languageFromPath(path: string | null | undefined): string | undefined {
	if (path == null) return undefined;
	const base = path.split("/").pop() ?? "";
	const dot = base.lastIndexOf(".");
	if (dot <= 0) return undefined;
	const ext = base
		.slice(dot + 1)
		.trim()
		.toLowerCase();
	return isHighlightable(ext) ? ext : undefined;
}

/** Compute intra-line changed spans [start, end) in Unicode code-point indices via common prefix/suffix. */
function computeChangedSpans(
	oldText: string,
	newText: string,
): { oldSpan: [number, number] | null; newSpan: [number, number] | null } | null {
	if (
		oldText === newText ||
		oldText.length === 0 ||
		newText.length === 0 ||
		oldText.length > MAX_WORD_DIFF_LINE_LEN ||
		newText.length > MAX_WORD_DIFF_LINE_LEN
	) {
		return null;
	}
	const oldChars = Array.from(oldText);
	const newChars = Array.from(newText);

	let pre = 0;
	const minLen = Math.min(oldChars.length, newChars.length);
	while (pre < minLen && oldChars[pre] === newChars[pre]) pre++;

	let suf = 0;
	while (suf < minLen - pre && oldChars[oldChars.length - 1 - suf] === newChars[newChars.length - 1 - suf]) {
		suf++;
	}

	const oldEnd = oldChars.length - suf;
	const newEnd = newChars.length - suf;
	const unchanged = pre + suf;
	// If almost nothing is shared (wholly rewritten line), row-level highlight is cleaner than painting the whole line.
	if (unchanged < Math.max(oldChars.length, newChars.length) * 0.2) return null;

	return {
		oldSpan: oldEnd > pre ? [pre, oldEnd] : null,
		newSpan: newEnd > pre ? [pre, newEnd] : null,
	};
}

/**
 * Wrap plain-text range [start, end) inside hljs HTML with `<mark class="...">`,
 * splitting cleanly around `<span>` boundaries so tags remain strictly balanced.
 */
function wrapHtmlTextRange(html: string, start: number, end: number, className: string): string {
	if (start >= end || html.length === 0) return html;
	let out = "";
	let textPos = 0;
	let markOpen = false;
	let i = 0;

	const openMark = () => {
		if (!markOpen) {
			out += `<mark class="${className}">`;
			markOpen = true;
		}
	};
	const closeMark = () => {
		if (markOpen) {
			out += "</mark>";
			markOpen = false;
		}
	};

	while (i < html.length) {
		if (html[i] === "<") {
			const closeIdx = html.indexOf(">", i);
			if (closeIdx < 0) break;
			const tag = html.slice(i, closeIdx + 1);
			const wasOpen = markOpen;
			closeMark();
			out += tag;
			if (wasOpen && textPos < end) openMark();
			i = closeIdx + 1;
			continue;
		}

		let token: string;
		if (html[i] === "&") {
			const semi = html.indexOf(";", i + 1);
			if (semi > i && semi - i <= 12) {
				token = html.slice(i, semi + 1);
				i = semi + 1;
			} else {
				token = html[i]!;
				i += 1;
			}
		} else {
			const cp = html.codePointAt(i) ?? 0;
			const step = cp > 0xffff ? 2 : 1;
			token = html.slice(i, i + step);
			i += step;
		}

		if (textPos >= start && textPos < end) openMark();
		else closeMark();
		out += token;
		textPos += 1;
	}
	closeMark();
	return out;
}

function applyPairedWordDiff(rows: DiffRow[], rawContents: readonly (string | null)[]): void {
	let i = 0;
	while (i < rows.length) {
		if (rows[i]?.kind !== "removed") {
			i++;
			continue;
		}
		const delStart = i;
		while (i < rows.length && rows[i]?.kind === "removed") i++;
		const delEnd = i;
		const addStart = i;
		while (i < rows.length && rows[i]?.kind === "added") i++;
		const addEnd = i;

		const delCount = delEnd - delStart;
		const addCount = addEnd - addStart;
		const pairCount = Math.min(delCount, addCount);
		if (pairCount === 0 || pairCount > MAX_WORD_DIFF_PAIR_BLOCK) continue;

		for (let k = 0; k < pairCount; k++) {
			const delIdx = delStart + k;
			const addIdx = addStart + k;
			const oldText = rawContents[delIdx];
			const newText = rawContents[addIdx];
			if (oldText == null || newText == null) continue;
			const spans = computeChangedSpans(oldText, newText);
			if (!spans) continue;
			if (spans.oldSpan) {
				rows[delIdx] = {
					...rows[delIdx]!,
					html: wrapHtmlTextRange(rows[delIdx]!.html, spans.oldSpan[0], spans.oldSpan[1], "diff-word-del"),
				};
			}
			if (spans.newSpan) {
				rows[addIdx] = {
					...rows[addIdx]!,
					html: wrapHtmlTextRange(rows[addIdx]!.html, spans.newSpan[0], spans.newSpan[1], "diff-word-add"),
				};
			}
		}
	}
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

function isMeaningfulGitMetadataHeader(line: string): boolean {
	return (
		line.startsWith("old mode ") ||
		line.startsWith("new mode ") ||
		line.startsWith("deleted file mode ") ||
		line.startsWith("new file mode ") ||
		line.startsWith("copy from ") ||
		line.startsWith("copy to ") ||
		line.startsWith("rename from ") ||
		line.startsWith("rename to ") ||
		line.startsWith("similarity index ") ||
		line.startsWith("dissimilarity index ")
	);
}

function isGitPreambleHeader(line: string): boolean {
	return (
		line.startsWith("diff --git ") ||
		line.startsWith("index ") ||
		line.startsWith("--- ") ||
		line.startsWith("+++ ") ||
		isMeaningfulGitMetadataHeader(line)
	);
}

type GitParsedItem =
	| { kind: "hunk"; raw: string }
	| { kind: "meta"; raw: string }
	| { kind: "added" | "removed" | "context"; oldLine: string; newLine: string; sign: "+" | "-" | " "; content: string };

function renderGitDiffRows(diff: string, language: string | undefined, wordDiff: boolean): DiffRows {
	const rawLines = diff.replace(/\r\n/g, "\n").split("\n");
	// Strip a single trailing empty line produced by trailing newline in unified diff output.
	if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();

	const items: GitParsedItem[] = [];
	const preambleMeta: string[] = [];
	let hasHunk = false;
	let inHunk = false;
	let oldNum = 0;
	let newNum = 0;

	for (const line of rawLines) {
		const hunkMatch = HUNK_RE.exec(line);
		if (hunkMatch) {
			hasHunk = true;
			inHunk = true;
			oldNum = Number.parseInt(hunkMatch[1]!, 10) || 1;
			newNum = Number.parseInt(hunkMatch[2]!, 10) || 1;
			items.push({ kind: "hunk", raw: line });
			continue;
		}
		if (!inHunk) {
			if (isMeaningfulGitMetadataHeader(line)) {
				preambleMeta.push(line);
				continue;
			}
			if (isGitPreambleHeader(line) || line === "") continue;
			items.push({ kind: "meta", raw: line });
			continue;
		}
		if (line.startsWith("\\ ")) {
			items.push({ kind: "meta", raw: line });
			continue;
		}
		if (line.startsWith("diff --git ")) {
			inHunk = false;
			continue;
		}
		if (line.startsWith("+")) {
			items.push({ kind: "added", oldLine: "", newLine: String(newNum++), sign: "+", content: line.slice(1) });
		} else if (line.startsWith("-")) {
			items.push({ kind: "removed", oldLine: String(oldNum++), newLine: "", sign: "-", content: line.slice(1) });
		} else if (line.startsWith(" ")) {
			items.push({
				kind: "context",
				oldLine: String(oldNum++),
				newLine: String(newNum++),
				sign: " ",
				content: line.slice(1),
			});
		} else {
			items.push({ kind: "meta", raw: line });
		}
	}

	if (!hasHunk && items.length === 0 && preambleMeta.length > 0) {
		for (const meta of preambleMeta) items.push({ kind: "meta", raw: meta });
	}

	const newDoc: string[] = [];
	const oldDoc: string[] = [];
	const newAt: number[] = [];
	const oldAt: number[] = [];
	const rawContents: (string | null)[] = [];

	for (const item of items) {
		if (item.kind === "hunk" || item.kind === "meta") {
			newAt.push(-1);
			oldAt.push(-1);
			rawContents.push(null);
			continue;
		}
		rawContents.push(item.content);
		if (item.kind !== "removed") {
			newAt.push(newDoc.length);
			newDoc.push(item.content);
		} else {
			newAt.push(-1);
		}
		if (item.kind !== "added") {
			oldAt.push(oldDoc.length);
			oldDoc.push(item.content);
		} else {
			oldAt.push(-1);
		}
	}

	const lang = language !== undefined && isHighlightable(language) ? language : undefined;
	let mode: "highlighted" | "plain" = "plain";
	let newHtml = newDoc.map(escapeHtml);
	let oldHtml = oldDoc.map(escapeHtml);

	if (lang !== undefined) {
		try {
			newHtml = splitHighlightedLines(hljs.highlight(newDoc.join("\n"), { language: lang }).value);
			oldHtml = splitHighlightedLines(hljs.highlight(oldDoc.join("\n"), { language: lang }).value);
			mode = "highlighted";
		} catch {
			// Fallback to escaped plain lines
		}
	}

	const rows: DiffRow[] = items.map((item, idx) => {
		if (item.kind === "hunk") return { kind: "hunk", gutter: "", html: escapeHtml(item.raw) };
		if (item.kind === "meta") return { kind: "meta", gutter: "", html: escapeHtml(item.raw) };
		const html = item.kind === "removed" ? (oldHtml[oldAt[idx] ?? -1] ?? "") : (newHtml[newAt[idx] ?? -1] ?? "");
		const gutter =
			item.kind === "added" ? `+${item.newLine}` : item.kind === "removed" ? `-${item.oldLine}` : ` ${item.newLine}`;
		return {
			kind: item.kind,
			gutter,
			oldLine: item.oldLine,
			newLine: item.newLine,
			sign: item.sign,
			html,
		};
	});

	if (wordDiff) applyPairedWordDiff(rows, rawContents);
	return { kind: mode, rows };
}

/**
 * 展示型 diff → 按行渲染模型。
 * 重组「新文件」（context+新增行）与「旧文件」（context+删除行），按语言对完整文档
 * 整体高亮（保留跨行字符串/块注释上下文），高亮 HTML 按行切分（跨行开标签延续到下一行），
 * 再映射回 diff 行：新增行取新文件 token、删除行取旧文件 token、context 行取新文件。
 * 语言不可识别或高亮失败回退为仅增删着色（html 为转义纯文本），不报错、不缺失内容。
 */
export function renderDiffRows(
	diff: string,
	language: string | undefined,
	format: DiffFormat = "edit",
	options?: RenderDiffOptions,
): DiffRows {
	const wordDiff = options?.wordDiff ?? format === "git";
	if (format === "git") return renderGitDiffRows(diff, language, wordDiff);

	const rawLines = diff.split("\n");
	const parsed = rawLines.map((line) => parseDiffLine(line, format));

	const newDoc: string[] = [];
	const oldDoc: string[] = [];
	const newAt: number[] = [];
	const oldAt: number[] = [];
	const rawContents: (string | null)[] = [];
	for (let i = 0; i < parsed.length; i++) {
		const p = parsed[i];
		if (p === undefined || p === null) {
			newAt.push(-1);
			oldAt.push(-1);
			rawContents.push(null);
			continue;
		}
		rawContents.push(p.content);
		if (p.prefix !== "-") {
			newAt.push(newDoc.length);
			newDoc.push(p.content);
		} else {
			newAt.push(-1);
		}
		if (p.prefix !== "+") {
			oldAt.push(oldDoc.length);
			oldDoc.push(p.content);
		} else {
			oldAt.push(-1);
		}
	}

	const lang = language !== undefined && isHighlightable(language) ? language : undefined;
	let mode: "highlighted" | "plain" = "plain";
	let newHtml = newDoc.map(escapeHtml);
	let oldHtml = oldDoc.map(escapeHtml);
	if (lang !== undefined) {
		try {
			newHtml = splitHighlightedLines(hljs.highlight(newDoc.join("\n"), { language: lang }).value);
			oldHtml = splitHighlightedLines(hljs.highlight(oldDoc.join("\n"), { language: lang }).value);
			mode = "highlighted";
		} catch {
			// 高亮失败回退纯文本行
		}
	}
	const rows = mapRows(rawLines, parsed, newAt, oldAt, newHtml, oldHtml);
	if (wordDiff && format === "edit") applyPairedWordDiff(rows, rawContents);
	return { kind: mode, rows };
}

function mapRows(
	rawLines: string[],
	parsed: ReadonlyArray<{ prefix: "+" | "-" | " "; lineNum: string; content: string } | null>,
	newAt: readonly number[],
	oldAt: readonly number[],
	newHtml: readonly string[],
	oldHtml: readonly string[],
): DiffRow[] {
	return parsed.map((p, i) => {
		if (p === null) return { kind: "context", gutter: "", html: escapeHtml(rawLines[i] ?? "") };
		const gutter = `${p.prefix}${p.lineNum}`;
		if (p.prefix === "-") return { kind: "removed", gutter, sign: "-", html: oldHtml[oldAt[i] ?? -1] ?? "" };
		const html = newHtml[newAt[i] ?? -1] ?? "";
		return p.prefix === "+" ? { kind: "added", gutter, sign: "+", html } : { kind: "context", gutter, sign: " ", html };
	});
}

/** 把 hljs 输出的高亮 HTML 按行切分：行尾补齐未闭合的 span，下一行重新打开（标签栈延续）。 */
function splitHighlightedLines(html: string): string[] {
	const lines: string[] = [];
	const stack: string[] = [];
	const re = /<span class="([^"]*)">|<\/span>|\n/g;
	let current = "";
	let last = 0;
	for (const match of html.matchAll(re)) {
		const index = match.index;
		current += html.slice(last, index);
		last = index + match[0].length;
		if (match[0] === "\n") {
			lines.push(current + stack.map(() => "</span>").join(""));
			current = stack.map((cls) => `<span class="${cls}">`).join("");
		} else if (match[1] !== undefined) {
			stack.push(match[1]);
			current += match[0];
		} else {
			stack.pop();
			current += match[0];
		}
	}
	lines.push(current + html.slice(last));
	return lines;
}
