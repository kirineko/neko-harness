import { COMPUTER_USE_LIMITS, type ComputerUseDriverToolName } from "./types.ts";

export type CuratedCuaToolSpec = {
	readonly description: string;
	readonly inputSchema: Record<string, unknown>;
};

const WINDOW_TARGET_PROPS = {
	window_id: {
		type: "integer",
		description: "Target window ID from cua__launch_app or cua__list_windows.",
	},
	pid: {
		type: "integer",
		description: "Optional process ID (auto-filled when window_id or element_token is already known).",
	},
} as const;

const DELIVERY_PROPS = {
	delivery_mode: {
		type: "string",
		enum: ["background", "foreground"],
		description:
			"Default 'background' (preserves user focus and real pointer). Use 'foreground' only when background input is refused or ignored and foreground control is enabled.",
	},
	post_action_wait: {
		type: "string",
		enum: ["default", "none"],
		description: "macOS only: pass 'none' to skip the post-action window watch when you immediately re-read state.",
	},
} as const;

const POINT_OR_ELEMENT_PROPS = {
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
	from_zoom: {
		type: "boolean",
		description: "Set true when (x, y) come from the most recent cua__zoom crop of this window.",
	},
	modifiers: {
		type: "array",
		items: { type: "string" },
		description: "Optional modifier keys held during the action (e.g. ['shift'], ['cmd'], ['ctrl']).",
	},
	...DELIVERY_PROPS,
} as const;

export const CURATED_CUA_TOOL_SPECS: Readonly<Record<ComputerUseDriverToolName, CuratedCuaToolSpec>> = {
	list_apps: {
		description:
			"List installed and running native desktop applications with their identifier (macOS bundle_id or Windows executable path), running state, and current authorization status. Does not require app authorization and returns no window content.",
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
	launch_app: {
		description:
			"Request user authorization (if not yet granted) and launch or attach to a native application in the background without stealing focus. Returns its pid and top-level windows.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				bundle_id: {
					type: "string",
					maxLength: COMPUTER_USE_LIMITS.maxAppIdChars,
					description: "macOS application bundle identifier from cua__list_apps (e.g. 'com.apple.calculator').",
				},
				executable: {
					type: "string",
					maxLength: COMPUTER_USE_LIMITS.maxAppIdChars,
					description: "Windows normalized absolute executable path from cua__list_apps.",
				},
				app_name: {
					type: "string",
					description: "Human-readable application name shown in the authorization prompt.",
				},
				urls: {
					type: "array",
					items: { type: "string" },
					description: "Optional file:/// URLs or URLs to open in the authorized application.",
				},
				creates_new_application_instance: {
					type: "boolean",
					description: "Request a separate application instance when supported.",
				},
				additional_arguments: {
					type: "array",
					items: { type: "string" },
					description: "Optional launch arguments passed to the application.",
				},
			},
		},
	},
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
			"Capture a high-detail cropped JPEG of region (x1, y1)–(x2, y2) in window screenshot coordinates. Follow-up click/type_text calls can pass from_zoom:true.",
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
				expect: {
					type: "array",
					minItems: 1,
					maxItems: 8,
					items: { type: "object", additionalProperties: true },
					description: "Predicates combined with logical AND.",
				},
			},
			required: ["window_id", "expect"],
		},
	},
	click: {
		description: "Left-click a control by element_token (preferred) or window-local (x, y) in an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: POINT_OR_ELEMENT_PROPS,
		},
	},
	double_click: {
		description: "Double-click by element_token or window-local (x, y) in an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: POINT_OR_ELEMENT_PROPS,
		},
	},
	right_click: {
		description: "Right-click (context menu) by element_token or window-local (x, y) in an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: POINT_OR_ELEMENT_PROPS,
		},
	},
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
				...DELIVERY_PROPS,
			},
			required: ["window_id", "x", "y"],
		},
	},
	drag: {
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
				...DELIVERY_PROPS,
			},
			required: ["window_id", "from_x", "from_y", "to_x", "to_y"],
		},
	},
	scroll: {
		description: "Scroll an element or window coordinate in an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...POINT_OR_ELEMENT_PROPS,
				direction: { type: "string", enum: ["up", "down", "left", "right"] },
				amount: { type: "number", description: "Scroll amount / lines." },
				delta_x: { type: "number" },
				delta_y: { type: "number" },
			},
		},
	},
	type_text: {
		description:
			"Type text into an authorized window by element_token (AX write) or window-local (x, y) (pixel focus-click + typing for Electron/Catalyst/canvas apps).",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...POINT_OR_ELEMENT_PROPS,
				text: { type: "string", description: "Text to insert." },
				clear_first: { type: "boolean", description: "Clear existing field text before typing." },
				delay_ms: { type: "integer", minimum: 0, maximum: 500 },
			},
			required: ["text"],
		},
	},
	set_value: {
		description: "Directly set an accessibility element's value (or spreadsheet cell) by element_token.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				element_token: { type: "string", description: "Target element token '<snapshot_id>:N'." },
				value: { type: ["string", "number", "boolean"], description: "New value to assign." },
				...DELIVERY_PROPS,
			},
			required: ["element_token", "value"],
		},
	},
	press_key: {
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
				...DELIVERY_PROPS,
			},
			required: ["key"],
		},
	},
	hotkey: {
		description:
			"Send a key combination (e.g. ['cmd', 's'] on macOS or ['ctrl', 's'] on Windows) to an authorized window.",
		inputSchema: {
			type: "object",
			additionalProperties: false,
			properties: {
				...WINDOW_TARGET_PROPS,
				keys: {
					type: "array",
					minItems: 1,
					items: { type: "string" },
					description: "Ordered modifier(s) + key, e.g. ['cmd', 'z'] or ['ctrl', 'shift', 'p'].",
				},
				...DELIVERY_PROPS,
			},
			required: ["keys"],
		},
	},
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
		description: "Move and/or resize an authorized top-level window and verify the resulting geometry.",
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
					description: "Capture before/after AX state per turn (default true).",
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
