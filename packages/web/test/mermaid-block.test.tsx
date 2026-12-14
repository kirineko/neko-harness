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
const { appearanceStore } = await import("../src/client/lib/appearance.ts");
const { MERMAID_MAX_CHARS, setMermaidLoaderForTest } = await import("../src/client/lib/mermaid.ts");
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
		await Promise.resolve();
	});
}

beforeEach(() => {
	document.body.innerHTML = "";
	appearanceStore().reset();
});

afterEach(() => {
	setMermaidLoaderForTest(null);
	vi.restoreAllMocks();
});

it("keeps unclosed streaming fences as source, renders once closed, and preserves view state during later streaming", async () => {
	const render = vi.fn(async (id: string, text: string) => ({
		svg: `<svg id="${id}"><text>${text}</text></svg>`,
	}));
	setMermaidLoaderForTest(async () => ({ initialize: vi.fn(), render }));

	const unclosed = "Intro\n\n```mermaid\nflowchart LR\n  A --> B";
	const mounted = await mount(<Markdown text={unclosed} streaming />);
	try {
		await flush();
		const block = mounted.host.querySelector('[data-testid="mermaid-block"]');
		expect(block?.getAttribute("data-state")).toBe("streaming");
		expect(block?.querySelector("pre.mermaid-source")?.textContent).toContain("A --> B");
		expect(render).not.toHaveBeenCalled();

		// Close the fence while still streaming.
		const closed = `${unclosed}\n\`\`\``;
		await mounted.rerender(<Markdown text={closed} streaming />);
		await flush();
		expect(render).toHaveBeenCalledTimes(1);
		expect(mounted.host.querySelector('[data-testid="mermaid-svg"] svg')).not.toBeNull();

		// Switch to Source view, then append more streaming paragraphs below.
		const sourceBtn = [...mounted.host.querySelectorAll("button")].find((b) => b.textContent === "源码");
		expect(sourceBtn).toBeDefined();
		await act(async () => sourceBtn?.click());
		expect(sourceBtn?.getAttribute("aria-pressed")).toBe("true");
		expect(mounted.host.querySelector("pre.mermaid-source")).not.toBeNull();

		await mounted.rerender(<Markdown text={`${closed}\n\nMore explanation arriving...`} streaming />);
		await flush();
		// Same MermaidBlock instance stays mounted and retains its Source toggle state.
		expect(mounted.host.textContent).toContain("More explanation arriving...");
		const sourceBtnAfter = [...mounted.host.querySelectorAll("button")].find((b) => b.textContent === "源码");
		expect(sourceBtnAfter?.getAttribute("aria-pressed")).toBe("true");
		expect(mounted.host.querySelector("pre.mermaid-source")).not.toBeNull();
		expect(render).toHaveBeenCalledTimes(1);
	} finally {
		await mounted.unmount();
	}
});

it("supports diagram/source toggle, clipboard copy feedback, and modal zoom, pan, reset, download, and Esc close", async () => {
	const writeText = vi.fn(async () => undefined);
	Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
	const createObjectURL = vi.fn(() => "blob:mermaid-test");
	const revokeObjectURL = vi.fn();
	Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
	Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
	const clickSpy = vi.spyOn(dom.window.HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

	setMermaidLoaderForTest(async () => ({
		initialize: vi.fn(),
		render: async (id: string) => ({
			svg: `<svg id="${id}" viewBox="0 0 100 50"><rect width="100" height="50"/></svg>`,
		}),
	}));

	const source = "flowchart LR\n  x1 --> y1";
	const mounted = await mount(<Markdown text={`\`\`\`mermaid\n${source}\n\`\`\``} />);
	try {
		await flush();
		expect(mounted.host.querySelector('[data-testid="mermaid-svg"] svg')).not.toBeNull();

		// Copy source
		const copyBtn = mounted.host.querySelector<HTMLButtonElement>('button[aria-label="复制 Mermaid 源码"]');
		expect(copyBtn).not.toBeNull();
		await act(async () => copyBtn?.click());
		await flush();
		expect(writeText).toHaveBeenCalledWith(source);
		expect(mounted.host.querySelector("output")?.textContent).toBe("已复制");

		// Open modal
		const expandBtn = mounted.host.querySelector<HTMLButtonElement>('button[aria-label="放大查看"]');
		expect(expandBtn).not.toBeNull();
		expandBtn?.focus();
		await act(async () => expandBtn?.click());
		const dialog = document.querySelector<HTMLDialogElement>("dialog.dialog-wide");
		expect(dialog).not.toBeNull();

		// Button zoom & wheel zoom
		const zoomIn = dialog?.querySelector<HTMLButtonElement>('button[aria-label="放大"]');
		const zoomOut = dialog?.querySelector<HTMLButtonElement>('button[aria-label="缩小"]');
		const zoomLevel = () => dialog?.querySelector('[data-testid="mermaid-zoom-level"]')?.textContent;
		expect(zoomLevel()).toBe("100%");
		await act(async () => zoomIn?.click());
		expect(zoomLevel()).toBe("125%");
		await act(async () => zoomOut?.click());
		expect(zoomLevel()).toBe("100%");

		const viewport = dialog?.querySelector<HTMLElement>('[data-testid="mermaid-modal-viewport"]');
		expect(viewport).not.toBeNull();
		await act(async () => {
			viewport?.dispatchEvent(new dom.window.WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true }));
		});
		expect(zoomLevel()).toBe("125%");

		// Pointer drag pan
		await act(async () => {
			viewport?.dispatchEvent(
				new dom.window.MouseEvent("pointerdown", { button: 0, clientX: 100, clientY: 100, bubbles: true }),
			);
		});
		await act(async () => {
			viewport?.dispatchEvent(new dom.window.MouseEvent("pointermove", { clientX: 140, clientY: 125, bubbles: true }));
		});
		await act(async () => {
			viewport?.dispatchEvent(new dom.window.MouseEvent("pointerup", { clientX: 140, clientY: 125, bubbles: true }));
		});
		const canvas = dialog?.querySelector<HTMLElement>('[data-testid="mermaid-modal-canvas"]');
		expect(canvas?.style.transform).toBe("translate(40px, 25px) scale(1.25)");

		// Reset view
		const resetBtn = dialog?.querySelector<HTMLButtonElement>('button[aria-label="复位"]');
		await act(async () => resetBtn?.click());
		expect(zoomLevel()).toBe("100%");
		expect(canvas?.style.transform).toBe("translate(0px, 0px) scale(1)");

		// Download SVG
		const downloadBtn = [...(dialog?.querySelectorAll("button") ?? [])].find((b) =>
			b.textContent?.includes("下载 SVG"),
		);
		expect(downloadBtn).toBeDefined();
		await act(async () => downloadBtn?.click());
		expect(createObjectURL).toHaveBeenCalledTimes(1);
		expect(clickSpy).toHaveBeenCalledTimes(1);

		// Cancel (Esc) closes modal and restores focus
		await act(async () => {
			dialog?.dispatchEvent(new dom.window.Event("cancel", { cancelable: true }));
		});
		expect(document.querySelector("dialog.dialog-wide")).toBeNull();
		expect(document.activeElement).toBe(expandBtn);
	} finally {
		await mounted.unmount();
	}
});

