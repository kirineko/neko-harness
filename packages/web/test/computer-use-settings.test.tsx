import { JSDOM } from "jsdom";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import type { NekoComputerUseState } from "../src/client/lib/contract.ts";
import { languageStore } from "../src/client/lib/language.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>");

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	HTMLElement: dom.window.HTMLElement,
	HTMLDialogElement: dom.window.HTMLDialogElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

if (!dom.window.HTMLDialogElement.prototype.showModal) {
	dom.window.HTMLDialogElement.prototype.showModal = function showModal() {
		this.setAttribute("open", "");
	};
	dom.window.HTMLDialogElement.prototype.close = function close() {
		this.removeAttribute("open");
	};
}

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { ComputerUseSettingsPanel } = await import("../src/client/components/computer-use-settings-panel.tsx");

languageStore().set("en");

function makeState(overrides: Partial<NekoComputerUseState> = {}): NekoComputerUseState {
	return {
		revision: 1,
		enabled: false,
		riskAcknowledged: false,
		capabilities: {
			allowForeground: true,
			allowClipboard: false,
			allowRecording: false,
		},
		allowedApps: [],
		driver: {
			platform: "darwin",
			status: "ready",
			executablePath: "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
			appBundlePath: "/Applications/CuaDriver.app",
			version: "0.73.7",
			minVersion: "0.73.7",
			latestVersion: null,
			updateAvailable: false,
			unverifiedVersion: false,
			macPermissions: { accessibility: true, screenRecording: true },
			winPermissions: null,
			reason: null,
			checkedAt: 1,
		},
		install: {
			status: "idle",
			logTail: "",
			error: null,
			updatedAt: null,
		},
		activeControl: null,
		...overrides,
	};
}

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

function makeHandlers() {
	return {
		onSetEnabled: vi.fn().mockResolvedValue(makeState()),
		onSetCapabilities: vi.fn().mockResolvedValue(makeState()),
		onRecheck: vi.fn().mockResolvedValue(makeState()),
		onInstallDriver: vi.fn().mockResolvedValue(makeState()),
		onConfigurePermissions: vi.fn().mockResolvedValue({ ok: true as const, detail: "Opened" }),
		onRemoveApp: vi.fn().mockResolvedValue(makeState()),
		onStopControl: vi.fn().mockResolvedValue(makeState()),
	};
}

