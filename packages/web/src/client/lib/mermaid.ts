import DOMPurify from "dompurify";
import type { MermaidConfig } from "mermaid";
import type { Theme } from "./appearance.ts";

/** Source size guard to avoid blocking the main thread on huge generated blobs. */
export const MERMAID_MAX_CHARS = 50_000;

const CACHE_LIMIT = 100;
const ERROR_SUMMARY_LIMIT = 200;

const FONT_FAMILY =
	'"SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

export type MermaidRenderResult =
	| { readonly ok: true; readonly svg: string }
	| {
			readonly ok: false;
			readonly reason: "too-large" | "load-error" | "syntax-error";
			readonly message?: string;
	  };

export interface MermaidEngine {
	initialize(config: MermaidConfig): void;
	render(id: string, text: string): Promise<{ svg: string }>;
}

export type MermaidThemeVariables = Readonly<Record<string, string | boolean>>;

const THEME_VARIABLES: Readonly<Record<Theme, MermaidThemeVariables>> = {
	sakura: {
		darkMode: false,
		background: "#ffffff",
		fontFamily: FONT_FAMILY,
		fontSize: "14px",
		primaryColor: "#eff8fe",
		primaryTextColor: "#322b34",
		primaryBorderColor: "#3db5eb",
		secondaryColor: "#fff1f3",
		secondaryTextColor: "#322b34",
		secondaryBorderColor: "#ed9bac",
		tertiaryColor: "#f7f4f8",
		tertiaryTextColor: "#322b34",
		tertiaryBorderColor: "#c9bfcb",
		mainBkg: "#eff8fe",
		nodeBorder: "#3db5eb",
		clusterBkg: "#fefcfe",
		clusterBorder: "#ffd1da",
		lineColor: "#006ea7",
		textColor: "#322b34",
		titleColor: "#8b314a",
		edgeLabelBackground: "#ffffff",
		noteBkgColor: "#fff1f3",
		noteTextColor: "#6e1d36",
		noteBorderColor: "#ffb7c5",
		actorBkg: "#eff8fe",
		actorBorder: "#3db5eb",
		actorTextColor: "#322b34",
		actorLineColor: "#006ea7",
		signalColor: "#322b34",
		signalTextColor: "#322b34",
		labelBoxBkgColor: "#fff1f3",
		labelBoxBorderColor: "#ed9bac",
		labelTextColor: "#322b34",
		loopTextColor: "#8b314a",
		activationBkgColor: "#dcf3ff",
		activationBorderColor: "#006ea7",
		sequenceNumberColor: "#ffffff",
	},
	light: {
		darkMode: false,
		background: "#ffffff",
		fontFamily: FONT_FAMILY,
		fontSize: "14px",
		primaryColor: "#ecfafb",
		primaryTextColor: "#222731",
		primaryBorderColor: "#38b8c6",
		secondaryColor: "#f1f2fe",
		secondaryTextColor: "#222731",
		secondaryBorderColor: "#8b93ec",
		tertiaryColor: "#f6f7f9",
		tertiaryTextColor: "#222731",
		tertiaryBorderColor: "#c2c7d0",
		mainBkg: "#ecfafb",
		nodeBorder: "#38b8c6",
		clusterBkg: "#f7f8fa",
		clusterBorder: "#cfd3fb",
		lineColor: "#0b6676",
		textColor: "#222731",
		titleColor: "#363788",
		edgeLabelBackground: "#ffffff",
		noteBkgColor: "#f1f2fe",
		noteTextColor: "#2a2b6a",
		noteBorderColor: "#aab1f5",
		actorBkg: "#ecfafb",
		actorBorder: "#38b8c6",
		actorTextColor: "#222731",
		actorLineColor: "#0b6676",
		signalColor: "#222731",
		signalTextColor: "#222731",
		labelBoxBkgColor: "#f1f2fe",
		labelBoxBorderColor: "#8b93ec",
		labelTextColor: "#222731",
		loopTextColor: "#363788",
		activationBkgColor: "#d3f3f6",
		activationBorderColor: "#0b6676",
		sequenceNumberColor: "#ffffff",
	},
	dark: {
		darkMode: true,
		background: "#161b22",
		fontFamily: FONT_FAMILY,
		fontSize: "14px",
		primaryColor: "#161e25",
		primaryTextColor: "#e6e9ee",
		primaryBorderColor: "#4fa3b8",
		secondaryColor: "#1a2235",
		secondaryTextColor: "#e6e9ee",
		secondaryBorderColor: "#7189db",
		tertiaryColor: "#1d232b",
		tertiaryTextColor: "#e6e9ee",
		tertiaryBorderColor: "#3d4653",
		mainBkg: "#161e25",
		nodeBorder: "#4fa3b8",
		clusterBkg: "#141a26",
		clusterBorder: "#34436b",
		lineColor: "#8fcde0",
		textColor: "#e6e9ee",
		titleColor: "#c0cbf6",
		edgeLabelBackground: "#161b22",
		noteBkgColor: "#1a2235",
		noteTextColor: "#dce3fb",
		noteBorderColor: "#4a5f98",
		actorBkg: "#161e25",
		actorBorder: "#4fa3b8",
		actorTextColor: "#e6e9ee",
		actorLineColor: "#8fcde0",
		signalColor: "#e6e9ee",
		signalTextColor: "#e6e9ee",
		labelBoxBkgColor: "#1a2235",
		labelBoxBorderColor: "#4a5f98",
		labelTextColor: "#e6e9ee",
		loopTextColor: "#c0cbf6",
		activationBkgColor: "#252e38",
		activationBorderColor: "#8fcde0",
		sequenceNumberColor: "#0b1220",
	},
};

