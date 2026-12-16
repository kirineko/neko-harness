import { defineDoc } from "@earendil-works/pi-durable";
import {
	COMPUTER_USE_LIMITS,
	type ComputerUseAllowedApp,
	type ComputerUseCapabilities,
	DEFAULT_COMPUTER_USE_CAPABILITIES,
	sanitizeAppDisplayId,
} from "./types.ts";

export class ComputerUseSettingsError extends Error {
	readonly code: "risk_not_acknowledged" | "invalid_input";

	constructor(code: "risk_not_acknowledged" | "invalid_input", message: string) {
		super(message);
		this.name = "ComputerUseSettingsError";
		this.code = code;
	}
}

export type SavedComputerUseSettings = {
	enabled: boolean;
	riskAcknowledged: boolean;
	capabilities: {
		allowForeground: boolean;
		allowClipboard: boolean;
		allowRecording: boolean;
	};
	allowedApps: ComputerUseAllowedApp[];
};

export type ComputerUseSessionState = {
	allowedApps: ComputerUseAllowedApp[];
};

export function emptySavedComputerUseSettings(): SavedComputerUseSettings {
	return {
		enabled: false,
		riskAcknowledged: false,
		capabilities: { ...DEFAULT_COMPUTER_USE_CAPABILITIES },
		allowedApps: [],
	};
}

export function emptyComputerUseSessionState(): ComputerUseSessionState {
	return {
		allowedApps: [],
	};
}

export const ComputerUseSettingsDoc = defineDoc<SavedComputerUseSettings>({
	kind: "app.neko.computer-use",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => emptySavedComputerUseSettings(),
});

export const ComputerUseSessionDoc = defineDoc<ComputerUseSessionState>({
	kind: "app.neko.computer-use-session",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => emptyComputerUseSessionState(),
});

export function normalizeSavedComputerUseSettings(
	raw: Partial<SavedComputerUseSettings> | undefined,
): SavedComputerUseSettings {
	const caps = raw?.capabilities;
	const allowedApps = Array.isArray(raw?.allowedApps)
		? raw.allowedApps
				.filter(
					(item): item is ComputerUseAllowedApp =>
						Boolean(item) &&
						typeof item.id === "string" &&
						item.id.trim().length > 0 &&
						typeof item.name === "string" &&
						typeof item.addedAt === "number",
				)
				.map(({ displayId, ...rest }) => {
					const safeDisplayId = sanitizeAppDisplayId(displayId);
					return safeDisplayId ? { ...rest, displayId: safeDisplayId } : rest;
				})
		: [];
	return {
		enabled: raw?.enabled === true,
		riskAcknowledged: raw?.riskAcknowledged === true,
		capabilities: {
			allowForeground:
				typeof caps?.allowForeground === "boolean"
					? caps.allowForeground
					: DEFAULT_COMPUTER_USE_CAPABILITIES.allowForeground,
			allowClipboard:
				typeof caps?.allowClipboard === "boolean"
					? caps.allowClipboard
					: DEFAULT_COMPUTER_USE_CAPABILITIES.allowClipboard,
			allowRecording:
				typeof caps?.allowRecording === "boolean"
					? caps.allowRecording
					: DEFAULT_COMPUTER_USE_CAPABILITIES.allowRecording,
		},
		allowedApps: allowedApps.slice(0, COMPUTER_USE_LIMITS.maxAllowedApps),
	};
}

export function applySetComputerUseEnabled(
	current: SavedComputerUseSettings,
	input: { readonly enabled: boolean; readonly acknowledgeRisk?: boolean },
): SavedComputerUseSettings {
	if (typeof input.enabled !== "boolean") {
		throw new ComputerUseSettingsError("invalid_input", '"enabled" must be a boolean.');
	}
	if (input.acknowledgeRisk !== undefined && typeof input.acknowledgeRisk !== "boolean") {
		throw new ComputerUseSettingsError("invalid_input", '"acknowledgeRisk" must be a boolean.');
	}
	const normalized = normalizeSavedComputerUseSettings(current);
	const riskAcknowledged = normalized.riskAcknowledged || input.acknowledgeRisk === true;
	if (input.enabled && !riskAcknowledged) {
		throw new ComputerUseSettingsError(
			"risk_not_acknowledged",
			"Enabling experimental Computer Use requires explicit risk acknowledgement.",
		);
	}
	return {
		...normalized,
		enabled: input.enabled,
		riskAcknowledged,
	};
}

