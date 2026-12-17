import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import { adaptDriverAction } from "../src/computer-use/action-args.ts";
import {
	COMPUTER_USE_ALL_TOOLS,
	COMPUTER_USE_BASE_TOOLS,
	COMPUTER_USE_LIMITS,
	cuaRegisteredToolName,
	type DriverHost,
	projectChatView,
} from "../src/index.ts";
import { createNekoRuntime, type NekoRuntime } from "../src/runtime.ts";
import { createFakeCuaDriverBinary, readCuaCalls, STORE_CALCULATOR } from "./fixtures/fake-cua-driver.ts";

const visionModel = { provider: "faux", modelId: "faux-vision" };
const textOnlyModel = { provider: "faux", modelId: "faux-text" };
const dirs: string[] = [];

function makeDir(prefix = "neko-cua-tools-"): string {
	const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	dirs.push(d);
	return d;
}

afterEach(() => {
	for (const d of dirs.splice(0)) removeDirSync(d);
});

function makeFakeMacHost(exe: string, callLog?: string): DriverHost {
	return {
		platform: "darwin",
		env: { ...process.env, ...(callLog ? { FAKE_CUA_CALL_LOG: callLog } : {}) },
		home: "/Users/neko",
		now: Date.now,
		exists: (p) => p === exe || p === "/Applications/CuaDriver.app",
		exec: async (_cmd, args) => {
			if (args[0] === "--version") return { exitCode: 0, stdout: "cua-driver 0.73.7\n", stderr: "" };
			if (args[0] === "permissions") {
				return { exitCode: 0, stdout: JSON.stringify({ accessibility: true, screen_recording: true }), stderr: "" };
			}
			return { exitCode: 0, stdout: "{}", stderr: "" };
		},
		spawnDetached: async () => {},
	};
}

