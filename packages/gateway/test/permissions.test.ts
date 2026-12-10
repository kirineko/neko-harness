import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { APPLICATION_PROTOCOL } from "@neko-harness/core/application-version";
import { afterEach, describe, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { connectNekoGateway, type NekoGateway, startGateway } from "../src/index.ts";
import { type MobileHarness, rpcError, startMobileHarness } from "./mobile/harness.ts";

async function waitFor(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await predicate()) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(`Timed out waiting for: ${label}`);
}

describe("gateway permissions and unified approvals", () => {
	let tmpDir: string | undefined;
	let gateway: NekoGateway | undefined;
	let mobileHarness: MobileHarness | undefined;

	afterEach(async () => {
		if (mobileHarness) {
			await mobileHarness.close();
			mobileHarness = undefined;
		}
		if (gateway) {
			await gateway.close();
			gateway = undefined;
		}
		if (tmpDir) {
			await rm(tmpDir, { recursive: true, force: true });
			tmpDir = undefined;
		}
	});

	it("publishes NekoPermissions, ChatView.permissions/approvals, awaitingApproval, and cascade wake-up", async () => {
		expect(APPLICATION_PROTOCOL).toBe(17);
		tmpDir = await mkdtemp(join(tmpdir(), "neko-gw-perm-"));
		const workDir = join(tmpDir, "work");
		const { mkdir } = await import("node:fs/promises");
		await mkdir(workDir, { recursive: true });
		await writeFile(join(workDir, "a.txt"), "hello\n", "utf8");
		await writeFile(join(workDir, "b.txt"), "world\n", "utf8");

		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("edit", { path: "a.txt", edits: [{ oldText: "hello", newText: "hi" }] }),
					fauxToolCall("edit", { path: "b.txt", edits: [{ oldText: "world", newText: "neko" }] }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("Both files edited"),
		]);

		gateway = await startGateway({
			storage: "memory",
			storagePath: join(tmpDir, "gateway.sqlite"),
			socketPath: null,
			port: 0,
			cwd: workDir,
			providers: [faux.provider],
			model: { provider: "faux", modelId: "faux-1" },
		});

		const clientA = await connectNekoGateway({ transport: "ws", url: gateway.wsUrl!, serverId: gateway.serverId });
		const clientB = await connectNekoGateway({ transport: "ws", url: gateway.wsUrl!, serverId: gateway.serverId });
		try {
			expect(clientA.permissions.snapshot.value.effective.defaultMode).toBe("yolo");

			await clientA.permissions.setDefaultMode({ mode: "ask" });
			await waitFor(
				() => clientB.permissions.snapshot.value.effective.defaultMode === "ask",
				"clientB sees defaultMode=ask",
			);

			await clientA.permissions.addRule({ list: "deny", rule: "bash(rm -rf *)" });
			await waitFor(
				() => clientB.permissions.snapshot.value.effective.deny.includes("bash(rm -rf *)"),
				"clientB sees deny rule",
			);

			await expect(clientA.permissions.addRule({ list: "allow", rule: "invalid_rule" })).rejects.toThrow();

			const sessionId = String(gateway.runtime.root.id);
			const chatA = await clientA.attach(sessionId);
			await clientB.attach(sessionId);
			await waitFor(() => chatA.view.value?.permissions?.mode === "ask", "session inherits global ask mode");

			await chatA.submit({ content: "Edit both files" });
			await waitFor(
				() => (chatA.view.value?.approvals?.filter((a) => a.status === "pending").length ?? 0) === 2,
				"two pending edit approvals on main ChatView",
			);
			await waitFor(
				() => clientA.directory.snapshot.value.sessions.find((s) => s.id === sessionId)?.awaitingApproval === true,
				"directory awaitingApproval=true",
			);

			const pending = chatA.view.value!.approvals!.filter((a) => a.status === "pending");
			expect(pending[0]!.scope).toBe("main");
			expect(pending[0]!.toolName).toBe("edit");
			expect(pending[0]!.preview.kind).toBe("edit");
			expect(pending[0]!.suggestedRule).toBe("edit(workspace)");

			// allow_session on first edit should cascade to wake the second edit too!
			const decided = await chatA.decideApproval({
				id: pending[0]!.id,
				version: pending[0]!.version,
				decision: "allow_session",
			});
			expect(decided.status).toBe("allowed");
			expect(decided.cascadedCount).toBe(1);
			expect(decided.appliedRule).toBe("edit(workspace)");

			await waitFor(() => !chatA.view.value?.busy, "run completes after cascade approval");
			expect(chatA.view.value?.permissions?.sessionRules).toContain("edit(workspace)");
			await waitFor(
				() => clientA.directory.snapshot.value.sessions.find((s) => s.id === sessionId)?.awaitingApproval === false,
				"directory awaitingApproval=false",
			);

			const cleared = await chatA.clearSessionPermissionRules();
			expect(cleared.sessionRules).toEqual([]);

			const switched = await chatA.setPermissionMode({ mode: "auto-edit" });
			expect(switched.view.mode).toBe("auto-edit");
			expect(switched.view.source).toBe("session");

			await clientA.permissions.removeRule({ list: "deny", rule: "bash(rm -rf *)" });
			await clientA.permissions.reset({});
			await waitFor(
				() => clientB.permissions.snapshot.value.effective.defaultMode === "yolo",
				"clientB sees reset defaultMode=yolo",
			);
		} finally {
			await clientA.close();
			await clientB.close();
		}
	}, 30_000);

	it("surfaces main-session edit approvals over mobile API v1 with optional session scope and rejects always scope", async () => {
		mobileHarness = await startMobileHarness();
		await writeFile(join(mobileHarness.dir, "note.txt"), "before\n", "utf8");
		await writeFile(join(mobileHarness.dir, "note2.txt"), "before2\n", "utf8");
		const session = await mobileHarness.gateway.runtime.createConversation({ cwd: mobileHarness.dir });
		await session.setPermissionMode("ask");

		mobileHarness.faux.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("edit", { path: "note.txt", edits: [{ oldText: "before", newText: "after" }] }),
					fauxToolCall("edit", { path: "note2.txt", edits: [{ oldText: "before2", newText: "after2" }] }),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage("Edited via mobile"),
		]);

		const phone = await mobileHarness.connect(await mobileHarness.pair());
		const sessionId = String(session.id);
		const { subscriptionId } = await phone.call<{ subscriptionId: string }>("chat.attach", { sessionId });
		await phone.call("chat.submit", { subscriptionId, requestId: "m-perm-1", text: "Edit notes" });

		await waitFor(
			async () =>
				(await phone.call<{ approvals: unknown[] }>("approvals.list", { subscriptionId })).approvals.length === 2,
			"two mobile approvals",
		);
		const listed = await phone.call<{
			approvals: Array<{
				id: number;
				version: string;
				taskId: number;
				toolName?: string;
				source?: string;
				suggestedRule?: string | null;
			}>;
		}>("approvals.list", { subscriptionId });
		const first = listed.approvals[0]!;
		expect(first.taskId).toBe(0);
		expect(first.source).toBe("main");
		expect(first.toolName).toBe("edit");
		expect(first.suggestedRule).toBe("edit(workspace)");

		// Mobile API does not allow `scope: "always"`
		expect(
			await rpcError(
				phone.call("approvals.decide", {
					subscriptionId,
					taskId: first.taskId,
					id: first.id,
					version: first.version,
					decision: "allow",
					scope: "always",
				}),
			),
		).toBe("invalid_params");

		const res = await phone.call<{ status: string; cascadedCount?: number }>("approvals.decide", {
			subscriptionId,
			taskId: first.taskId,
			id: first.id,
			version: first.version,
			decision: "allow",
			scope: "session",
		});
		expect(res.status).toBe("allowed");
		expect(res.cascadedCount).toBe(1);

		await waitFor(
			async () =>
				(await phone.call<{ approvals: unknown[] }>("approvals.list", { subscriptionId })).approvals.length === 0,
			"all mobile approvals settled",
		);
	}, 30_000);
});
