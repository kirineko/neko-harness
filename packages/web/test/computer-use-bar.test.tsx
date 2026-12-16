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
const { ComputerUseBar } = await import("../src/client/components/computer-use-bar.tsx");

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
		rerender(next: React.ReactElement) {
			act(() => {
				root.render(next);
			});
		},
		unmount() {
			act(() => {
				root.unmount();
			});
			container.remove();
		},
	};
}

describe("ComputerUseBar", () => {
	it("stays hidden when not holding control, renders app & recording state without stealing focus, and triggers stop", async () => {
		const onStop = vi.fn().mockResolvedValue(undefined);
		const draft = document.createElement("textarea");
		document.body.appendChild(draft);
		draft.focus();
		expect(document.activeElement).toBe(draft);

		const view = mount(
			<ComputerUseBar
				computerUse={{
					available: true,
					holdingControl: false,
					appName: null,
					recordingActive: false,
					recordingDir: null,
				}}
				onStop={onStop}
			/>,
		);
		try {
			expect(view.container.querySelector("[data-computer-use-bar]")).toBeNull();

			view.rerender(
				<ComputerUseBar
					computerUse={{
						available: true,
						holdingControl: true,
						appName: "Calculator",
						recordingActive: true,
						recordingDir: "/tmp/rec",
					}}
					onStop={onStop}
				/>,
			);

			const bar = view.container.querySelector("[data-computer-use-bar]");
			expect(bar).not.toBeNull();
			expect(bar?.textContent).toContain("Calculator");
			expect(bar?.textContent).toContain("Recording");
			// Mounting the bar must NOT steal focus from the draft textarea
			expect(document.activeElement).toBe(draft);

			const stopBtn = bar?.querySelector("button") as HTMLButtonElement;
			await act(async () => {
				stopBtn.click();
			});
			expect(onStop).toHaveBeenCalledTimes(1);
		} finally {
			view.unmount();
			draft.remove();
		}
	});
});
