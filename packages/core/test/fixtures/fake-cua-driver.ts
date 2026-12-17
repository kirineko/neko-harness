import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

/**
 * Deterministic fake `cua-driver` CLI + bounded daemon + stdio MCP proxy for unit/integration tests.
 * Supports fault injection via environment variables:
 * - FAKE_CUA_VERSION (default "0.73.7")
 * - FAKE_CUA_LATEST_VERSION (default "0.73.7")
 * - FAKE_CUA_UPDATE_AVAILABLE ("1" | "0")
 * - FAKE_CUA_ACCESSIBILITY ("0" disables macOS accessibility)
 * - FAKE_CUA_SCREEN_RECORDING ("0" disables macOS screen recording)
 * - FAKE_CUA_DOCTOR_OK ("0" fails Windows doctor)
 * - FAKE_CUA_PLATFORM ("win32" accepts desktop `path` or packaged `aumid`; default "darwin" reads `bundle_id`)
 * - FAKE_CUA_BYPASS_BOUNDARY ("1" disables capability manifest enforcement to trigger boundary_check_failed)
 * - FAKE_CUA_BOUNDARY_RPC_ERROR ("1" answers out-of-manifest tool calls with a JSON-RPC error whose text is not a manifest rejection)
 * - FAKE_CUA_NO_SOCKET ("1" makes serve hang without creating the socket)
 * - FAKE_CUA_HANG_CALL ("1" hangs tool calls until daemon is killed)
 * - FAKE_CUA_CRASH_ON_TOOL (tool name that causes the daemon process to exit abruptly mid-session; consumes once per marker file if FAKE_CUA_CRASH_ONCE_FILE is set)
 * - FAKE_CUA_STEP_DELAY_MS (delay in ms per step inside run_steps)
 * - FAKE_CUA_CALL_LOG (path to JSONL file recording every dispatched daemon tool call)
 */

const TINY_JPEG_BASE64 =
	"/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

const ALL_63_TOOL_NAMES = [
	"list_apps",
	"list_windows",
	"get_window_state",
	"verify_state",
	"launch_app",
	"kill_app",
	"agent_display",
	"bring_to_front",
	"set_window_frame",
	"invoke_menu",
	"click",
	"double_click",
	"right_click",
	"drag",
	"type_text",
	"press_key",
	"hotkey",
	"set_value",
	"scroll",
	"clipboard_read",
	"clipboard_write",
	"get_screen_size",
	"get_desktop_state",
	"get_cursor_position",
	"move_cursor",
	"set_agent_cursor_enabled",
	"set_agent_cursor_motion",
	"set_agent_cursor_theme",
	"set_agent_cursor_badge",
	"get_agent_cursor_state",
	"check_permissions",
	"health_report",
	"get_config",
	"set_config",
	"get_accessibility_tree",
	"zoom",
	"page",
	"get_browser_state",
	"browser_prepare",
	"browser_navigate",
	"browser_motion_policy",
	"browser_click",
	"browser_type",
	"browser_select",
	"browser_dialog",
	"browser_set_input_files",
	"browser_download",
	"browser_pointer",
	"start_recording",
	"stop_recording",
	"get_recording_state",
	"replay_trajectory",
	"install_ffmpeg",
	"start_session",
	"get_session",
	"list_sessions",
	"end_session",
	"get_guide",
	"run_steps",
	"run_script",
	"check_for_update",
	"install_extension",
	"parse_visual_regions",
] as const;

export const STORE_CALCULATOR = {
	aumid: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
	root: "C:\\Program Files\\WindowsApps\\Microsoft.WindowsCalculator_1.0.0.0_x64__8wekyb3d8bbwe",
	binary: "CalculatorApp.exe",
};

export function readCuaCalls(path: string) {
	return readFileSync(path, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as { tool: string; args: Record<string, unknown> });
}