/** Mermaid 主题配置：按站内三套主题生成自包含 hex 色板（含安全模式与中文标签支持）。 */
export function mermaidThemeConfig(theme: Theme): MermaidConfig {
	return {
		startOnLoad: false,
		securityLevel: "strict",
		suppressErrorRendering: true,
		theme: "base",
		themeVariables: { ...THEME_VARIABLES[theme] },
		fontFamily: FONT_FAMILY,
		htmlLabels: true,
		flowchart: {
			htmlLabels: true,
			useMaxWidth: true,
		},
	};
}

/** 暴露主题变量供对比度单测直接校验。 */
export function mermaidThemeVariables(theme: Theme): MermaidThemeVariables {
	return THEME_VARIABLES[theme];
}

const FORBID_TAGS = [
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

const CSS_IMPORT_RE = /@import\b[^;]*(?:;|$)/gi;
const CSS_URL_RE = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;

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

/**
 * 双层消毒中的输出侧消毒：保留 Mermaid 的 SVG 结构、<foreignObject> 与作用域 <style>，
 * 同时彻底剔除脚本、事件属性、危险协议链接及样式中的外链资源引用。
 */
export function sanitizeMermaidSvg(svg: string): string {
	const cleaned = DOMPurify.sanitize(svg, {
		USE_PROFILES: { svg: true, svgFilters: true, html: true },
		ADD_TAGS: ["foreignObject", "style"],
		FORBID_TAGS,
		HTML_INTEGRATION_POINTS: { foreignobject: true },
	});
	if (cleaned.trim() === "") return "";
	if (typeof document === "undefined") return cleaned;

	const template = document.createElement("template");
	template.innerHTML = cleaned;
	const root = template.content;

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

	return template.innerHTML;
}

const cache = new Map<string, string>();
let renderSequence = 0;
let renderQueue: Promise<unknown> = Promise.resolve();
let enginePromise: Promise<MermaidEngine> | null = null;
let customLoader: (() => Promise<MermaidEngine>) | null = null;

function cacheKey(source: string, theme: Theme): string {
	return `${theme}:${source}`;
}

export function getCachedMermaidSvg(source: string, theme: Theme): string | undefined {
	const key = cacheKey(source, theme);
	const hit = cache.get(key);
	if (hit === undefined) return undefined;
	cache.delete(key);
	cache.set(key, hit);
	return hit;
}

function putCache(source: string, theme: Theme, svg: string): void {
	const key = cacheKey(source, theme);
	cache.delete(key);
	cache.set(key, svg);
	if (cache.size > CACHE_LIMIT) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
}

async function loadEngine(): Promise<MermaidEngine> {
	if (!enginePromise) {
		const loader =
			customLoader ??
			(async () => {
				const mod = await import("mermaid");
				return mod.default;
			});
		enginePromise = loader().catch((error: unknown) => {
			// Clear rejected promise so explicit retry can re-attempt loading.
			enginePromise = null;
			throw error;
		});
	}
	return enginePromise;
}

function summarizeError(error: unknown): string | undefined {
	const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
	const firstLine = raw
		.split(/\r?\n/)
		.map((line) => line.trim())
		.find((line) => line !== "");
	if (!firstLine) return undefined;
	return firstLine.length > ERROR_SUMMARY_LIMIT ? `${firstLine.slice(0, ERROR_SUMMARY_LIMIT)}…` : firstLine;
}

function cleanupMermaidTempNodes(id: string): void {
	if (typeof document === "undefined") return;
	for (const candidate of [id, `d${id}`]) {
		const node = document.getElementById(candidate);
		if (node && node.parentElement === document.body) node.remove();
	}
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
	const next = renderQueue.then(task, task);
	renderQueue = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

/** 异步渲染 Mermaid 源码为已消毒 SVG；内置长度保护、LRU 缓存、串行队列与错误分类。 */
export async function renderMermaidDiagram(source: string, theme: Theme): Promise<MermaidRenderResult> {
	if (source.length > MERMAID_MAX_CHARS) {
		return { ok: false, reason: "too-large" };
	}
	const cached = getCachedMermaidSvg(source, theme);
	if (cached !== undefined) {
		return { ok: true, svg: cached };
	}

	let engine: MermaidEngine;
	try {
		engine = await loadEngine();
	} catch (error: unknown) {
		return { ok: false, reason: "load-error", message: summarizeError(error) };
	}

	return enqueue(async () => {
		const racedCache = getCachedMermaidSvg(source, theme);
		if (racedCache !== undefined) return { ok: true, svg: racedCache };

		const id = `neko-mermaid-${++renderSequence}`;
		try {
			engine.initialize(mermaidThemeConfig(theme));
			const rendered = await engine.render(id, source);
			const svg = sanitizeMermaidSvg(rendered.svg);
			if (svg === "") {
				return { ok: false, reason: "syntax-error" };
			}
			putCache(source, theme, svg);
			return { ok: true, svg };
		} catch (error: unknown) {
			return { ok: false, reason: "syntax-error", message: summarizeError(error) };
		} finally {
			cleanupMermaidTempNodes(id);
		}
	});
}

/** 测试辅助：注入假渲染引擎并重置缓存与模块状态。 */
export function setMermaidLoaderForTest(loader: (() => Promise<MermaidEngine>) | null): void {
	customLoader = loader;
	enginePromise = null;
	cache.clear();
}

/** 测试辅助：仅清空缓存与加载态。 */
export function resetMermaidStateForTest(): void {
	enginePromise = null;
	cache.clear();
}
