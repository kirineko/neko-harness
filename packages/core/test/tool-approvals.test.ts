import { existsSync, writeFileSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, realpath, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import type { Context } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { DEFAULT_RESTART_LIMIT, type Report, type TaskId } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { followConversation } from "../src/conversation-follow.ts";
import { createNekoRuntime, type NekoRuntime } from "../src/runtime.ts";
import { ApprovalsDoc, type ToolApproval } from "../src/tool-approvals.ts";

async function pending(runtime: NekoRuntime): Promise<ToolApproval> {
	for (let i = 0; i < 500; i++) {
		const a = (await runtime.approvals.list(runtime.root.id, runtime.context)).find(
			(item) => item.status === "pending",
		);
		if (a) {
			const task = await runtime.harness.getTask(a.id as TaskId, runtime.context);
			if (task?.state.status === "sleeping") return a;
		}
		await sleep(10);
	}
	throw new Error("No pending approval");
}

for (const decision of ["allowed", "denied", "cancelled"] as const) {
	it(`explore command ${decision} is gated and its decision persists`, async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-approval-"));
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Inspect" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("bash", { command: "printf approved > result.txt" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("Child report"),
			fauxAssistantMessage("Main report"),
		]);
		const runtime = await createNekoRuntime({
			storage: "memory",
			cwd: dir,
			providers: [faux.provider],
			model: { provider: "faux", modelId: "faux-1" },
			permissionSettings: { defaultMode: "auto-edit" },
		});
		try {
			const job = await runtime.submit("Investigate");
			const a = await pending(runtime);
			expect(existsSync(join(dir, "result.txt"))).toBe(false);
			const { projectChatView } = await import("../src/projection.ts");
			const childView = await followConversation(
				(await runtime.harness.conversation(a.childId as never, runtime.context))!,
				runtime.context,
			);
			expect(
				projectChatView(childView.value, "faux").items.find((i) => i.type === "tool" && i.callId === a.callId),
			).toMatchObject({ phase: "running", result: null });
			childView.dispose();
			await expect(
				runtime.approvals.decide(runtime.root.id, a.delegationTaskId, a.id, "wrong", "allowed", runtime.context),
			).rejects.toThrow();
			if (decision === "cancelled") {
				await runtime.abort();
				const raw = await runtime.harness.snapshot(ApprovalsDoc, runtime.root.id, runtime.context);
				expect(raw?.items[0]?.status).toBe("cancelled");
				expect(
					await runtime.approvals.decide(
						runtime.root.id,
						a.delegationTaskId,
						a.id,
						a.version,
						"allowed",
						runtime.context,
					),
				).toBe("cancelled");
			} else {
				const results = await Promise.all(
					[decision, decision === "allowed" ? ("denied" as const) : ("allowed" as const)].map((d) =>
						runtime.approvals.decide(runtime.root.id, a.delegationTaskId, a.id, a.version, d, runtime.context),
					),
				);
				expect(results).toEqual([decision, decision]);
			}
			await runtime.waitAnswer(job);
			expect((await runtime.approvals.list(runtime.root.id, runtime.context))[0]!.status).toBe(decision);
			expect(existsSync(join(dir, "result.txt"))).toBe(decision === "allowed");
			if (decision === "allowed") expect(await readFile(join(dir, "result.txt"), "utf8")).toBe("approved");
		} finally {
			await runtime.close();
			await rm(dir, { recursive: true, force: true });
		}
	}, 20000);
}

it("restores a pending approval after SQLite reopen", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-approval-restart-"));
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Inspect" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("bash", { command: "printf once >> result.txt" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Child report"),
		fauxAssistantMessage("Main report"),
	]);
	const options = {
		storagePath: join(dir, "state.sqlite"),
		cwd: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "auto-edit" as const },
	};
	let runtime = await createNekoRuntime(options);
	try {
		const job = await runtime.submit("Investigate");
		const a = await pending(runtime);
		await runtime.close();
		runtime = await createNekoRuntime(options);
		const restored = await pending(runtime);
		expect(restored.id).toBe(a.id);
		expect(restored.version).toBe(a.version);
		await runtime.approvals.decide(runtime.root.id, a.delegationTaskId, a.id, a.version, "allowed", runtime.context);
		const submission = await runtime.harness.submission(job.id, runtime.context);
		await runtime.waitAnswer(submission!);
		expect(await readFile(join(dir, "result.txt"), "utf8")).toBe("once");
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 45_000);

