import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { THEMES, type Theme } from "../src/client/lib/appearance.ts";

// DOMPurify binds global window on import, so initialize jsdom before dynamic import.
const dom = new JSDOM("<!doctype html><html><body></body></html>");

Object.assign(globalThis, { window: dom.window, document: dom.window.document });

const {
	MERMAID_MAX_CHARS,
	getCachedMermaidSvg,
	mermaidThemeConfig,
	mermaidThemeVariables,
	renderMermaidDiagram,
	sanitizeMermaidSvg,
	setMermaidLoaderForTest,
} = await import("../src/client/lib/mermaid.ts");

const { isClosedFence, isMermaidLanguage, parseMarkdownSegments, renderMarkdownHtml } = await import(
	"../src/client/lib/markdown-html.ts"
);

function channel(value: number): number {
	const unit = value / 255;
	return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
	const match = /^#([0-9a-f]{6})$/i.exec(hex);
	if (!match?.[1]) throw new Error(`not a #rrggbb color: ${hex}`);
	const [r, g, b] = [0, 2, 4].map((offset) => channel(Number.parseInt(match[1]?.slice(offset, offset + 2) ?? "0", 16)));
	return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrast(a: string, b: string): number {
	const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

afterEach(() => {
	setMermaidLoaderForTest(null);
	document.body.innerHTML = "";
});

describe("sanitizeMermaidSvg", () => {
	it("preserves safe SVG, foreignObject labels, scoped styles, and internal marker url(#...)", () => {
		const input = [
			'<svg id="m1" viewBox="0 0 200 100" xmlns="http://www.w3.org/2000/svg">',
			"<style>#m1 .edge { marker-end: url(#arrow); fill: none; }</style>",
			'<defs><marker id="arrow"><path d="M0 0 L10 5 L0 10 z" /></marker></defs>',
			'<g class="node"><rect width="120" height="40" />',
			'<foreignObject width="120" height="40"><div xmlns="http://www.w3.org/1999/xhtml"><span>输入层（5个节点）</span></div></foreignObject>',
			"</g></svg>",
		].join("");
		const clean = sanitizeMermaidSvg(input);
		expect(clean).toContain("<svg");
		expect(clean).toContain("<foreignObject");
		expect(clean).toContain("输入层（5个节点）");
		expect(clean).toContain("url(#arrow)");
		expect(clean).toContain("<style>");
	});

	it("strips script tags, event handlers, dangerous links, and external CSS resources", () => {
		const malicious = [
			'<svg viewBox="0 0 100 100" onload="alert(1)">',
			'<style>@import url("https://evil.test/a.css"); .x { background: url(https://evil.test/bg.png); marker-end: url(#ok); }</style>',
			"<script>alert(1)</script>",
			'<a href="javascript:alert(2)" target="_blank"><rect width="10" height="10" onclick="alert(3)" /></a>',
			'<a href="https://evil.test/phish"><text>click</text></a>',
			'<foreignObject width="50" height="20"><img src="x" onerror="alert(4)" /><iframe src="https://evil.test"></iframe></foreignObject>',
			"</svg>",
		].join("");
		const clean = sanitizeMermaidSvg(malicious);
		expect(clean).not.toContain("<script");
		expect(clean).not.toContain("<iframe");
		expect(clean).not.toMatch(/\son(?:load|click|error)=/i);
		expect(clean).not.toContain("javascript:");
		expect(clean).not.toContain("evil.test");
		expect(clean).not.toContain("@import");
		expect(clean).toContain("url(#ok)");
		expect(clean).not.toContain('href="');
	});
});

describe("mermaidThemeConfig", () => {
	it("enforces strict security and WCAG AA contrast across sakura, light, and dark themes", () => {
		const pairs: readonly (readonly [string, string])[] = [
			["primaryTextColor", "primaryColor"],
			["secondaryTextColor", "secondaryColor"],
			["tertiaryTextColor", "tertiaryColor"],
			["textColor", "background"],
			["noteTextColor", "noteBkgColor"],
			["actorTextColor", "actorBkg"],
		];
		for (const theme of THEMES) {
			const config = mermaidThemeConfig(theme);
			expect(config.startOnLoad).toBe(false);
			expect(config.securityLevel).toBe("strict");
			expect(config.suppressErrorRendering).toBe(true);
			expect(config.theme).toBe("base");

			const vars = mermaidThemeVariables(theme);
			for (const [fgKey, bgKey] of pairs) {
				const fg = vars[fgKey];
				const bg = vars[bgKey];
				expect(typeof fg).toBe("string");
				expect(typeof bg).toBe("string");
				expect(contrast(fg as string, bg as string)).toBeGreaterThanOrEqual(4.5);
			}
		}
	});
});

describe("renderMermaidDiagram", () => {
	it("rejects oversized sources without loading the renderer", async () => {
		const loader = vi.fn(async () => ({
			initialize: vi.fn(),
			render: vi.fn(async () => ({ svg: "<svg></svg>" })),
		}));
		setMermaidLoaderForTest(loader);
		const oversized = "A --> B\n".repeat(Math.ceil(MERMAID_MAX_CHARS / 7) + 1);
		const result = await renderMermaidDiagram(oversized, "sakura");
		expect(result).toEqual({ ok: false, reason: "too-large" });
		expect(loader).not.toHaveBeenCalled();
	});

	it("caches sanitized output per (theme, source) and re-renders on theme change", async () => {
		const initialize = vi.fn();
		const render = vi.fn(async (id: string, text: string) => ({
			svg: `<svg id="${id}" data-src="${text}"><script>bad()</script><g></g></svg>`,
		}));
		setMermaidLoaderForTest(async () => ({ initialize, render }));

		const first = await renderMermaidDiagram("flowchart LR\nA-->B", "sakura");
		expect(first.ok).toBe(true);
		if (first.ok) {
			expect(first.svg).toContain("<svg");
			expect(first.svg).not.toContain("<script");
		}
		expect(getCachedMermaidSvg("flowchart LR\nA-->B", "sakura")).toBeDefined();

		const second = await renderMermaidDiagram("flowchart LR\nA-->B", "sakura");
		expect(second).toEqual(first);
		expect(render).toHaveBeenCalledTimes(1);

		const dark = await renderMermaidDiagram("flowchart LR\nA-->B", "dark");
		expect(dark.ok).toBe(true);
		expect(render).toHaveBeenCalledTimes(2);
		expect(initialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: "base" }));
	});

	it("serializes concurrent renders so theme initialization never races", async () => {
		const events: string[] = [];
		let activeTheme: Theme | undefined;
		setMermaidLoaderForTest(async () => ({
			initialize(config) {
				const vars = config.themeVariables as Record<string, unknown> | undefined;
				activeTheme = vars?.darkMode === true ? "dark" : "sakura";
				events.push(`init:${activeTheme}`);
			},
			async render(id: string) {
				const startedTheme = activeTheme;
				events.push(`start:${startedTheme}`);
				await new Promise((resolve) => setTimeout(resolve, 15));
				expect(activeTheme).toBe(startedTheme);
				events.push(`end:${startedTheme}`);
				return { svg: `<svg id="${id}" data-theme="${startedTheme}"></svg>` };
			},
		}));

		const [a, b] = await Promise.all([
			renderMermaidDiagram("graph TD\nA-->B", "sakura"),
			renderMermaidDiagram("graph TD\nC-->D", "dark"),
		]);
		expect(a.ok).toBe(true);
		expect(b.ok).toBe(true);
		expect(events).toEqual(["init:sakura", "start:sakura", "end:sakura", "init:dark", "start:dark", "end:dark"]);
	});

	it("cleans up orphan error nodes and returns syntax-error with concise message", async () => {
		setMermaidLoaderForTest(async () => ({
			initialize: vi.fn(),
			async render(id: string) {
				const orphan = document.createElement("div");
				orphan.id = `d${id}`;
				document.body.append(orphan);
				throw new Error("Syntax error in text\nmermaid version 12.4.0\nstack line");
			},
		}));
		const result = await renderMermaidDiagram("invalid ???", "sakura");
		expect(result).toEqual({
			ok: false,
			reason: "syntax-error",
			message: "Syntax error in text",
		});
		expect(document.body.children.length).toBe(0);
	});

	it("classifies loader failure as load-error and allows subsequent retry to succeed", async () => {
		let attempts = 0;
		setMermaidLoaderForTest(async () => {
			attempts += 1;
			if (attempts === 1) throw new Error("Failed to fetch dynamically imported module");
			return {
				initialize: vi.fn(),
				render: async (id: string) => ({ svg: `<svg id="${id}"></svg>` }),
			};
		});

		const failed = await renderMermaidDiagram("graph LR\nA-->B", "light");
		expect(failed.ok).toBe(false);
		if (!failed.ok) expect(failed.reason).toBe("load-error");

		const retried = await renderMermaidDiagram("graph LR\nA-->B", "light");
		expect(retried.ok).toBe(true);
		expect(attempts).toBe(2);
	});
});

