import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	defineExtension,
	type Extension,
	section,
	type ToolExecutionApi,
	type ToolNamespace,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
import { type CallToolResult, createMcpResultSchema, normalizeMcpInputSchema } from "@earendil-works/pi-mcp";
import { agentInPlanMode } from "../agent-change.ts";
import { CODEMODE_NAME } from "../codemode-mode.ts";
import { formatMcpCallResult } from "../mcp-result.ts";
import { createMcpOutputSaver } from "../mcp-tools.ts";
import { blockedMcpTool } from "../plan.ts";
import { PlanDoc } from "../plan-doc.ts";
import { SubagentDoc } from "../subagents.ts";
import type { ComputerUseController } from "./control.ts";
import { launchWindowsDesktop, windowsFromStructured } from "./launch-handoff.ts";
import { curatedCuaToolSpec } from "./tool-schemas.ts";
import {
	activeComputerUseDriverTools,
	COMPUTER_USE_BASE_TOOLS,
	COMPUTER_USE_EXTENSION_NAME,
	COMPUTER_USE_LIMITS,
	COMPUTER_USE_NAMESPACE,
	type ComputerUseDriverToolName,
	cuaRegisteredToolName,
	driverLaunchAppTarget,
	extractLaunchAppRawId,
	isRunScriptAllowed,
	isWindowsAumid,
} from "./types.ts";

export type ComputerUseAuthGuard = (
	toolName: string,
	args: Record<string, unknown>,
	api: ToolExecutionApi,
	context: Context,
) => Promise<void>;

const ALLOWED_STEP_TOOLS = new Set<string>([
	"click",
	"double_click",
	"right_click",
	"set_value",
	"type_text",
	"press_key",
	"hotkey",
	"scroll",
	"drag",
	"move_cursor",
]);

function rewriteDriverRefusalText(rawText: string, driverTool: string): string {
	let text = rawText.replace(
		/\s*Hint:\s*This session's permission rules, or the user, refused the call\.[\s\S]*$/i,
		"",
	);
	if (/outside the capability manifest|bounded_resource_outside_manifest/i.test(rawText)) {
		text +=
			"\n[Neko Computer Use] The driver refused this target or capability. Stop and report the limitation. Do not relaunch or bypass it with shell commands, screenshots or other automation.";
	} else if (/stale_element_token|stale_revision|window_id_not_found/i.test(rawText)) {
		text += `\n[Neko Computer Use] Element handle or window state for ${driverTool} is stale; call cua__get_window_state (or cua__list_windows) to refresh before acting.`;
	}
	return text;
}

function annotateDriverResult(
	result: CallToolResult,
	driverTool: string,
): {
	readonly cleaned: CallToolResult;
	readonly effect: string | null;
} {
	const sc = (result.structuredContent as Record<string, unknown> | undefined) ?? undefined;
	const effect = typeof sc?.effect === "string" ? sc.effect : null;
	const content = (result.content ?? []).map((block) => {
		if (block.type !== "text" || typeof block.text !== "string") return block;
		let text = result.isError ? rewriteDriverRefusalText(block.text, driverTool) : block.text;
		if (!result.isError && (effect === "unverifiable" || effect === "suspected_noop")) {
			const note =
				effect === "suspected_noop"
					? '[Effect suspected no-op by driver — re-read with cua__get_window_state({since:"latest"}) or retry with pixel coordinates / foreground delivery if enabled.]'
					: '[Effect unverified by driver — re-read with cua__get_window_state({since:"latest"}) or cua__verify_state to confirm.]';
			if (!text.includes("Effect unverified") && !text.includes("Effect suspected")) {
				text = `${text}\n${note}`;
			}
		}
		return { ...block, text };
	});
	return {
		cleaned: { ...result, content },
		effect,
	};
}