const FAKE_CATALOG_APPS = [
	{
		name: "Calculator",
		bundle_id: "com.apple.calculator",
		executable: "C:\\Windows\\System32\\calc.exe",
		running: true,
		pid: 4100,
	},
	{
		name: "Google Chrome",
		bundle_id: "com.google.Chrome",
		executable: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
		running: true,
		pid: 4150,
	},
	{
		name: "TextEdit",
		bundle_id: "com.apple.TextEdit",
		executable: "C:\\Windows\\System32\\notepad.exe",
		running: false,
		pid: 4200,
	},
	{
		name: "Terminal",
		bundle_id: "com.apple.Terminal",
		executable: "C:\\Windows\\System32\\cmd.exe",
		running: true,
		pid: 4300,
	},
	{
		name: "1Password",
		bundle_id: "com.1password.1password",
		executable: "C:\\Program Files\\1Password\\1Password.exe",
		running: false,
		pid: 4400,
	},
	{
		name: "neko harness",
		bundle_id: "com.kirineko.neko-harness",
		executable: "C:\\Program Files\\neko-harness\\neko-harness.exe",
		running: true,
		pid: 4500,
	},
	{
		name: "CuaDriver",
		bundle_id: "com.trycua.driver",
		executable: "C:\\Users\\neko\\AppData\\Local\\Programs\\Cua\\cua-driver\\bin\\cua-driver.exe",
		running: true,
		pid: 4600,
	},
];

type ParsedManifest = {
	allow?: { tools?: string[] };
	resources?: {
		desktop?: { display?: boolean };
		apps?: Array<{ bundle_id?: string; executable?: string; launch?: boolean; windows?: string }>;
		clipboard?: { system_clipboard?: { content_kind?: string[] } };
		files?: { write?: string[] };
	};
};

function buildToolDefinitions() {
	return ALL_63_TOOL_NAMES.map((name) => ({
		name,
		description: `Fake Cua Driver tool ${name}`,
		inputSchema: {
			type: "object",
			additionalProperties: true,
			properties: {
				pid: { type: "integer" },
				window_id: { type: "integer" },
			},
		},
		annotations: {
			readOnlyHint: ["list_apps", "list_windows", "get_window_state", "verify_state", "zoom", "get_guide"].includes(
				name,
			),
			destructiveHint: ["click", "type_text", "run_steps", "run_script", "kill_app"].includes(name),
		},
	}));
}

function argValue(args: readonly string[], flag: string): string | undefined {
	const idx = args.indexOf(flag);
	if (idx === -1 || idx + 1 >= args.length) return undefined;
	return args[idx + 1];
}

function logCall(entry: Record<string, unknown>): void {
	const logPath = process.env.FAKE_CUA_CALL_LOG;
	if (!logPath) return;
	mkdirSync(dirname(logPath), { recursive: true });
	appendFileSync(logPath, `${JSON.stringify({ ts: Date.now(), ...entry })}\n`, "utf8");
}

function textResult(text: string, structuredContent?: Record<string, unknown>, isError = false) {
	return {
		content: [{ type: "text", text }],
		...(structuredContent ? { structuredContent } : {}),
		...(isError ? { isError: true } : {}),
	};
}

function deniedResult(reason: string) {
	return textResult(
		`Permission denied: ${reason} Hint: This session's permission rules, or the user, refused the call. Do not retry it or work around it.`,
		{ refusal_code: "outside_capability_manifest" },
		true,
	);
}

