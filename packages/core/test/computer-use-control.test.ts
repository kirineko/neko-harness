import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import type { DriverHost } from "../src/index.ts";
import { createNekoRuntime, type NekoRuntime } from "../src/runtime.ts";
import { createFakeCuaDriverBinary } from "./fixtures/fake-cua-driver.ts";

const model = { provider: "faux", modelId: "faux-1" };
const dirs: string[] = [];

function makeDir(prefix = "neko-cua-ctrl-"): string {
	const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	dirs.push(d);
	return d;
}

afterEach(() => {
	for (const d of dirs.splice(0)) removeDirSync(d);
});

function makeFakeMacHost(exe: string): DriverHost {
	return {
		platform: "darwin",
		env: { ...process.env },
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

async function waitPendingApproval(runtime: NekoRuntime, convId = runtime.conversation.id) {
	for (let i = 0; i < 80; i++) {
		const list = await runtime.approvals.list(convId, runtime.context);
		const pending = list.find((a) => a.status === "pending");
		if (pending) return pending;
		await new Promise((r) => setTimeout(r, 25));
	}
	throw new Error("Timed out waiting for pending computer_app approval");
}

describe.skipIf(process.platform === "win32")(
	"Computer Use per-app authorization guardrail, sensitive apps, and single-controller mutex",
	() => {
		it("prompts for app authorization even under yolo, does not auto-approve on yolo switch, and blocks allow_always on sensitive apps", async () => {
			const dir = makeDir();
			const exe = createFakeCuaDriverBinary(join(dir, "bin"));
			const faux = fauxProvider();
			faux.setResponses([
				// 0. Load cua__* tools via tool_search
				fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
				// 1. Sensitive app: Terminal
				fauxAssistantMessage(
					[fauxToolCall("cua__launch_app", { bundle_id: "com.apple.Terminal", app_name: "Terminal" })],
					{
						stopReason: "toolUse",
					},
				),
				// 2. Forbidden app: neko itself (no prompt!)
				fauxAssistantMessage([fauxToolCall("cua__launch_app", { bundle_id: "com.kirineko.neko-harness" })], {
					stopReason: "toolUse",
				}),
				// 3. Normal app: Calculator -> allow_session, then click without another prompt even under ask!
				fauxAssistantMessage(
					[fauxToolCall("cua__launch_app", { bundle_id: "com.apple.calculator", app_name: "Calculator" })],
					{
						stopReason: "toolUse",
					},
				),
				fauxAssistantMessage([fauxToolCall("cua__click", { window_id: 41001, x: 10, y: 10 })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("completed"),
			]);

			const runtime = await createNekoRuntime({
				storage: "memory",
				providers: [faux.provider],
				model,
				cwd: dir,
				permissionSettings: { defaultMode: "ask" },
				computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
			});

			try {
				await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });

				const sub = await runtime.submit("open apps");
				const answerPromise = runtime.waitAnswer(sub);

				// 1. Terminal triggers sensitive_app approval
				const termApproval = await waitPendingApproval(runtime);
				expect(termApproval.preview.kind).toBe("computer_app");
				expect(termApproval.risk).toContain("sensitive_app");

				// Switching session to yolo MUST NOT auto-approve the pending computer_app approval!
				const modeChange = await runtime.approvals.setSessionMode(runtime.conversation.id, "yolo");
				expect(modeChange.cascadedCount).toBe(0);
				const stillPending = (await runtime.approvals.list(runtime.conversation.id, runtime.context)).find(
					(a) => a.id === termApproval.id,
				);
				expect(stillPending?.status).toBe("pending");

				// Submitting allow_always on sensitive app MUST be rejected and keep it pending
				await expect(
					runtime.approvals.decideApproval(runtime.conversation.id, {
						id: termApproval.id,
						version: termApproval.version,
						decision: "allow_always",
					}),
				).rejects.toThrow(/Sensitive applications/);

				// Deny Terminal
				await runtime.approvals.decideApproval(runtime.conversation.id, {
					id: termApproval.id,
					version: termApproval.version,
					decision: "deny",
				});

				// 2. neko itself is forbidden (no prompt), immediately moves on to 3. Calculator prompt even while mode === "yolo"!
				const calcApproval = await waitPendingApproval(runtime);
				expect(calcApproval.preview.kind === "computer_app" && calcApproval.preview.appId).toBe("com.apple.calculator");
				expect(calcApproval.risk).toEqual([]);

				// Switch back to ask and allow_session for Calculator -> subsequent click needs NO prompt
				await runtime.approvals.setSessionMode(runtime.conversation.id, "ask");
				await runtime.approvals.decideApproval(runtime.conversation.id, {
					id: calcApproval.id,
					version: calcApproval.version,
					decision: "allow_session",
				});

				const ans = await answerPromise;
				expect(ans.status).toBe("done");
				if (ans.status === "done") expect(ans.text).toBe("completed");

				// Verify fork does NOT inherit session-scoped app authorization
				const forked = await runtime.forkConversation(runtime.conversation.id);
				const forkedAuth = await runtime.computerUse.effectiveAuthorizedApps(forked.id, runtime.context);
				expect(forkedAuth.has("com.apple.calculator")).toBe(false);
			} finally {
				await runtime.close();
			}
		}, 20_000);

		it("enforces single-controller mutex across sessions and releases on run end or stopControl", async () => {
			const dir = makeDir();
			const exe = createFakeCuaDriverBinary(join(dir, "bin"));
			const faux = fauxProvider();
			faux.setResponses([fauxAssistantMessage("ok")]);

			const runtime = await createNekoRuntime({
				storage: "memory",
				providers: [faux.provider],
				model,
				cwd: dir,
				computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
			});

			try {
				await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
				const second = await runtime.createConversation();

				// Session 1 acquires control
				runtime.computerUse.acquireControl(runtime.conversation.id, {
					appId: "com.apple.calculator",
					appName: "Calculator",
				});
				expect(runtime.computerUse.state().activeControl?.appName).toBe("Calculator");

				// Session 2 is immediately rejected
				expect(() =>
					runtime.computerUse.acquireControl(second.id, {
						appId: "com.apple.textedit",
						appName: "TextEdit",
					}),
				).toThrow(/Another session is currently controlling the desktop/);

				// stopControl releases control and is idempotent when idle
				await runtime.computerUse.stopControl();
				expect(runtime.computerUse.state().activeControl).toBeNull();
				await runtime.computerUse.stopControl();

				// Now session 2 can acquire control
				runtime.computerUse.acquireControl(second.id, {
					appId: "com.apple.textedit",
					appName: "TextEdit",
				});
				expect(runtime.computerUse.state().activeControl?.appName).toBe("TextEdit");

				// Aborting an unrelated session (session 1) MUST NOT stop session 2's control runtime or release its lock
				await runtime.computerUse.runtimeManager.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: runtime.computerUse.capabilities,
					allowedAppIds: ["com.apple.textedit"],
				});
				expect(runtime.computerUse.runtimeManager.isControlRunning).toBe(true);
				await runtime.computerUse.releaseForConversation(runtime.conversation.id, { terminateDaemon: true });
				expect(runtime.computerUse.state().activeControl?.appName).toBe("TextEdit");
				expect(runtime.computerUse.runtimeManager.isControlRunning).toBe(true);
			} finally {
				await runtime.close();
			}
		}, 15_000);

		it("prefers catalog app name over spoofed model app_name, fails fast when no approval UI is online, and stops active recording on release", async () => {
			const dir = makeDir();
			const exe = createFakeCuaDriverBinary(join(dir, "bin"));
			const faux = fauxProvider({ models: [{ id: "faux-1", name: "Faux 1", input: ["text", "image"] }] });
			const runtime = await createNekoRuntime({
				storage: "memory",
				providers: [faux.provider],
				model: { provider: "faux", modelId: "faux-1" },
				cwd: dir,
				computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
			});

			try {
				await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
				await runtime.computerUse.setCapabilities({ allowRecording: true });
				// Populate catalog names (com.apple.Terminal -> "Terminal")
				await runtime.computerUse.listCatalogApps(runtime.conversation.id);

				// 1. Spoofed app_name ("Calculator") for com.apple.Terminal MUST resolve to known catalog name "Terminal"
				const desc = await runtime.approvals.buildDescriptor(
					"cua__launch_app",
					{ bundle_id: "com.apple.Terminal", app_name: "Calculator" },
					dir,
					dir,
				);
				expect(desc?.kind).toBe("computer_app");
				if (desc?.kind === "computer_app") {
					expect(desc.appName).toBe("Terminal");
					expect(desc.preview.appName).toBe("Terminal");
					expect(desc.securityClass).toBe("sensitive");
				}

				// 2. When no Web/Desktop UI client is available, launch_app fails fast instead of hanging on approval
				runtime.computerUse.setApprovalUiAvailable(() => false);
				faux.setResponses([
					fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
					fauxAssistantMessage([fauxToolCall("cua__launch_app", { bundle_id: "com.apple.TextEdit" })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("could not approve"),
				]);
				const ans = await runtime.waitAnswer(await runtime.submit("open textedit without ui"));
				expect(ans.status).toBe("done");
				expect((await runtime.root.approvals()).filter((a) => a.status === "pending")).toHaveLength(0);

				// 3. Releasing a holder with an active recording calls stop_recording on the control daemon
				runtime.computerUse.setApprovalUiAvailable(() => true);
				await runtime.computerUse.addAlwaysAllowedApp("com.apple.calculator", "Calculator");
				const recDir = await runtime.computerUse.allocateRecordingDir(runtime.conversation.id);
				const handle = await runtime.computerUse.runtimeManager.ensureControlRuntime({
					executablePath: exe,
					platform: "darwin",
					capabilities: runtime.computerUse.capabilities,
					allowedAppIds: ["com.apple.calculator"],
					recordingRootDir: recDir,
				});
				runtime.computerUse.acquireControl(runtime.conversation.id, {
					appId: "com.apple.calculator",
					appName: "Calculator",
				});
				await handle.callTool("start_recording", { output_dir: recDir, record_video: false });
				runtime.computerUse.setRecordingState(runtime.conversation.id, true, recDir);

				await runtime.computerUse.releaseForConversation(runtime.conversation.id, { terminateDaemon: false });
				const stateAfter = await handle.callTool("get_recording_state", {});
				const sc = stateAfter.structuredContent as { enabled?: boolean } | undefined;
				expect(sc?.enabled).toBe(false);
			} finally {
				await runtime.close();
			}
		}, 20_000);

		it("preserves exact-case macOS bundle_id (e.g. com.google.Chrome) in Capability Manifest v3 after approval", async () => {
			const dir = makeDir();
			const exe = createFakeCuaDriverBinary(join(dir, "bin"));
			const faux = fauxProvider({ models: [{ id: "faux-1", name: "Faux 1", input: ["text", "image"] }] });
			faux.setResponses([
				fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall("cua__launch_app", { bundle_id: "com.google.Chrome" })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage([fauxToolCall("cua__list_windows", { pid: 4150 })], { stopReason: "toolUse" }),
				fauxAssistantMessage("chrome windows listed"),
			]);

			const runtime = await createNekoRuntime({
				storage: "memory",
				providers: [faux.provider],
				model,
				cwd: dir,
				computerUse: { driverPath: exe, host: makeFakeMacHost(exe), socketDir: dir },
			});

			try {
				await runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
				const sub = await runtime.submit("list Chrome windows");
				const pending = await waitPendingApproval(runtime);
				expect(pending.preview).toMatchObject({
					kind: "computer_app",
					appId: "com.google.chrome",
					displayId: "com.google.Chrome",
					sensitive: true,
				});
				await runtime.root.decideApproval({
					id: pending.id,
					version: pending.version,
					decision: "allow_session",
				});
				const answer = await runtime.waitAnswer(sub);
				expect(answer.status).toBe("done");

				const entries = (await runtime.conversation.entries({ order: "ascending" }, 500, undefined, runtime.context))
					.items;
				const results = entries.flatMap((e) => e.model ?? []).filter((m) => m.role === "toolResult");
				const launchRes = results.find((r) => r.toolName === "cua__launch_app");
				const listRes = results.find((r) => r.toolName === "cua__list_windows");
				expect(launchRes?.isError).toBe(false);
				expect(listRes?.isError).toBe(false);
			} finally {
				await runtime.close();
			}
		}, 20_000);
	},
);