// Batch steps have an open schema. Apply the same Windows constraints before dispatching either form.
export function adaptWindowsAction(tool: string, args: Record<string, unknown>): void {
	if (tool === "move_cursor") {
		throw new Error(
			"Windows move_cursor only animates an overlay. Inspect the authorized window with get_window_state instead.",
		);
	}
	if (tool === "scroll") {
		if (args.by !== undefined && args.by !== "line" && args.by !== "page")
			throw new Error("Windows scroll by must be line or page.");
		if (
			typeof args.direction !== "string" ||
			!["up", "down", "left", "right"].includes(args.direction) ||
			"delta_x" in args ||
			"delta_y" in args
		) {
			throw new Error("Windows scroll requires direction (up, down, left or right) and optional amount.");
		}
		const amount = args.amount;
		if (
			amount !== undefined &&
			(typeof amount !== "number" || !Number.isInteger(amount) || amount < 1 || amount > 50)
		) {
			throw new Error("Windows scroll amount must be an integer from 1 to 50.");
		}
	}
	if (["scroll", "type_text"].includes(tool) && ("from_zoom" in args || "modifiers" in args || "modifier" in args)) {
		throw new Error("Windows scroll and type_text require window coordinates or an element token without modifiers.");
	}
	if (tool === "type_text") {
		if ("clear_first" in args)
			throw new Error(
				"Windows type_text does not clear fields. Use set_value on an editable element to replace its value.",
			);
		const delay = args.delay_ms;
		if (delay !== undefined && (typeof delay !== "number" || !Number.isInteger(delay) || delay < 0 || delay > 200)) {
			throw new Error("Windows type_text delay_ms must be an integer from 0 to 200.");
		}
	}
	if (tool === "double_click" && ("modifier" in args || "modifiers" in args))
		throw new Error("Windows double_click ignores modifiers.");
	if (["click", "right_click", "drag"].includes(tool) && args.modifiers !== undefined) {
		args.modifier = args.modifiers;
		delete args.modifiers;
	}
}

function rejectForbiddenTargetFields(args: Record<string, unknown>, allowForeground: boolean): void {
	if (args.scope === "desktop") {
		throw new Error("Desktop-wide scope is disabled in Neko Computer Use; target an authorized application window.");
	}
	if (args.target && typeof args.target === "object" && (args.target as { kind?: unknown }).kind === "desktop") {
		throw new Error("Desktop-wide target is disabled in Neko Computer Use; target an authorized application window.");
	}
	if ("screenshot_out_file" in args && args.screenshot_out_file !== undefined) {
		throw new Error("screenshot_out_file is not permitted; screenshots are returned inline when supported.");
	}
	if (!allowForeground) {
		if (args.delivery_mode === "foreground" || args.foreground_fallback === true) {
			throw new Error("Foreground delivery is currently disabled in Computer Use settings (/settings/computer-use).");
		}
	}
}

export function createComputerUseExtension(options: {
	readonly controller: ComputerUseController;
	readonly modelSupportsImages: (api: ToolExecutionApi, context: Context) => Promise<boolean>;
	readonly assertAuthorized?: ComputerUseAuthGuard;
}): Extension {
	const { controller, modelSupportsImages, assertAuthorized } = options;
	if (!controller.isToolNamespaceEnabled) {
		return defineExtension({ name: COMPUTER_USE_EXTENSION_NAME });
	}

	const namespace: ToolNamespace = {
		name: COMPUTER_USE_NAMESPACE,
		description:
			"Experimental native GUI desktop automation: inspect windows, click/type/drag in the background, batch steps with run_steps, or script flows with run_script inside user-authorized apps.",
	};

	const activeTools = activeComputerUseDriverTools(controller.capabilities, controller.hostPlatform);
	const tools: ToolRegistration[] = activeTools.map((driverTool) =>
		buildToolRegistration(driverTool, namespace, controller, modelSupportsImages, assertAuthorized),
	);

	const namespaceSection = section("computer_use", (input) => {
		if (agentInPlanMode(input.agent)) return undefined;
		if (input.agent.extensions.some((ext) => ext.name === CODEMODE_NAME)) return undefined;
		return [
			"Managed desktop-control namespace whose tools are deferred (not declared upfront). Use `tool_search` (for example query `cua`) to load matching `cua__*` tools before calling them:",
			`- ${COMPUTER_USE_NAMESPACE} (tool_search): ${namespace.description}`,
		].join("\n");
	});

	return defineExtension({
		name: COMPUTER_USE_EXTENSION_NAME,
		tools,
		namespaces: [namespace],
		sections: [namespaceSection],
	});
}

