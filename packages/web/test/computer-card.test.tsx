import { JSDOM } from "jsdom";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { languageStore } from "../src/client/lib/language.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>");

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { ComputerCard } = await import("../src/client/components/computer-card.tsx");
const { ToolCard } = await import("../src/client/components/tool-card.tsx");

languageStore().set("en");

function mount(ui: React.ReactElement) {
	const container = document.createElement("div");
	document.body.appendChild(container);
	const root = createRoot(container);
	act(() => {
		root.render(ui);
	});
	return {
		container,
		unmount() {
			act(() => {
				root.unmount();
			});
			container.remove();
		},
	};
}

describe("ComputerCard and ToolCard dispatch", () => {
	it("dispatches cua__* tools from ToolCard and distinguishes unverifiable / suspected_noop effects", () => {
		const view = mount(
			<ToolCard
				name="cua__click"
				summary="click @100,200"
				detail='{"x":100,"y":200}'
				phase="done"
				isError={false}
				result="clicked"
				cua={{ tool: "click", appName: "Calculator", effect: "unverifiable" }}
			/>,
		);
		try {
			expect(view.container.querySelector('[data-computer-card="click"]')).not.toBeNull();
			expect(view.container.querySelector('[data-cua-status="unverifiable"]')?.textContent).toContain("Unverified");
		} finally {
			view.unmount();
		}

		const noopView = mount(
			<ToolCard
				name="cua__click"
				summary="click @50,50"
				detail={null}
				phase="done"
				isError={false}
				cua={{ tool: "click", appName: "Calculator", effect: "suspected_noop" }}
			/>,
		);
		try {
			expect(noopView.container.querySelector('[data-cua-status="suspected_noop"]')?.textContent).toContain(
				"Suspected no-op",
			);
		} finally {
			noopView.unmount();
		}
	});

	it("expands run_steps and run_script logs and opens recording directory when available", async () => {
		const openDir = vi.fn().mockResolvedValue(undefined);
		const view = mount(
			<ComputerCard
				name="cua__run_steps"
				summary="2 steps"
				detail='{"steps":[{"tool":"click"},{"tool":"type_text"}]}'
				phase="done"
				isError={true}
				result="Step 2 failed"
				onOpenRecordingDir={openDir}
				cua={{
					tool: "run_steps",
					appName: "Calculator",
					recordingDir: "/tmp/recordings/session-1",
					steps: [
						{ step: 1, tool: "click", status: "ok" },
						{ step: 2, tool: "type_text", status: "failed", error: "Element disappeared" },
					],
					calls: [
						{ call: 1, op: "get_window_state", ok: true, detail: "wid=12" },
						{ call: 2, op: "click", ok: false, detail: "stale token" },
					],
				}}
			/>,
		);
		try {
			const headerBtn = view.container.querySelector("button") as HTMLButtonElement;
			act(() => {
				headerBtn.click();
			});

			expect(view.container.textContent).toContain("Batch steps (2)");
			expect(view.container.textContent).toContain("Element disappeared");
			expect(view.container.textContent).toContain("Script call log (2)");
			expect(view.container.textContent).toContain("stale token");
			expect(view.container.textContent).toContain("/tmp/recordings/session-1");

			const openBtn = [...view.container.querySelectorAll("button")].find((b) =>
				b.textContent?.includes("Open recordings folder"),
			) as HTMLButtonElement;
			await act(async () => {
				openBtn.click();
			});
			expect(openDir).toHaveBeenCalledWith("/tmp/recordings/session-1");
		} finally {
			view.unmount();
		}
	});
});