it("falls back cleanly on syntax error, oversized source, and load error with retry", async () => {
	let loadAttempts = 0;
	setMermaidLoaderForTest(async () => {
		loadAttempts += 1;
		if (loadAttempts === 1) throw new Error("chunk load failed");
		return {
			initialize: vi.fn(),
			async render(id: string, text: string) {
				if (text.includes("BROKEN")) throw new Error("Parse error on line 1");
				return { svg: `<svg id="${id}"><g/></svg>` };
			},
		};
	});

	// 1. Load error + retry recovery
	const loadMount = await mount(<Markdown text={"```mermaid\ngraph LR\nA-->B\n```"} />);
	try {
		await flush();
		expect(loadMount.host.querySelector('[data-testid="mermaid-error"]')?.textContent).toContain("加载失败");
		expect(loadMount.host.querySelector("pre.mermaid-source")?.textContent).toContain("A-->B");
		const retryBtn = [...loadMount.host.querySelectorAll("button")].find((b) => b.textContent === "重试");
		expect(retryBtn).toBeDefined();
		await act(async () => retryBtn?.click());
		await flush();
		expect(loadMount.host.querySelector('[data-testid="mermaid-svg"] svg')).not.toBeNull();
		expect(loadMount.host.querySelector('[data-testid="mermaid-error"]')).toBeNull();
	} finally {
		await loadMount.unmount();
	}

	// 2. Syntax error does not break sibling prose or sibling valid diagram
	const mixed = "Normal paragraph\n\n```mermaid\nBROKEN\n```\n\n```mermaid\ngraph TD\nX-->Y\n```";
	const syntaxMount = await mount(<Markdown text={mixed} />);
	try {
		await flush();
		expect(syntaxMount.host.textContent).toContain("Normal paragraph");
		expect(syntaxMount.host.querySelector('[data-testid="mermaid-error"]')?.textContent).toContain(
			"Parse error on line 1",
		);
		expect(syntaxMount.host.querySelector('[data-testid="mermaid-svg"] svg')).not.toBeNull();
	} finally {
		await syntaxMount.unmount();
	}

	// 3. Oversized source falls back immediately
	const huge = `\`\`\`mermaid\n${"A-->B\n".repeat(Math.ceil(MERMAID_MAX_CHARS / 6) + 2)}\n\`\`\``;
	const hugeMount = await mount(<Markdown text={huge} />);
	try {
		await flush();
		expect(hugeMount.host.querySelector('[data-testid="mermaid-error"]')?.textContent).toContain("超过长度上限");
		expect(hugeMount.host.querySelector("pre.mermaid-source")).not.toBeNull();
	} finally {
		await hugeMount.unmount();
	}
});

it("renders nested mermaid blocks via Portal and re-renders when theme changes", async () => {
	const themesSeen: string[] = [];
	setMermaidLoaderForTest(async () => ({
		initialize(config) {
			const vars = config.themeVariables as Record<string, unknown> | undefined;
			themesSeen.push(vars?.darkMode === true ? "dark" : String(vars?.primaryColor ?? ""));
		},
		render: async (id: string) => ({ svg: `<svg id="${id}" data-theme="${themesSeen.at(-1)}"></svg>` }),
	}));

	const nested = "- step 1\n  ```mermaid\n  graph LR\n    A --> B\n  ```";
	const mounted = await mount(<Markdown text={nested} />);
	try {
		await flush();
		const svgInList = mounted.host.querySelector('ul li [data-testid="mermaid-svg"] svg');
		expect(svgInList).not.toBeNull();
		expect(svgInList?.getAttribute("data-theme")).toBe("#ecfafb");

		await act(async () => {
			appearanceStore().set({ theme: "dark" });
		});
		await flush();
		const darkSvg = mounted.host.querySelector('ul li [data-testid="mermaid-svg"] svg');
		expect(darkSvg?.getAttribute("data-theme")).toBe("dark");
	} finally {
		await mounted.unmount();
	}
});
