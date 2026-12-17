import { setTimeout as delay } from "node:timers/promises";
import type { CallToolResult } from "@earendil-works/pi-mcp";
import { normalizeAppId, WINDOWS_WEB_BROWSERS, windowsExeBasename } from "./apps.ts";
import type { ComputerUseAppCatalog } from "./catalog.ts";
import type { ActiveControlHandle } from "./driver-runtime.ts";

type AppWindow = { window_id: number; title: string };
type WindowOwner = { pid: number; windows: AppWindow[] };

const MAX_WINDOW_OWNERS = 4;

export function windowsFromStructured(sc: unknown): AppWindow[] {
	if (!sc || typeof sc !== "object" || !("windows" in sc) || !Array.isArray(sc.windows)) return [];
	const out: AppWindow[] = [];
	for (const item of sc.windows) {
		if (!item || typeof item !== "object") continue;
		const { window_id, title } = item;
		if (Number.isSafeInteger(window_id) && window_id > 0) {
			out.push({ window_id, title: typeof title === "string" ? title : "" });
		}
	}
	return out;
}

async function readWindows(
	handle: ActiveControlHandle,
	pid: number,
	signal?: AbortSignal,
	requireOwner = false,
): Promise<AppWindow[] | null> {
	const waits = [100, 300];
	for (let attempt = 0; ; attempt++) {
		const wait = waits[attempt];
		signal?.throwIfAborted();
		try {
			const res = await handle.callTool("list_windows", { pid }, signal ? { signal } : {});
			signal?.throwIfAborted();
			if (res.isError) {
				const detail = res.content.map((part) => (part.type === "text" ? part.text : "")).join(" ");
				throw new Error(detail || "Window inspection refused.");
			}
			const records = (res.structuredContent as { windows?: unknown } | undefined)?.windows;
			const windows =
				requireOwner && Array.isArray(records)
					? windowsFromStructured({ windows: records.filter((w) => w?.pid === pid) })
					: windowsFromStructured(res.structuredContent);
			if (windows.length || wait === undefined) return windows;
		} catch (err) {
			signal?.throwIfAborted();
			if (!(err instanceof Error) || err.name === "AbortError") throw err;
			if (/denied|refused|outside.*manifest|not authorized/i.test(err.message)) throw err;
			if (/process (?:has )?exited|no such process|process_not_found/i.test(err.message)) return null;
			if (wait === undefined || !/timeout|timed out|ETIMEDOUT/i.test(err.message)) throw err;
		}
		await delay(wait, undefined, { signal });
	}
}

// Only poll when Launch Services confirmed a running process without a ready window.
export async function refreshMacLaunch(
	handle: ActiveControlHandle,
	result: CallToolResult,
	signal?: AbortSignal,
): Promise<CallToolResult> {
	const sc = result.structuredContent as
		| { pid?: number; launch_state?: { process_running?: boolean; window_ready?: boolean } }
		| undefined;
	const state = sc?.launch_state;
	if (
		result.isError ||
		!state ||
		state.process_running !== true ||
		state.window_ready !== false ||
		windowsFromStructured(sc).length
	)
		return result;
	const pid = sc?.pid;
	if (!pid || !Number.isSafeInteger(pid) || pid < 1) throw new Error("No valid launch PID. Stop without relaunching.");
	const windows = await readWindows(handle, pid, signal, true);
	if (!windows) throw new Error("Launched process exited. Stop without relaunching.");
	const message = windows.length
		? windows.map((w) => `- ${JSON.stringify(w.title)} [window_id: ${w.window_id}]`).join("\n")
		: `No window yet. Refresh with cua__list_windows({pid:${pid}}). Do not relaunch.`;
	return {
		...result,
		content: [...result.content, { type: "text", text: message }],
		structuredContent: { ...sc, windows, launch_state: { ...state, window_ready: windows.length > 0 } },
	};
}

function attachedResult(owners: WindowOwner[]): CallToolResult {
	const lines = [
		"Attached to existing windows. Do not launch again. Inspect the intended window with cua__get_window_state:",
	];
	for (const { pid, windows } of owners) {
		for (const win of windows) lines.push(`- pid ${pid}: ${JSON.stringify(win.title)} [window_id: ${win.window_id}]`);
	}
	return {
		content: [{ type: "text", text: lines.join("\n") }],
		structuredContent: { ...owners[0], processes: owners },
	};
}