describe("markdown mermaid segmentation", () => {
	it("detects mermaid language case-insensitively without false positives", () => {
		expect(isMermaidLanguage("mermaid")).toBe(true);
		expect(isMermaidLanguage("MERMAID")).toBe(true);
		expect(isMermaidLanguage("  Mermaid  ")).toBe(true);
		expect(isMermaidLanguage("mermaid title=demo")).toBe(true);
		expect(isMermaidLanguage("mermaid-js")).toBe(false);
		expect(isMermaidLanguage("typescript")).toBe(false);
		expect(isMermaidLanguage(undefined)).toBe(false);
	});

	it("distinguishes closed and unclosed backtick/tilde fences", () => {
		expect(isClosedFence("```mermaid")).toBe(false);
		expect(isClosedFence("```mermaid\nflowchart LR\nA-->B")).toBe(false);
		expect(isClosedFence("```mermaid\nflowchart LR\nA-->B\n``")).toBe(false);
		expect(isClosedFence("````mermaid\nA-->B\n```")).toBe(false);
		expect(isClosedFence("```mermaid\nflowchart LR\nA-->B\n```")).toBe(true);
		expect(isClosedFence("```mermaid\nflowchart LR\nA-->B\n```\n\n")).toBe(true);
		expect(isClosedFence("~~~mermaid\nflowchart LR\nA-->B\n~~~")).toBe(true);
		expect(isClosedFence("```mermaid\n```")).toBe(true);
	});

	it("splits top-level mermaid blocks while preserving math, code blocks, and reference links", () => {
		const md = [
			"Intro with $x^2$ and [ref][doc].",
			"",
			"```MERMAID",
			"flowchart LR",
			"  A --> B",
			"```",
			"",
			"```ts",
			"const x = 1;",
			"```",
			"",
			"[doc]: https://example.com",
		].join("\n");

		const segments = parseMarkdownSegments(md);
		expect(segments).toHaveLength(3);
		expect(segments[0]?.type).toBe("html");
		if (segments[0]?.type === "html") {
			expect(segments[0].html).toContain('class="katex"');
			expect(segments[0].html).toContain('href="https://example.com"');
			expect(segments[0].slots).toEqual([]);
		}
		expect(segments[1]).toEqual({
			type: "mermaid",
			code: "flowchart LR\n  A --> B",
			closed: true,
		});
		expect(segments[2]?.type).toBe("html");
		if (segments[2]?.type === "html") {
			expect(segments[2].html).toContain("language-ts");
		}
	});

	it("marks unclosed streaming mermaid blocks as closed: false", () => {
		const segments = parseMarkdownSegments("Heading\n\n```mermaid\nflowchart LR\n  x1 --> y1");
		expect(segments).toHaveLength(2);
		expect(segments[1]).toEqual({
			type: "mermaid",
			code: "flowchart LR\n  x1 --> y1",
			closed: false,
		});
	});

	it("emits nonce slots for mermaid blocks nested in lists and blockquotes and ignores forged slots", () => {
		const md = [
			'<div data-mermaid-slot="forged:0"></div>',
			"",
			"- item:",
			"  ```mermaid",
			"  graph TD",
			"    A --> B",
			"  ```",
			"",
			"> ```mermaid",
			"> sequenceDiagram",
			">   Alice->>Bob: Hi",
			"> ```",
		].join("\n");

		const segments = parseMarkdownSegments(md);
		expect(segments).toHaveLength(1);
		const only = segments[0];
		expect(only?.type).toBe("html");
		if (only?.type === "html") {
			expect(only.slots).toHaveLength(2);
			expect(only.slots[0]?.code).toContain("A --> B");
			expect(only.slots[0]?.closed).toBe(true);
			expect(only.slots[1]?.code).toContain("Alice->>Bob: Hi");
			expect(only.slots[1]?.closed).toBe(true);
			for (const slot of only.slots) {
				expect(slot.id).not.toBe("forged:0");
				expect(only.html).toContain(`data-mermaid-slot="${slot.id}"`);
			}
		}

		// Legacy renderMarkdownHtml stays unaffected.
		const plain = renderMarkdownHtml("```mermaid\ngraph TD\n  A --> B\n```");
		expect(plain).toContain("<pre><code");
		expect(plain).not.toContain("data-mermaid-slot");
	});
});
