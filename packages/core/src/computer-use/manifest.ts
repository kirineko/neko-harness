import { stringify as stringifyYaml } from "yaml";
import { activeComputerUseDriverTools, type ComputerUseCapabilities } from "./types.ts";

export type ManifestApp = string | { readonly aumid: string; readonly executable: string };

export type ControlManifestInput = {
	readonly platform: "darwin" | "win32";
	readonly capabilities: ComputerUseCapabilities;
	readonly allowedAppIds: readonly ManifestApp[];
	readonly recordingRootDir?: string;
};

export function buildControlCapabilityManifest(input: ControlManifestInput): string {
	const controlTools = activeComputerUseDriverTools(input.capabilities, input.platform).filter(
		(tool) => tool !== "list_apps",
	);
	const ids = input.allowedAppIds
		.filter((id) => typeof id === "string")
		.map((id) => id.trim())
		.filter(Boolean);
	const apps: Array<{ bundle_id?: string; executable?: string; launch: boolean; windows: string }> = [...new Set(ids)]
		.sort()
		.map((id) =>
			input.platform === "darwin"
				? { bundle_id: id, launch: true, windows: "all" }
				: { executable: id, launch: true, windows: "all" },
		);
	// The activation manager checks the AUMID, but the frame resolver checks the packaged executable, not its host.
	for (const target of input.allowedAppIds) {
		if (typeof target === "string" || input.platform !== "win32") continue;
		apps.push({ bundle_id: target.aumid, launch: true, windows: "all" });
		if (!ids.includes(target.executable)) apps.push({ executable: target.executable, launch: false, windows: "all" });
	}

	const resources: Record<string, unknown> = {
		desktop: {
			// Screen video MP4 recording requires display access in capability manifest v3;
			// get_desktop_state and run_script are excluded from allow.tools while allowRecording is on,
			// and desktop coordinates/scopes stay blocked in Neko's interceptor.
			display: input.capabilities.allowRecording,
		},
		apps,
	};

	if (input.capabilities.allowClipboard) {
		resources.clipboard = {
			system_clipboard: {
				content_kind: ["types", "text", "image", "file_url"],
			},
		};
	}

	if (input.capabilities.allowRecording && input.recordingRootDir) {
		const cleanRoot = input.recordingRootDir.replace(/[/\\]+$/, "");
		resources.files = {
			write: [cleanRoot, `${cleanRoot}/**`],
		};
	}

	return stringifyYaml({
		version: 3,
		expires_after: "8h",
		idle_timeout: "10m",
		allow: {
			tools: controlTools,
		},
		resources,
	});
}

export function buildCatalogCapabilityManifest(): string {
	return stringifyYaml({
		version: 3,
		expires_after: "5m",
		idle_timeout: "1m",
		allow: {
			tools: ["list_apps"],
		},
		resources: {
			desktop: {
				display: true,
			},
		},
	});
}