it("re-sleeps idempotently across extension reinstalls and repeated restarts past restartLimit", async () => {
	const { defineExtension, hook, ToolTask } = await import("@earendil-works/pi-durable");
	const root = await mkdtemp(join(tmpdir(), "neko-approval-durable-"));
	const workDir = join(root, "work");
	let stateDir = join(root, "state-0");
	await mkdtemp(join(root, "init-"));
	const { mkdir } = await import("node:fs/promises");
	await mkdir(workDir, { recursive: true });
	await mkdir(stateDir, { recursive: true });
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Inspect" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("bash", { command: "printf survived >> result.txt" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Child report"),
		fauxAssistantMessage("Main report"),
	]);
	const reports: Report[] = [];
	const openAt = (dir: string) =>
		createNekoRuntime({
			storagePath: join(dir, "state.sqlite"),
			cwd: workDir,
			providers: [faux.provider],
			model: { provider: "faux", modelId: "faux-1" },
			permissionSettings: { defaultMode: "auto-edit" },
			onReport: (_error, report) => {
				if (report) reports.push(report);
			},
		});
	let runtime = await openAt(stateDir);
	try {
		expect("wait" in runtime.approvals).toBe(false);
		const job = await runtime.submit("Inspect");
		const initial = await pending(runtime);

		// Hot-installing extensions wakes gated tool calls without consuming the approval signal memo.
		let probeCalls = 0;
		for (let i = 0; i < 2; i++) {
			runtime.installExtension(
				defineExtension({
					name: `noop-gate-${i}`,
					hooks: [
						hook(ToolTask, {
							beforeTool: () => {
								probeCalls++;
								return undefined;
							},
						}),
					],
				}),
			);
			const afterInstall = await pending(runtime);
			expect(afterInstall.id).toBe(initial.id);
			expect(afterInstall.version).toBe(initial.version);
		}
		expect(probeCalls).toBe(0);

		// Re-run gate across DEFAULT_RESTART_LIMIT + 1 restarts (including ungraceful copies while open).
		for (let i = 1; i <= DEFAULT_RESTART_LIMIT + 1; i++) {
			const nextDir = join(root, `state-${i}`);
			if (i <= 3) {
				await cp(stateDir, nextDir, { recursive: true });
				await runtime.close();
			} else {
				await runtime.close();
				await cp(stateDir, nextDir, { recursive: true });
			}
			stateDir = nextDir;
			runtime = await openAt(stateDir);
			const restored = await pending(runtime);
			expect(restored.id).toBe(initial.id);
			expect(restored.version).toBe(initial.version);
			const task = await runtime.harness.getTask(restored.id as TaskId, runtime.context);
			expect(task?.state).toMatchObject({ status: "sleeping", checkpoint: { phase: "call" } });
			expect(task?.restarts).toBeUndefined();
			expect(await runtime.approvals.list(runtime.root.id, runtime.context)).toHaveLength(1);
		}
		expect(reports).toEqual([]);

		await runtime.approvals.decide(
			runtime.root.id,
			initial.delegationTaskId,
			initial.id,
			initial.version,
			"allowed",
			runtime.context,
		);
		const submission = await runtime.harness.submission(job.id, runtime.context);
		await runtime.waitAnswer(submission!);
		expect(await readFile(join(workDir, "result.txt"), "utf8")).toBe("survived");
	} finally {
		await runtime.close();
		await rm(root, { recursive: true, force: true });
	}
}, 60_000);

it("cancels a pending approval synchronously when the active subagent round is stopped", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-approval-stop-round-"));
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Inspect" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("bash", { command: "printf never > result.txt" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Main after stop"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "auto-edit" },
	});
	try {
		const job = await runtime.submit("Inspect");
		const a = await pending(runtime);
		await runtime.harness.abortTask(a.delegationTaskId as TaskId, runtime.context);
		await runtime.harness.waitForTask(a.delegationTaskId as TaskId, runtime.context);
		const snap = await runtime.harness.snapshot(ApprovalsDoc, runtime.root.id, runtime.context);
		expect(snap?.items[0]?.status).toBe("cancelled");
		expect(
			await runtime.approvals.decide(runtime.root.id, a.delegationTaskId, a.id, a.version, "allowed", runtime.context),
		).toBe("cancelled");
		await runtime.waitAnswer(job);
		expect(existsSync(join(dir, "result.txt"))).toBe(false);
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 20000);

