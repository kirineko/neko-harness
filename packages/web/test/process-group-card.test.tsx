import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProcessSegment, ProcessStepDot } from "../src/client/lib/transcript-view.ts";

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { ProcessGroupCard } = await import("../src/client/components/process-group-card.tsx");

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

function makeSteps(count: number, errors: number[] = []): ProcessStepDot[] {
	return Array.from({ length: count }, (_, idx) => ({
		key: `dot-${idx + 1}`,
		kind: "tool",
		label: `step-${idx + 1}`,
		status: idx === count - 1 ? "running" : errors.includes(idx) ? "error" : "ok",
	}));
}

function sampleSegment(overrides: Partial<ProcessSegment> = {}): ProcessSegment {
	return {
		kind: "process",
		key: "proc:u1:0",
		entries: [{ kind: "thinking", key: "th1", text: "分析方案" }],
		live: false,
		phase: "done",
		activeToolName: null,
		statusText: null,
		stats: { thinkingCount: 2, toolCount: 3, errorCount: 1, totalDurationMs: 4200 },
		recentSteps: [
			{ key: "r1", name: "codemode", summary: "web_search", status: "ok", durationMs: 1200 },
			{ key: "r2", name: "codemode", summary: "web_extract", status: "error", durationMs: 100 },
			{ key: "r3", name: "codemode", summary: "web_extract #2", status: "running", durationMs: null },
		],
		timeline: makeSteps(4, [1]),
		thinkingPreview: null,
		...overrides,
	};
}

beforeEach(() => {
	document.body.innerHTML = "";
});

afterEach(() => {
	vi.useRealTimers();
});