async function runServe(args: readonly string[]): Promise<void> {
	const socketPath = argValue(args, "--socket");
	const pidFile = argValue(args, "--pid-file");
	const permMode = argValue(args, "--permission-mode") ?? "standard";
	const manifestPath = argValue(args, "--capability-manifest");
	const approved = args.includes("--approve-capability-manifest");

	if (!socketPath) {
		process.stderr.write("fake-cua-driver serve: --socket is required\n");
		process.exit(2);
	}
	if (permMode === "bounded" && (!manifestPath || !approved)) {
		process.stderr.write("fake-cua-driver serve: bounded mode requires approved capability manifest\n");
		process.exit(2);
	}

	let manifest: ParsedManifest | null = null;
	if (manifestPath) {
		manifest = parseYaml(readFileSync(manifestPath, "utf8")) as ParsedManifest;
	}

	if (pidFile) {
		mkdirSync(dirname(pidFile), { recursive: true });
		writeFileSync(pidFile, String(process.pid), "utf8");
	}

	if (process.env.FAKE_CUA_NO_SOCKET === "1") {
		await new Promise(() => {});
		return;
	}

	if (!socketPath.startsWith("\\\\.\\pipe\\") && existsSync(socketPath)) {
		rmSync(socketPath, { force: true });
	}
	if (!socketPath.startsWith("\\\\.\\pipe\\")) {
		mkdirSync(dirname(socketPath), { recursive: true });
	}

	const bypassBoundary = process.env.FAKE_CUA_BYPASS_BOUNDARY === "1";
	const launchIdField = process.env.FAKE_CUA_PLATFORM === "win32" ? "path" : "bundle_id";
	const allowedTools = new Set(manifest?.allow?.tools ?? ALL_63_TOOL_NAMES);
	const allowedApps = manifest?.resources?.apps ?? [];
	const displayAllowed = manifest?.resources?.desktop?.display === true;
	let snapshotCounter = 0;
	let recordingState: { enabled: boolean; output_dir: string | null; record_video: boolean } = {
		enabled: false,
		output_dir: null,
		record_video: false,
	};

	const isAppAuthorized = (id: string): boolean => {
		if (bypassBoundary || permMode !== "bounded") return true;
		const norm = id.toLowerCase();
		// Match real cua-driver 0.73.7: macOS bundle_id matching is case-sensitive, Windows executable is case-insensitive.
		return allowedApps.some((a) => a.bundle_id === id || a.executable?.toLowerCase() === norm);
	};

	const authorizedAppForPid = (pid: number | undefined) => {
		if (pid === undefined) return undefined;
		const app = FAKE_CATALOG_APPS.find((item) => item.pid === pid);
		if (!app) return undefined;
		if (bypassBoundary || permMode !== "bounded") return app;
		return isAppAuthorized(app.bundle_id) || isAppAuthorized(app.executable) ? app : undefined;
	};

	async function dispatchTool(name: string, toolArgs: Record<string, unknown>): Promise<Record<string, unknown>> {
		if (process.env.FAKE_CUA_CRASH_ON_TOOL === name) {
			const marker = process.env.FAKE_CUA_CRASH_ONCE_FILE;
			if (!marker || !existsSync(marker)) {
				if (marker) {
					mkdirSync(dirname(marker), { recursive: true });
					writeFileSync(marker, "crashed", "utf8");
				}
				setTimeout(() => process.exit(137), 5);
				await new Promise(() => {});
			}
		}
		if (process.env.FAKE_CUA_HANG_CALL === "1" && name !== "get_desktop_state" && name !== "launch_app") {
			await new Promise(() => {});
		}
		if (!bypassBoundary && permMode === "bounded" && !allowedTools.has(name)) {
			if (process.env.FAKE_CUA_BOUNDARY_RPC_ERROR === "1") {
				return { rpcError: { code: -32602, message: "unsupported request shape" } };
			}
			return deniedResult(`tool '${name}' is outside the capability manifest`);
		}

		if (name === "list_apps") {
			if (!bypassBoundary && permMode === "bounded" && !displayAllowed) {
				return deniedResult("desktop.display is outside the capability manifest");
			}
			logCall({ tool: name, args: toolArgs });
			const apps =
				launchIdField === "path"
					? [
							{
								name: "Calculator",
								kind: "uwp",
								bundle_id: STORE_CALCULATOR.aumid.split("!")[0],
								launch_path: `shell:appsFolder\\${STORE_CALCULATOR.aumid}`,
								pid: 0,
								running: false,
							},
							{ name: "chrome.exe", bundle_id: null, pid: 4150, running: true },
							{
								name: "Google Chrome",
								bundle_id: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
								pid: 0,
								running: false,
							},
						]
					: FAKE_CATALOG_APPS;
			return textResult(JSON.stringify({ apps }), { apps });
		}

		if (name === "launch_app") {
			if (launchIdField === "path" && toolArgs.aumid === STORE_CALCULATOR.aumid) {
				if (!allowedApps.some((a) => a.bundle_id === toolArgs.aumid && a.launch))
					return deniedResult("outside the capability manifest");
				logCall({ tool: name, args: toolArgs });
				return textResult("Launched Calculator", {
					bundle_id: toolArgs.aumid,
					pid: 20588,
					windows: [{ window_id: 1116086 }],
				});
			}
			const rawLaunchId = toolArgs[launchIdField];
			const id = typeof rawLaunchId === "string" ? rawLaunchId : "";
			if (!bypassBoundary && permMode === "bounded" && !id) {
				return deniedResult("bounded launch requires a bundle_id or an absolute application path");
			}
			if (process.env.FAKE_CUA_HANG_BOUNDARY_PROBE === "1" && id.includes("invalid-boundary-probe")) {
				const readyFile = process.env.FAKE_CUA_PROBE_READY_FILE;
				if (readyFile && !existsSync(readyFile)) {
					mkdirSync(dirname(readyFile), { recursive: true });
					writeFileSync(readyFile, "probing", "utf8");
					await new Promise(() => {});
				}
			}
			if (!isAppAuthorized(id)) {
				return deniedResult(`launch_app ${launchIdField} '${id}' is outside the capability manifest`);
			}
			logCall({ tool: name, args: toolArgs });
			const found = FAKE_CATALOG_APPS.find(
				(a) => a.bundle_id.toLowerCase() === id.toLowerCase() || a.executable.toLowerCase() === id.toLowerCase(),
			) ?? {
				name: id,
				bundle_id: id,
				executable: id,
				running: true,
				pid: 4999,
			};
			const windows = [{ window_id: found.pid * 10 + 1, title: `${found.name} Main Window`, pid: found.pid }];
			return textResult(`Launched ${found.name} (pid ${found.pid}) in background.`, {
				pid: found.pid,
				app_name: found.name,
				self_activation_suppressed: true,
				windows,
			});
		}

		if (name === "list_windows") {
			const pid = typeof toolArgs.pid === "number" ? toolArgs.pid : undefined;
			if (!bypassBoundary && permMode === "bounded" && (pid === undefined || !authorizedAppForPid(pid))) {
				return deniedResult(`pid '${String(pid)}' is outside the capability manifest`);
			}
			logCall({ tool: name, args: toolArgs });
			const app = FAKE_CATALOG_APPS.find((a) => a.pid === pid);
			const windows = [
				{ window_id: (pid ?? 4100) * 10 + 1, title: `${app?.name ?? "App"} Main Window`, pid: pid ?? 4100 },
			];
			return textResult(`Found ${windows.length} window(s).`, { windows });
		}

		if (name === "get_window_state" || name === "zoom") {
			const pid = typeof toolArgs.pid === "number" ? toolArgs.pid : undefined;
			const wid = typeof toolArgs.window_id === "number" ? toolArgs.window_id : 0;
			const frameAllowed =
				pid === 20588 &&
				wid === 1116086 &&
				allowedApps.some(
					(a) =>
						a.executable === `${STORE_CALCULATOR.root}\\${STORE_CALCULATOR.binary}` &&
						a.windows === "all" &&
						a.launch === false,
				);
			if (!bypassBoundary && permMode === "bounded" && !frameAllowed && !authorizedAppForPid(pid)) {
				return deniedResult(`window ${wid} (pid ${String(pid)}) is outside the capability manifest`);
			}
			logCall({ tool: name, args: toolArgs });
			snapshotCounter += 1;
			const snapId = `s0000000${snapshotCounter}`;
			const includeScreenshot = name === "zoom" ? true : toolArgs.include_screenshot !== false;
			const treeText =
				toolArgs.since === "latest"
					? `snapshot_id: ${snapId}\n~ [1] statictext "Result" value="42"`
					: `snapshot_id: ${snapId}\n[1] button "7"\n[2] button "Equals"`;
			const content: Array<Record<string, unknown>> = [{ type: "text", text: treeText }];
			if (includeScreenshot) {
				content.push({
					type: "image",
					mimeType: toolArgs.screenshot_format === "png" ? "image/png" : "image/jpeg",
					data: TINY_JPEG_BASE64,
				});
			}
			return {
				content,
				structuredContent: {
					snapshot_id: snapId,
					pid,
					window_id: wid,
					tree_markdown: treeText,
				},
			};
		}

		if (name === "clipboard_read" || name === "clipboard_write") {
			if (!bypassBoundary && permMode === "bounded" && !manifest?.resources?.clipboard?.system_clipboard) {
				return deniedResult("system_clipboard is outside the capability manifest");
			}
			logCall({ tool: name, args: toolArgs });
			return textResult(name === "clipboard_read" ? "Clipboard: hello" : "Clipboard updated", {
				ok: true,
				text: "hello",
			});
		}

		if (name === "start_recording" || name === "stop_recording" || name === "get_recording_state") {
			if (name === "start_recording") {
				const outDir = String(toolArgs.output_dir ?? "");
				const recordVideo = toolArgs.record_video === true;
				if (!bypassBoundary && permMode === "bounded") {
					const allowedWrites = manifest?.resources?.files?.write ?? [];
					const roots = allowedWrites.map((w) => w.replace(/\/\*\*$/, ""));
					if (!roots.some((r) => outDir === r || outDir.startsWith(`${r}/`) || outDir.startsWith(`${r}\\`))) {
						return deniedResult(`output_dir '${outDir}' is outside the capability manifest`);
					}
					if (recordVideo && !displayAllowed) {
						return deniedResult("record_video requires desktop.display in capability manifest");
					}
				}
				recordingState = { enabled: true, output_dir: outDir, record_video: recordVideo };
			} else if (name === "stop_recording") {
				recordingState = { ...recordingState, enabled: false };
			}
			logCall({ tool: name, args: toolArgs });
			return textResult(JSON.stringify(recordingState), recordingState);
		}

		if (name === "run_steps") {
			const steps = Array.isArray(toolArgs.steps) ? (toolArgs.steps as Array<Record<string, unknown>>) : [];
			const stepDelay = Number(process.env.FAKE_CUA_STEP_DELAY_MS ?? "0");
			const stepResults: Array<Record<string, unknown>> = [];
			for (let i = 0; i < steps.length; i++) {
				if (stepDelay > 0) {
					await new Promise((r) => setTimeout(r, stepDelay));
				}
				const step = steps[i]!;
				const subTool = typeof step.tool === "string" ? step.tool : Object.keys(step)[0]!;
				const subArgs =
					typeof step.tool === "string"
						? ((step.args as Record<string, unknown>) ?? {})
						: ((step[subTool] as Record<string, unknown>) ?? {});
				const mergedArgs = {
					...(toolArgs.pid !== undefined ? { pid: toolArgs.pid } : {}),
					...(toolArgs.window_id !== undefined ? { window_id: toolArgs.window_id } : {}),
					...subArgs,
				};
				const subRes = await dispatchTool(subTool, mergedArgs);
				if (subRes.isError) {
					stepResults.push({ step: i + 1, tool: subTool, status: "failed", error: subRes });
					return textResult(`Step ${i + 1} (${subTool}) failed.`, { steps: stepResults }, true);
				}
				stepResults.push({ step: i + 1, tool: subTool, status: "ok" });
			}
			return textResult(`Executed ${stepResults.length} step(s).`, {
				steps: stepResults,
				...(toolArgs.observe ? { observe_diff: '~ [1] statictext value="42"' } : {}),
			});
		}

		if (name === "run_script") {
			const script = String(toolArgs.script ?? "");
			const launchMatch = /cua\.launch\(\s*["']([^"']+)["']\s*\)/.exec(script);
			if (launchMatch && !isAppAuthorized(launchMatch[1]!)) {
				return deniedResult(`launch_app bundle_id '${launchMatch[1]}' is outside the capability manifest`);
			}
			logCall({ tool: name, args: toolArgs });
			return textResult('Script completed: {"ok":true}', {
				ok: true,
				result: { ok: true },
				calls: [{ call: 1, op: "click", ok: true }],
			});
		}

		if (name === "get_guide") {
			logCall({ tool: name, args: toolArgs });
			return textResult(`Guide topic: ${String(toolArgs.topic ?? "overview")}`, {
				topic: toolArgs.topic ?? "overview",
			});
		}

		// Standard window-targeted actions
		const pid = typeof toolArgs.pid === "number" ? toolArgs.pid : undefined;
		if (!bypassBoundary && permMode === "bounded" && !authorizedAppForPid(pid)) {
			return deniedResult(`pid '${String(pid)}' is outside the capability manifest`);
		}
		logCall({ tool: name, args: toolArgs });
		const effect =
			toolArgs.delivery_mode === "foreground" || name === "verify_state" || name === "set_window_frame"
				? "confirmed"
				: "unverifiable";
		return textResult(`Executed ${name} (${effect}).`, {
			ok: true,
			tool: name,
			effect,
		});
	}

	const cleanup = () => {
		if (!socketPath.startsWith("\\\\.\\pipe\\") && existsSync(socketPath)) {
			try {
				rmSync(socketPath, { force: true });
			} catch {
				// ignore
			}
		}
		if (pidFile && existsSync(pidFile)) {
			try {
				rmSync(pidFile, { force: true });
			} catch {
				// ignore
			}
		}
	};

	const server = createServer((conn) => {
		const rl = createInterface({ input: conn });
		rl.on("line", async (line) => {
			if (!line.trim()) return;
			try {
				const req = JSON.parse(line) as {
					kind: string;
					id?: unknown;
					name?: string;
					arguments?: Record<string, unknown>;
				};
				if (req.kind === "stop") {
					conn.write(`${JSON.stringify({ ok: true })}\n`, () => {
						conn.end();
						server.close(() => {
							cleanup();
							process.exit(0);
						});
					});
					return;
				}
				if (req.kind === "tools/list") {
					conn.write(`${JSON.stringify({ id: req.id, tools: buildToolDefinitions() })}\n`);
					return;
				}
				if (req.kind === "tools/call") {
					const result = await dispatchTool(req.name ?? "", req.arguments ?? {});
					if ("rpcError" in result) {
						conn.write(`${JSON.stringify({ id: req.id, rpcError: result.rpcError })}\n`);
						return;
					}
					conn.write(`${JSON.stringify({ id: req.id, result })}\n`);
				}
			} catch (err) {
				conn.write(`${JSON.stringify({ error: err instanceof Error ? err.message : String(err) })}\n`);
			}
		});
	});

	process.on("SIGTERM", () => {
		cleanup();
		process.exit(0);
	});
	process.on("SIGINT", () => {
		cleanup();
		process.exit(0);
	});

	server.listen(socketPath, () => {
		process.stderr.write(`Fake Cua Driver daemon listening on ${socketPath}\n`);
	});
}

