import type { CallToolResult } from "@earendil-works/pi-mcp";
import { describe, expect, it } from "vitest";
import { completeMacFrame } from "../src/computer-use/action-args.ts";
import { ComputerUseAppCatalog } from "../src/computer-use/catalog.ts";
import { launchWindowsDesktop, refreshMacLaunch, windowsFromStructured } from "../src/computer-use/launch-handoff.ts";
import { buildControlCapabilityManifest } from "../src/computer-use/manifest.ts";
import { activeComputerUseDriverTools, DEFAULT_COMPUTER_USE_CAPABILITIES } from "../src/computer-use/types.ts";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const authorized = new Map([[EDGE.toLowerCase(), "Edge"]]);
const running = (pid: number) => ({ name: "msedge.exe", bundle_id: null, running: true, pid });

const windowResult = (id: number): CallToolResult => ({
	content: [],
	structuredContent: { windows: [{ window_id: id, title: "Edge" }] },
});

const exited = { content: [{ type: "text" as const, text: "process exited" }], isError: true };
const denied = { content: [], isError: true };
const emptyLaunch = { content: [], structuredContent: { pid: 22064, windows: [] } };

function setup(listings: unknown[][], probe: (pid: number) => CallToolResult) {
	let fetches = 0;
	const catalog = new ComputerUseAppCatalog({
		fetchListApps: async () => ({ content: [], structuredContent: { apps: listings[fetches++] ?? [] } }),
	});
	const calls: string[] = [];
	const launches: Record<string, unknown>[] = [];
	const handle = {
		generation: 1,
		tools: [],
		async callTool(tool: string, args: Record<string, unknown>) {
			if (tool === "launch_app") launches.push(args);
			calls.push(`${tool}:${args.pid ?? args.path}`);
			return tool === "launch_app" ? emptyLaunch : probe(Number(args.pid));
		},
	};
	const launch = (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
		launchWindowsDesktop(handle, catalog, authorized, EDGE, { path: EDGE, ...args }, signal);
	return { catalog, launch, calls, launches, handle };
}

describe("Windows desktop attachment", () => {
	it("excludes activating menus from both the background tool set and Windows manifest", () => {
		const capabilities = { ...DEFAULT_COMPUTER_USE_CAPABILITIES, allowForeground: false };
		expect(activeComputerUseDriverTools(capabilities, "win32")).not.toContain("invoke_menu");
		expect(
			buildControlCapabilityManifest({
				platform: "win32",
				capabilities: DEFAULT_COMPUTER_USE_CAPABILITIES,
				allowedAppIds: [EDGE],
			}),
		).not.toContain("move_cursor");
		expect(buildControlCapabilityManifest({ platform: "win32", capabilities, allowedAppIds: [EDGE] })).not.toContain(
			"invoke_menu",
		);
		expect(activeComputerUseDriverTools(capabilities, "darwin")).toContain("invoke_menu");
		expect(activeComputerUseDriverTools(DEFAULT_COMPUTER_USE_CAPABILITIES, "win32")).toContain("invoke_menu");
	});

	it("refreshes running processes earlier than the installed app catalog", async () => {
		let now = 0;
		const catalog = new ComputerUseAppCatalog({
			now: () => now,
			fetchListApps: async () => ({ content: [], structuredContent: { apps: now ? [running(42)] : [] } }),
		});
		expect(await catalog.runningPids(EDGE, authorized.keys())).toEqual([]);
		now = 2000;
		expect(await catalog.runningPids(EDGE, authorized.keys())).toEqual([42]);
	});

	it("does not launch after denied or repeatedly timed out inspection", async () => {
		for (const response of [denied, { isError: true, content: [{ type: "text" as const, text: "timed out" }] }]) {
			const { launch, calls, launches } = setup([[running(42)]], () => response);
			await expect(launch()).rejects.toThrow(/refused|timed out/);
			expect(calls).toHaveLength(response === denied ? 1 : 3);
			expect(launches).toEqual([]);
		}
	});

	it("waits for a visible window instead of opening another one", async () => {
		let attempts = 0;
		const { launch, launches } = setup([[running(42)]], () => (attempts++ ? windowResult(7) : emptyLaunch));
		expect((await launch()).owners[0]?.pid).toBe(42);
		expect(launches).toEqual([]);
	});

	it("recovers a browser handoff after repeated empty window lists", async () => {
		const { launch, launches } = setup([[running(42)]], (pid) => (pid === 42 ? windowResult(7) : emptyLaunch));
		expect((await launch({ urls: ["https://example.test/"] })).owners[0]?.pid).toBe(42);
		expect(launches).toHaveLength(1);
	});

	it("reuses the catalog, verifies the existing process and never opens another Edge window", async () => {
		const { catalog, launch, calls } = setup(
			[[running(15284), { name: "Microsoft Edge", bundle_id: EDGE, pid: 0, running: false }]],
			() => windowResult(1573960),
		);
		const apps = await catalog.list({ platform: "win32", authorizedAppIds: new Set(authorized.keys()) });
		expect(apps.apps).toMatchObject([{ displayId: EDGE, running: true }]);
		expect(JSON.stringify(apps)).not.toContain("15284");
		for (let i = 0; i < 2; i++) {
			const { result, owners } = await launch();
			expect(owners).toEqual([{ pid: 15284, windows: [{ window_id: 1573960, title: "Edge" }] }]);
			expect(result.structuredContent).toMatchObject({ pid: 15284, windows: [{ window_id: 1573960 }] });
			expect(result.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("Do not launch again") });
		}
		expect(calls).toEqual(["list_windows:15284", "list_windows:15284"]);
	});

	it("rechecks the launcher before refreshing a stale listing and discards its unusable PID", async () => {
		const { launch, calls } = setup([[], [running(22064), running(15284)]], (pid) =>
			pid === 22064 ? exited : windowResult(7),
		);
		expect((await launch()).owners.map((p) => p.pid)).toEqual([15284]);
		expect(calls).toEqual([`launch_app:${EDGE}`, "list_windows:22064", "list_windows:15284"]);
	});

	it.each([
		{ creates_new_application_instance: true },
		{ urls: ["https://example.test"] },
		{ additional_arguments: ["--new-window"] },
	])("preserves explicit launches %j and waits for their own window", async (args) => {
		const { launch, calls } = setup([[running(15284)]], () => windowResult(8));
		expect((await launch(args)).owners).toEqual([{ pid: 22064, windows: [{ window_id: 8, title: "Edge" }] }]);
		expect(calls).toEqual([`launch_app:${EDGE}`, "list_windows:22064"]);
	});

	it.each([
		"Opera.exe",
		"ARC.EXE",
		"chromium.exe",
		"thorium.exe",
		"iridium.exe",
		"firefox.exe",
		"brave.exe",
		"vivaldi.exe",
		"chrome.exe",
	])("routes URLs directly to %s", async (name) => {
		const path = `C:/Apps/${name}`;
		const { catalog, handle, launches } = setup([], () => windowResult(9));
		const urls = ["https://example.test/"];
		await launchWindowsDesktop(handle, catalog, new Map([[path, name]]), path, { path, urls });
		expect(launches).toEqual([{ path, additional_arguments: urls }]);
	});

	it("leaves other desktop launch parameters untouched", async () => {
		const path = "C:/Apps/viewer.exe";
		const { catalog, handle, launches } = setup([], () => windowResult(9));
		const args = { path, urls: ["https://example.test/"] };
		await launchWindowsDesktop(handle, catalog, new Map([[path, "Viewer"]]), path, args);
		expect(launches).toEqual([args]);
	});

	it("sends web URLs to Edge once, preserving flags and escaping command-line delimiters", async () => {
		const { launch, launches } = setup([], () => windowResult(8));
		await launch({
			urls: ['https://example.test/a b?q="hello"&x=2#abc', "http://other.test/"],
			additional_arguments: ["--new-window"],
		});
		expect(launches).toEqual([
			{
				path: EDGE,
				additional_arguments: [
					"--new-window",
					"https://example.test/a%20b?q=%22hello%22&x=2#abc",
					"http://other.test/",
				],
			},
		]);
	});

	it("finds the verified browser owner after a URL handoff without relaunching", async () => {
		const { launch, calls, launches } = setup([[running(15284)]], (pid) => (pid === 22064 ? exited : windowResult(7)));
		expect((await launch({ urls: ["https://example.test"] })).owners.map((p) => p.pid)).toEqual([15284]);
		expect(launches).toEqual([{ path: EDGE, additional_arguments: ["https://example.test/"] }]);
		expect(calls).toEqual([`launch_app:${EDGE}`, "list_windows:22064", "list_windows:15284"]);
	});

	it("preserves file-only requests and rejects mixed or malformed web URLs before launch", async () => {
		const { launch, launches } = setup([], () => windowResult(8));
		const files = ["file:///C:/example.html"];
		await launch({ urls: files });
		await expect(launch({ urls: ["https://example.test", ...files] })).rejects.toThrow("HTTP(S)");
		await expect(launch({ urls: ["https://"] })).rejects.toThrow("HTTP(S)");
		expect(launches).toEqual([{ path: EDGE, urls: files }]);
	});

	it("does not switch away from a slow but live launcher", async () => {
		const { launch, calls } = setup([[], [running(15284)]], () => ({
			content: [],
			structuredContent: { windows: [] },
		}));
		expect((await launch()).owners).toEqual([{ pid: 22064, windows: [] }]);
		expect(calls).toHaveLength(4);
	});

	it("ignores exited, denied and windowless processes without losing other verified windows", async () => {
		const { launch } = setup([[1, 2, 3, 4, 5, 6].map(running)], (pid) => {
			if (pid === 2) throw new Error("process exited");
			if (pid === 3) return denied;
			if (pid === 4 || pid === 5) return { content: [], structuredContent: { windows: [] } };
			return windowResult(pid * 10);
		});
		expect((await launch()).owners.map((p) => p.pid)).toEqual([1, 6]);
	});

	it("does not guess between two approved installations with the same executable basename", async () => {
		const beta = "C:\\Beta\\msedge.exe";
		const { catalog } = setup(
			[[running(1), { ...running(2), bundle_id: beta }, { ...running(3), bundle_id: EDGE }]],
			() => denied,
		);
		expect(await catalog.runningPids(EDGE, [EDGE.toLowerCase(), beta.toLowerCase()])).toEqual([3]);
	});

	it("propagates cancellation instead of starting another application", async () => {
		const abort = new AbortController();
		const { launch, calls } = setup([[running(1)]], () => {
			abort.abort();
			return denied;
		});
		await expect(launch({}, abort.signal)).rejects.toThrow();
		expect(calls).toEqual(["list_windows:1"]);
	});

	it("only accepts valid window IDs", () => {
		expect(
			windowsFromStructured({
				windows: [null, { window_id: -1 }, { window_id: "x" }, { window_id: 1.2 }, { window_id: 7 }],
			}),
		).toEqual([{ window_id: 7, title: "" }]);
	});
});