function buildToolRegistration(
	driverTool: ComputerUseDriverToolName,
	namespace: ToolNamespace,
	controller: ComputerUseController,
	modelSupportsImages: (api: ToolExecutionApi, context: Context) => Promise<boolean>,
	assertAuthorized?: ComputerUseAuthGuard,
): ToolRegistration {
	const spec = curatedCuaToolSpec(driverTool, controller.hostPlatform);
	const registeredName = cuaRegisteredToolName(driverTool);

	return {
		name: registeredName,
		namespace,
		description: spec.description,
		parameters: normalizeMcpInputSchema(spec.inputSchema),
		structuredOutputSchema:
			driverTool === "list_apps"
				? {
						type: "object",
						properties: {
							apps: { type: "array", items: { type: "object" } },
							totalMatched: { type: "integer" },
							omittedCount: { type: "integer" },
						},
						required: ["apps", "totalMatched", "omittedCount"],
					}
				: createMcpResultSchema(undefined),
		deferred: true,
		replay: "unsafe",
		async execute(rawArgs, api, context) {
			// 1. Subagent & Plan-mode hard guardrails (even for read-only list_apps / get_window_state!)
			if (await api.snapshot(SubagentDoc, api.conversationId, context)) {
				throw new Error("Computer Use tools are only available to the main agent.");
			}
			if ((await api.snapshot(PlanDoc, api.conversationId, context))?.mode === "plan") {
				throw new Error(blockedMcpTool(registeredName));
			}

			// 2. Enabled + Platform + Driver Readiness
			const { platform, executablePath } = controller.assertSupportedAndExecutable();
			const args = { ...((rawArgs as Record<string, unknown> | undefined) ?? {}) };
			const caps = controller.capabilities;
			rejectForbiddenTargetFields(args, caps.allowForeground);
			if (platform === "win32") adaptWindowsAction(driverTool, args);

			// 3. Sub-capability enforcement
			if (
				!caps.allowForeground &&
				(driverTool === "bring_to_front" || (platform === "win32" && driverTool === "invoke_menu"))
			) {
				throw new Error(`Foreground activation (${registeredName}) is disabled in /settings/computer-use.`);
			}
			if ((driverTool === "clipboard_read" || driverTool === "clipboard_write") && !caps.allowClipboard) {
				throw new Error("Clipboard access is disabled in /settings/computer-use.");
			}
			if (
				(driverTool === "start_recording" || driverTool === "stop_recording" || driverTool === "get_recording_state") &&
				!caps.allowRecording
			) {
				throw new Error("Session recording is disabled in /settings/computer-use.");
			}
			if (driverTool === "run_script" && !isRunScriptAllowed(caps)) {
				throw new Error(
					!caps.allowForeground
						? "cua__run_script is disabled while foreground control is off (to enforce background-only delivery); use cua__run_steps instead."
						: "cua__run_script is disabled while screen recording is enabled (to prevent desktop-wide input); use cua__run_steps instead.",
				);
			}

			// 4. `list_apps` runs against the short-lived catalog runtime (requires no app authorization or control lock)
			if (driverTool === "list_apps") {
				const catalogRes = await controller.listCatalogApps(
					api.conversationId,
					{
						...(typeof args.query === "string" ? { query: args.query } : {}),
						...(typeof args.limit === "number" ? { limit: args.limit } : {}),
						...(context.abortSignal ? { signal: context.abortSignal } : {}),
					},
					context,
				);
				const lines = catalogRes.apps.map(
					(app) =>
						`- ${app.name} [${platform === "win32" && isWindowsAumid(app.displayId) ? "aumid: " : ""}${app.displayId}] (${app.running ? "running" : "installed"}, auth: ${app.authStatus})`,
				);
				if (catalogRes.omittedCount > 0) {
					lines.push(`(${catalogRes.omittedCount} more matching applications omitted; narrow with query.)`);
				}
				const summary = lines.length > 0 ? lines.join("\n") : "No matching applications found.";
				return {
					output: [{ type: "text", text: summary }],
					structuredOutput: catalogRes as unknown as JsonValue,
					isError: false,
					details: {
						cua: {
							tool: driverTool,
							totalMatched: catalogRes.totalMatched,
							omittedCount: catalogRes.omittedCount,
						},
					},
				};
			}

			// 5. `launch_app`: normalize app id, check forbidden/denied, run per-app authorization guardrail, acquire control
			if (driverTool === "launch_app") {
				const rawId = extractLaunchAppRawId(platform, args);
				if (!rawId) {
					throw new Error(
						platform === "darwin"
							? 'cua__launch_app on macOS requires a non-empty "bundle_id" (use cua__list_apps to discover it).'
							: 'Windows requires exactly one absolute .exe "executable" or Store "aumid" from cua__list_apps. A package family name alone is not a path.',
					);
				}
				if (rawId.length > COMPUTER_USE_LIMITS.maxAppIdChars) {
					throw new Error(
						`cua__launch_app application identifier must be at most ${COMPUTER_USE_LIMITS.maxAppIdChars} characters.`,
					);
				}

				// Reject other-session control BEFORE parking an approval prompt so a second session fails immediately
				controller.assertCanUseControl(api.conversationId);

				const { normalizedId, securityClass } = controller.classifyApp(
					rawId,
					typeof args.app_name === "string" ? args.app_name : undefined,
				);
				if (securityClass === "forbidden") {
					throw new Error(`Application "${rawId}" cannot be controlled by Neko Computer Use.`);
				}
				if (controller.isAppDeniedInRun(api.conversationId, normalizedId)) {
					throw new Error(`User already denied access to "${rawId}" during this run. Do not retry or bypass via bash.`);
				}

				if (assertAuthorized) {
					await assertAuthorized(registeredName, args, api, context);
				}

				const authorizedApps = await controller.effectiveAuthorizedApps(api.conversationId, context);
				if (!authorizedApps.has(normalizedId)) {
					throw new Error(`Application "${rawId}" is not authorized.`);
				}
				const packaged = platform === "win32" && isWindowsAumid(rawId);
				const launchId = packaged ? await controller.preparePackage(rawId, context.abortSignal) : rawId;
				controller.recordAppDisplayId(normalizedId, launchId);
				const suppliedName =
					typeof args.app_name === "string" ? args.app_name.trim().slice(0, COMPUTER_USE_LIMITS.maxAppNameChars) : "";
				const appName =
					controller.lookupKnownAppName(normalizedId) || authorizedApps.get(normalizedId) || suppliedName || rawId;

				controller.acquireControl(api.conversationId, { appId: normalizedId, appName });
				const handle = await controller.runtimeManager.ensureControlRuntime({
					executablePath,
					platform,
					capabilities: caps,
					allowedAppIds: controller.manifestAllowedApps(authorizedApps.keys()),
					recordingRootDir: controller.effectiveRecordingDir,
				});

				const forwardArgs: Record<string, unknown> = driverLaunchAppTarget(platform, launchId);
				if (Array.isArray(args.urls)) forwardArgs.urls = args.urls;
				if (typeof args.creates_new_application_instance === "boolean") {
					forwardArgs.creates_new_application_instance = args.creates_new_application_instance;
				}
				if (Array.isArray(args.additional_arguments)) {
					forwardArgs.additional_arguments = args.additional_arguments;
				}

				if (platform === "win32" && !packaged) {
					const { result, owners } = await launchWindowsDesktop(
						handle,
						controller.catalog,
						authorizedApps,
						rawId,
						forwardArgs,
						context.abortSignal,
					);
					for (const owner of owners) {
						controller.registerLaunchedApp(
							normalizedId,
							appName,
							owner.pid,
							owner.windows.map((w) => w.window_id),
						);
					}
					return formatCuaResult(driverTool, result, { appName, appId: normalizedId }, api, context);
				}
				const result = await handle.callTool("launch_app", forwardArgs, {
					...(context.abortSignal ? { signal: context.abortSignal } : {}),
				});
				const sc = result.structuredContent as Record<string, unknown> | undefined;
				if (
					packaged &&
					!result.isError &&
					(typeof sc?.pid !== "number" || !Number.isSafeInteger(sc.pid) || sc.pid <= 0)
				) {
					throw new Error("Store activation returned no valid process. Stop; do not retry with shell automation.");
				}
				if (!result.isError && typeof sc?.pid === "number") {
					if (platform === "darwin" && typeof sc.bundle_id === "string" && sc.bundle_id.trim()) {
						controller.recordAppDisplayId(normalizedId, sc.bundle_id);
					}
					const ids = windowsFromStructured(sc).map((w) => w.window_id);
					if (packaged) {
						if (!ids.length || sc.bundle_id !== launchId) {
							throw new Error(
								"No verified Store window was returned. Stop; do not relaunch or automate the shared host.",
							);
						}
						result.content.push({
							type: "text",
							text: `Store app: use cua__get_window_state with window_id ${ids.join(", ")}. Do not enumerate the shared host PID.`,
						});
					}
					controller.registerLaunchedApp(normalizedId, appName, sc.pid, ids);
				}
				return formatCuaResult(driverTool, result, { appName, appId: normalizedId }, api, context);
			}

			// 6. All other tools require non-conflicting control & current authorized app set
			controller.assertCanUseControl(api.conversationId);
			const authorizedApps = await controller.effectiveAuthorizedApps(api.conversationId, context);

			// `get_guide` is read-only bundled documentation
			if (driverTool === "get_guide") {
				const handle = await controller.runtimeManager.ensureControlRuntime({
					executablePath,
					platform,
					capabilities: caps,
					allowedAppIds: controller.manifestAllowedApps(authorizedApps.keys()),
					recordingRootDir: controller.effectiveRecordingDir,
				});
				const result = await handle.callTool("get_guide", typeof args.topic === "string" ? { topic: args.topic } : {}, {
					...(context.abortSignal ? { signal: context.abortSignal } : {}),
				});
				return formatCuaResult(driverTool, result, {}, api, context);
			}

			// Recording tools: override `output_dir` into Neko-managed recordings folder
			if (driverTool === "start_recording" || driverTool === "stop_recording" || driverTool === "get_recording_state") {
				controller.acquireControl(api.conversationId);
				let recordingDir: string | undefined;
				const forwardArgs: Record<string, unknown> = {};
				if (driverTool === "start_recording") {
					// Allocate canonical directory BEFORE ensureControlRuntime so Capability Manifest v3
					// authorizes the exact path in resources.files.write.
					recordingDir = await controller.allocateRecordingDir(api.conversationId);
					forwardArgs.output_dir = recordingDir;
					if (typeof args.record_video === "boolean") forwardArgs.record_video = args.record_video;
					if (typeof args.include_accessibility_tree === "boolean") {
						forwardArgs.include_accessibility_tree = args.include_accessibility_tree;
					}
					if (Array.isArray(args.redact_values)) forwardArgs.redact_values = args.redact_values;
				}
				const handle = await controller.runtimeManager.ensureControlRuntime({
					executablePath,
					platform,
					capabilities: caps,
					allowedAppIds: controller.manifestAllowedApps(authorizedApps.keys()),
					recordingRootDir: controller.effectiveRecordingDir,
				});
				const result = await handle.callTool(driverTool, forwardArgs, {
					...(context.abortSignal ? { signal: context.abortSignal } : {}),
				});
				if (!result.isError) {
					if (driverTool === "start_recording") {
						controller.setRecordingState(api.conversationId, true, recordingDir ?? null);
					} else if (driverTool === "stop_recording") {
						controller.setRecordingState(api.conversationId, false);
					}
				}
				return formatCuaResult(driverTool, result, { ...(recordingDir ? { recordingDir } : {}) }, api, context);
			}

			// Clipboard tools
			if (driverTool === "clipboard_read" || driverTool === "clipboard_write") {
				controller.acquireControl(api.conversationId);
				const handle = await controller.runtimeManager.ensureControlRuntime({
					executablePath,
					platform,
					capabilities: caps,
					allowedAppIds: controller.manifestAllowedApps(authorizedApps.keys()),
					recordingRootDir: controller.effectiveRecordingDir,
				});
				const forwardArgs: Record<string, unknown> =
					driverTool === "clipboard_read"
						? { ...(typeof args.include_text === "boolean" ? { include_text: args.include_text } : {}) }
						: { text: String(args.text ?? "") };
				const result = await handle.callTool(driverTool, forwardArgs, {
					...(context.abortSignal ? { signal: context.abortSignal } : {}),
				});
				return formatCuaResult(driverTool, result, {}, api, context);
			}

			// `run_steps`: pre-validate every step BEFORE executing step 1
			if (driverTool === "run_steps") {
				const rawSteps = args.steps;
				if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
					throw new Error('cua__run_steps requires a non-empty "steps" array.');
				}
				if (rawSteps.length > COMPUTER_USE_LIMITS.maxBatchSteps) {
					throw new Error(`cua__run_steps accepts at most ${COMPUTER_USE_LIMITS.maxBatchSteps} steps.`);
				}
				const topTarget = controller.resolveTargetOwnership(args);
				if (
					topTarget.ownershipMismatch ||
					(topTarget.pid !== undefined && (!topTarget.appId || !authorizedApps.has(topTarget.appId)))
				) {
					throw new Error(
						"Batch default target belongs to an unauthorized or mismatched window. Call cua__launch_app or cua__list_windows first.",
					);
				}

				const normalizedSteps: Array<Record<string, unknown>> = [];
				let primaryAppId: string | undefined = topTarget.appId;

				for (let idx = 0; idx < rawSteps.length; idx++) {
					const stepObj = rawSteps[idx];
					if (!stepObj || typeof stepObj !== "object" || Array.isArray(stepObj)) {
						throw new Error(`steps[${idx}] must be an object.`);
					}
					const rec = stepObj as Record<string, unknown>;
					let subTool: string;
					let subArgs: Record<string, unknown>;
					if (typeof rec.tool === "string") {
						subTool = rec.tool;
						subArgs = { ...((rec.args as Record<string, unknown> | undefined) ?? {}) };
					} else {
						const toolKeys = Object.keys(rec).filter((k) => k !== "wait_for" && k !== "expect");
						if (toolKeys.length !== 1) {
							throw new Error(`steps[${idx}] must specify a single action tool.`);
						}
						subTool = toolKeys[0]!;
						subArgs = { ...((rec[subTool] as Record<string, unknown> | undefined) ?? {}) };
					}
					if (!ALLOWED_STEP_TOOLS.has(subTool)) {
						throw new Error(`steps[${idx}] uses unsupported batch tool "${subTool}".`);
					}
					rejectForbiddenTargetFields(subArgs, caps.allowForeground);
					if (platform === "win32") adaptWindowsAction(subTool, subArgs);

					if (typeof subArgs.app === "string" && subArgs.app.trim()) {
						const appCandidate = subArgs.app.trim();
						const { normalizedId } = controller.classifyApp(appCandidate);
						const matchedByName = [...authorizedApps.entries()].find(
							([id, name]) => id === normalizedId || name.toLowerCase() === appCandidate.toLowerCase(),
						);
						if (!matchedByName) {
							throw new Error(
								`steps[${idx}] targets unauthorized application "${appCandidate}". Call cua__launch_app first.`,
							);
						}
						// If pid/window_id/element_token are also supplied alongside `app`, cross-verify ownership too.
						if (
							subArgs.pid !== undefined ||
							subArgs.window_id !== undefined ||
							typeof subArgs.element_token === "string"
						) {
							const stepResolved = controller.resolveTargetOwnership(subArgs);
							if (stepResolved.ownershipMismatch || !stepResolved.appId || stepResolved.appId !== matchedByName[0]) {
								throw new Error(
									`steps[${idx}] specifies pid/window_id/element_token that does not match authorized application "${appCandidate}".`,
								);
							}
						}
						primaryAppId ??= matchedByName[0];
					} else {
						const resolved = controller.resolveTargetOwnership({
							...(topTarget.pid !== undefined ? { pid: topTarget.pid } : {}),
							...(topTarget.windowId !== undefined ? { window_id: topTarget.windowId } : {}),
							...subArgs,
						});
						if (resolved.ownershipMismatch || !resolved.pid || !resolved.appId || !authorizedApps.has(resolved.appId)) {
							throw new Error(`steps[${idx}] targets an unauthorized or unknown window. Call cua__launch_app first.`);
						}
						if (subTool === "move_cursor") {
							delete subArgs.pid;
							delete subArgs.window_id;
							delete subArgs.scope;
							subArgs.target = {
								kind: "window",
								pid: resolved.pid,
								...(resolved.windowId !== undefined ? { window_id: resolved.windowId } : {}),
							};
						} else {
							subArgs.pid = resolved.pid;
							if (resolved.windowId !== undefined) subArgs.window_id = resolved.windowId;
						}
						primaryAppId ??= resolved.appId;
					}

					if (typeof rec.tool === "string") {
						normalizedSteps.push({ ...rec, tool: subTool, args: subArgs });
					} else {
						normalizedSteps.push({ ...rec, [subTool]: subArgs });
					}
				}

				const appName = primaryAppId
					? (authorizedApps.get(primaryAppId) ?? controller.lookupAppName(primaryAppId))
					: null;
				controller.acquireControl(
					api.conversationId,
					primaryAppId && appName ? { appId: primaryAppId, appName } : undefined,
				);
				const handle = await controller.runtimeManager.ensureControlRuntime({
					executablePath,
					platform,
					capabilities: caps,
					allowedAppIds: controller.manifestAllowedApps(authorizedApps.keys()),
					recordingRootDir: controller.effectiveRecordingDir,
				});

				const forwardArgs: Record<string, unknown> = {
					...args,
					...(topTarget.pid !== undefined ? { pid: topTarget.pid } : {}),
					...(topTarget.windowId !== undefined ? { window_id: topTarget.windowId } : {}),
					steps: normalizedSteps,
				};
				const supportsImg = await modelSupportsImages(api, context);
				if (forwardArgs.observe && typeof forwardArgs.observe === "object") {
					const obs = { ...(forwardArgs.observe as Record<string, unknown>) };
					if (!supportsImg) obs.include_screenshot = false;
					forwardArgs.observe = obs;
				}

				const result = await handle.callTool("run_steps", forwardArgs, {
					...(context.abortSignal ? { signal: context.abortSignal } : {}),
				});
				if (!supportsImg && Array.isArray(result.content)) {
					result.content = result.content.filter((b) => b.type !== "image");
				}
				return formatCuaResult(driverTool, result, { ...(appName ? { appName } : {}) }, api, context);
			}

			// `run_script`: requires at least one authorized app in session; bounded daemon enforces every internal call
			if (driverTool === "run_script") {
				if (authorizedApps.size === 0) {
					throw new Error(
						"Authorize at least one target application with cua__launch_app before calling cua__run_script.",
					);
				}
				controller.acquireControl(api.conversationId);
				const handle = await controller.runtimeManager.ensureControlRuntime({
					executablePath,
					platform,
					capabilities: caps,
					allowedAppIds: controller.manifestAllowedApps(authorizedApps.keys()),
					recordingRootDir: controller.effectiveRecordingDir,
				});
				const result = await handle.callTool(
					"run_script",
					{
						script: String(args.script ?? ""),
						...(typeof args.timeout_ms === "number" ? { timeout_ms: args.timeout_ms } : {}),
						...(typeof args.max_calls === "number" ? { max_calls: args.max_calls } : {}),
					},
					{ ...(context.abortSignal ? { signal: context.abortSignal } : {}) },
				);
				return formatCuaResult(driverTool, result, {}, api, context);
			}

			// 7. Single-window observation / interaction / window-frame / menu tools
			if (!(COMPUTER_USE_BASE_TOOLS as readonly string[]).includes(driverTool) && driverTool !== "bring_to_front") {
				throw new Error(`Unsupported Computer Use tool "${driverTool}".`);
			}

			const target = controller.resolveTargetOwnership(args);
			if (target.ownershipMismatch || !target.pid || !target.appId || !authorizedApps.has(target.appId)) {
				const hint =
					platform === "win32"
						? "Use the window_id returned by cua__launch_app, not a shared Store host pid."
						: "Use the window_id from cua__launch_app or refresh with cua__list_windows for an authorized pid.";
				throw new Error(
					`Unknown or mismatched window_id and pid. ${hint} If already launched, do not relaunch or bypass CUA.`,
				);
			}
			if (driverTool !== "list_windows" && target.windowId === undefined && typeof args.element_token !== "string") {
				throw new Error(
					`"${registeredName}" requires a valid "window_id" (or "element_token") from an authorized window.`,
				);
			}

			const appName = authorizedApps.get(target.appId) ?? controller.lookupAppName(target.appId);
			controller.acquireControl(api.conversationId, { appId: target.appId, appName });
			const handle = await controller.runtimeManager.ensureControlRuntime({
				executablePath,
				platform,
				capabilities: caps,
				allowedAppIds: controller.manifestAllowedApps(authorizedApps.keys()),
				recordingRootDir: controller.effectiveRecordingDir,
			});

			const forwardArgs: Record<string, unknown> =
				driverTool === "move_cursor"
					? {
							...args,
							target: {
								kind: "window",
								pid: target.pid,
								...(target.windowId !== undefined ? { window_id: target.windowId } : {}),
							},
						}
					: {
							...args,
							pid: target.pid,
							...(target.windowId !== undefined ? { window_id: target.windowId } : {}),
						};
			if (driverTool === "move_cursor") {
				delete forwardArgs.pid;
				delete forwardArgs.window_id;
				delete forwardArgs.scope;
			}

			const supportsImg =
				driverTool === "get_window_state" || driverTool === "zoom" ? await modelSupportsImages(api, context) : false;

			if (driverTool === "get_window_state") {
				if (!supportsImg) {
					forwardArgs.include_screenshot = false;
				} else if (forwardArgs.include_screenshot !== false) {
					forwardArgs.screenshot_format ??= "jpeg";
					forwardArgs.max_image_dimension ??= COMPUTER_USE_LIMITS.maxScreenshotDimension;
					forwardArgs.screenshot_quality ??= COMPUTER_USE_LIMITS.screenshotQuality;
				}
			} else if (driverTool === "zoom" && !supportsImg) {
				throw new Error(
					"cua__zoom captures an image region, which the active text-only model cannot view. Use cua__get_window_state with query filtering instead.",
				);
			}

			const result = await handle.callTool(driverTool, forwardArgs, {
				...(context.abortSignal ? { signal: context.abortSignal } : {}),
			});

			const sc = result.structuredContent as Record<string, unknown> | undefined;
			if (!result.isError) {
				if (driverTool === "list_windows") {
					controller.registerWindowsForPid(
						target.pid,
						windowsFromStructured(sc).map((w) => w.window_id),
					);
				} else if (
					driverTool === "get_window_state" &&
					typeof sc?.snapshot_id === "string" &&
					target.windowId !== undefined
				) {
					controller.registerSnapshot(sc.snapshot_id, target.pid, target.windowId);
				}
			}

			if (!supportsImg && Array.isArray(result.content)) {
				result.content = result.content.filter((b) => b.type !== "image");
			}

			return formatCuaResult(
				driverTool,
				result,
				{
					appName,
					appId: target.appId,
					...(target.windowId !== undefined ? { windowId: target.windowId } : {}),
				},
				api,
				context,
			);
		},
	};
}

