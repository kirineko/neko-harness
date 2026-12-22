import DOMPurify from "dompurify";
import { Marked, type Token, type Tokens, type TokensList } from "marked";
import { sanitizableHref } from "./file-link.ts";
import { isHighlightable, renderCodeHtml } from "./highlight.ts";
import { fillMath, mathExtensions, withMathSink } from "./math.ts";
import { looksLikeSvgDocument, mayStartSvgDocument } from "./svg-sanitize.ts";

export type DiagramKind = "mermaid" | "svg";

export interface DiagramSlot {
	readonly id: string;
	readonly kind: DiagramKind;
	readonly code: string;
	readonly closed: boolean;
}

export type MermaidSlot = DiagramSlot;

export type MarkdownSegment =
	| { readonly type: "html"; readonly html: string; readonly slots: readonly DiagramSlot[] }
	| { readonly type: "mermaid"; readonly code: string; readonly closed: boolean }
	| { readonly type: "svg"; readonly code: string; readonly closed: boolean };

interface DiagramSink {
	readonly nonce: string;
	readonly slots: DiagramSlot[];
}

let diagramSink: DiagramSink | null = null;

function withDiagramSink<T>(next: DiagramSink | null, run: () => T): T {
	const previous = diagramSink;
	diagramSink = next;
	try {
		return run();
	} finally {
		diagramSink = previous;
	}
}

function firstLangToken(lang: string | undefined): string {
	if (lang === undefined) return "";
	return (lang.trim().split(/\s+/)[0] ?? "").toLowerCase();
}

/** 判定 fenced code block 的语言标识是否为 mermaid（忽略大小写，兼容附加参数）。 */
export function isMermaidLanguage(lang: string | undefined): boolean {
	return firstLangToken(lang) === "mermaid";
}

/** 判定 fenced code block 的语言标识是否为 svg（忽略大小写，兼容附加参数）。 */
export function isSvgLanguage(lang: string | undefined): boolean {
	return firstLangToken(lang) === "svg";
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

function shouldRenderSvgBlock(text: string, closed: boolean): boolean {
	return closed ? looksLikeSvgDocument(text) : mayStartSvgDocument(text);
}

function isXmlOrPlainLanguage(lang: string | undefined): boolean {
	const token = firstLangToken(lang);
	return token === "" || token === "xml";
}

function isCompleteStandaloneSvg(text: string): boolean {
	if (!looksLikeSvgDocument(text)) return false;
	return /<\/svg>\s*$/i.test(text) || /xmlns\s*=\s*["']http:\/\/www\.w3\.org\/2000\/svg["']/i.test(text);
}

function detectDiagramKind(token: Tokens.Code): { kind: DiagramKind; closed: boolean } | null {
	if (token.codeBlockStyle === "indented") return null;
	if (isMermaidLanguage(token.lang)) {
		return { kind: "mermaid", closed: isClosedFence(token.raw) };
	}
	if (isSvgLanguage(token.lang)) {
		const closed = isClosedFence(token.raw);
		if (shouldRenderSvgBlock(token.text, closed)) {
			return { kind: "svg", closed };
		}
	}
	if (isXmlOrPlainLanguage(token.lang)) {
		const closed = isClosedFence(token.raw);
		if (closed ? isCompleteStandaloneSvg(token.text) : looksLikeSvgDocument(token.text)) {
			return { kind: "svg", closed };
		}
	}
	return null;
}

// 自定义代码块渲染：highlight.js 语法高亮（span 标记经 DOMPurify 保留）；公式扩展在转义处理前截取 $ 片段；
// 分段解析时对嵌套在列表/引用内的 mermaid/svg 图形块输出带随机 nonce 的占位节点，由组件侧经 Portal 挂载。
const parser = new Marked({
	gfm: true,
	breaks: true,
	extensions: mathExtensions,
	renderer: {
		link(token) {
			token.href = sanitizableHref(token.href);
			return false;
		},
		code(token) {
			if (diagramSink !== null) {
				const detected = detectDiagramKind(token);
				if (detected !== null) {
					const id = `${diagramSink.nonce}:${diagramSink.slots.length}`;
					diagramSink.slots.push({
						id,
						kind: detected.kind,
						code: token.text,
						closed: detected.closed,
					});
					const attr = detected.kind === "mermaid" ? "data-mermaid-slot" : "data-svg-slot";
					return `<div ${attr}="${id}"></div>\n`;
				}
			}
			const highlightLang = isSvgLanguage(token.lang) ? "xml" : token.lang;
			const languageClass = isHighlightable(highlightLang) ? `hljs language-${highlightLang ?? ""}` : "hljs";
			return `<pre><code class="${languageClass}">${renderCodeHtml(token.text, highlightLang)}</code></pre>`;
		},
	},
});

function renderTokenSlice(tokens: Token[], links: TokensList["links"]): { html: string; slots: DiagramSlot[] } {
	const list = Object.assign([...tokens], { links }) as TokensList;
	const mathSink = { nonce: crypto.randomUUID(), items: [] as string[] };
	const slotSink: DiagramSink = { nonce: crypto.randomUUID(), slots: [] };
	const raw = withDiagramSink(slotSink, () => withMathSink(mathSink, () => parser.parser(list)));
	const html = fillMath(DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } }), mathSink);
	return { html, slots: slotSink.slots };
}

/**
 * marked 分段解析：顶层 mermaid / 完整 svg 围栏拆为独立 React 段（避免后续流式输出导致已渲染图表卸载），
 * 其余段落经 DOMPurify 消毒与 KaTeX 回填，嵌套在列表/引用内的图形块通过 nonce 槽位返回。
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
		if (token.type === "code") {
			const detected = detectDiagramKind(token as Tokens.Code);
			if (detected !== null) {
				flush();
				segments.push({
					type: detected.kind,
					code: (token as Tokens.Code).text,
					closed: detected.closed,
				});
				continue;
			}
		}
		buffer.push(token);
	}
	flush();
	return segments;
}

/** marked 解析 + DOMPurify 消毒（spec：模型输出必须消毒）；公式由 KaTeX 单独渲染消毒后在整体消毒之后回填。 */
export function renderMarkdownHtml(text: string): string {
	const sink = { nonce: crypto.randomUUID(), items: [] as string[] };
	const raw = withDiagramSink(null, () =>
		withMathSink(sink, () => parser.parse(text, { async: false, gfm: true, breaks: true })),
	);
	return fillMath(DOMPurify.sanitize(raw, { USE_PROFILES: { html: true } }), sink);
}