function makeFakeWinHost(exe: string, env: NodeJS.ProcessEnv): DriverHost {
	return {
		platform: "win32",
		env,
		home: "C:\\Users\\neko",
		now: Date.now,
		exists: (p) => p === exe || p === `${STORE_CALCULATOR.root}\\${STORE_CALCULATOR.binary}`,
		exec: async (_cmd, args, options) => {
			if (options?.env?.NEKO_CUA_AUMID === STORE_CALCULATOR.aumid)
				return { exitCode: 0, stdout: JSON.stringify(STORE_CALCULATOR), stderr: "" };
			if (args[0] === "--version") return { exitCode: 0, stdout: "cua-driver 0.73.7\n", stderr: "" };
			if (args[0] === "doctor") return { exitCode: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
			return { exitCode: 0, stdout: "{}", stderr: "" };
		},
		spawnDetached: async () => {},
		isWindowsInteractiveDesktop: async () => true,
		isWindowsElevated: async () => false,
	};
}

function makeDualFauxProvider() {
	return fauxProvider({
		models: [
			{ id: "faux-vision", name: "Faux Vision", input: ["text", "image"] },
			{ id: "faux-text", name: "Faux Text", input: ["text"] },
		],
	});
}

async function toolResults(runtime: NekoRuntime) {
	const entries = (await runtime.conversation.entries({ order: "ascending" }, 500, undefined, runtime.context)).items;
	return entries.flatMap((e) => e.model ?? []).filter((m) => m.role === "toolResult");
}

describe("Computer Use managed cua__* extension and tools", () => {
	it("adapts pointer modifiers without changing keyboard modifiers and validates Windows steps", () => {
		expect(() => adaptDriverAction("win32", "move_cursor", { x: 10, y: 20 })).toThrow("overlay");
		for (const tool of ["click", "right_click", "drag", "press_key"]) {
			const args = { modifiers: ["shift"] };
			adaptDriverAction("win32", tool, args);
			expect(args).toEqual(tool === "press_key" ? { modifiers: ["shift"] } : { modifier: ["shift"] });
		}
		for (const args of [{ delta_y: 5 }, { direction: "down", amount: 51 }, { direction: "left", amount: 1.5 }]) {
			expect(() => adaptDriverAction("win32", "scroll", args)).toThrow("scroll");
		}
		expect(() => adaptDriverAction("win32", "type_text", { clear_first: true })).toThrow("set_value");
		expect(() => adaptDriverAction("win32", "type_text", { delay_ms: 201 })).toThrow("delay_ms");
		expect(() => adaptDriverAction("win32", "type_text", { literal: true, delay_ms: 200 })).not.toThrow();
	});

	it.each(["darwin", "win32"] as const)("only exposes %s desktop guidance and input fields", async (platform) => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const mac = platform === "darwin";
		const host = mac ? makeFakeMacHost(exe) : makeFakeWinHost(exe, { ...process.env, FAKE_CUA_PLATFORM: "win32" });
		const faux = makeDualFauxProvider();
		const contexts: TranscriptContext[] = [];
		faux.setResponses([
			(ctx) => {
				contexts.push(ctx);
				return fauxAssistantMessage("checked");
			},
		]);
		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			computerUse: { driverPath: exe, host, socketDir: dir },
		});
		try {
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			const agent = await runtime.conversation.agent(runtime.context);
			const tools = agent.callable.filter((t) => t.name.startsWith("cua__"));
			const launch = tools.find((t) => t.name === "cua__launch_app")!;
			const click = tools.find((t) => t.name === "cua__click")!;
			expect(tools.some((t) => t.name === "cua__move_cursor")).toBe(mac);
			const scroll = tools.find((t) => t.name === "cua__scroll")!.parameters;
			const typeText = tools.find((t) => t.name === "cua__type_text")!.parameters;
			expect(typeText).toHaveProperty("properties.delay_ms.maximum", 200);
			expect(typeText).toHaveProperty("properties.literal");
			expect(launch.parameters).toHaveProperty("properties.app_name");
			expect(click.parameters).toHaveProperty("properties.delivery_mode");
			await runtime.waitAnswer(await runtime.submit("inspect available tools"));
			const sections = getCurrentSystemMessage(contexts[0]!.messages)?.sections;
			const rule = sections?.rules?.split("\n").find((line) => line.includes("cua__launch_app"));
			expect(rule).toContain("Never retry a denial");
			const guidance = JSON.stringify([tools.map((t) => [t.description, t.parameters]), sections?.computer_use, rule]);
			if (mac) {
				expect(launch.parameters).toHaveProperty("properties.bundle_id");
				expect(launch.parameters).toHaveProperty("required", ["bundle_id"]);
				expect(click.parameters).toHaveProperty("properties.post_action_wait");
				expect(rule).toContain("bundle_id");
				expect(rule).toContain("post_action_wait");
				expect(typeText).not.toHaveProperty("properties.clear_first");
				expect(scroll).toHaveProperty("required", ["direction"]);
				expect(scroll).not.toHaveProperty("properties.delta_y");
				expect(guidance).not.toMatch(/\bWindows\b|PowerShell|aumid|executable|Store apps/);
			} else {
				expect(launch.parameters).toHaveProperty("properties.executable");
				expect(launch.parameters).toHaveProperty("properties.aumid");
				expect(rule).toContain("aumid");
				expect(rule).toContain("background_unavailable");
				expect(scroll).toHaveProperty("required", ["direction"]);
				expect(scroll).toHaveProperty("properties.amount.maximum", 50);
				expect(scroll).not.toHaveProperty("properties.delta_x");
				expect(typeText).not.toHaveProperty("properties.clear_first");
				await runtime.computerUse.setCapabilities({ allowForeground: false });
				const backgroundAgent = await runtime.conversation.agent(runtime.context);
				expect(backgroundAgent.callable.map((t) => t.name)).not.toContain("cua__invoke_menu");
				expect(rule).toContain("PowerShell");
				expect(guidance).not.toMatch(/macOS|bundle_id|post_action_wait/i);
			}
		} finally {
			await runtime.close();
		}
	});

	it("registers curated deferred cua__* tools via tool_search, toggles sub-capabilities, and excludes unsafe tools", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const faux = makeDualFauxProvider();
		const contexts: TranscriptContext[] = [];
		faux.setResponses([
			(ctx) => {
				contexts.push(ctx);
				return fauxAssistantMessage("checked");
			},
		]);

		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
		});

		try {
			// Disabled by default: no cua__* tools, no computer_use prompt rules
			let agent = await runtime.conversation.agent(runtime.context);
			expect(agent.callable.some((t) => t.name.startsWith("cua__"))).toBe(false);
			expect(agent.tools.some((t) => t.name === "tool_search")).toBe(false);

			// Enable with risk acknowledgement -> default capabilities (foreground=true, clipboard=false, recording=false)
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			agent = await runtime.conversation.agent(runtime.context);
			expect(agent.tools.some((t) => t.name === "tool_search")).toBe(true);
			const callableDefault = agent.callable.filter((t) => t.name.startsWith("cua__")).map((t) => t.name);
			expect(callableDefault).toHaveLength(COMPUTER_USE_BASE_TOOLS.length + 1);
			expect(callableDefault).toContain("cua__bring_to_front");
			expect(callableDefault).toContain("cua__invoke_menu");
			expect(callableDefault).toContain("cua__zoom");
			expect(callableDefault).toContain("cua__run_script");
			expect(callableDefault).not.toContain("cua__clipboard_read");
			expect(callableDefault).not.toContain("cua__start_recording");
			// Excluded unsafe / deprecated tools are never registered
			expect(callableDefault).not.toContain("cua__get_desktop_state");
			expect(callableDefault).not.toContain("cua__kill_app");
			expect(callableDefault).not.toContain("cua__browser_prepare");

			// Enable clipboard & recording -> recording disables run_script to keep desktop.display input boundary strict
			await runtime.computerUse.setCapabilities({ allowClipboard: true, allowRecording: true });
			agent = await runtime.conversation.agent(runtime.context);
			const callableAll = agent.callable.filter((t) => t.name.startsWith("cua__")).map((t) => t.name);
			expect(callableAll).toHaveLength(COMPUTER_USE_ALL_TOOLS.length - 1);
			expect(callableAll).toContain("cua__clipboard_read");
			expect(callableAll).toContain("cua__start_recording");
			expect(callableAll).not.toContain("cua__run_script");

			// Disabling foreground control also removes bring_to_front and run_script
			await runtime.computerUse.setCapabilities({ allowForeground: false, allowRecording: false });
			agent = await runtime.conversation.agent(runtime.context);
			const callableBgOnly = agent.callable.filter((t) => t.name.startsWith("cua__")).map((t) => t.name);
			expect(callableBgOnly).not.toContain("cua__bring_to_front");
			expect(callableBgOnly).not.toContain("cua__run_script");

			// Re-enable foreground (with recording off) -> run_script is back
			await runtime.computerUse.setCapabilities({ allowForeground: true, allowRecording: false });
			agent = await runtime.conversation.agent(runtime.context);
			expect(agent.callable.some((t) => t.name === "cua__run_script")).toBe(true);

			// Prompt includes computer_use namespace & rules when enabled
			await runtime.waitAnswer(await runtime.submit("hello"));
			const sys = getCurrentSystemMessage(contexts[0]!.messages);
			expect(sys?.sections?.rules).toContain("cua__launch_app");
			expect(sys?.sections?.rules).toContain("cua__run_steps");
			expect(sys?.sections?.rules).toContain("Never retry a denial or bypass CUA");
			expect(sys?.sections?.computer_use).toContain("tool_search");
		} finally {
			await runtime.close();
		}
	}, 20_000);

	it("enforces window ownership, run_steps pre-validation, recording dir override, and unverified effect notes", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const faux = makeDualFauxProvider();
		faux.setResponses([
			// 0. Discover cua__* tools via tool_search
			fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
			// 1. Unauthorized window click before launch_app -> rejected immediately without prompting
			fauxAssistantMessage([fauxToolCall("cua__click", { pid: 4100, window_id: 41001, x: 10, y: 10 })], {
				stopReason: "toolUse",
			}),
			// 2. Launch Calculator (already pre-authorized via allow_always below)
			fauxAssistantMessage(
				[fauxToolCall("cua__launch_app", { bundle_id: "com.apple.calculator", app_name: "Calculator" })],
				{
					stopReason: "toolUse",
				},
			),
			// 3. Read window first so snapshot s00000001 is registered
			fauxAssistantMessage([fauxToolCall("cua__get_window_state", { window_id: 41001 })], { stopReason: "toolUse" }),
			// 4. Click using returned element_token (auto-fills pid/window_id)
			fauxAssistantMessage([fauxToolCall("cua__click", { element_token: "s00000001:1" })], { stopReason: "toolUse" }),
			// 5. Mismatched (pid, window_id) + batch step mixing authorized app with mismatched pid/window_id
			fauxAssistantMessage(
				[
					fauxToolCall("cua__click", { pid: 4100, window_id: 99999, x: 5, y: 5 }),
					fauxToolCall("cua__run_steps", {
						steps: [{ tool: "click", args: { app: "Calculator", pid: 4200, window_id: 42001, x: 5, y: 5 } }],
					}),
				],
				{ stopReason: "toolUse" },
			),
			// 5. Start recording (output_dir forced into managed directory); run_script is blocked while recording is enabled
			fauxAssistantMessage([fauxToolCall("cua__start_recording", { record_video: true })], { stopReason: "toolUse" }),
			fauxAssistantMessage("all checked"),
		]);

		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
		});

		try {
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			await runtime.computerUse.setCapabilities({ allowRecording: true });
			await runtime.computerUse.addAlwaysAllowedApp("com.apple.calculator", "Calculator");

			await runtime.waitAnswer(await runtime.submit("test calculator"));
			const results = await toolResults(runtime);
			const byTool = (name: string) => results.filter((r) => r.toolName === name);

			// 1. First click (before launch) failed with authorization guidance
			const clicks = byTool(cuaRegisteredToolName("click"));
			expect(clicks[0]!.isError).toBe(true);
			expect(clicks[0]!.content[0]!.type === "text" && clicks[0]!.content[0]!.text).toContain("cua__launch_app");

			// 2. Launch succeeded
			expect(byTool("cua__launch_app")[0]!.isError).toBe(false);

			// 3. get_window_state returned screenshot image block and projection captures ChatImage
			const readRes = byTool("cua__get_window_state")[0]!;
			expect(readRes.isError).toBe(false);
			expect(readRes.content.some((b) => b.type === "image")).toBe(true);

			// 4. Second click succeeded using element_token auto-resolved pid/window_id and includes unverified note
			expect(clicks[1]!.isError).toBe(false);
			expect(clicks[1]!.content[0]!.type === "text" && clicks[1]!.content[0]!.text).toContain("Effect unverified");

			// 4b. Third click with authorized pid but unknown/mismatched window_id was rejected by interceptor
			expect(clicks[2]!.isError).toBe(true);
			expect(clicks[2]!.content[0]!.type === "text" && clicks[2]!.content[0]!.text).toContain("window_id");
			expect(JSON.stringify(clicks[2]!.content)).not.toMatch(/Store host|PowerShell/);

			// 5. Batch step mixing authorized app name with mismatched pid/window_id was rejected before step 1
			const batchRes = byTool("cua__run_steps")[0]!;
			expect(batchRes.isError).toBe(true);
			expect(batchRes.content[0]!.type === "text" && batchRes.content[0]!.text).toContain("does not match");

			// 6. Recording succeeded inside Neko-managed recordings folder
			const recRes = byTool("cua__start_recording")[0]!;
			expect(recRes.isError).toBe(false);
			const recText = recRes.content[0]!.type === "text" ? recRes.content[0]!.text : "";
			expect(JSON.parse(recText).output_dir).toContain(runtime.computerUse.recordingsRootDir);

			// Projection includes ChatImage and cua metadata on tool items
			const follower = await runtime.follow();
			try {
				const view = projectChatView(follower.value, "faux/faux-vision", {
					computerUse: runtime.computerUse.sessionView(runtime.conversation.id),
				});
				const readCard = view.items.find((i) => i.type === "tool" && i.name === "cua__get_window_state");
				expect(readCard?.type === "tool" && readCard.images?.length).toBe(1);
				expect(readCard?.type === "tool" && readCard.cua?.tool).toBe("get_window_state");
			} finally {
				await follower.dispose();
			}
		} finally {
			await runtime.close();
		}
	}, 20_000);

	it("enforces bounded driver boundaries inside cua__run_script when foreground is on and recording is off", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const faux = makeDualFauxProvider();
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
			fauxAssistantMessage(
				[fauxToolCall("cua__run_script", { script: 'return await cua.launch("com.apple.TextEdit");' })],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("script done"),
		]);

		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
		});

		try {
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			await runtime.computerUse.addAlwaysAllowedApp("com.apple.calculator", "Calculator");

			await runtime.waitAnswer(await runtime.submit("run script"));
			const results = await toolResults(runtime);
			const scriptRes = results.find((r) => r.toolName === "cua__run_script")!;
			expect(scriptRes.isError).toBe(true);
			const scriptText = scriptRes.content[0]!.type === "text" ? scriptRes.content[0]!.text : "";
			expect(scriptText).toContain("Neko Computer Use");
			expect(scriptText).not.toContain("PowerShell");
			expect(scriptText).not.toContain("Do not retry it or work around it");
		} finally {
			await runtime.close();
		}
	}, 20_000);

	it("forces include_screenshot:false and rejects cua__zoom on text-only models", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const callLog = join(dir, "calls.jsonl");
		const faux = makeDualFauxProvider();
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("cua__launch_app", { bundle_id: "com.apple.calculator" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage(
				[
					fauxToolCall("cua__get_window_state", { window_id: 41001, include_screenshot: true }),
					fauxToolCall("cua__verify_state", {
						window_id: 41001,
						expect: [{ element: { selector: { label_contains: "Calculator" }, exists: true } }],
						include_screenshot: true,
						timeout_ms: 0,
						stable_samples: 1,
					}),
					fauxToolCall("cua__zoom", { window_id: 41001, x1: 0, y1: 0, x2: 100, y2: 100 }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);

		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: textOnlyModel,
			cwd: dir,
			computerUse: { driverPath: exe, host: makeFakeMacHost(exe, callLog), socketDir: dir },
		});

		try {
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			await runtime.computerUse.addAlwaysAllowedApp("com.apple.calculator", "Calculator");
			await runtime.waitAnswer(await runtime.submit("read text only"));
			const results = await toolResults(runtime);
			const readRes = results.find((r) => r.toolName === "cua__get_window_state")!;
			expect(readRes.isError).toBe(false);
			expect(readRes.content.some((b) => b.type === "image")).toBe(false);
			expect(readCuaCalls(callLog).find((c) => c.tool === "verify_state")?.args).toMatchObject({
				include_screenshot: false,
				timeout_ms: 0,
				stable_samples: 1,
			});
			const zoomRes = results.find((r) => r.toolName === "cua__zoom")!;
			expect(zoomRes.isError).toBe(true);
		} finally {
			await runtime.close();
		}
	}, 20_000);

	it("sends the Windows launch target to the driver as `path` while the model-facing argument stays `executable`", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const callLog = join(dir, "calls.jsonl");
		const calcPath = "C:\\Windows\\System32\\calc.exe";
		const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
		const url = "https://example.test/path?q=1&lang=zh";
		const faux = makeDualFauxProvider();
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxToolCall("cua__launch_app", { executable: calcPath, app_name: "Calculator" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("cua__launch_app", { executable: edge, urls: [url] })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("launched"),
		]);

		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			computerUse: {
				driverPath: exe,
				host: makeFakeWinHost(exe, { ...process.env, FAKE_CUA_PLATFORM: "win32", FAKE_CUA_CALL_LOG: callLog }),
				socketDir: dir,
			},
		});

		try {
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			await runtime.computerUse.addAlwaysAllowedApp(calcPath, "Calculator");

			runtime.computerUse.allowAppOnce(runtime.conversation.id, edge, "Edge");
			await runtime.waitAnswer(await runtime.submit("open calculator and visit a website in Edge"));
			const results = (await toolResults(runtime)).filter((r) => r.toolName === "cua__launch_app");
			expect(results.map((r) => r.isError)).toEqual([false, false]);

			const launches = readCuaCalls(callLog).filter((call) => call.tool === "launch_app");
			expect(launches.map((call) => call.args)).toEqual([
				{ path: calcPath },
				{ path: edge, additional_arguments: [url] },
			]);
		} finally {
			await runtime.close();
		}
	}, 20_000);

	it("attaches to Chrome and reads the Calculator frame in Codemode without granting its shared PID", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const callLog = join(dir, "calls.jsonl");
		const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
		const host = makeFakeWinHost(exe, { ...process.env, FAKE_CUA_PLATFORM: "win32", FAKE_CUA_CALL_LOG: callLog });
		const faux = makeDualFauxProvider();
		const code = `
const apps = (await tools.cua__list_apps({})).apps;
const chrome = await tools.cua__launch_app({executable:apps.find(a=>a.name==="Google Chrome").displayId});
const browser = await tools.cua__get_window_state({window_id:chrome.structuredContent.windows[0].window_id, include_screenshot:false});
const window_id=chrome.structuredContent.windows[0].window_id;
await tools.cua__click({window_id,x:1,y:2,modifiers:["ctrl"],delivery_mode:"foreground"});
await tools.cua__run_steps({window_id,steps:[{right_click:{x:3,y:4,modifiers:["shift"],delivery_mode:"foreground"}}]});
const calc = await tools.cua__launch_app({aumid:apps.find(a=>a.name==="Calculator").displayId});
const {pid,windows}=calc.structuredContent;
const state = await tools.cua__get_window_state({window_id:windows[0].window_id, include_screenshot:false});
let rejected=0;
try { await tools.cua__list_windows({pid}); } catch { rejected++; }
try { await tools.cua__run_steps({window_id,steps:[{click:{x:7,y:8}},{tool:"scroll",args:{delta_y:50}}]}); } catch { rejected++; }
try { await tools.cua__get_window_state({pid,window_id:123}); } catch { rejected++; }
return JSON.stringify({chrome:browser.structuredContent.pid,calc:state.structuredContent.window_id,rejected});`;
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			codemodeSettings: { mode: "only" },
			computerUse: { driverPath: exe, host, socketDir: dir },
		});
		try {
			const c = runtime.computerUse;
			await c.setEnabled({ enabled: true, acknowledgeRisk: true });
			const { aumid } = STORE_CALCULATOR;
			const descriptor = await runtime.approvals.buildDescriptor("cua__launch_app", { aumid }, dir, dir);
			expect(descriptor).toMatchObject({ kind: "computer_app", displayId: aumid, risks: ["sensitive_app"] });
			await expect(c.addAlwaysAllowedApp(aumid, "Calculator")).rejects.toThrow("Sensitive");
			c.allowAppOnce(runtime.conversation.id, chrome, "Chrome");
			c.allowAppOnce(runtime.conversation.id, aumid, "Calculator");
			await runtime.waitAnswer(await runtime.submit("inspect browser and calculator"));
			const cm = (await toolResults(runtime)).find((r) => r.toolName === "codemode")!;
			expect(cm.content).toContainEqual(
				expect.objectContaining({ text: expect.stringContaining('"chrome":4150,"calc":1116086,"rejected":3') }),
			);
			const calls = readCuaCalls(callLog);
			expect(calls.filter((c) => c.tool === "click" || c.tool === "right_click").map((c) => c.args)).toMatchObject([
				{ x: 1, y: 2, modifier: ["ctrl"] },
				{ x: 3, y: 4, modifier: ["shift"] },
			]);
			expect(calls.filter((c) => c.tool === "launch_app").map((c) => c.args)).toEqual([{ aumid }]);
			expect(calls.filter((c) => c.tool === "list_windows").map((c) => c.args)).toEqual([{ pid: 4150 }]);
			c.registerLaunchedApp("Example.StoreApp_8wekyb3d8bbwe!App", "Other", 20588, [77]);
			expect(c.resolveTargetOwnership({ pid: 20588 }).appId).toBeUndefined();
			expect(c.resolveTargetOwnership({ window_id: 1116086 }).appId).toBe(aumid.toLowerCase());
			expect(c.resolveTargetOwnership({ window_id: 77 }).appId).not.toBe(aumid.toLowerCase());
		} finally {
			await runtime.close();
		}
	}, 30_000);

	it("rejects over-long application identifiers in cua__launch_app and in the saved allow-list", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const faux = makeDualFauxProvider();
		const tooLong = `com.example.${"a".repeat(COMPUTER_USE_LIMITS.maxAppIdChars)}`;
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
			fauxAssistantMessage(
				[
					fauxToolCall("cua__launch_app", { bundle_id: tooLong }),
					fauxToolCall("cua__launch_app", { executable: tooLong }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);

		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
		});

		try {
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			await expect(runtime.computerUse.addAlwaysAllowedApp(tooLong, "Too long")).rejects.toThrow(
				/Invalid application identifier/,
			);
			expect(
				await runtime.approvals.buildDescriptor("cua__launch_app", { bundle_id: "com.apple.calculator" }, dir, dir),
			).not.toBeNull();
			expect(await runtime.approvals.buildDescriptor("cua__launch_app", { bundle_id: tooLong }, dir, dir)).toBeNull();

			await runtime.waitAnswer(await runtime.submit("launch something absurd"));
			const launches = (await toolResults(runtime)).filter((r) => r.toolName === "cua__launch_app");
			expect(launches).toHaveLength(2);
			for (const launch of launches) expect(launch.isError).toBe(true);
		} finally {
			await runtime.close();
		}
	}, 20_000);

	it("removes cua__* in plan mode, hides it from subagents, and enforces boundaries in codemode scripts", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const faux = makeDualFauxProvider();
		faux.setResponses([
			// Codemode script calls cua.click on unauthorized window -> rejected cleanly inside script
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code: `
try {
  const res = await tools.cua.click({ pid: 4100, window_id: 41001, x: 1, y: 1 });
  return JSON.stringify({ res });
} catch (err) {
  return JSON.stringify({ caught: String(err) });
}
`,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);

		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			codemodeSettings: { mode: "only" },
			computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
		});

		try {
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });

			// Plan mode removes neko-computer-use extension completely
			await runtime.root.setPlanMode("plan");
			let agent = await runtime.conversation.agent(runtime.context);
			expect(agent.extensions.some((e) => e.name === "neko-computer-use")).toBe(false);
			expect(agent.callable.some((t) => t.name.startsWith("cua__"))).toBe(false);

			// Exiting plan mode restores neko-computer-use
			await runtime.root.setPlanMode("normal");
			agent = await runtime.conversation.agent(runtime.context);
			expect(agent.extensions.some((e) => e.name === "neko-computer-use")).toBe(true);

			// Codemode script respects unauthorized window guardrail
			await runtime.waitAnswer(await runtime.submit("run codemode check"));
			const results = await toolResults(runtime);
			const cm = results.find((r) => r.toolName === "codemode")!;
			expect(cm.isError).toBe(false);
			const txt = cm.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
			expect(txt).toContain("cua__launch_app");
		} finally {
			await runtime.close();
		}
	}, 20_000);

	it("resolves successful cua__* calls inside codemode scripts instead of rejecting them", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const callLog = join(dir, "calls.jsonl");
		const faux = makeDualFauxProvider();
		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code: `
try {
  const apps = await tools.cua__list_apps({ query: "calc" });
  const app = apps.apps[0];
  const launch = await tools.cua__launch_app({ bundle_id: app.displayId });
  const state = await tools.cua__get_window_state({ window_id: launch.structuredContent.windows[0].window_id, include_screenshot: false });
  const window_id=launch.structuredContent.windows[0].window_id;
  await tools.cua__click({window_id,x:1,y:2,modifiers:["cmd"],post_action_wait:"none"});
  await tools.cua__run_steps({window_id,steps:[{right_click:{x:2,y:3,modifiers:["shift"]}},{press_key:{key:"a",modifiers:["cmd"]}}]});
  await tools.cua__set_value({window_id,element_token:state.structuredContent.snapshot_id+":1",value:123});
  return JSON.stringify({ ok: true, app, snapshot: state.structuredContent.snapshot_id });
} catch (err) {
  return JSON.stringify({ ok: false, err: String(err) });
}
`,
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("done"),
		]);

		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			codemodeSettings: { mode: "only" },
			computerUse: { driverPath: exe, host: makeFakeMacHost(exe, callLog), socketDir: dir },
		});

		try {
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			await runtime.computerUse.addAlwaysAllowedApp("com.apple.calculator", "Calculator");
			await runtime.waitAnswer(await runtime.submit("list apps from codemode"));
			const cm = (await toolResults(runtime)).find((r) => r.toolName === "codemode")!;
			const txt = cm.content.map((b) => (b.type === "text" ? b.text : "")).join("\n");
			expect(txt).toContain('"ok":true');
			expect(txt).toContain("com.apple.calculator");
			expect(txt).toContain("s00000001");
			const calls = readCuaCalls(callLog);
			expect(calls.find((c) => c.tool === "click")?.args).toMatchObject({
				modifier: ["cmd"],
				post_action_wait: "none",
			});
			expect(calls.find((c) => c.tool === "right_click")?.args).toMatchObject({ modifier: ["shift"] });
			expect(calls.find((c) => c.tool === "press_key")?.args).toMatchObject({ modifiers: ["cmd"] });
			expect(calls.find((c) => c.tool === "set_value")?.args).toMatchObject({ value: "123" });
		} finally {
			await runtime.close();
		}
	}, 20_000);

	it("restores previously loaded deferred cua__* tool declarations after exiting plan mode", async () => {
		const dir = makeDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const faux = makeDualFauxProvider();
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua__launch_app", limit: 5 })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("loaded"),
		]);

		const runtime = await createNekoRuntime({
			storage: "memory",
			providers: [faux.provider],
			model: visionModel,
			cwd: dir,
			computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
		});

		try {
			await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			await runtime.waitAnswer(await runtime.submit("search launch_app"));
			let agent = await runtime.conversation.agent(runtime.context);
			expect(agent.tools.some((t) => t.name === "cua__launch_app")).toBe(true);

			await runtime.root.setPlanMode("plan");
			agent = await runtime.conversation.agent(runtime.context);
			expect(agent.tools.some((t) => t.name === "cua__launch_app")).toBe(false);

			await runtime.root.setPlanMode("normal");
			agent = await runtime.conversation.agent(runtime.context);
			expect(agent.tools.some((t) => t.name === "cua__launch_app")).toBe(true);
		} finally {
			await runtime.close();
		}
	}, 20_000);
});