const browserNames = new Set<string>(WINDOWS_WEB_BROWSERS);

// Windows CUA launches the target first, then opens each URL via the system default browser.
// Pass web URLs directly to the requested browser so it can route them to its existing instance.
function browserLaunchArgs(executable: string, args: Record<string, unknown>): Record<string, unknown> | null {
	const { urls, ...rest } = args;
	if (
		!Array.isArray(urls) ||
		!urls.length ||
		!browserNames.has(windowsExeBasename(normalizeAppId(executable, "win32")))
	) {
		return null;
	}
	if (!urls.some((url) => typeof url === "string" && /^https?:/i.test(url.trim()))) return null;
	const targets = urls.map((value) => {
		const url = typeof value === "string" ? URL.parse(value) : null;
		if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
			throw new Error("Pass valid HTTP(S) browser URLs separately from files or other protocols.");
		}
		// The driver joins arguments with spaces. Keep each URL a single Windows command-line argument.
		return url.href.replaceAll('"', "%22");
	});
	const extra = Array.isArray(args.additional_arguments) ? args.additional_arguments : [];
	return { ...rest, additional_arguments: [...extra, ...targets] };
}

export async function launchWindowsDesktop(
	handle: ActiveControlHandle,
	catalog: ComputerUseAppCatalog,
	authorized: ReadonlyMap<string, string>,
	executable: string,
	args: Record<string, unknown>,
	signal?: AbortSignal,
): Promise<{ result: CallToolResult; owners: WindowOwner[] }> {
	const allowHandoff =
		!args.creates_new_application_instance &&
		!(Array.isArray(args.additional_arguments) && args.additional_arguments.length);
	const attach = allowHandoff && !(Array.isArray(args.urls) && args.urls.length);
	const findExisting = async (excludePid?: number) => {
		const owners: WindowOwner[] = [];
		let failure: unknown;
		let waiting = false;
		const pids = await catalog.runningPids(executable, authorized.keys(), signal);
		for (const pid of pids) {
			if (pid === excludePid) continue;
			try {
				const windows = await readWindows(handle, pid, signal);
				if (windows?.length) owners.push({ pid, windows });
				else if (windows) waiting = true;
			} catch (err) {
				signal?.throwIfAborted();
				if (err instanceof Error && err.name === "AbortError") throw err;
				failure ??= err;
			}
			if (owners.length === MAX_WINDOW_OWNERS) break;
		}
		if (!owners.length && failure) throw failure;
		if (!owners.length && waiting && excludePid === undefined) {
			throw new Error("Application is running but has no verified window yet. Do not launch again.");
		}
		return owners;
	};
	if (attach) {
		const owners = await findExisting();
		if (owners.length) return { result: attachedResult(owners), owners };
	}

	signal?.throwIfAborted();
	const launchArgs = browserLaunchArgs(executable, args);
	const result = await handle.callTool("launch_app", launchArgs ?? args, signal ? { signal } : {});
	if (result.isError) return { result, owners: [] };
	catalog.invalidate();
	const pid = (result.structuredContent as { pid?: unknown } | undefined)?.pid;
	if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) {
		throw new Error("No usable process ID returned. Stop and report this; do not relaunch or use shell automation.");
	}
	const windows = windowsFromStructured(result.structuredContent);
	if (windows.length) return { result, owners: [{ pid, windows }] };

	// An empty launch response may just be a slow first window, not a single-instance handoff.
	const current = await readWindows(handle, pid, signal);
	if (current?.length) {
		const owners = [{ pid, windows: current }];
		return { result: attachedResult(owners), owners };
	}
	// A browser may hand the URL to its running instance and exit before we can inspect it.
	if (allowHandoff && ((current === null && attach) || launchArgs)) {
		const owners = await findExisting(pid);
		if (owners.length) {
			const attached = attachedResult(owners);
			if (launchArgs)
				attached.content.push({
					type: "text",
					text: "Verify the requested page in the returned windows before acting. Do not resend the URL.",
				});
			return { result: attached, owners };
		}
	}
	const text =
		current === null
			? "No authorized window was found for the launcher. Stop and report this; do not relaunch or use shell automation."
			: `No window yet. Use cua__list_windows({pid:${pid}}) to refresh; do not launch again.`;
	return {
		result: { ...result, content: [...result.content, { type: "text", text }], isError: current === null },
		owners: current === null ? [] : [{ pid, windows: [] }],
	};
}