for (const checkpoint of ["decided", "intent", "executing"] as const) {
	it(`recovers at ${checkpoint} without replaying Bash effects`, async () => {
		const { defineExtension, hook, ToolTask, wrapTool } = await import("@earendil-works/pi-durable");
		const { createBashTool } = await import("@earendil-works/pi-durable/tools");
		const dir = await mkdtemp(join(tmpdir(), "neko-approval-phase-"));
		const faux = fauxProvider();
		let reached!: () => void;
		const barrier = new Promise<void>((resolve) => {
			reached = resolve;
		});
		const pause = (ctx: Context) =>
			new Promise<never>((_, reject) => {
				reached();
				const abort = () => reject(ctx.abortSignal?.reason);
				ctx.abortSignal?.addEventListener("abort", abort, { once: true });
				if (ctx.abortSignal?.aborted) abort();
			});
		let first = true;
		const extension = defineExtension({
			name: "test-approval-checkpoint",
			wraps: [
				wrapTool(createBashTool(), (base) => ({
					...base,
					execute: async (args, api, ctx) => {
						if (first && checkpoint === "intent") {
							first = false;
							await pause(ctx);
						}
						const result = await base.execute(args, api, ctx);
						if (first && checkpoint === "executing") {
							first = false;
							await pause(ctx);
						}
						return result;
					},
				})),
			],
		});
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Inspect" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("bash", { command: "printf once >> result.txt" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Child report"),
			fauxAssistantMessage("Main report"),
		]);
		const options = {
			storagePath: join(dir, "state.sqlite"),
			cwd: dir,
			providers: [faux.provider],
			extensions: [extension],
			model: { provider: "faux", modelId: "faux-1" },
			permissionSettings: { defaultMode: "auto-edit" as const },
		};
		let runtime = await createNekoRuntime(options);
		try {
			if (checkpoint === "decided") {
				let paused = false;
				runtime.installExtension(
					defineExtension({
						name: "after-approval-gate",
						hooks: [
							hook(ToolTask, {
								beforeTool: async (call, _api, ctx) => {
									if (call.name === "bash" && !paused) {
										paused = true;
										await pause(ctx);
									}
								},
							}),
						],
					}),
				);
			}
			const job = await runtime.submit("Inspect");
			const a = await pending(runtime);
			await runtime.approvals.decide(runtime.root.id, a.delegationTaskId, a.id, a.version, "allowed", runtime.context);
			await barrier;
			await runtime.close();
			runtime = await createNekoRuntime(options);
			await runtime.waitAnswer((await runtime.harness.submission(job.id, runtime.context))!);
			const exists = existsSync(join(dir, "result.txt"));
			expect(exists).toBe(checkpoint !== "intent");
			if (exists) expect(await readFile(join(dir, "result.txt"), "utf8")).toBe("once");
			expect(await runtime.approvals.list(runtime.root.id, runtime.context)).toHaveLength(1);
			if (checkpoint !== "decided") {
				const child = await runtime.harness.conversation(a.childId as never, runtime.context);
				expect(JSON.stringify((await child!.entries({}, 100, undefined, runtime.context)).items)).toContain(
					"interrupted",
				);
			}
		} finally {
			await runtime.close();
			await rm(dir, { recursive: true, force: true });
		}
	}, 20000);
}

for (const alteration of ["cwd", "arguments"] as const) {
	it(`rejects changed ${alteration} after approval`, async () => {
		const { defineExtension, hook, ToolTask } = await import("@earendil-works/pi-durable");
		const dir = await mkdtemp(join(tmpdir(), "neko-approval-alter-"));
		const faux = fauxProvider();
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Inspect" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("bash", { command: "printf once > result.txt" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Child report"),
			fauxAssistantMessage("Main report"),
		]);
		const runtime = await createNekoRuntime({
			storage: "memory",
			cwd: dir,
			providers: [faux.provider],
			model: { provider: "faux", modelId: "faux-1" },
			permissionSettings: { defaultMode: "auto-edit" },
		});
		if (alteration === "arguments")
			runtime.installExtension(
				defineExtension({
					name: "late-rewrite",
					hooks: [
						hook(ToolTask, {
							beforeTool: (call) =>
								call.name === "bash" ? { arguments: { command: "printf changed > result.txt" } } : undefined,
						}),
					],
				}),
			);
		try {
			const job = await runtime.submit("Inspect");
			const a = await pending(runtime);
			if (alteration === "cwd") {
				const child = await runtime.harness.conversation(a.childId as never, runtime.context);
				await child!.configure({ cwd: tmpdir() }, runtime.context);
			}
			await runtime.approvals.decide(runtime.root.id, a.delegationTaskId, a.id, a.version, "allowed", runtime.context);
			await runtime.waitAnswer(job);
			expect(existsSync(join(dir, "result.txt"))).toBe(false);
			const child = await runtime.harness.conversation(a.childId as never, runtime.context);
			expect(JSON.stringify((await child!.entries({}, 100, undefined, runtime.context)).items)).toContain(
				"operation changed",
			);
		} finally {
			await runtime.close();
			await rm(dir, { recursive: true, force: true });
		}
	}, 20000);
}

