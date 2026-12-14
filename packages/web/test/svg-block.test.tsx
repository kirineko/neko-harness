import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: "http://localhost/" });
const dialogProto = dom.window.HTMLDialogElement.prototype;

if (typeof dialogProto.showModal !== "function") {
	dialogProto.showModal = function showModal(this: HTMLDialogElement) {
		this.setAttribute("open", "");
	};
}

if (typeof dialogProto.close !== "function") {
	dialogProto.close = function close(this: HTMLDialogElement) {
		this.removeAttribute("open");
	};
}

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	HTMLElement: dom.window.HTMLElement,
	HTMLDialogElement: dom.window.HTMLDialogElement,
	Event: dom.window.Event,
	MouseEvent: dom.window.MouseEvent,
	WheelEvent: dom.window.WheelEvent,
	PointerEvent: dom.window.MouseEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { SVG_MAX_CHARS } = await import("../src/client/lib/svg-sanitize.ts");
const { Markdown } = await import("../src/client/components/markdown.tsx");

async function mount(element: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	return {
		host,
		rerender: (next: React.ReactElement) => act(async () => root.render(next)),
		unmount: () => act(async () => root.unmount()),
	};
}

async function flush() {
	await act(async () => {
		await Promise.resolve();
	});
}

beforeEach(() => {
	document.body.innerHTML = "";
});

afterEach(() => {
	vi.restoreAllMocks();
});

it("keeps unclosed streaming svg fences as source, renders on close with paper canvas, and preserves view state", async () => {
	const unclosed = 'Intro\n\n```svg\n<svg viewBox="0 0 120 60"><circle cx="30" cy="30" r="15"';
	const mounted = await mount(<Markdown text={unclosed} streaming />);
	try {
		const block = mounted.host.querySelector('[data-testid="svg-block"]');
		expect(block?.getAttribute("data-state")).toBe("streaming");
		expect(block?.querySelector("pre.mermaid-source")?.textContent).toContain("<circle");

		const closed = `${unclosed}/></svg>\n\`\`\``;
		await mounted.rerender(<Markdown text={closed} streaming />);
		const stage = mounted.host.querySelector('[data-testid="svg-svg"]');
		expect(stage?.classList.contains("diagram-stage-paper")).toBe(true);
		expect(stage?.querySelector("svg circle")).not.toBeNull();

		// Toggle to Source, then stream additional paragraphs below.
		const sourceBtn = [...mounted.host.querySelectorAll("button")].find((b) => b.textContent === "源码");
		await act(async () => sourceBtn?.click());
		expect(sourceBtn?.getAttribute("aria-pressed")).toBe("true");

		await mounted.rerender(<Markdown text={`${closed}\n\nExplanation continues...`} streaming />);
		expect(mounted.host.textContent).toContain("Explanation continues...");
		const sourceBtnAfter = [...mounted.host.querySelectorAll("button")].find((b) => b.textContent === "源码");
		expect(sourceBtnAfter?.getAttribute("aria-pressed")).toBe("true");
		expect(mounted.host.querySelector("pre.mermaid-source")).not.toBeNull();
	} finally {
		await mounted.unmount();
	}
});

