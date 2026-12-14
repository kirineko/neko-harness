import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const dom = new JSDOM("<!doctype html><html><body></body></html>");

Object.assign(globalThis, { window: dom.window, document: dom.window.document });

const { SVG_MAX_CHARS, looksLikeSvgDocument, mayStartSvgDocument, prepareRawSvg } = await import(
	"../src/client/lib/svg-sanitize.ts"
);

const { isSvgLanguage, parseMarkdownSegments, renderMarkdownHtml } = await import("../src/client/lib/markdown-html.ts");

describe("prepareRawSvg", () => {
	it("preserves clean pure-SVG vector diagrams with gradients, markers, and internal #id refs", () => {
		const raw = [
			'<?xml version="1.0" encoding="UTF-8"?>',
			'<svg viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg">',
			"  <defs>",
			'    <linearGradient id="bg"><stop offset="0%" stop-color="#eff8fe"/><stop offset="100%" stop-color="#fff1f3"/></linearGradient>',
			'    <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">',
			'      <path d="M0 0 L10 5 L0 10 z" fill="#006ea7"/>',
			"    </marker>",
			"  </defs>",
			'  <rect width="400" height="200" fill="url(#bg)"/>',
			'  <circle cx="80" cy="100" r="24" fill="#eff8fe" stroke="#3db5eb"/>',
			'  <line x1="104" y1="100" x2="290" y2="100" stroke="#006ea7" marker-end="url(#arrow)"/>',
			'  <text x="80" y="105" text-anchor="middle">x₁</text>',
			"</svg>",
		].join("\n");

		const res = prepareRawSvg(raw);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.svg).toContain("<circle");
		expect(res.svg).toContain("x₁");
		expect(res.svg).toContain("linearGradient");
		expect(res.svg).toMatch(/fill="url\(#neko-svg-\d+-bg\)"/);
		expect(res.svg).toMatch(/marker-end="url\(#neko-svg-\d+-arrow\)"/);
	});

	it("strips scripts, foreignObject, SMIL animations, event handlers, dangerous links, and external CSS/URLs", () => {
		const malicious = [
			'<svg viewBox="0 0 200 100" onload="alert(1)">',
			'  <style>@import url("https://evil.test/a.css"); text { font-size: 14px; background: url(https://evil.test/x.png); }</style>',
			"  <script>alert(1)</script>",
			'  <foreignObject width="100" height="40"><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(2)"/></div></foreignObject>',
			'  <a href="javascript:alert(3)" target="_blank"><rect width="20" height="20" onclick="alert(4)"/></a>',
			'  <image href="https://evil.test/tracker.png" width="10" height="10"/>',
			'  <use href="https://evil.test/sprite.svg#x"/>',
			'  <circle cx="50" cy="50" r="20"><animate attributeName="href" to="javascript:alert(5)"/><set attributeName="fill" to="red"/></circle>',
			"</svg>",
		].join("\n");

		const res = prepareRawSvg(malicious);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.svg).not.toContain("<script");
		expect(res.svg).not.toContain("<foreignObject");
		expect(res.svg).not.toContain("<animate");
		expect(res.svg).not.toContain("<set");
		expect(res.svg).not.toMatch(/\son(?:load|click|error)=/i);
		expect(res.svg).not.toContain("javascript:");
		expect(res.svg).not.toContain("evil.test");
		expect(res.svg).not.toContain("@import");
		expect(res.svg).toContain("<circle");
	});

	it("synthesizes viewBox from numeric width/height when missing", () => {
		const raw = '<svg width="600px" height="400"><rect width="600" height="400" fill="#fff"/></svg>';
		const res = prepareRawSvg(raw);
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(res.svg).toContain('viewBox="0 0 600 400"');
		}
	});

	it("scopes <style> selectors and prefixes internal ids to prevent cross-diagram collisions", () => {
		const svgA =
			'<svg viewBox="0 0 100 100"><style>text, .label { fill: #222; } svg { background: #fff; }</style><defs><marker id="arr"><path d="M0 0 L5 5"/></marker></defs><line x1="0" y1="0" x2="50" y2="50" marker-end="url(#arr)"/><text class="label">A</text></svg>';
		const svgB =
			'<svg viewBox="0 0 100 100"><defs><marker id="arr"><path d="M0 0 L5 5"/></marker></defs><line x1="0" y1="0" x2="50" y2="50" marker-end="url(#arr)"/></svg>';

		const resA = prepareRawSvg(svgA);
		const resB = prepareRawSvg(svgB);
		expect(resA.ok).toBe(true);
		expect(resB.ok).toBe(true);
		if (!resA.ok || !resB.ok) return;

		const idA = /id="(neko-svg-\d+)"/.exec(resA.svg)?.[1];
		const idB = /id="(neko-svg-\d+)"/.exec(resB.svg)?.[1];
		expect(idA).toBeDefined();
		expect(idB).toBeDefined();
		expect(idA).not.toBe(idB);
		expect(resA.svg).toContain(`#${idA} text, #${idA} .label`);
		expect(resA.svg).toContain(`#${idA}{`);
		expect(resA.svg).toContain(`id="${idA}-arr"`);
		expect(resA.svg).toContain(`url(#${idA}-arr)`);
		expect(resB.svg).toContain(`id="${idB}-arr"`);
		expect(resB.svg).toContain(`url(#${idB}-arr)`);
	});

	it("rejects oversized, fragment, and empty/script-only SVGs", () => {
		const oversized = `<svg viewBox="0 0 10 10">${"<circle r='1'/>".repeat(Math.ceil(SVG_MAX_CHARS / 13) + 2)}</svg>`;
		expect(prepareRawSvg(oversized)).toEqual({ ok: false, reason: "too-large" });
		expect(prepareRawSvg('<circle cx="10" cy="10" r="8"/>')).toEqual({ ok: false, reason: "invalid-svg" });
		expect(prepareRawSvg("<svg><script>alert(1)</script></svg>")).toEqual({ ok: false, reason: "invalid-svg" });
		expect(prepareRawSvg("not svg at all")).toEqual({ ok: false, reason: "invalid-svg" });
	});

	it("detects svg document starts and streaming prefixes accurately", () => {
		expect(looksLikeSvgDocument('<svg viewBox="0 0 10 10"></svg>')).toBe(true);
		expect(looksLikeSvgDocument('<!-- comment -->\n<?xml version="1.0"?>\n<SVG></SVG>')).toBe(true);
		expect(looksLikeSvgDocument('<circle cx="10" cy="10" r="5"/>')).toBe(false);
		expect(mayStartSvgDocument("")).toBe(true);
		expect(mayStartSvgDocument("<s")).toBe(true);
		expect(mayStartSvgDocument("<?xm")).toBe(true);
		expect(mayStartSvgDocument("<circle")).toBe(false);
	});
});