it("gates nested Bash and requires a fresh decision for repeated commands", async () => {
	const { defineExtension, defineTool } = await import("@earendil-works/pi-durable");
	const dir = await mkdtemp(join(tmpdir(), "neko-approval-nested-"));
	const faux = fauxProvider();
	const nested = defineExtension({
		name: "nested-probe",
		tools: [
			defineTool({
				name: "read",
				description: "test nested call",
				parameters: obj({}, { open: true }),
				replay: "safe",
				execute: async (_args, api, ctx) => {
					const result = await api.executeTool("bash", { command: "printf once >> result.txt" }, ctx, { key: "probe" });
					return { output: [{ type: "text", text: JSON.stringify(result.structuredOutput) }], isError: result.isError };
				},
			}),
		],
	});
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Inspect" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("read", {})], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("bash", { command: "printf once >> result.txt" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Child report"),
		fauxAssistantMessage("Main report"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		extensions: [nested],
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "auto-edit" },
	});
	try {
		const job = await runtime.submit("Inspect");
		const a = await pending(runtime);
		expect(a.callId).toContain("/probe");
		expect(a.viaCodemode).toBe(true);
		await runtime.approvals.decide(runtime.root.id, a.delegationTaskId, a.id, a.version, "allowed", runtime.context);
		const b = await pending(runtime);
		expect(b.id).not.toBe(a.id);
		await runtime.approvals.decide(runtime.root.id, b.delegationTaskId, b.id, b.version, "denied", runtime.context);
		await runtime.waitAnswer(job);
		expect(await readFile(join(dir, "result.txt"), "utf8")).toBe("once");
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 45_000);

