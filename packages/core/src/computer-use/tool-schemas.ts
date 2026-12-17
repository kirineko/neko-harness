import { COMPUTER_USE_LIMITS, type ComputerUseDriverToolName } from "./types.ts";

export type CuratedCuaToolSpec = {
	readonly description: string;
	readonly inputSchema: Record<string, unknown>;
};

const WINDOW_TARGET_PROPS = {
	window_id: {
		type: "integer",
		minimum: 1,
		description: "Target window ID from cua__launch_app or cua__list_windows.",
	},
	pid: {
		type: "integer",
		minimum: 1,
		description: "Optional process ID (auto-filled when window_id or element_token is already known).",
	},
} as const;

const postActionWait = {
	type: "string",
	enum: ["default", "none"],
	description:
		"Skip the action watch with none only when immediately checking state. Keep default for dialogs and navigation.",
};

const deliveryProps = (isWindows: boolean) => ({
	delivery_mode: {
		type: "string",
		enum: ["background", "foreground"],
		description:
			"Default 'background' (preserves user focus and real pointer). Use 'foreground' only when background input is refused or ignored and foreground control is enabled.",
	},
	...(isWindows ? {} : { post_action_wait: postActionWait }),
});

const elementProps = (isWindows: boolean) => ({
	...WINDOW_TARGET_PROPS,
	element_token: {
		type: "string",
		description: "Element handle '<snapshot_id>:N' from cua__get_window_state (preferred over pixels).",
	},
	x: {
		type: "number",
		description:
			"Window-local horizontal pixel coordinate from the latest screenshot (mutually exclusive with element_token).",
	},
	y: {
		type: "number",
		description:
			"Window-local vertical pixel coordinate from the latest screenshot (mutually exclusive with element_token).",
	},
	...deliveryProps(isWindows),
});

const pointOrElementProps = (isWindows: boolean, zoom = true) => ({
	...elementProps(isWindows),
	...(zoom
		? {
				from_zoom: {
					type: "boolean",
					description: "Set true when (x, y) come from the most recent cua__zoom crop of this window.",
				},
			}
		: {}),
	modifiers: {
		type: "array",
		items: { type: "string" },
		description: isWindows
			? "Modifier keys require foreground delivery on Windows."
			: "Optional modifier keys held during the action (e.g. ['shift']).",
	},
});

const MAC_LAUNCH_TARGET = {
	bundle_id: {
		type: "string",
		maxLength: COMPUTER_USE_LIMITS.maxAppIdChars,
		description: "Exact, case-sensitive macOS bundle identifier from cua__list_apps (e.g. 'com.apple.calculator').",
	},
};

const WINDOWS_LAUNCH_TARGET = {
	executable: {
		type: "string",
		maxLength: COMPUTER_USE_LIMITS.maxAppIdChars,
		description:
			"Absolute Windows desktop .exe path from cua__list_apps. For Store apps such as Calculator use aumid instead of a System32 stub.",
	},
	aumid: {
		type: "string",
		maxLength: COMPUTER_USE_LIMITS.maxAppIdChars,
		description:
			"Windows Store application ID from cua__list_apps (PackageFamilyName!AppId). Do not combine with executable.",
	},
};

type PlatformToolSpec = (isWindows: boolean) => CuratedCuaToolSpec;