describe("ComputerUseSettingsPanel", () => {
	it("shows loading state without defaults before gateway state arrives", () => {
		const handlers = makeHandlers();
		const view = mount(<ComputerUseSettingsPanel state={null} ready={false} {...handlers} />);
		try {
			expect(view.container.textContent).toContain("Loading");
			expect(view.container.querySelectorAll('button[role="switch"]')).toHaveLength(0);
		} finally {
			view.unmount();
		}
	});

	it("opens risk confirmation modal on first enable with initial focus on Cancel, and skips modal once acknowledged", async () => {
		const handlers = makeHandlers();
		const view = mount(<ComputerUseSettingsPanel state={makeState()} ready={true} {...handlers} />);
		try {
			const masterSwitch = view.container.querySelector(
				'button[aria-label="Toggle Computer Use"]',
			) as HTMLButtonElement;
			act(() => {
				masterSwitch.click();
			});

			const dialog = document.body.querySelector("dialog");
			expect(dialog).not.toBeNull();
			expect(dialog?.textContent).toContain("all windows of every authorized application");
			expect(dialog?.textContent).toContain("screenshots");
			expect(dialog?.textContent).toContain("cua__*");
			expect(dialog?.textContent).toContain("prompt-injection");

			const buttons = [...dialog!.querySelectorAll("button")];
			const cancelBtn = buttons.find((b) => b.textContent?.includes("Cancel"))!;
			const confirmBtn = buttons.find((b) => b.textContent?.includes("I understand"))!;
			// Initial focus MUST NOT land on confirm button; it lands on Cancel
			expect(document.activeElement).toBe(cancelBtn);
			expect(document.activeElement).not.toBe(confirmBtn);

			// Cancelling keeps it off without submitting
			act(() => {
				cancelBtn.click();
			});
			expect(document.body.querySelector("dialog")).toBeNull();
			expect(handlers.onSetEnabled).not.toHaveBeenCalled();

			// Confirm submits acknowledgeRisk: true
			act(() => {
				masterSwitch.click();
			});
			const confirmBtn2 = [...document.body.querySelectorAll("dialog button")].find((b) =>
				b.textContent?.includes("I understand"),
			) as HTMLButtonElement;
			await act(async () => {
				confirmBtn2.click();
			});
			expect(handlers.onSetEnabled).toHaveBeenCalledWith(true, true);

			// Once acknowledged, enabling again does NOT show modal
			handlers.onSetEnabled.mockClear();
			view.rerender(
				<ComputerUseSettingsPanel
					state={makeState({ enabled: false, riskAcknowledged: true })}
					ready={true}
					{...handlers}
				/>,
			);
			const switch2 = view.container.querySelector('button[aria-label="Toggle Computer Use"]') as HTMLButtonElement;
			await act(async () => {
				switch2.click();
			});
			expect(document.body.querySelector("dialog")).toBeNull();
			expect(handlers.onSetEnabled).toHaveBeenCalledWith(true);
		} finally {
			view.unmount();
		}
	});

	it("toggles sub-capabilities, triggers driver install/recheck, macOS permission actions, removeApp, and stopControl", async () => {
		const handlers = makeHandlers();
		const state = makeState({
			enabled: true,
			riskAcknowledged: true,
			driver: {
				...makeState().driver,
				status: "permissions_missing",
				updateAvailable: true,
				latestVersion: "0.74.0",
				macPermissions: { accessibility: true, screenRecording: false },
			},
			allowedApps: [{ id: "com.apple.calculator", name: "Calculator", addedAt: 100 }],
			activeControl: {
				sessionId: "42",
				appId: "com.apple.calculator",
				appName: "Calculator",
				recordingActive: true,
				recordingDir: "/tmp/rec",
			},
		});
		const view = mount(<ComputerUseSettingsPanel state={state} ready={true} {...handlers} />);
		try {
			// Toggle clipboard capability
			const clipboardSwitch = view.container.querySelector(
				'button[aria-label="System clipboard access"]',
			) as HTMLButtonElement;
			await act(async () => {
				clipboardSwitch.click();
			});
			expect(handlers.onSetCapabilities).toHaveBeenCalledWith({ allowClipboard: true });

			// Update driver & recheck
			const buttons = [...view.container.querySelectorAll("button")];
			const updateBtn = buttons.find((b) => b.textContent?.includes("Update driver"))!;
			await act(async () => {
				updateBtn.click();
			});
			expect(handlers.onInstallDriver).toHaveBeenCalledTimes(1);

			const recheckBtn = buttons.find((b) => b.textContent?.includes("Recheck"))!;
			await act(async () => {
				recheckBtn.click();
			});
			expect(handlers.onRecheck).toHaveBeenCalledWith(true);

			// macOS permission buttons
			const openScreenBtn = buttons.find((b) => b.textContent?.includes("Open Screen Recording Settings"))!;
			await act(async () => {
				openScreenBtn.click();
			});
			expect(handlers.onConfigurePermissions).toHaveBeenCalledWith("open_screen_recording");

			// Remove always-allowed app
			const removeBtn = view.container.querySelector(
				'button[aria-label="Remove always-allowed app Calculator"]',
			) as HTMLButtonElement;
			await act(async () => {
				removeBtn.click();
			});
			expect(handlers.onRemoveApp).toHaveBeenCalledWith("com.apple.calculator");

			// Active control banner + Stop immediately
			expect(view.container.textContent).toContain("Session #42");
			expect(view.container.textContent).toContain("Recording");
			const stopBtn = buttons.find((b) => b.textContent?.includes("Stop immediately"))!;
			await act(async () => {
				stopBtn.click();
			});
			expect(handlers.onStopControl).toHaveBeenCalledTimes(1);
		} finally {
			view.unmount();
		}
	});

	it("renders Windows diagnostics/UIPI notice and Linux unsupported state", async () => {
		const handlers = makeHandlers();
		const winState = makeState({
			driver: {
				...makeState().driver,
				platform: "win32",
				status: "ready",
				executablePath: "C:\\Users\\test\\.local\\bin\\cua-driver.exe",
				appBundlePath: null,
				macPermissions: null,
				winPermissions: { interactiveDesktop: true, elevated: false, doctorOk: true },
			},
		});
		const view = mount(<ComputerUseSettingsPanel state={winState} ready={true} {...handlers} />);
		try {
			expect(view.container.textContent).toContain("UIPI");
			expect(view.container.textContent).toContain("Standard (Medium-IL)");
			const selfTestBtn = [...view.container.querySelectorAll("button")].find((b) =>
				b.textContent?.includes("Run driver self-test"),
			)!;
			await act(async () => {
				selfTestBtn.click();
			});
			expect(handlers.onConfigurePermissions).toHaveBeenCalledWith("run_self_test");

			// Linux unsupported disables controls
			view.rerender(
				<ComputerUseSettingsPanel
					state={makeState({
						driver: {
							...makeState().driver,
							platform: "unsupported",
							status: "unsupported_platform",
							executablePath: null,
							appBundlePath: null,
							version: null,
							macPermissions: null,
							winPermissions: null,
						},
					})}
					ready={true}
					{...handlers}
				/>,
			);
			expect(view.container.textContent).toContain("macOS and Windows only");
			const masterSwitch = view.container.querySelector(
				'button[aria-label="Toggle Computer Use"]',
			) as HTMLButtonElement;
			expect(masterSwitch.disabled).toBe(true);
		} finally {
			view.unmount();
		}
	});
});