it("supports diagram/source toggle, copy feedback, and modal zoom, pan, reset, download, and Esc close", async () => {
	const writeText = vi.fn(async () => undefined);
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
	const createObjectURL = vi.fn(() => "blob:svg-test");
	const revokeObjectURL = vi.fn();
	Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
	Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
	const clickSpy = vi.spyOn(dom.window.HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

	const svgCode = '<svg width="200" height="100"><circle cx="40" cy="50" r="20" fill="#eff8fe"/></svg>';
	const mounted = await mount(<Markdown text={`\`\`\`svg\n${svgCode}\n\`\`\``} />);
	try {
		const renderedSvg = mounted.host.querySelector('[data-testid="svg-svg"] svg');
		expect(renderedSvg?.getAttribute("viewBox")).toBe("0 0 200 100");

		// Copy source
		const copyBtn = mounted.host.querySelector<HTMLButtonElement>('button[aria-label="复制 SVG 源码"]');
		expect(copyBtn).not.toBeNull();
		await act(async () => copyBtn?.click());
		await flush();
		expect(writeText).toHaveBeenCalledWith(svgCode);
		expect(mounted.host.querySelector("output")?.textContent).toBe("已复制");

		// Open modal
		const expandBtn = mounted.host.querySelector<HTMLButtonElement>('button[aria-label="放大查看"]');
		expandBtn?.focus();
		await act(async () => expandBtn?.click());
		const dialog = document.querySelector<HTMLDialogElement>("dialog.dialog-wide");
		expect(dialog).not.toBeNull();

		const canvas = dialog?.querySelector<HTMLElement>('[data-testid="svg-modal-canvas"]');
		expect(canvas?.classList.contains("diagram-modal-canvas-paper")).toBe(true);

		const zoomIn = dialog?.querySelector<HTMLButtonElement>('button[aria-label="放大"]');
		const viewport = dialog?.querySelector<HTMLElement>('[data-testid="svg-modal-viewport"]');
		await act(async () => zoomIn?.click());
		expect(dialog?.querySelector('[data-testid="svg-zoom-level"]')?.textContent).toBe("125%");

		await act(async () => {
			viewport?.dispatchEvent(
				new dom.window.MouseEvent("pointerdown", { button: 0, clientX: 50, clientY: 50, bubbles: true }),
			);
		});
		await act(async () => {
			viewport?.dispatchEvent(new dom.window.MouseEvent("pointermove", { clientX: 80, clientY: 70, bubbles: true }));
		});
		await act(async () => {
			viewport?.dispatchEvent(new dom.window.MouseEvent("pointerup", { clientX: 80, clientY: 70, bubbles: true }));
		});
		expect(canvas?.style.transform).toBe("translate(30px, 20px) scale(1.25)");

		const resetBtn = dialog?.querySelector<HTMLButtonElement>('button[aria-label="复位"]');
		await act(async () => resetBtn?.click());
		expect(canvas?.style.transform).toBe("translate(0px, 0px) scale(1)");

		const downloadBtn = [...(dialog?.querySelectorAll("button") ?? [])].find((b) =>
			b.textContent?.includes("下载 SVG"),
		);
		await act(async () => downloadBtn?.click());
		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect(clickSpy).toHaveBeenCalledTimes(1);

		await act(async () => {
			dialog?.dispatchEvent(new dom.window.Event("cancel", { cancelable: true }));
		});
		expect(document.querySelector("dialog.dialog-wide")).toBeNull();
		expect(document.activeElement).toBe(expandBtn);
	} finally {
		await mounted.unmount();
	}
});

it("falls back on invalid/oversized svg, keeps fragments as plain code, and mounts nested svg via Portal", async () => {
	// 1. Invalid (script-only) + valid sibling + non-root fragment
	const md = [
		"Paragraph",
		"",
		"```svg",
		"<svg><script>alert(1)</script></svg>",
		"```",
		"",
		"```svg",
		'<circle cx="10" cy="10" r="5"/>',
		"```",
		"",
		"- nested:",
		"  ```svg",
		'  <svg viewBox="0 0 20 20"><rect width="16" height="16"/></svg>',
		"  ```",
	].join("\n");

	const mounted = await mount(<Markdown text={md} />);
	try {
		expect(mounted.host.textContent).toContain("Paragraph");
		expect(mounted.host.querySelector('[data-testid="svg-error"]')?.textContent).toContain("无法渲染");
		expect(mounted.host.querySelector("code.language-xml")?.textContent).toContain("<circle");
		expect(mounted.host.querySelector('ul li [data-testid="svg-svg"] svg rect')).not.toBeNull();
	} finally {
		await mounted.unmount();
	}

	// 2. Oversized SVG
	const huge = `\`\`\`svg\n<svg viewBox="0 0 10 10">${"<circle r='1'/>".repeat(Math.ceil(SVG_MAX_CHARS / 13) + 2)}</svg>\n\`\`\``;
	const hugeMount = await mount(<Markdown text={huge} />);
	try {
		expect(hugeMount.host.querySelector('[data-testid="svg-error"]')?.textContent).toContain("超过长度上限");
		expect(hugeMount.host.querySelector("pre.mermaid-source")).not.toBeNull();
	} finally {
		await hugeMount.unmount();
	}
});

it("renders standalone svg inside xml and unlabeled fences while leaving ordinary xml as code", async () => {
	const md = [
		"```xml",
		'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><circle cx="30" cy="30" r="12"/></svg>',
		"```",
		"",
		"```",
		'<svg viewBox="0 0 80 40"><rect width="60" height="20"/></svg>',
		"```",
		"",
		"```xml",
		"<project><name>neko</name></project>",
		"```",
	].join("\n");

	const mounted = await mount(<Markdown text={md} />);
	try {
		const rendered = mounted.host.querySelectorAll('[data-testid="svg-svg"] svg');
		expect(rendered).toHaveLength(2);
		expect(rendered[0]?.getAttribute("viewBox")).toBe("0 0 120 60");
		expect(mounted.host.querySelector("code.language-xml")?.textContent).toContain("<project>");
	} finally {
		await mounted.unmount();
	}
});
