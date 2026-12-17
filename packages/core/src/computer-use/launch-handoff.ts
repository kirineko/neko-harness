import type { CallToolResult } from "@earendil-works/pi-mcp";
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
): Promise<AppWindow[] | null> {
	signal?.throwIfAborted();
	try {
		const res = await handle.callTool("list_windows", { pid }, signal ? { signal } : {});
		signal?.throwIfAborted();
		return res.isError ? null : windowsFromStructured(res.structuredContent);
	} catch (err) {
		signal?.throwIfAborted();
		// A process can exit between list_apps and list_windows. Don't lose other verified windows.
		if (err instanceof Error && err.name === "AbortError") throw err;
		return null;
	}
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

export async function launchWindowsDesktop(
	handle: ActiveControlHandle,
	catalog: ComputerUseAppCatalog,
	authorized: ReadonlyMap<string, string>,
	executable: string,
	args: Record<string, unknown>,
	signal?: AbortSignal,
): Promise<{ result: CallToolResult; owners: WindowOwner[] }> {
	const attach =
		!args.creates_new_application_instance &&
		!(Array.isArray(args.urls) && args.urls.length) &&
		!(Array.isArray(args.additional_arguments) && args.additional_arguments.length);
	const findExisting = async (excludePid?: number) => {
		const owners: WindowOwner[] = [];
		const pids = await catalog.runningPids(executable, authorized.keys(), signal);
		for (const pid of pids) {
			if (pid === excludePid) continue;
			const windows = await readWindows(handle, pid, signal);
			if (windows?.length) owners.push({ pid, windows });
			if (owners.length === MAX_WINDOW_OWNERS) break;
		}
		return owners;
	};
	if (attach) {
		const owners = await findExisting();
		if (owners.length) return { result: attachedResult(owners), owners };
	}

	signal?.throwIfAborted();
	const result = await handle.callTool("launch_app", args, signal ? { signal } : {});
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
	if (current === null && attach) {
		const owners = await findExisting(pid);
		if (owners.length) return { result: attachedResult(owners), owners };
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