const TOOL_SPECS: Readonly<Record<ComputerUseDriverToolName, CuratedCuaToolSpec | PlatformToolSpec>> = {
	list_apps: {
		description:
			"List installed and running apps, launch identifiers and authorization. No window content. In Codemode read .apps and use the exact displayId.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				query: {
					type: "string",
					description: "Optional case-insensitive substring filter matching application name or identifier.",
				},
				limit: {
					type: "integer",
					minimum: 1,
					maximum: 200,
					description: "Maximum entries to return (default 200).",
				},
			},
		},
	},
	launch_app: (isWindows) => ({
		description:
			(isWindows
				? "Request access and attach to an existing window or launch the app. Prefer the desktop executable when both types exist. Use the returned window_id directly for Store apps, never enumerate their shared host."
				: "Request access and launch or attach to the application using its exact bundle_id.") +
			" In Codemode read .structuredContent.pid and .structuredContent.windows.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			...(isWindows ? {} : { required: ["bundle_id"] }),
			properties: {
				...(isWindows ? WINDOWS_LAUNCH_TARGET : MAC_LAUNCH_TARGET),
				app_name: {
					type: "string",
					description: "Human-readable application name shown in the authorization prompt.",
				},
				urls: {
					type: "array",
					items: { type: "string" },
					description: isWindows
						? "For supported desktop browsers (including Edge, Chrome, Firefox and Opera), include HTTP(S) URLs in the first launch call. Do not launch an empty browser first or repeat URLs in additional_arguments. Other targets or protocols may use the system default handler."
						: "Optional file:/// URLs or URLs to open in the authorized application.",
				},
				creates_new_application_instance: {
					type: "boolean",
					description: isWindows
						? "The Windows driver ignores this flag. For a new Edge or Chrome window use additional_arguments with --new-window."
						: "Request a separate application instance when supported.",
				},
				additional_arguments: {
					type: "array",
					items: { type: "string" },
					description: "Optional launch arguments passed to the application.",
				},
			},
		},
	}),
	list_windows: {
		description:
			"List all windows (including newly opened dialogs, alerts, and modal sheets) belonging to an already-authorized application pid.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				pid: {
					type: "integer",
					description: "Process ID of an authorized application returned by cua__launch_app.",
				},
			},
			required: ["pid"],
		},
	},
	get_guide: {
		description:
			"Read official Cua Driver operational guidance on demand (topics: 'overview', 'batching', 'menus', 'drag').",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				topic: {
					type: "string",
					description: "Guide topic name (default 'overview').",
				},
			},
		},
	},
	get_window_state: {
		description:
			"Read an authorized window's accessibility tree (with '<snapshot_id>:N' element tokens) and, for image-capable models, a compressed window screenshot. Pass since:'latest' after actions to get a compact diff.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				query: {
					type: "string",
					description: "Case-insensitive substring filter ('a|b' for either); returns matching rows plus ancestors.",
				},
				since: {
					type: "string",
					description: "Pass 'latest' (or a prior snapshot_id) to read only changed/added/removed rows.",
				},
				max_elements: {
					type: "integer",
					minimum: 1,
					maximum: 2000,
					description: "Maximum accessibility nodes walked (default 250).",
				},
				max_depth: {
					type: "integer",
					minimum: 1,
					description: "Maximum accessibility tree walk depth.",
				},
				include_screenshot: {
					type: "boolean",
					description: "Default true on image-capable models; set false to skip screenshot capture and save tokens.",
				},
				include_accessibility_tree: {
					type: "boolean",
					description: "Default true; set false for visual-only check while keeping current element tokens valid.",
				},
				tree_format: {
					type: "string",
					enum: ["markdown", "elements", "both"],
					description: "Default 'markdown'.",
				},
			},
			required: ["window_id"],
		},
	},
	zoom: {
		description:
			"Capture a high-detail cropped JPEG of region (x1, y1)–(x2, y2) in window screenshot coordinates. Use from_zoom:true only on follow-up actions that declare it.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				x1: { type: "number", description: "Left edge in screenshot pixels." },
				y1: { type: "number", description: "Top edge in screenshot pixels." },
				x2: { type: "number", description: "Right edge in screenshot pixels." },
				y2: { type: "number", description: "Bottom edge in screenshot pixels." },
			},
			required: ["window_id", "x1", "y1", "x2", "y2"],
		},
	},
	verify_state: {
		description: "Deterministically evaluate 1–8 structured predicates against an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				timeout_ms: {
					type: "integer",
					minimum: 0,
					maximum: 10000,
					description: "Wait up to this many milliseconds (default 5000). Zero checks once.",
				},
				stable_samples: {
					type: "integer",
					minimum: 1,
					maximum: 5,
					description: "Consecutive successful samples (default 2).",
				},
				include_screenshot: {
					type: "boolean",
					description: "Request final visual evidence for an image-capable model.",
				},
				expect: {
					type: "array",
					minItems: 1,
					maxItems: 8,
					items: { type: "object", additionalProperties: true },
					description:
						'All predicates must hold. Example {"element":{"selector":{"label_contains":"Save"},"enabled":true}}.',
				},
			},
			required: ["window_id", "expect"],
		},
	},
	click: (isWindows) => ({
		description: "Left-click a control by element_token (preferred) or window-local (x, y) in an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: pointOrElementProps(isWindows),
		},
	}),
	double_click: (isWindows) => ({
		description: "Double-click by element_token or window-local (x, y) in an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: { ...elementProps(isWindows), from_zoom: { type: "boolean" } },
		},
	}),
	right_click: (isWindows) => ({
		description: "Right-click (context menu) by element_token or window-local (x, y) in an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: pointOrElementProps(isWindows, isWindows),
		},
	}),
	move_cursor: {
		description:
			"Hover the virtual agent cursor at window-local (x, y) in an authorized window without moving the real pointer.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				x: { type: "number", description: "Window-local X pixel coordinate." },
				y: { type: "number", description: "Window-local Y pixel coordinate." },
			},
			required: ["window_id", "x", "y"],
		},
	},
	drag: (isWindows) => ({
		description: "Press-drag-release from (from_x, from_y) to (to_x, to_y) in window-local screenshot pixels.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				from_x: { type: "number" },
				from_y: { type: "number" },
				to_x: { type: "number" },
				to_y: { type: "number" },
				modifiers: { type: "array", items: { type: "string" } },
				...deliveryProps(isWindows),
			},
			required: ["window_id", "from_x", "from_y", "to_x", "to_y"],
		},
	}),
	scroll: (isWindows) => ({
		description: "Scroll an element or window coordinate in an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...elementProps(isWindows),
				direction: { type: "string", enum: ["up", "down", "left", "right"] },
				amount: { type: "integer", minimum: 1, maximum: 50 },
				by: { type: "string", enum: ["line", "page"] },
			},
			required: ["direction"],
		},
	}),
	type_text: (isWindows) => ({
		description:
			"Type text into an authorized window by element_token (accessibility write) or window-local (x, y) (click to focus, then type).",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...elementProps(isWindows),
				text: { type: "string", description: "Text to insert." },
				literal: { type: "boolean", description: "Type the text exactly as given." },
				...(!isWindows
					? { from_zoom: { type: "boolean", description: "Coordinates refer to the last zoom crop." } }
					: {}),
				delay_ms: { type: "integer", minimum: 0, maximum: 200 },
			},
			required: ["text"],
		},
	}),
	set_value: (isWindows) => ({
		description: "Directly set an accessibility element's value (or spreadsheet cell) by element_token.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				element_token: { type: "string", description: "Target element token '<snapshot_id>:N'." },
				value: {
					type: isWindows ? "string" : ["string", "number", "boolean"],
					description: "Text to assign. Use click for checkboxes.",
				},
				...(isWindows ? deliveryProps(true) : { post_action_wait: postActionWait }),
			},
			required: ["element_token", "value"],
		},
	}),
	press_key: (isWindows) => ({
		description:
			"Press and release a single key (e.g. 'return', 'escape', 'tab', 'space', 'up', 'down') on an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				element_token: { type: "string" },
				key: { type: "string", description: "Key name to press." },
				modifiers: { type: "array", items: { type: "string" } },
				...deliveryProps(isWindows),
			},
			required: ["key"],
		},
	}),
	hotkey: (isWindows) => ({
		description: `Send a key combination (e.g. ['${isWindows ? "ctrl" : "cmd"}', 's']) to an authorized window.`,
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				keys: {
					type: "array",
					minItems: 1,
					items: { type: "string" },
					description: "Ordered modifier(s) followed by the key.",
				},
				...deliveryProps(isWindows),
			},
			required: ["keys"],
		},
	}),
	invoke_menu: {
		description:
			"Invoke an exact native application menu bar path (e.g. ['File', 'Save'] or ['Edit', 'Paste']) on an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				path: {
					type: "array",
					minItems: 2,
					items: { type: "string" },
					description: "Menu bar title followed by menu item segments.",
				},
			},
			required: ["window_id", "path"],
		},
	},
	set_window_frame: {
		description:
			"Move or resize an authorized window in list_windows desktop coordinates. Supply at least one position or size field.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				x: { type: "number" },
				y: { type: "number" },
				width: { type: "number", minimum: 1 },
				height: { type: "number", minimum: 1 },
			},
			required: ["window_id"],
		},
	},
	bring_to_front: {
		description:
			"Persistently activate an authorized application window into the foreground (requires foreground control enabled).",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
			},
			required: ["window_id"],
		},
	},
	run_steps: {
		description:
			"Preferred way to act: execute 1–64 sequential actions in ONE call (stopping at the first failure) with optional wait_for/expect checks and a single end-of-batch diff observation.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				steps: {
					type: "array",
					minItems: 1,
					maxItems: 64,
					items: { type: "object", additionalProperties: true },
					description: "Ordered steps ({tool, args} or {<tool>: args, wait_for?, expect?}).",
				},
				observe: {
					type: "object",
					additionalProperties: true,
					description: "Pass {} to perform one diff get_window_state read after the last step.",
				},
				delay_ms: {
					type: "integer",
					minimum: 0,
					maximum: 2000,
					description: "Optional pause in ms between steps.",
				},
				delivery_mode: {
					type: "string",
					enum: ["background", "foreground"],
				},
				foreground_fallback: {
					type: "boolean",
					description:
						"Retry once in foreground when a toolkit refuses background input (requires foreground control enabled).",
				},
			},
			required: ["steps"],
		},
	},
	run_script: {
		description:
			"Run a sandboxed JavaScript program over the driver's `cua` API in ONE call (loops, conditionals, waitFor, verify) strictly bounded to currently authorized applications.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				script: {
					type: "string",
					minLength: 1,
					maxLength: 65536,
					description: "Async function body using `cua` (`return` a JSON-serializable result).",
				},
				timeout_ms: {
					type: "integer",
					minimum: 100,
					maximum: 120000,
					description: "Wall-clock timeout in ms (default 30000).",
				},
				max_calls: {
					type: "integer",
					minimum: 1,
					maximum: 500,
					description: "Maximum driver operations allowed (default 100).",
				},
			},
			required: ["script"],
		},
	},
	clipboard_read: {
		description: "Inspect system clipboard types and optional plain text (requires clipboard sub-capability enabled).",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				include_text: {
					type: "boolean",
					description: "Set true to read plain-text clipboard content.",
				},
			},
		},
	},
	clipboard_write: {
		description: "Write plain text to the system clipboard (requires clipboard sub-capability enabled).",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				text: {
					type: "string",
					description: "Plain text to place on the system clipboard.",
				},
			},
			required: ["text"],
		},
	},
	start_recording: {
		description:
			"Start trajectory recording (and optional MP4 video) into a Neko-managed recording directory (requires recording sub-capability enabled).",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				record_video: {
					type: "boolean",
					description: "Also record MP4 video (default false).",
				},
				include_accessibility_tree: {
					type: "boolean",
					description: "Capture before/after accessibility state per turn (default true).",
				},
				redact_values: {
					type: "array",
					items: { type: "string" },
					description: "Sensitive strings to redact from recorded action logs.",
				},
			},
		},
	},
	stop_recording: {
		description: "Stop active trajectory/video recording and finalize output artifacts.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {},
		},
	},
	get_recording_state: {
		description: "Return current trajectory/video recording state for this desktop control session.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {},
		},
	},
};

export function curatedCuaToolSpec(name: ComputerUseDriverToolName, platform: NodeJS.Platform): CuratedCuaToolSpec {
	const spec = TOOL_SPECS[name];
	return typeof spec === "function" ? spec(platform === "win32") : spec;
}
