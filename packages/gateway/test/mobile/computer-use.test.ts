import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ChatView } from "@neko-harness/core";
import { afterEach, describe, expect, it } from "vitest";
import { removeDirSync } from "../../../../test/temp-dir.ts";
import { systemDriverHost } from "../../../core/src/computer-use/driver.ts";
import { createFakeCuaDriverBinary } from "../../../core/test/fixtures/fake-cua-driver.ts";
import { itemField, mapChatItem, mapStatus } from "../../src/mobile/projection.ts";
import { eventually, type MobileHarness, rpcError, startMobileHarness } from "./harness.ts";

const dirs: string[] = [];
let harness: MobileHarness | undefined;

function makeTempDir(prefix = "neko-mob-cua-"): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	dirs.push(dir);
	return dir;
}

afterEach(async () => {
	await harness?.close();
	harness = undefined;
	for (const dir of dirs.splice(0)) removeDirSync(dir);
});

describe("mobile computer-use boundary pruning", () => {
	it("projects historical cua__* tools as normal tool items and strips host recording/driver paths", () => {
		const rawTool = {
			type: "tool" as const,
			key: "cua-1",
			callId: "call-1",
			name: "cua__stop_recording",
			summary: "stop_recording /Users/alice/.neko/computer-use/recordings/1-1234",
			detail: '{"output_dir":"/Users/alice/.neko/computer-use/recordings/1-1234"}',
			phase: "done" as const,
			isError: false,
			output: null,
			result:
				"Saved recording to /Users/John Smith/.neko/computer-use/recordings/1-1234/session.mp4 via /Applications/CuaDriver.app/Contents/MacOS/cua-driver and C:\\Users\\John Smith\\AppData\\Local\\Programs\\Cua\\cua-driver\\bin\\cua-driver.exe",
			durationMs: 42,
			note: null,
			diff: null,
			diffAdded: null,
			diffRemoved: null,
			cua: {
				tool: "stop_recording",
				appName: "Calculator",
				recordingDir: "/Users/alice/.neko/computer-use/recordings/1-1234",
			},
		};

		const mapped = mapChatItem(rawTool, { sessionId: "1" });
		expect(mapped.type).toBe("tool");
		const tool = mapped.tool as Record<string, unknown>;
		expect(tool.name).toBe("cua__stop_recording");
		expect("cua" in tool).toBe(false);
		expect(String(tool.summary)).not.toContain("/Users/alice/.neko/computer-use/recordings/1-1234");
		expect(String(tool.detail)).not.toContain("/Users/alice/.neko/computer-use/recordings/1-1234");
		expect(String(tool.result)).not.toContain("/Users/John Smith/.neko/computer-use/recordings/1-1234");
		expect(String(tool.result)).not.toContain("/Applications/CuaDriver.app");
		expect(String(tool.result)).not.toContain("C:\\Users\\John Smith");
		expect(itemField(rawTool, "tool.result")).toBe(tool.result);

		const view = {
			model: "faux/faux-1",
			agent: { model: null, thinkingLevel: null },
			cwd: "/work",
			busy: false,
			status: null,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
			items: [rawTool],
			streaming: null,
			computerUse: {
				available: true,
				holdingControl: true,
				appName: "Calculator",
				recordingActive: true,
				recordingDir: "/Users/alice/.neko/computer-use/recordings/1-1234",
			},
			approvals: [
				{
					id: 1,
					version: "v1",
					childId: 0,
					delegationTaskId: 0,
					callId: "c1",
					command: "launch_app",
					cwd: "/work",
					timeout: null,
					status: "pending" as const,
					createdAt: 1,
					decidedAt: null,
					scope: "main" as const,
					subagentRole: null,
					subagentTitle: null,
					viaCodemode: false,
					toolName: "cua__launch_app",
					targetSummary: "Calculator",
					preview: {
						kind: "computer_app" as const,
						appId: "com.apple.calculator",
						displayId: "com.apple.calculator",
						appName: "Calculator",
						sensitive: false,
					},
					canonicalDigest: "d1",
					risk: [],
					suggestedRule: null,
					decisionScope: null,
					decisionRule: null,
					reason: null,
				},
			],
		} as ChatView;
		const status = mapStatus(view);
		expect("computerUse" in status).toBe(false);
		expect(status.approvalCount).toBe(0);
	});

	it.skipIf(process.platform === "win32")(
		"omits computer_app approvals from mobile approvals.list and rejects approvals.decide on them",
		async () => {
			const dir = makeTempDir();
			const exe = createFakeCuaDriverBinary(join(dir, "bin"));
			const base = systemDriverHost();
			const host = {
				...base,
				platform: "darwin" as const,
				exists: (p: string) => p === exe || p === "/Applications/CuaDriver.app" || base.exists(p),
			};

			harness = await startMobileHarness({
				computerUse: {
					driverPath: exe,
					socketDir: dir,
					host,
				},
			});

			const desktop = await harness.desktop();
			await desktop.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });

			const device = await harness.pair();
			const phone = await harness.connect(device);
			const sessionId = String(harness.gateway.runtime.root.id);
			const attached = await phone.call<{ subscriptionId: string; snapshot: { approvalCount: number } }>(
				"chat.attach",
				{
					sessionId,
				},
			);
			const chat = await desktop.attach(sessionId);

			harness.faux.setResponses([
				fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxToolCall("cua__launch_app", { bundle_id: "com.apple.calculator" })], {
					stopReason: "toolUse",
				}),
				fauxAssistantMessage("done"),
			]);

			await chat.submit({ content: "Open Calculator" });

			await eventually(
				() =>
					Boolean(chat.view.value.approvals?.find((a) => a.status === "pending" && a.preview.kind === "computer_app")),
				"computer_app pending approval on desktop",
			);
			const pending = chat.view.value.approvals!.find(
				(a) => a.status === "pending" && a.preview.kind === "computer_app",
			)!;

			// Mobile does NOT see the computer_app approval in approvals.list OR awaitingApproval in sessions.list
			const list = await phone.call<{ approvals: unknown[] }>("approvals.list", {
				subscriptionId: attached.subscriptionId,
			});
			expect(list.approvals).toEqual([]);
			const workspaces = await harness.gateway.runtime.listWorkspaces();
			const sessionsRes = await phone.call<{ sessions: Array<{ id: string; awaitingApproval?: boolean }> }>(
				"sessions.list",
				{ workspace: workspaces[0]!.path },
			);
			const listed = sessionsRes.sessions.find((s) => s.id === sessionId);
			expect(listed?.awaitingApproval).toBe(false);

			// Mobile cannot decide the computer_app approval even if it guesses the id & version
			const err = await rpcError(
				phone.call("approvals.decide", {
					subscriptionId: attached.subscriptionId,
					taskId: 0,
					id: pending.id,
					version: pending.version,
					decision: "allow",
				}),
			);
			expect(err).toBe("rejected");

			// Desktop can still deny it cleanly so the session finishes
			await chat.decideApproval({ id: pending.id, version: pending.version, decision: "deny" });
			await eventually(() => chat.view.value.busy === false, "session idle");
		},
		30_000,
	);
});