describe("ProcessGroupCard", () => {
	it("renders collapsed summary capsule for finished process and expands on click", async () => {
		const onToggle = vi.fn();
		const seg = sampleSegment({ live: false });
		const view = await mount(
			React.createElement(
				ProcessGroupCard,
				{ segment: seg, expanded: false, onToggle },
				React.createElement("div", null, "RAW_CHILD"),
			),
		);

		expect(view.host.querySelector('[data-process-card="collapsed"]')).not.toBeNull();
		expect(view.host.textContent).toContain("思考 2");
		expect(view.host.textContent).toContain("工具 3");
		expect(view.host.textContent).toContain("1 失败");
		expect(view.host.textContent).toContain("4.2s");
		expect(view.host.textContent).not.toContain("RAW_CHILD");

		const btn = view.host.querySelector("button")!;
		expect(btn.getAttribute("aria-expanded")).toBe("false");
		await act(async () => btn.click());
		expect(onToggle).toHaveBeenCalledTimes(1);

		await view.rerender(
			React.createElement(
				ProcessGroupCard,
				{ segment: seg, expanded: true, onToggle },
				React.createElement("div", null, "RAW_CHILD"),
			),
		);
		expect(view.host.querySelector('[data-process-card="expanded"]')).not.toBeNull();
		expect(view.host.textContent).toContain("RAW_CHILD");
		await view.unmount();
	});

	it("renders live anti-freeze activity card with ticker, thinking preview, waiting phase and 26-step timeline ellipsis", async () => {
		vi.useFakeTimers();
		const seg = sampleSegment({
			live: true,
			phase: "tool",
			activeToolName: "codemode",
			thinkingPreview: "正在检查 vllm-metal 依赖项",
			timeline: makeSteps(26, [1, 3, 23]),
			stats: { thinkingCount: 5, toolCount: 21, errorCount: 3, totalDurationMs: 5000 },
		});
		const view = await mount(
			React.createElement(ProcessGroupCard, { segment: seg, expanded: false, onToggle: () => {} }, null),
		);

		const liveCard = view.host.querySelector('[data-process-card="live"]');
		expect(liveCard).not.toBeNull();
		expect(liveCard?.querySelector('[data-phase="tool"]')).not.toBeNull();
		expect(view.host.querySelector("[data-process-ticker]")?.children.length).toBe(3);
		expect(view.host.querySelector("[data-process-thinking-preview]")?.textContent).toContain(
			"正在检查 vllm-metal 依赖项",
		);

		// 26 steps with default JSDOM cap=8 -> +18 omitted, with 2 omitted errors (indices 1 and 3)
		const omitted = view.host.querySelector("[data-timeline-omitted]");
		expect(omitted?.textContent).toContain("+18");
		expect(view.host.querySelector("[data-timeline-omitted-errors]")?.textContent).toContain("2");

		// Elapsed timer ticks forward while live
		expect(view.host.textContent).toContain("5.0s");
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});
		expect(view.host.textContent).toContain("6.0s");

		// Waiting phase switches semantics cleanly
		await view.rerender(
			React.createElement(
				ProcessGroupCard,
				{ segment: { ...seg, phase: "waiting" }, expanded: false, onToggle: () => {} },
				null,
			),
		);
		expect(view.host.querySelector('[data-phase="waiting"]')).not.toBeNull();
		expect(view.host.textContent).toContain("等待你的响应");

		await view.unmount();
	});

	it("preserves elapsed timer continuity across live expand/collapse, scopes role=status to headline, and localizes thinking step dots", async () => {
		vi.useFakeTimers();
		const seg = sampleSegment({
			live: true,
			phase: "tool",
			activeToolName: "bash",
			stats: { thinkingCount: 1, toolCount: 1, errorCount: 0, totalDurationMs: 3000 },
			timeline: [
				{ key: "th-1", kind: "thinking", status: "ok" },
				{ key: "t-1", kind: "tool", label: "bash", status: "running" },
			],
		});
		const view = await mount(
			React.createElement(
				ProcessGroupCard,
				{ segment: seg, expanded: false, onToggle: () => {} },
				React.createElement("div", null, "LIVE_DETAIL"),
			),
		);

		// Localized thinking dot label (Chinese default locale -> "思考 (完成)", never hardcoded "thinking")
		const thinkingDot = view.host.querySelector('[data-timeline-dot="ok"]');
		expect(thinkingDot?.getAttribute("aria-label")).toBe("思考 (完成)");
		expect(thinkingDot?.getAttribute("title")).toBe("思考 (完成)");

		// role="status" only wraps headline, NOT the 250ms ticking timer
		const statusRegion = view.host.querySelector('[role="status"]');
		const elapsedEl = view.host.querySelector("[data-process-elapsed]");
		expect(statusRegion).not.toBeNull();
		expect(elapsedEl).not.toBeNull();
		expect(statusRegion?.contains(elapsedEl!)).toBe(false);
		expect(elapsedEl?.getAttribute("aria-live")).toBe("off");

		// Advance 10s (3.0s -> 13.0s), then expand and collapse while live: timer must stay >= 13.0s without resetting to 3.0s
		await act(async () => {
			vi.advanceTimersByTime(10_000);
		});
		expect(view.host.querySelector("[data-process-elapsed]")?.textContent).toBe("13.0s");

		await view.rerender(
			React.createElement(
				ProcessGroupCard,
				{ segment: seg, expanded: true, onToggle: () => {} },
				React.createElement("div", null, "LIVE_DETAIL"),
			),
		);
		expect(view.host.querySelector("[data-process-elapsed]")?.textContent).toBe("13.0s");

		await act(async () => {
			vi.advanceTimersByTime(2000);
		});
		expect(view.host.querySelector("[data-process-elapsed]")?.textContent).toBe("15.0s");

		await view.rerender(
			React.createElement(
				ProcessGroupCard,
				{ segment: seg, expanded: false, onToggle: () => {} },
				React.createElement("div", null, "LIVE_DETAIL"),
			),
		);
		expect(view.host.querySelector("[data-process-elapsed]")?.textContent).toBe("15.0s");

		await view.unmount();
	});
});