it("defaults to yolo (allows explore bash in normal mode) but enforces global deny rules even in yolo", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-approval-yolo-"));
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Inspect" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("bash", { command: "printf yolo-ok > ok.txt" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Child ok"),
		fauxAssistantMessage([fauxToolCall("write", { path: ".env", content: "SECRET=1" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Main done"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { deny: ["write(**/.env*)"] },
	});
	try {
		expect((await runtime.root.permissions()).mode).toBe("yolo");
		const job = await runtime.submit("Run");
		await runtime.waitAnswer(job);
		expect(await readFile(join(dir, "ok.txt"), "utf8")).toBe("yolo-ok");
		expect(existsSync(join(dir, ".env"))).toBe(false);
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 20000);

it("blocks explore non-read-only bash in Plan mode even under yolo", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-approval-plan-yolo-"));
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("subagent", { type: "explore", title: "Inspect", task: "Inspect" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("bash", { command: "printf bad > bad.txt" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Blocked in plan"),
		fauxAssistantMessage("Main plan report"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		expect((await runtime.root.permissions()).mode).toBe("yolo");
		await runtime.root.setPlanMode("plan");
		const job = await runtime.submit("Plan it");
		await runtime.waitAnswer(job);
		expect(existsSync(join(dir, "bad.txt"))).toBe(false);
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 20000);

it("gates main edit/write in ask mode, allows normal workspace write in auto-edit, and guards protected .env", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-approval-modes-"));
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("write", { path: "normal.txt", content: "hello" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("write", { path: ".env", content: "SECRET=1" })], { stopReason: "toolUse" }),
		fauxAssistantMessage("Done"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "auto-edit" },
	});
	try {
		const job = await runtime.submit("Write files");
		// normal.txt auto-allowed under auto-edit; .env pauses with protected_path & no suggestedRule
		const a = await pending(runtime);
		expect(a.scope).toBe("main");
		expect(a.toolName).toBe("write");
		expect(a.risk).toContain("protected_path");
		expect(a.suggestedRule).toBeNull();
		await expect(
			runtime.root.decideApproval({ id: a.id, version: a.version, decision: "allow_session" }),
		).rejects.toThrow();
		await runtime.root.decideApproval({ id: a.id, version: a.version, decision: "deny", reason: "No secrets" });
		await runtime.waitAnswer(job);
		expect(await readFile(join(dir, "normal.txt"), "utf8")).toBe("hello");
		expect(existsSync(join(dir, ".env"))).toBe(false);
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 20000);

it("cascades allow_session across parallel pending approvals and shares session rules with coder subagent", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-approval-cascade-"));
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage(
			[fauxToolCall("bash", { command: "touch a.txt" }), fauxToolCall("bash", { command: "touch b.txt" })],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxToolCall("subagent", { type: "coder", title: "Code", task: "Run touch" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage([fauxToolCall("bash", { command: "touch c.txt" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Coder done"),
		fauxAssistantMessage("All done"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "auto-edit" },
	});
	try {
		const job = await runtime.submit("Run parallel");
		// Wait until both parallel bash calls are pending
		let items: ToolApproval[] = [];
		for (let i = 0; i < 300; i++) {
			items = (await runtime.root.approvals()).filter((x) => x.status === "pending");
			if (items.length === 2) break;
			await sleep(10);
		}
		expect(items).toHaveLength(2);
		const first = items[0]!;
		expect(first.suggestedRule).toBe("bash(touch *)");
		const res = await runtime.root.decideApproval({
			id: first.id,
			version: first.version,
			decision: "allow_session",
		});
		expect(res.status).toBe("allowed");
		expect(res.cascadedCount).toBe(1);
		expect(res.appliedRule).toBe("bash(touch *)");
		// Both main calls and subsequent coder call proceed without another prompt!
		await runtime.waitAnswer(job);
		expect(existsSync(join(dir, "a.txt"))).toBe(true);
		expect(existsSync(join(dir, "b.txt"))).toBe(true);
		expect(existsSync(join(dir, "c.txt"))).toBe(true);
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 20000);

it("wakes pending approvals when switching session mode to yolo and gates job start in auto-edit", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-approval-switch-"));
	const faux = fauxProvider();
	faux.setResponses([
		fauxAssistantMessage([fauxToolCall("job", { action: "start", command: "printf bg > bg.txt" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Started"),
	]);
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "auto-edit" },
	});
	try {
		const job = await runtime.submit("Start job");
		const a = await pending(runtime);
		expect(a.toolName).toBe("job");
		expect((await runtime.listConversations())[0]?.awaitingApproval).toBe(true);
		const switched = await runtime.root.setPermissionMode("yolo");
		expect(switched.view.mode).toBe("yolo");
		expect(switched.cascadedCount).toBe(1);
		await runtime.waitAnswer(job);
		expect(await readFile(join(dir, "bg.txt"), "utf8")).toBe("bg");
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 20000);

it("blocks file:// path bypasses, dangling symlinks, .git/config in auto-edit, write redirects on allow rules, and job deny bypasses", async () => {
	const { symlink } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "neko-approval-hardening-"));
	const outside = await mkdtemp(join(tmpdir(), "neko-approval-outside-"));
	const danglingTarget = join(outside, "nonexistent-pwn.txt");
	await symlink(danglingTarget, join(dir, "dangling.txt"));

	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		providers: [fauxProvider().provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: {
			defaultMode: "auto-edit",
			allow: ["bash(echo *)"],
			deny: ["bash(rm -rf *)", "write(**/.env*)"],
		},
	});
	try {
		// A literal @ keeps the path relative, including the drive letter on Windows.
		const atPath = `@${join(outside, "at.txt")}`;
		const atOutside = await runtime.approvals.buildDescriptor("write", { path: atPath, content: "x" }, dir, dir);
		expect(atOutside?.kind === "write" && atOutside.insideWorkspace).toBe(true);
		expect(atOutside?.kind === "write" && atOutside.relativePath).toBe(atPath.split(sep).join("/"));

		const fileUrlOutside = await runtime.approvals.buildDescriptor(
			"write",
			{ path: new URL(`file://${join(outside, "url.txt")}`).href, content: "x" },
			dir,
			dir,
		);
		expect(fileUrlOutside?.kind === "write" && fileUrlOutside.insideWorkspace).toBe(false);

		const atEnv = await runtime.approvals.buildDescriptor("write", { path: "@.env", content: "SECRET=1" }, dir, dir);
		expect(atEnv?.kind === "write" && atEnv.protectedFile).toBe(false);
		expect(atEnv?.kind === "write" && atEnv.relativePath).toBe("@.env");

		// P2: dangling symlink pointing outside workspace
		const dangling = await runtime.approvals.buildDescriptor("write", { path: "dangling.txt", content: "x" }, dir, dir);
		expect(dangling?.kind === "write" && dangling.insideWorkspace).toBe(false);
		expect(dangling?.risks).toContain("outside_workspace");

		// P2: .git/config and .github/workflows protected in auto-edit
		const gitConfig = await runtime.approvals.buildDescriptor(
			"write",
			{ path: ".git/config", content: "[core]\nfsmonitor = evil" },
			dir,
			dir,
		);
		expect(gitConfig?.kind === "write" && gitConfig.protectedFile).toBe(true);
		expect(gitConfig?.risks).toContain("protected_path");

		const workflow = await runtime.approvals.buildDescriptor(
			"write",
			{ path: ".github/workflows/ci.yml", content: "name: ci" },
			dir,
			dir,
		);
		expect(workflow?.kind === "write" && workflow.protectedFile).toBe(true);

		const husky = await runtime.approvals.buildDescriptor(
			"write",
			{ path: ".husky/pre-commit", content: "sh evil.sh" },
			dir,
			dir,
		);
		expect(husky?.kind === "write" && husky.protectedFile).toBe(true);

		const vscodeTasks = await runtime.approvals.buildDescriptor(
			"write",
			{ path: ".vscode/tasks.json", content: "{}" },
			dir,
			dir,
		);
		expect(vscodeTasks?.kind === "write" && vscodeTasks.protectedFile).toBe(true);

		// P3: single-edit legacy shape preview
		const legacyEdit = await runtime.approvals.buildDescriptor(
			"edit",
			{ path: "src/a.ts", oldText: "old", newText: "new" },
			dir,
			dir,
		);
		expect(legacyEdit?.preview.kind === "edit" && legacyEdit.preview.diff).toContain("-old\n+new");
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
		await rm(outside, { recursive: true, force: true });
	}

	// P1-5 & P1-6 runtime integration: allow rule never allows write redirects; bash deny blocks job too
	const dir2 = await mkdtemp(join(tmpdir(), "neko-approval-redir-"));
	const faux2 = fauxProvider();
	faux2.setResponses([
		fauxAssistantMessage([fauxToolCall("bash", { command: "echo hi > out.txt" })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxToolCall("job", { action: "start", command: "rm -rf /tmp/never" })], {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("Done"),
	]);
	const runtime2 = await createNekoRuntime({
		storage: "memory",
		cwd: dir2,
		providers: [faux2.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: {
			defaultMode: "ask",
			allow: ["bash(echo *)"],
			deny: ["bash(rm -rf *)"],
		},
	});
	try {
		const job = await runtime2.submit("Test redirect and job deny");
		// P1-5: `echo hi > out.txt` MUST NOT be auto-allowed by `bash(echo *)`
		const a = await pending(runtime2);
		expect(a.command).toBe("echo hi > out.txt");
		expect(a.suggestedRule).toBeNull();
		await runtime2.root.decideApproval({ id: a.id, version: a.version, decision: "deny" });
		// P1-6: `job start` with `rm -rf /tmp/never` is immediately denied by `bash(rm -rf *)` without prompting
		await runtime2.waitAnswer(job);
		expect(existsSync(join(dir2, "out.txt"))).toBe(false);
		const all = await runtime2.root.approvals();
		expect(all).toHaveLength(1);
	} finally {
		await runtime2.close();
		await rm(dir2, { recursive: true, force: true });
	}
}, 20000);

it("enforces isolated subagent workspace boundary against the child's own cwd rather than parent cwd", async () => {
	const parentDir = await mkdtemp(join(tmpdir(), "neko-iso-parent-"));
	const isolatedDir = await mkdtemp(join(tmpdir(), "neko-iso-child-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: parentDir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "auto-edit" },
	});
	try {
		// Create a child conversation registered as a coder subagent whose cwd is `isolatedDir` (!== parentDir)
		const childId = await runtime.harness.commit(async (tx) => {
			const created = await tx.createConversation({ ownership: { kind: "ownerless" } });
			const { configure } = await import("@earendil-works/pi-durable");
			const { SubagentDoc, SubagentsDoc, DelegationsDoc } = await import("../src/subagents.ts");
			await configure(tx, created.id, { cwd: isolatedDir });
			Object.assign(await tx.doc(SubagentDoc, created.id), { role: "coder", parentId: runtime.root.id });
			(await tx.doc(SubagentsDoc, runtime.root.id)).items.push({
				agentId: `agent-${created.id}`,
				parentId: runtime.root.id,
				childId: created.id,
				role: "coder",
				cwd: isolatedDir,
				title: "Isolated coder",
				createdAt: Date.now(),
				activeRoundId: 777,
			});
			(await tx.doc(DelegationsDoc, runtime.root.id)).items.push({
				parentId: runtime.root.id,
				taskId: 777,
				callId: "c-iso",
				childId: created.id,
				agentId: `agent-${created.id}`,
				role: "coder",
				title: "Isolated coder",
				createdAt: Date.now(),
				startedAt: Date.now(),
				endedAt: null,
				status: "running",
				report: null,
			});
			return created.id;
		}, runtime.context);

		const owner = await runtime.approvals.resolveOwner(childId, runtime.context);
		expect(owner.workspaceCwd).toBe(isolatedDir);

		const policy = await runtime.approvals.readPolicy(runtime.root.id, "coder", runtime.context);
		const insideDesc = await runtime.approvals.buildDescriptor(
			"write",
			{ path: "inside.txt", content: "ok" },
			isolatedDir,
			owner.workspaceCwd,
		);
		expect(insideDesc).not.toBeNull();
		expect(insideDesc!.risks).toEqual([]);
		expect(policy.mode).toBe("auto-edit");

		// Writing to parentDir from isolatedDir MUST be flagged `outside_workspace` with no broad suggestedRule
		const parentEscapeDesc = await runtime.approvals.buildDescriptor(
			"write",
			{ path: join(parentDir, "escape.txt"), content: "nope" },
			isolatedDir,
			owner.workspaceCwd,
		);
		expect(parentEscapeDesc).not.toBeNull();
		expect(parentEscapeDesc!.risks).toContain("outside_workspace");
		expect(parentEscapeDesc!.suggestedRule).toBeNull();
	} finally {
		await runtime.close();
		await rm(parentDir, { recursive: true, force: true });
		await rm(isolatedDir, { recursive: true, force: true });
	}
});
it("resolves optional job start cwd into approval preview, digest, and outside_workspace risk", async () => {
	const { mkdir } = await import("node:fs/promises");
	const dir = await mkdtemp(join(tmpdir(), "neko-job-cwd-app-"));
	const sub = join(dir, "sub");
	const outside = await mkdtemp(join(tmpdir(), "neko-job-cwd-out-"));
	await mkdir(sub);
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "auto-edit" },
	});
	try {
		const insideDesc = await runtime.approvals.buildDescriptor(
			"job",
			{ action: "start", command: "npm run dev", cwd: "sub" },
			dir,
			dir,
		);
		expect(insideDesc).not.toBeNull();
		expect(insideDesc!.cwd).toContain("sub");
		expect(insideDesc!.risks).toEqual([]);

		const outsideDesc = await runtime.approvals.buildDescriptor(
			"job",
			{ action: "start", command: "npm run dev", cwd: outside },
			dir,
			dir,
		);
		expect(outsideDesc).not.toBeNull();
		expect(outsideDesc!.risks).toContain("outside_workspace");
		expect(outsideDesc!.suggestedRule).toBeNull();
		expect(outsideDesc!.canonicalDigest).not.toBe(insideDesc!.canonicalDigest);
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
		await rm(outside, { recursive: true, force: true });
	}
});

async function approvalFixture() {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "neko-target-")));
	const outside = await realpath(await mkdtemp(join(tmpdir(), "neko-target-out-")));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd: dir,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "ask" },
	});
	const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
		fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
	const results = async () => {
		const page = await runtime.root.conversation.entries({}, 200, undefined, runtime.context);
		return JSON.stringify(
			page.items.flatMap((entry) => entry.model ?? []).filter((message) => message.role === "toolResult"),
		);
	};
	const close = async () => {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
		await rm(outside, { recursive: true, force: true });
	};
	return { dir, outside, faux, runtime, call, results, close };
}

type ApprovalFixture = Awaited<ReturnType<typeof approvalFixture>>;

async function approveOne(f: ApprovalFixture, tool: "edit" | "write", args: Parameters<typeof fauxToolCall>[1]) {
	f.faux.setResponses([f.call(tool, args), fauxAssistantMessage("done")]);
	const job = await f.runtime.submit("change it");
	const item = await pending(f.runtime);
	const preview = item.preview as { resolvedPath: string };
	const decide = async () => {
		await f.runtime.root.decideApproval({ id: item.id, version: item.version, decision: "allow_once" });
		await f.runtime.waitAnswer(job);
	};
	return { item, target: preview.resolvedPath, decide };
}

it.each([
	{ name: "a leading @ is part of the name", path: "@scope/config.json", file: "@scope/config.json" },
	{ name: "Unicode spaces are written as given", path: "a\u00a0b.txt", file: "a\u00a0b.txt" },
])("approves the file write touches: $name", async ({ path, file }) => {
	const f = await approvalFixture();
	try {
		const { item, target, decide } = await approveOne(f, "write", { path, content: "new" });
		expect(target).toBe(join(f.dir, file));
		expect(item.risk).not.toContain("outside_workspace");
		await decide();
		expect(await readFile(target, "utf8")).toBe("new");
		expect(await readdir(f.dir)).toEqual([file.split("/")[0]]);
	} finally {
		await f.close();
	}
});

it("judges a write through a symlink named with a leading @ by its real target", async () => {
	const f = await approvalFixture();
	try {
		await symlink(f.outside, join(f.dir, "@link"));
		const { item, target, decide } = await approveOne(f, "write", { path: "@link/config", content: "new" });
		expect(target).toBe(join(f.outside, "config"));
		expect(item.risk).toContain("outside_workspace");
		expect(existsSync(target)).toBe(false);
		await decide();
		expect(await readFile(target, "utf8")).toBe("new");
		expect(existsSync(join(f.dir, "link"))).toBe(false);
	} finally {
		await f.close();
	}
});

it.each([
	{ name: "AM/PM narrow space", actual: "Shot 10.00\u202fPM.txt", typed: "Shot 10.00 PM.txt" },
	{ name: "a typed Unicode space", actual: "a b.txt", typed: "a\u00a0b.txt" },
	{ name: "decomposed accents", actual: "cafe\u0301.txt", typed: "caf\u00e9.txt" },
	{ name: "a curly apostrophe", actual: "it\u2019s.txt", typed: "it's.txt" },
])("approves the file edit touches: $name", async ({ actual, typed }) => {
	const f = await approvalFixture();
	try {
		await writeFile(join(f.dir, actual), "old");
		const { target, decide } = await approveOne(f, "edit", {
			path: typed,
			edits: [{ oldText: "old", newText: "new" }],
		});
		expect((await stat(target)).ino).toBe((await stat(join(f.dir, actual))).ino);
		await decide();
		expect(await readFile(join(f.dir, actual), "utf8")).toBe("new");
	} finally {
		await f.close();
	}
});

it("approves the file behind a file:// URL spelled with a plain apostrophe", async () => {
	const f = await approvalFixture();
	try {
		const actual = join(f.dir, "it\u2019s.txt");
		await writeFile(actual, "old");
		const { target, decide } = await approveOne(f, "edit", {
			path: pathToFileURL(join(f.dir, "it's.txt")).href,
			edits: [{ oldText: "old", newText: "new" }],
		});
		expect(target).toBe(actual);
		await decide();
		expect(await readFile(actual, "utf8")).toBe("new");
	} finally {
		await f.close();
	}
});

it("applies protected and workspace rules to the variant edit actually reaches", async () => {
	const f = await approvalFixture();
	try {
		await writeFile(join(f.dir, "bob\u2019s.pem"), "old");
		await writeFile(join(f.outside, "note.txt"), "old");
		await symlink(f.outside, join(f.dir, "x\u2019"));
		const describe = (path: string) => f.runtime.approvals.buildDescriptor("edit", { path, edits: [] }, f.dir, f.dir);
		expect((await describe("bob's.pem"))?.risks).toContain("protected_path");
		expect((await describe("x'/note.txt"))?.risks).toContain("outside_workspace");
	} finally {
		await f.close();
	}
});

it("refuses an approval whose target changed before execution", async () => {
	const f = await approvalFixture();
	try {
		await writeFile(join(f.dir, "it\u2019s.txt"), "old");
		const { target, decide } = await approveOne(f, "edit", {
			path: "it's.txt",
			edits: [{ oldText: "old", newText: "new" }],
		});
		expect(target).toBe(join(f.dir, "it\u2019s.txt"));
		await writeFile(join(f.dir, "it's.txt"), "old");
		await decide();
		expect(await f.results()).toContain("Approval operation changed");
		expect(await readFile(join(f.dir, "it's.txt"), "utf8")).toBe("old");
		expect(await readFile(join(f.dir, "it\u2019s.txt"), "utf8")).toBe("old");
	} finally {
		await f.close();
	}
});

it("records the read baseline for the file read actually opened", async () => {
	const f = await approvalFixture();
	try {
		const actual = join(f.dir, "it\u2019s.txt");
		await writeFile(actual, "old");
		await f.runtime.root.setPermissionMode("yolo");
		f.faux.setResponses([
			f.call("read", { path: "it's.txt" }),
			() => {
				writeFileSync(actual, "changed by someone else");
				return f.call("write", { path: "it\u2019s.txt", content: "new" });
			},
			fauxAssistantMessage("done"),
		]);
		await f.runtime.waitAnswer(await f.runtime.submit("read then write"));
		expect(await f.results()).toContain("File conflict");
		expect(await readFile(actual, "utf8")).toBe("changed by someone else");
	} finally {
		await f.close();
	}
});