describe("macOS authorized windows", () => {
	const pending = {
		content: [],
		structuredContent: {
			pid: 42,
			bundle_id: "com.example.Test",
			windows: [],
			launch_state: { requested: true, process_running: true, window_ready: false },
		},
	};
	const bounds = { x: -1200, y: 70, width: 850, height: 600 };
	const visible = {
		content: [],
		structuredContent: {
			windows: [
				{ pid: 99, window_id: 1, title: "other" },
				{ pid: 42, window_id: 2, title: "ready", bounds },
			],
		},
	};
	it("refreshes only the launched process and keeps launch metadata", async () => {
		let count = 0;
		const { handle, calls } = setup([], () => (count++ ? visible : pending));
		const updated = await refreshMacLaunch(handle, pending);
		expect(updated.structuredContent).toMatchObject({
			bundle_id: "com.example.Test",
			launch_state: { window_ready: true },
			windows: [{ window_id: 2 }],
		});
		expect(await refreshMacLaunch(handle, updated)).toBe(updated);
		expect(calls).toEqual(["list_windows:42", "list_windows:42"]);
	});
	it("does not retry rejected launches or inspect other processes after a denial", async () => {
		const { handle, calls } = setup([], () => denied);
		expect(await refreshMacLaunch(handle, denied)).toBe(denied);
		await expect(refreshMacLaunch(handle, pending)).rejects.toThrow("refused");
		expect(calls).toEqual(["list_windows:42"]);
	});
	it("bounds a slow launch and never starts another instance", async () => {
		const { handle, calls } = setup([], () => pending);
		expect((await refreshMacLaunch(handle, pending)).content[0]).toMatchObject({
			text: expect.stringContaining("Do not relaunch"),
		});
		expect(calls).toEqual(Array(3).fill("list_windows:42"));
	});
	it("uses only the matching frame and preserves negative desktop coordinates", async () => {
		const { handle, calls } = setup([], () => visible);
		const args = { pid: 42, window_id: 2, width: 400 };
		await completeMacFrame(handle, args);
		expect(args).toEqual({ pid: 42, window_id: 2, ...bounds, width: 400 });
		await completeMacFrame(handle, args);
		expect(calls).toEqual(["list_windows:42"]);
		await expect(completeMacFrame(handle, { pid: 42, window_id: 1, x: 0 })).rejects.toThrow("Cannot verify");
	});
});
