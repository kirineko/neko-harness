import type { CallToolResult } from "@earendil-works/pi-mcp";
import { describe, expect, it } from "vitest";
import { ComputerUseAppCatalog } from "../src/computer-use/catalog.ts";
import { launchWindowsDesktop, windowsFromStructured } from "../src/computer-use/launch-handoff.ts";

const EDGE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const authorized = new Map([[EDGE.toLowerCase(), "Edge"]]);
const running = (pid: number) => ({ name: "msedge.exe", bundle_id: null, running: true, pid });

const windowResult = (id: number): CallToolResult => ({
	content: [],
	structuredContent: { windows: [{ window_id: id, title: "Edge" }] },
});

const denied = { content: [], isError: true };
const emptyLaunch = { content: [], structuredContent: { pid: 22064, windows: [] } };

function setup(listings: unknown[][], probe: (pid: number) => CallToolResult) {
	let fetches = 0;
	const catalog = new ComputerUseAppCatalog({
		fetchListApps: async () => ({ content: [], structuredContent: { apps: listings[fetches++] ?? [] } }),
	});
	const calls: string[] = [];
	const handle = {
		generation: 1,
		tools: [],
		async callTool(tool: string, args: Record<string, unknown>) {
			calls.push(`${tool}:${args.pid ?? args.path}`);
			return tool === "launch_app" ? emptyLaunch : probe(Number(args.pid));
		},
	};
	const launch = (args: Record<string, unknown> = {}, signal?: AbortSignal) =>
		launchWindowsDesktop(handle, catalog, authorized, EDGE, { path: EDGE, ...args }, signal);
	return { catalog, launch, calls };
}

describe("Windows desktop attachment", () => {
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
			pid === 22064 ? denied : windowResult(7),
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

	it("does not switch away from a slow but live launcher", async () => {
		const { launch, calls } = setup([[], [running(15284)]], () => ({
			content: [],
			structuredContent: { windows: [] },
		}));
		expect((await launch()).owners).toEqual([{ pid: 22064, windows: [] }]);
		expect(calls).toHaveLength(2);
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
