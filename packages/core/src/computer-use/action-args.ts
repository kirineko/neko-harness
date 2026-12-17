import type { ActiveControlHandle } from "./driver-runtime.ts";

function validateScroll(args: Record<string, unknown>) {
	if (args.by !== undefined && args.by !== "line" && args.by !== "page")
		throw new Error("scroll by must be line or page.");
	if (
		typeof args.direction !== "string" ||
		!["up", "down", "left", "right"].includes(args.direction) ||
		"delta_x" in args ||
		"delta_y" in args
	) {
		throw new Error("scroll requires direction (up, down, left or right) and optional amount.");
	}
	const amount = args.amount;
	if (amount !== undefined && (typeof amount !== "number" || !Number.isInteger(amount) || amount < 1 || amount > 50)) {
		throw new Error("scroll amount must be an integer from 1 to 50.");
	}
}

// Batch steps have an open schema. Apply the same constraints before dispatching either form.
export function adaptDriverAction(platform: NodeJS.Platform, tool: string, args: Record<string, unknown>): void {
	if (platform === "win32" && tool === "move_cursor") {
		throw new Error(
			"Windows move_cursor only animates an overlay. Inspect the authorized window with get_window_state instead.",
		);
	}
	if (tool === "scroll") validateScroll(args);
	if (
		(tool === "scroll" || tool === "type_text") &&
		("modifiers" in args || "modifier" in args || ("from_zoom" in args && (platform === "win32" || tool === "scroll")))
	) {
		throw new Error("scroll and type_text require window coordinates or an element token without modifiers.");
	}
	if (tool === "type_text") {
		if ("clear_first" in args)
			throw new Error("type_text does not clear fields. Use set_value on an editable element to replace its value.");
		const delay = args.delay_ms;
		if (delay !== undefined && (typeof delay !== "number" || !Number.isInteger(delay) || delay < 0 || delay > 200)) {
			throw new Error("type_text delay_ms must be an integer from 0 to 200.");
		}
	}
	if (tool === "set_value") {
		if (typeof args.value === "number" || typeof args.value === "boolean") args.value = String(args.value);
		if (typeof args.value !== "string") throw new Error("set_value requires a text value.");
	}
	if (platform === "darwin" && tool === "right_click" && "from_zoom" in args)
		throw new Error("Use window coordinates for right_click.");
	if (tool === "double_click" && ("modifier" in args || "modifiers" in args))
		throw new Error("double_click ignores modifiers.");
	if (["click", "right_click", "drag"].includes(tool) && args.modifiers !== undefined) {
		args.modifier = args.modifiers;
		delete args.modifiers;
	}
}

const FRAME_KEYS = ["x", "y", "width", "height"] as const;

// macOS requires a complete frame in desktop points, not screenshot pixels.
export async function completeMacFrame(
	handle: ActiveControlHandle,
	args: Record<string, unknown>,
	signal?: AbortSignal,
): Promise<void> {
	const missing = FRAME_KEYS.filter((key) => args[key] === undefined);
	if (!missing.length) return;
	if (missing.length === FRAME_KEYS.length) throw new Error("Specify at least one position or size field.");
	signal?.throwIfAborted();
	const result = await handle.callTool("list_windows", { pid: args.pid }, signal ? { signal } : {});
	signal?.throwIfAborted();
	const windows = (result.structuredContent as { windows?: unknown } | undefined)?.windows;
	const match =
		!result.isError && Array.isArray(windows)
			? windows.find((w) => w?.pid === args.pid && w.window_id === args.window_id)
			: undefined;
	for (const key of missing) {
		const value = match?.bounds?.[key];
		if (!Number.isFinite(value) || ((key === "width" || key === "height") && value <= 0))
			throw new Error("Cannot verify the current frame. Refresh the authorized window with cua__list_windows.");
		args[key] = value;
	}
}