describe("markdown svg segmentation", () => {
	it("detects svg language case-insensitively without false positives", () => {
		expect(isSvgLanguage("svg")).toBe(true);
		expect(isSvgLanguage("SVG")).toBe(true);
		expect(isSvgLanguage("  Svg title=net ")).toBe(true);
		expect(isSvgLanguage("xml")).toBe(false);
		expect(isSvgLanguage("svg+xml")).toBe(false);
		expect(isSvgLanguage(undefined)).toBe(false);
	});

	it("splits top-level full svg blocks alongside mermaid and KaTeX math", () => {
		const md = [
			"Formula $y = Wx + b$",
			"",
			"```SVG",
			'<svg viewBox="0 0 100 50"><circle cx="25" cy="25" r="10"/></svg>',
			"```",
			"",
			"```mermaid",
			"flowchart LR",
			"  A --> B",
			"```",
		].join("\n");

		const segments = parseMarkdownSegments(md);
		expect(segments).toHaveLength(3);
		expect(segments[0]?.type).toBe("html");
		if (segments[0]?.type === "html") {
			expect(segments[0].html).toContain('class="katex"');
		}
		expect(segments[1]).toEqual({
			type: "svg",
			code: '<svg viewBox="0 0 100 50"><circle cx="25" cy="25" r="10"/></svg>',
			closed: true,
		});
		expect(segments[2]).toEqual({
			type: "mermaid",
			code: "flowchart LR\n  A --> B",
			closed: true,
		});
	});

	it("keeps non-root svg fragments and ordinary xml blocks as regular highlighted code", () => {
		const md = [
			"```svg",
			'<circle cx="10" cy="10" r="8" />',
			"```",
			"",
			"```xml",
			"<project><name>demo</name></project>",
			"```",
			"",
			"```xml",
			'<?xml version="1.0"?>',
		].join("\n");

		const segments = parseMarkdownSegments(md);
		expect(segments).toHaveLength(1);
		const only = segments[0];
		expect(only?.type).toBe("html");
		if (only?.type === "html") {
			expect(only.slots).toEqual([]);
			expect(only.html).toContain("language-xml");
			expect(only.html).toContain("<pre><code");
		}
	});

	it("renders standalone svg documents inside xml and unlabeled fences as svg segments", () => {
		const xmlSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="80" height="40"/></svg>';
		const plainSvg = '<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="10"/></svg>';
		const md = ["```XML", xmlSvg, "```", "", "```", plainSvg, "```"].join("\n");

		const segments = parseMarkdownSegments(md);
		expect(segments).toEqual([
			{ type: "svg", code: xmlSvg, closed: true },
			{ type: "svg", code: plainSvg, closed: true },
		]);

		const streamingXmlSvg = parseMarkdownSegments('```xml\n<svg xmlns="http://www.w3.org/2000/svg"><circle');
		expect(streamingXmlSvg).toEqual([
			{ type: "svg", code: '<svg xmlns="http://www.w3.org/2000/svg"><circle', closed: false },
		]);
	});

	it("handles streaming unclosed svg fences and nested list/blockquote slots with forged slot protection", () => {
		const streaming = parseMarkdownSegments('Intro\n\n```svg\n<svg viewBox="0 0 10 10"><circle');
		expect(streaming).toHaveLength(2);
		expect(streaming[1]).toEqual({
			type: "svg",
			code: '<svg viewBox="0 0 10 10"><circle',
			closed: false,
		});

		const nested = [
			'<div data-svg-slot="forged:0"></div>',
			"",
			"- diagram:",
			"  ```svg",
			'  <svg viewBox="0 0 10 10"><rect width="8" height="8"/></svg>',
			"  ```",
			"",
			"> ```svg",
			'> <svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
			"> ```",
		].join("\n");

		const nestedSegments = parseMarkdownSegments(nested);
		expect(nestedSegments).toHaveLength(1);
		const only = nestedSegments[0];
		expect(only?.type).toBe("html");
		if (only?.type === "html") {
			expect(only.slots).toHaveLength(2);
			for (const slot of only.slots) {
				expect(slot.kind).toBe("svg");
				expect(slot.closed).toBe(true);
				expect(slot.id).not.toBe("forged:0");
				expect(only.html).toContain(`data-svg-slot="${slot.id}"`);
			}
		}

		// Legacy renderMarkdownHtml stays unaffected.
		const legacy = renderMarkdownHtml('```svg\n<svg viewBox="0 0 10 10"><circle r="3"/></svg>\n```');
		expect(legacy).toContain("<pre><code");
		expect(legacy).not.toContain("data-svg-slot");
	});
});
