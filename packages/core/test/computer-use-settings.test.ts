import { describe, expect, it } from "vitest";
import {
	applySetComputerUseCapabilities,
	applySetComputerUseEnabled,
	ComputerUseSessionDoc,
	ComputerUseSettingsDoc,
	ComputerUseSettingsError,
	emptyComputerUseSessionState,
	emptySavedComputerUseSettings,
	normalizeSavedComputerUseSettings,
	removeAllowedApp,
	upsertAllowedApp,
} from "../src/computer-use/settings.ts";
import {
	activeComputerUseDriverTools,
	COMPUTER_USE_BASE_TOOLS,
	COMPUTER_USE_LIMITS,
	cuaDriverToolName,
	cuaRegisteredToolName,
	DEFAULT_COMPUTER_USE_CAPABILITIES,
	isComputerUseToolName,
} from "../src/computer-use/types.ts";

describe("computer-use settings and types", () => {
	it("starts disabled by default with foreground on and clipboard/recording off", () => {
		const initial = emptySavedComputerUseSettings();
		expect(initial).toEqual({
			enabled: false,
			riskAcknowledged: false,
			capabilities: {
				allowForeground: true,
				allowClipboard: false,
				allowRecording: false,
			},
			allowedApps: [],
		});
		expect(ComputerUseSettingsDoc.definition.kind).toBe("app.neko.computer-use");
		expect(ComputerUseSettingsDoc.definition.fork).toBe("initial");
		expect(ComputerUseSessionDoc.definition.kind).toBe("app.neko.computer-use-session");
		expect(ComputerUseSessionDoc.definition.fork).toBe("initial");
		expect(emptyComputerUseSessionState()).toEqual({ allowedApps: [] });
	});

	it("rejects enabling without risk acknowledgement on first enable, then remembers acknowledgement", () => {
		const initial = emptySavedComputerUseSettings();
		expect(() => applySetComputerUseEnabled(initial, { enabled: true })).toThrowError(ComputerUseSettingsError);
		try {
			applySetComputerUseEnabled(initial, { enabled: true });
		} catch (error) {
			expect((error as ComputerUseSettingsError).code).toBe("risk_not_acknowledged");
		}

		const enabled = applySetComputerUseEnabled(initial, { enabled: true, acknowledgeRisk: true });
		expect(enabled.enabled).toBe(true);
		expect(enabled.riskAcknowledged).toBe(true);

		const disabled = applySetComputerUseEnabled(enabled, { enabled: false });
		expect(disabled.enabled).toBe(false);
		expect(disabled.riskAcknowledged).toBe(true);

		// Re-enabling after acknowledgement no longer requires acknowledgeRisk
		const reenabled = applySetComputerUseEnabled(disabled, { enabled: true });
		expect(reenabled.enabled).toBe(true);
	});

	it("updates sub-capabilities and computes active driver tools", () => {
		expect(activeComputerUseDriverTools(DEFAULT_COMPUTER_USE_CAPABILITIES, "darwin")).toEqual([
			...COMPUTER_USE_BASE_TOOLS,
			"bring_to_front",
		]);

		let state = emptySavedComputerUseSettings();
		state = applySetComputerUseCapabilities(state, {
			allowForeground: false,
			allowClipboard: true,
			allowRecording: true,
		});
		expect(state.capabilities).toEqual({
			allowForeground: false,
			allowClipboard: true,
			allowRecording: true,
		});
		expect(activeComputerUseDriverTools(state.capabilities, "darwin")).toEqual([
			...COMPUTER_USE_BASE_TOOLS.filter((tool) => tool !== "run_script"),
			"clipboard_read",
			"clipboard_write",
			"start_recording",
			"stop_recording",
			"get_recording_state",
		]);

		expect(() => applySetComputerUseCapabilities(state, { unknown: true } as never)).toThrow(/Unknown capability/);
	});

	it("manages allowed apps list and normalizes corrupt entries", () => {
		let apps = upsertAllowedApp([], { id: "com.apple.calculator", name: "Calculator", now: 100 });
		apps = upsertAllowedApp(apps, { id: "com.apple.TextEdit", name: "TextEdit", now: 200 });
		apps = upsertAllowedApp(apps, { id: "com.apple.calculator", name: "Calculator.app", now: 300 });
		expect(apps).toEqual([
			{ id: "com.apple.TextEdit", name: "TextEdit", addedAt: 200 },
			{ id: "com.apple.calculator", name: "Calculator.app", addedAt: 300 },
		]);

		apps = removeAllowedApp(apps, "com.apple.TextEdit");
		expect(apps).toEqual([{ id: "com.apple.calculator", name: "Calculator.app", addedAt: 300 }]);

		const normalized = normalizeSavedComputerUseSettings({
			enabled: true,
			riskAcknowledged: true,
			allowedApps: [
				{ id: "com.apple.calculator", name: "Calculator", addedAt: 1 },
				{ id: "", name: "Bad", addedAt: 2 },
			],
		});
		expect(normalized.allowedApps).toHaveLength(1);
	});

	it("bounds application identifier lengths on write and drops oversized display ids on load", () => {
		const limit = COMPUTER_USE_LIMITS.maxAppIdChars;
		expect(() => upsertAllowedApp([], { id: "x".repeat(limit + 1), name: "Long" })).toThrowError(
			ComputerUseSettingsError,
		);
		expect(() =>
			upsertAllowedApp([], { id: "com.apple.calculator", displayId: "x".repeat(limit + 1), name: "Calculator" }),
		).toThrowError(ComputerUseSettingsError);
		const edge = upsertAllowedApp([], { id: "com.apple.calculator", displayId: "C".repeat(limit), name: "Calculator" });
		expect(edge[0]?.displayId).toHaveLength(limit);

		const normalized = normalizeSavedComputerUseSettings({
			allowedApps: [
				{ id: "com.apple.calculator", displayId: "x".repeat(limit + 1), name: "Calculator", addedAt: 1 },
				{ id: "com.apple.textedit", displayId: 42 as never, name: "TextEdit", addedAt: 2 },
				{ id: "com.google.chrome", displayId: "  com.google.Chrome  ", name: "Chrome", addedAt: 3 },
			],
		});
		expect(normalized.allowedApps).toEqual([
			{ id: "com.apple.calculator", name: "Calculator", addedAt: 1 },
			{ id: "com.apple.textedit", name: "TextEdit", addedAt: 2 },
			{ id: "com.google.chrome", displayId: "com.google.Chrome", name: "Chrome", addedAt: 3 },
		]);
	});

	it("maps cua__ tool prefixes deterministically", () => {
		expect(cuaRegisteredToolName("get_window_state")).toBe("cua__get_window_state");
		expect(isComputerUseToolName("cua__get_window_state")).toBe(true);
		expect(isComputerUseToolName("mcp__cua__get_window_state")).toBe(false);
		expect(cuaDriverToolName("cua__run_steps")).toBe("run_steps");
		expect(cuaDriverToolName("bash")).toBeNull();
	});
});