async function formatCuaResult(
	driverTool: string,
	rawResult: CallToolResult,
	meta: {
		readonly appName?: string;
		readonly appId?: string;
		readonly windowId?: number;
		readonly recordingDir?: string;
	},
	api: ToolExecutionApi,
	context: Context,
) {
	const { cleaned, effect } = annotateDriverResult(rawResult, driverTool);
	const formatted = await formatMcpCallResult(
		COMPUTER_USE_NAMESPACE,
		driverTool,
		cleaned,
		createMcpOutputSaver(api, context, "neko-cua-"),
	);
	const sc = cleaned.structuredContent as Record<string, unknown> | undefined;
	return {
		output: formatted.output,
		structuredOutput: formatted.structuredOutput as JsonValue,
		isError: formatted.isError,
		details: {
			server: COMPUTER_USE_NAMESPACE,
			tool: driverTool,
			cua: {
				tool: driverTool,
				...(meta.appName ? { appName: meta.appName } : {}),
				...(meta.appId ? { appId: meta.appId } : {}),
				...(meta.windowId !== undefined ? { windowId: meta.windowId } : {}),
				...(effect ? { effect } : {}),
				...(meta.recordingDir ? { recordingDir: meta.recordingDir } : {}),
				...(Array.isArray(sc?.steps) ? { steps: sc.steps } : {}),
				...(Array.isArray(sc?.calls) ? { calls: sc.calls } : {}),
			},
			...(formatted.fullOutputPath ? { fullOutputPath: formatted.fullOutputPath } : {}),
		},
	};
}
