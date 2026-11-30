import DOMPurify from "dompurify";

/** Source size guard for raw model-authored SVG diagrams. */
export const SVG_MAX_CHARS = 100_000;

export type SvgPrepareResult =
	| { readonly ok: true; readonly svg: string }
	| { readonly ok: false; readonly reason: "too-large" | "invalid-svg" };

const BASE_FORBID_TAGS = [
	"script",
	"iframe",
	"object",
	"embed",
	"form",
	"input",
	"textarea",
	"audio",
	"video",
	"meta",
	"link",
	"base",
];

const RAW_SVG_FORBID_TAGS = [
	...BASE_FORBID_TAGS,
	"foreignObject",
	"animate",
	"animateTransform",
	"animateMotion",
	"set",
	"mpath",
	"feImage",
];

const CSS_IMPORT_RE = /@import\b[^;]*(?:;|$)/gi;
const CSS_URL_RE = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const LEADING_XML_PROLOG_RE = /^(?:\s*(?:<\?xml[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<!--[\s\S]*?-->))*\s*/i;
const POSITIVE_LENGTH_RE = /^(\d+(?:\.\d+)?)(?:px)?$/i;
const NON_VISUAL_TAGS = new Set(["style", "title", "desc", "metadata", "defs"]);
const URL_REF_ATTRS = new Set([
	"fill",
	"stroke",
	"marker-start",
	"marker-mid",
	"marker-end",
	"clip-path",
	"mask",
	"filter",
	"style",
]);

let svgScopeCounter = 0;

function sanitizeCssText(css: string): string {
	return css.replace(CSS_IMPORT_RE, "").replace(CSS_URL_RE, (whole, _quote: string, target: string) => {
		const trimmed = target.trim();
		// Only allow internal SVG fragment references such as url(#arrowhead).
		return trimmed.startsWith("#") ? whole : "none";
	});
}

function isSafeFragmentRef(value: string): boolean {
	return /^#[A-Za-z0-9_.:-]+$/.test(value.trim());
}

function scrubSvgTree(root: DocumentFragment): void {
	for (const styleEl of root.querySelectorAll("style")) {
		styleEl.textContent = sanitizeCssText(styleEl.textContent ?? "");
	}

	for (const el of root.querySelectorAll("*")) {
		const tag = el.tagName.toLowerCase();
		if (tag === "a") {
			el.removeAttribute("href");
			el.removeAttribute("xlink:href");
			el.removeAttribute("target");
		}
		for (const attr of [...el.attributes]) {
			const lower = attr.name.toLowerCase();
			if (lower.startsWith("on")) {
				el.removeAttribute(attr.name);
				continue;
			}
			if (lower === "href" || lower === "xlink:href" || lower === "src") {
				if (!isSafeFragmentRef(attr.value)) el.removeAttribute(attr.name);
				continue;
			}
			if (lower === "style") {
				el.setAttribute(attr.name, sanitizeCssText(attr.value));
			}
		}
	}
}

/**
 * Mermaid 输出侧消毒：保留 Mermaid 的 SVG 结构、<foreignObject>（中文标签）与作用域 <style>，
 * 同时剔除脚本、事件属性、危险协议链接及样式中的外链资源引用。
 */
export function sanitizeMermaidSvg(svg: string): string {
	const cleaned = DOMPurify.sanitize(svg, {
		USE_PROFILES: { svg: true, svgFilters: true, html: true },
		ADD_TAGS: ["foreignObject", "style"],
		FORBID_TAGS: BASE_FORBID_TAGS,
		HTML_INTEGRATION_POINTS: { foreignobject: true },
	});
	if (cleaned.trim() === "") return "";
	if (typeof document === "undefined") return cleaned;

	const template = document.createElement("template");
	template.innerHTML = cleaned;
	scrubSvgTree(template.content);
	return template.innerHTML;
}

/** 判断文本去空白并跳过可选 XML 声明/注释后是否以完整 `<svg` 根标签开头。 */
export function looksLikeSvgDocument(text: string): boolean {
	const body = text.replace(LEADING_XML_PROLOG_RE, "");
	return /^<svg(?=[\s>/])/i.test(body);
}

/** 流式未闭合期间，判断当前已到达前缀是否仍可能是完整 `<svg>` 文档（避免把 `<circle` 误当图表）。 */
export function mayStartSvgDocument(text: string): boolean {
	const body = text.replace(LEADING_XML_PROLOG_RE, "");
	if (body === "") return true;
	const lower = body.toLowerCase();
	if (looksLikeSvgDocument(body)) return true;
	return "<svg".startsWith(lower) || "<?xml".startsWith(lower) || "<!--".startsWith(lower);
}

function parsePositiveLength(raw: string | null): number | null {
	if (!raw) return null;
	const match = POSITIVE_LENGTH_RE.exec(raw.trim());
	if (!match?.[1]) return null;
	const value = Number(match[1]);
	return Number.isFinite(value) && value > 0 ? value : null;
}

function rewriteUrlIds(text: string, idMap: ReadonlyMap<string, string>): string {
	return text.replace(CSS_URL_RE, (whole, quote: string, target: string) => {
		const trimmed = target.trim();
		if (!trimmed.startsWith("#")) return whole;
		const mapped = idMap.get(trimmed.slice(1));
		return mapped ? `url(${quote}#${mapped}${quote})` : whole;
	});
}

function scopeSingleSelector(selector: string, scopeId: string, idMap: ReadonlyMap<string, string>): string {
	const rewritten = selector.trim().replace(/#([A-Za-z0-9_.:-]+)/g, (whole, id: string) => {
		const mapped = idMap.get(id);
		return mapped ? `#${mapped}` : whole;
	});
	if (rewritten === "") return "";
	if (/^svg(?=$|[\s.#[:>~+])/i.test(rewritten)) {
		return rewritten.replace(/^svg/i, `#${scopeId}`);
	}
	return `#${scopeId} ${rewritten}`;
}

/** 给原始 SVG 内的 <style> 规则加 #scopeId 前缀，防止全局选择器污染宿主页图标与其他图表。 */
function scopeSvgCss(css: string, scopeId: string, idMap: ReadonlyMap<string, string>): string {
	const clean = sanitizeCssText(css).replace(CSS_COMMENT_RE, "");
	let output = "";
	let index = 0;
	while (index < clean.length) {
		const open = clean.indexOf("{", index);
		if (open < 0) break;
		const header = clean.slice(index, open).trim();
		let depth = 1;
		let cursor = open + 1;
		while (cursor < clean.length && depth > 0) {
			if (clean[cursor] === "{") depth += 1;
			else if (clean[cursor] === "}") depth -= 1;
			cursor += 1;
		}
		const body = clean.slice(open + 1, cursor - 1);
		index = cursor;
		if (header === "") continue;
		if (header.startsWith("@")) {
			// Drop @font-face / @import; recursively scope conditional blocks like @media.
			if (/^@(?:media|supports)\b/i.test(header)) {
				output += `${header}{${scopeSvgCss(body, scopeId, idMap)}}`;
			}
			continue;
		}
		const scopedHeader = header
			.split(",")
			.map((part) => scopeSingleSelector(part, scopeId, idMap))
			.filter((part) => part !== "")
			.join(", ");
		if (scopedHeader !== "") {
			output += `${scopedHeader}{${rewriteUrlIds(body, idMap)}}`;
		}
	}
	return output;
}

function hasVisualSvgChild(svgEl: Element): boolean {
	for (const el of svgEl.querySelectorAll("*")) {
		if (!NON_VISUAL_TAGS.has(el.tagName.toLowerCase())) return true;
	}
	return false;
}

/**
 * 面向不可信模型手写 ```svg 的严格消毒与规范化：
 * - 长度上限保护与完整 <svg> 根节点校验
 * - 严格纯 SVG 消毒（禁用 foreignObject、script、SMIL 动画、事件属性与外部资源）
 * - 缺失 viewBox 时按数值 width/height 自动补全
 * - 自动为内部 id 与 <style> 选择器加实例作用域前缀，防止样式泄露与多图 id 冲突
 */
export function prepareRawSvg(source: string): SvgPrepareResult {
	if (source.length > SVG_MAX_CHARS) {
		return { ok: false, reason: "too-large" };
	}
	if (!looksLikeSvgDocument(source)) {
		return { ok: false, reason: "invalid-svg" };
	}

	const cleaned = DOMPurify.sanitize(source, {
		USE_PROFILES: { svg: true, svgFilters: true },
		ADD_TAGS: ["style"],
		FORBID_TAGS: RAW_SVG_FORBID_TAGS,
	});
	if (cleaned.trim() === "") {
		return { ok: false, reason: "invalid-svg" };
	}
	if (typeof document === "undefined") {
		return { ok: true, svg: cleaned };
	}

	const template = document.createElement("template");
	template.innerHTML = cleaned;
	const root = template.content;
	if (root.children.length !== 1 || root.children[0]?.tagName.toLowerCase() !== "svg") {
		return { ok: false, reason: "invalid-svg" };
	}

	const svgEl = root.children[0];
	scrubSvgTree(root);
	if (!hasVisualSvgChild(svgEl)) {
		return { ok: false, reason: "invalid-svg" };
	}

	// Synthesize viewBox when width/height are numeric so scaling never clips the diagram.
	if (!svgEl.hasAttribute("viewBox")) {
		const width = parsePositiveLength(svgEl.getAttribute("width"));
		const height = parsePositiveLength(svgEl.getAttribute("height"));
		if (width !== null && height !== null) {
			svgEl.setAttribute("viewBox", `0 0 ${width} ${height}`);
		}
	}

	const scopeId = `neko-svg-${++svgScopeCounter}`;
	const idMap = new Map<string, string>();
	for (const el of svgEl.querySelectorAll("[id]")) {
		const oldId = el.getAttribute("id")?.trim();
		if (!oldId) continue;
		const nextId = `${scopeId}-${oldId}`;
		idMap.set(oldId, nextId);
		el.setAttribute("id", nextId);
	}
	svgEl.setAttribute("id", scopeId);

	if (idMap.size > 0) {
		for (const el of svgEl.querySelectorAll("*")) {
			for (const attr of [...el.attributes]) {
				const lower = attr.name.toLowerCase();
				if ((lower === "href" || lower === "xlink:href") && attr.value.trim().startsWith("#")) {
					const mapped = idMap.get(attr.value.trim().slice(1));
					if (mapped) el.setAttribute(attr.name, `#${mapped}`);
				} else if (URL_REF_ATTRS.has(lower) && attr.value.includes("url(")) {
					el.setAttribute(attr.name, rewriteUrlIds(attr.value, idMap));
				}
			}
		}
	}

	for (const styleEl of svgEl.querySelectorAll("style")) {
		styleEl.textContent = scopeSvgCss(styleEl.textContent ?? "", scopeId, idMap);
	}

	return { ok: true, svg: template.innerHTML };
}