async function runStop(args: readonly string[]): Promise<void> {
	const socketPath = argValue(args, "--socket");
	if (!socketPath) process.exit(2);
	await new Promise<void>((resolve) => {
		const conn = createConnection(socketPath, () => {
			conn.write(`${JSON.stringify({ kind: "stop" })}\n`);
		});
		conn.on("data", () => {
			conn.end();
			resolve();
		});
		conn.on("error", () => resolve());
		setTimeout(() => {
			conn.destroy();
			resolve();
		}, 1_000);
	});
}

async function runMcp(args: readonly string[]): Promise<void> {
	const socketPath = argValue(args, "--socket");
	const embedded = args.includes("--embedded") || process.env.CUA_DRIVER_EMBEDDED === "1";
	if (!socketPath) {
		process.stderr.write("fake-cua-driver mcp: --socket is required\n");
		process.exit(2);
	}
	if (!embedded) {
		process.stderr.write("fake-cua-driver mcp: expected --embedded in managed neko mode\n");
		process.exit(2);
	}

	const conn = await new Promise<ReturnType<typeof createConnection>>((resolve, reject) => {
		const c = createConnection(socketPath, () => resolve(c));
		c.once("error", reject);
	}).catch((err) => {
		process.stderr.write(`fake-cua-driver mcp: failed to connect to ${socketPath}: ${err.message}\n`);
		process.exit(1);
	});

	const pending = new Map<unknown, (payload: Record<string, unknown>) => void>();
	const daemonRl = createInterface({ input: conn });
	daemonRl.on("line", (line) => {
		if (!line.trim()) return;
		const parsed = JSON.parse(line) as Record<string, unknown>;
		const resolver = pending.get(parsed.id);
		if (resolver) {
			pending.delete(parsed.id);
			resolver(parsed);
		}
	});
	conn.on("close", () => process.exit(0));

	const stdinRl = createInterface({ input: process.stdin });
	stdinRl.on("line", (line) => {
		if (!line.trim()) return;
		const msg = JSON.parse(line) as {
			id?: unknown;
			method?: string;
			params?: { name?: string; arguments?: Record<string, unknown> };
		};
		if (msg.method === "initialize") {
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						protocolVersion: "2024-11-05",
						capabilities: { tools: {} },
						serverInfo: { name: "fake-cua-driver", version: process.env.FAKE_CUA_VERSION ?? "0.73.7" },
						instructions: "fake cua-driver instructions",
					},
				})}\n`,
			);
			return;
		}
		if (msg.method === "notifications/initialized") {
			return;
		}
		if (msg.method === "tools/list") {
			pending.set(msg.id, (resp) => {
				process.stdout.write(
					`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: resp.tools ?? [] } })}\n`,
				);
			});
			conn.write(`${JSON.stringify({ kind: "tools/list", id: msg.id })}\n`);
			return;
		}
		if (msg.method === "tools/call") {
			pending.set(msg.id, (resp) => {
				if (resp.rpcError) {
					process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: resp.rpcError })}\n`);
					return;
				}
				process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: resp.result })}\n`);
			});
			conn.write(
				`${JSON.stringify({
					kind: "tools/call",
					id: msg.id,
					name: msg.params?.name,
					arguments: msg.params?.arguments ?? {},
				})}\n`,
			);
			return;
		}
		if (msg.id !== undefined) {
			process.stdout.write(
				`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } })}\n`,
			);
		}
	});
	stdinRl.on("close", () => {
		conn.end();
		process.exit(0);
	});
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const sub = args[0];
	const version = process.env.FAKE_CUA_VERSION ?? "0.73.7";

	if (sub === "--version" || sub === "-V") {
		process.stdout.write(`cua-driver ${version}\n`);
		return;
	}
	if (sub === "check-update") {
		const latest = process.env.FAKE_CUA_LATEST_VERSION ?? version;
		const updateAvailable = process.env.FAKE_CUA_UPDATE_AVAILABLE === "1" || latest !== version;
		process.stdout.write(
			`${JSON.stringify({ current_version: version, latest_version: latest, update_available: updateAvailable })}\n`,
		);
		return;
	}
	if (sub === "update") {
		process.stdout.write(`Updated cua-driver to ${process.env.FAKE_CUA_LATEST_VERSION ?? version}\n`);
		return;
	}
	if (sub === "permissions") {
		if (args[1] === "grant") {
			process.stdout.write("Permissions grant guide launched.\n");
			return;
		}
		process.stdout.write(
			`${JSON.stringify({
				accessibility: process.env.FAKE_CUA_ACCESSIBILITY !== "0",
				screen_recording: process.env.FAKE_CUA_SCREEN_RECORDING !== "0",
			})}\n`,
		);
		return;
	}
	if (sub === "doctor" || sub === "test") {
		const ok = process.env.FAKE_CUA_DOCTOR_OK !== "0";
		process.stdout.write(`${JSON.stringify({ ok })}\n`);
		if (!ok) process.exit(1);
		return;
	}
	if (sub === "serve") {
		await runServe(args.slice(1));
		return;
	}
	if (sub === "stop") {
		await runStop(args.slice(1));
		return;
	}
	if (sub === "mcp") {
		await runMcp(args.slice(1));
		return;
	}
	process.stderr.write(`fake-cua-driver: unknown subcommand ${String(sub)}\n`);
	process.exit(64);
}

/** Creates an executable `cua-driver` wrapper in `binDir` pointing to this fixture script. */
export function createFakeCuaDriverBinary(binDir: string): string {
	mkdirSync(binDir, { recursive: true });
	const scriptFile = fileURLToPath(import.meta.url);
	if (process.platform === "win32") {
		const cmdPath = join(binDir, "cua-driver.cmd");
		writeFileSync(
			cmdPath,
			`@echo off\r\n"${process.execPath}" --conditions=neko-source "${scriptFile}" %*\r\n`,
			"utf8",
		);
		return cmdPath;
	}
	const shPath = join(binDir, "cua-driver");
	writeFileSync(
		shPath,
		`#!/bin/sh\nexec "${process.execPath}" --conditions=neko-source "${scriptFile}" "$@"\n`,
		"utf8",
	);
	chmodSync(shPath, 0o755);
	return shPath;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	void main();
}
