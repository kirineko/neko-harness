import DOMPurify from "dompurify";
import { Marked, type Token, type Tokens, type TokensList } from "marked";
import { isHighlightable, renderCodeHtml } from "./highlight.ts";
import { fillMath, mathExtensions, withMathSink } from "./math.ts";

export interface MermaidSlot {
	readonly id: string;
	readonly code: string;
	readonly closed: boolean;
}

export type MarkdownSegment =
	| { readonly type: "html"; readonly html: string; readonly slots: readonly MermaidSlot[] }
	| { readonly type: "mermaid"; readonly code: string; readonly closed: boolean };

interface MermaidSink {
	readonly nonce: string;
	readonly slots: MermaidSlot[];
}

let mermaidSink: MermaidSink | null = null;

function withMermaidSink<T>(next: MermaidSink | null, run: () => T): T {
	const previous = mermaidSink;
	mermaidSink = next;
	try {
		return run();
	} finally {
		mermaidSink = previous;
	}
}

/** 判定 fenced code block 的语言标识是否为 mermaid（忽略大小写，兼容附加参数）。 */
export function isMermaidLanguage(lang: string | undefined): boolean {
	if (lang === undefined) return false;
	const first = lang.trim().split(/\s+/)[0] ?? "";
	return first.toLowerCase() === "mermaid";
}

/** 判定 fenced code block 是否已收到匹配的闭合围栏（支持反引号与波浪号）。 */
export function isClosedFence(raw: string): boolean {
	const open = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
	if (!open?.[1]) return true;
	const newline = raw.indexOf("\n");
	if (newline < 0) return false;
	const marker = open[1];
	const char = marker[0] === "~" ? "~" : "`";
	const body = raw.slice(newline + 1);
	const closePattern = new RegExp(`(?:^|\\r?\\n) {0,3}${char}{${marker.length},}[ \\t]*(?:\\r?\\n[ \\t]*)*$`);
	return closePattern.test(body);
}

// 自定义代码块渲染：highlight.js 语法高亮（span 标记经 DOMPurify 保留）；公式扩展在转义处理前截取 $ 片段；
// 分段解析时对嵌套在列表/引用内的 mermaid 代码块输出带随机 nonce 的占位节点，由组件侧经 Portal 挂载。
const parser = new Marked({
	gfm: true,
	breaks: true,
	extensions: mathExtensions,
	renderer: {
		code(token) {
			if (mermaidSink !== null && isMermaidLanguage(token.lang)) {
				const id = `${mermaidSink.nonce}:${mermaidSink.slots.length}`;
				mermaidSink.slots.push({
					id,
					code: token.text,
					closed: isClosedFence(token.raw),
				});
				return `<div data-mermaid-slot="${id}"></div>\n`;
			}
			const languageClass = isHighlightable(token.lang) ? `hljs language-${token.lang ?? ""}` : "hljs";
			return `<pre><code class="${languageClass}">${renderCodeHtml(token.text, token.lang)}</code></pre>`;
		},
	},
});

function renderTokenSlice(tokens: Token[], links: TokensList["links"]): { html: string; slots: MermaidSlot[] } {
	const list = Object.assign([...tokens], { links }) as TokensList;
	const mathSink = { nonce: crypto.randomUUID(), items: [] as string[] };
	const slotSink: MermaidSink = { nonce: crypto.randomUUID(), slots: [] };
	const raw = withMermaidSink(slotSink, () => withMathSink(mathSink, () => parser.parser(list)));
	const html = fillMath(DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } }), mathSink);
	return { html, slots: slotSink.slots };
}

function isTopLevelMermaidToken(token: Token): token is Tokens.Code {
	return token.type === "code" && token.codeBlockStyle !== "indented" && isMermaidLanguage(token.lang);
}

/**
 * marked 分段解析：顶层 mermaid 围栏拆为独立 React 段（避免后续流式输出导致已渲染图表卸载），
 * 其余段落经 DOMPurify 消毒与 KaTeX 回填，嵌套在列表/引用内的 mermaid 块通过 nonce 槽位返回。
 */
export function parseMarkdownSegments(text: string): MarkdownSegment[] {
	const tokens = parser.lexer(text);
	const segments: MarkdownSegment[] = [];
	let buffer: Token[] = [];

	const flush = (): void => {
		if (buffer.length === 0) return;
		const { html, slots } = renderTokenSlice(buffer, tokens.links);
		if (html !== "" || slots.length > 0) {
			segments.push({ type: "html", html, slots });
		}
		buffer = [];
	};

	for (const token of tokens) {
		if (isTopLevelMermaidToken(token)) {
			flush();
			segments.push({
				type: "mermaid",
				code: token.text,
				closed: isClosedFence(token.raw),
			});
		} else {
			buffer.push(token);
		}
	}
	flush();
	return segments;
}

/** marked 解析 + DOMPurify 消毒（spec：模型输出必须消毒）；公式由 KaTeX 单独渲染消毒后在整体消毒之后回填。 */
export function renderMarkdownHtml(text: string): string {
	const sink = { nonce: crypto.randomUUID(), items: [] as string[] };
	const raw = withMermaidSink(null, () =>
		withMathSink(sink, () => parser.parse(text, { async: false, gfm: true, breaks: true })),
	);
	return fillMath(DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } }), sink);
}