export function applySetComputerUseCapabilities(
	current: SavedComputerUseSettings,
	patch: Partial<ComputerUseCapabilities>,
): SavedComputerUseSettings {
	if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
		throw new ComputerUseSettingsError("invalid_input", "Capabilities update must be an object.");
	}
	for (const key of Object.keys(patch)) {
		if (key !== "allowForeground" && key !== "allowClipboard" && key !== "allowRecording") {
			throw new ComputerUseSettingsError("invalid_input", `Unknown capability "${key}".`);
		}
	}
	if (patch.allowForeground !== undefined && typeof patch.allowForeground !== "boolean") {
		throw new ComputerUseSettingsError("invalid_input", '"allowForeground" must be a boolean.');
	}
	if (patch.allowClipboard !== undefined && typeof patch.allowClipboard !== "boolean") {
		throw new ComputerUseSettingsError("invalid_input", '"allowClipboard" must be a boolean.');
	}
	if (patch.allowRecording !== undefined && typeof patch.allowRecording !== "boolean") {
		throw new ComputerUseSettingsError("invalid_input", '"allowRecording" must be a boolean.');
	}
	const normalized = normalizeSavedComputerUseSettings(current);
	return {
		...normalized,
		capabilities: {
			allowForeground: patch.allowForeground ?? normalized.capabilities.allowForeground,
			allowClipboard: patch.allowClipboard ?? normalized.capabilities.allowClipboard,
			allowRecording: patch.allowRecording ?? normalized.capabilities.allowRecording,
		},
	};
}

export function upsertAllowedApp(
	list: readonly ComputerUseAllowedApp[],
	entry: { readonly id: string; readonly displayId?: string; readonly name: string; readonly now?: number },
): ComputerUseAllowedApp[] {
	const id = entry.id.trim();
	const displayId = entry.displayId?.trim();
	const name = entry.name.trim() || id;
	if (
		!id ||
		id.length > COMPUTER_USE_LIMITS.maxAppIdChars ||
		(displayId !== undefined && displayId.length > COMPUTER_USE_LIMITS.maxAppIdChars)
	) {
		throw new ComputerUseSettingsError("invalid_input", "Invalid application identifier.");
	}
	const clippedName = name.slice(0, COMPUTER_USE_LIMITS.maxAppNameChars);
	const addedAt = entry.now ?? Date.now();
	const filtered = list.filter((item) => item.id !== id);
	const record: ComputerUseAllowedApp = {
		id,
		...(displayId && displayId !== id ? { displayId } : {}),
		name: clippedName,
		addedAt,
	};
	const next = [...filtered, record];
	if (next.length > COMPUTER_USE_LIMITS.maxAllowedApps) {
		return next.slice(next.length - COMPUTER_USE_LIMITS.maxAllowedApps);
	}
	return next;
}

export function removeAllowedApp(list: readonly ComputerUseAllowedApp[], appId: string): ComputerUseAllowedApp[] {
	const trimmed = appId.trim();
	if (!trimmed) {
		throw new ComputerUseSettingsError("invalid_input", "Application identifier must not be empty.");
	}
	return list.filter((item) => item.id !== trimmed);
}

/** Mutates a `ComputerUseSettingsDoc` in place inside an active transaction to persist an always-allowed app. */
export function applyAlwaysAllowedAppToDoc(
	doc: SavedComputerUseSettings,
	entry: { readonly id: string; readonly displayId?: string; readonly name: string; readonly now?: number },
): SavedComputerUseSettings {
	const normalized = normalizeSavedComputerUseSettings(doc);
	const next: SavedComputerUseSettings = {
		...normalized,
		allowedApps: upsertAllowedApp(normalized.allowedApps, entry),
	};
	doc.enabled = next.enabled;
	doc.riskAcknowledged = next.riskAcknowledged;
	doc.capabilities = { ...next.capabilities };
	doc.allowedApps = next.allowedApps.map((item) => ({ ...item }));
	return next;
}
