import { appendFile, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { takeOverJob } from "../src/job-engine.ts";
import { JobsDoc } from "../src/jobs.ts";
import { projectChatView } from "../src/projection.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { listDelegations, sendRound } from "../src/subagents.ts";

const profile = {
	base: "coder" as const,
	enabled: true,
	description: "Test components",
	prompt: "private role instruction",
	tools: ["read"],
};

it("scopes profiles, requires trust for exact content and isolates role prompts", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "roles-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd,
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
	});
	try {
		const roles = runtime.roles;
		const id = "project:tester";
		const save = { action: "save" as const, version: "", id, profile };
		await roles.change(save, cwd);
		await roles.change({ ...save, id: "user:tester" }, cwd);
		await expect(roles.change(save, cwd)).rejects.toThrow();
		await expect(roles.change({ ...save, id: "project:../outside" }, cwd)).rejects.toThrow();
		await expect(
			roles.change({ ...save, id: "user:bad", profile: { ...profile, base: "plan", tools: ["job"] } }, cwd),
		).rejects.toThrow();
		await roles.change({ ...save, id: "user:scout", profile: { ...profile, base: "explore", tools: ["bash"] } }, cwd);
		await expect(
			roles.change({ ...save, id: "user:blind", profile: { ...profile, base: "plan", tools: ["bash"] } }, cwd),
		).rejects.toThrow();
		await expect(
			roles.change(
				{ ...save, id: "user:iso-explore", profile: { ...profile, base: "explore", isolation: "worktree" } },
				cwd,
			),
		).rejects.toThrow(/Worktree isolation/);
		await expect(
			roles.change({ ...save, id: "user:iso-plan", profile: { ...profile, base: "plan", isolation: "worktree" } }, cwd),
		).rejects.toThrow(/Worktree isolation/);
		await roles.change(
			{ ...save, id: "project:iso-coder", profile: { ...profile, base: "coder", isolation: "worktree" } },
			cwd,
		);
		const isoEntry = (await roles.list(cwd)).find((e) => e.id === "project:iso-coder")!;
		expect(isoEntry.profile.isolation).toBe("worktree");
		expect(isoEntry.trusted).toBe(false);
		await roles.change({ action: "trust", id: "project:iso-coder", version: isoEntry.version }, cwd);
		expect((await roles.list(cwd)).find((e) => e.id === "project:iso-coder")?.trusted).toBe(true);
		// Editing isolation invalidates project trust hash
		await roles.change(
			{
				action: "save",
				id: "project:iso-coder",
				version: isoEntry.version,
				profile: { ...profile, base: "coder", isolation: "shared" },
			},
			cwd,
		);
		expect((await roles.list(cwd)).find((e) => e.id === "project:iso-coder")?.trusted).toBe(false);
		const project = async () => (await roles.list(cwd)).find((e) => e.id === id)!;
		const { trusted, version } = await project();
		expect(trusted).toBe(false);
		await roles.change({ action: "trust", id, version }, cwd);
		expect((await project()).trusted).toBe(true);
		const inputs: string[] = [];
		faux.setResponses([
			(ctx) => {
				inputs.push(JSON.stringify(ctx.messages));
				return fauxAssistantMessage([fauxToolCall("subagent", { type: id, title: "Test", task: "Verify" })], {
					stopReason: "toolUse",
				});
			},
			(ctx) => {
				inputs.push(JSON.stringify(ctx.messages));
				return fauxAssistantMessage("done");
			},
			fauxAssistantMessage("integrated"),
		]);
		await runtime.waitAnswer(await runtime.submit("Go"));
		expect(inputs[0]).toContain(profile.description);
		expect(inputs[0]).not.toContain(profile.prompt);
		expect(inputs[1]).toContain(profile.prompt);
		const [round] = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
		const child = await runtime.harness.conversation(round!.childId as never, runtime.context);
		const agent = await child!.agent(runtime.context);
		for (const name of ["job", "search_history", "read_history"])
			expect([...agent.tools, ...agent.callable].map((t) => t.name)).not.toContain(name);
		await writeFile(join(cwd, ".agents/agents/bad.md"), "invalid");
		await appendFile(join(cwd, ".agents/agents/tester.md"), "changed");
		expect((await project()).trusted).toBe(false);
		await expect(roles.change({ action: "trust", id, version }, cwd)).rejects.toThrow();
		expect((await roles.list(cwd)).find((e) => e.id === "user:tester")?.trusted).toBe(true);
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
});

it("runs five background coders, steers a running child and transfers a job exactly once", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "parallel-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		cwd,
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
		timings: { jobStartWindowMs: 500 },
		permissionSettings: { defaultMode: "ask" },
	});
	const { harness, context, root, roles } = runtime;
	const rounds = () => listDelegations(harness, root.id, context);
	const pending = async () => (await runtime.approvals.list(root.id, context)).filter((a) => a.status === "pending");
	let steered = 0;
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
		const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
		const results = ctx.messages.filter((m) => m.role === "toolResult");
		if (first.includes("parallel-parent"))
			return results.length
				? fauxAssistantMessage("parent free")
				: fauxAssistantMessage(
						Array.from({ length: 5 }, (_, i) =>
							fauxToolCall("subagent", { type: "coder", mode: "default", title: `Coder ${i}`, task: `worker ${i}` }),
						),
						{ stopReason: "toolUse" },
					);
		if (!results.length)
			return fauxAssistantMessage([fauxToolCall("job", { action: "start", command: "sleep 30" })], {
				stopReason: "toolUse",
			});
		if (results.length === 1) {
			steered += ctx.messages.filter((m) => m.role === "user" && JSON.stringify(m).includes("extra detail")).length;
			return fauxAssistantMessage([fauxToolCall("report_progress", { message: "testing" })], { stopReason: "toolUse" });
		}
		return fauxAssistantMessage("done");
	};
	faux.setResponses(Array.from({ length: 30 }, () => respond));
	try {
		expect(await runtime.waitAnswer(await runtime.submit("parallel-parent"))).toMatchObject({ text: "parent free" });
		await expect.poll(pending, { timeout: 10_000 }).toHaveLength(4);
		expect((await rounds()).filter((r) => r.status === "queued")).toHaveLength(1);
		await roles.policy({ enabled: true, mode: "background", limit: 1 }, 0);
		const a = (await pending())[0]!;
		const id = a.delegationTaskId;
		for (let i = 0; i < 2; i++) await sendRound(harness, root.id, id, "extra detail", "msg1", context);
		const io = {
			commit: <T>(f: (tx: import("@earendil-works/pi-durable").Tx) => T | Promise<T>) => harness.commit(f, context),
			state: () => harness.snapshot(JobsDoc, root.id, context),
		};
		await runtime.approvals.decide(root.id, id, a.id, a.version, "allowed", context);
		await expect.poll(async () => (await root.jobs()).length, { interval: 5, timeout: 10_000 }).toBe(1);
		await takeOverJob(io, root.id, "job-1", id);
		await expect(takeOverJob(io, root.id, "job-1", id)).rejects.toThrow();
		await expect.poll(() => steered, { timeout: 10_000 }).toBe(1);
		await expect
			.poll(async () => (await rounds()).find((r) => r.taskId === id)?.progress?.[0]?.text, { timeout: 10_000 })
			.toBe("testing");
		expect((await rounds()).filter((r) => r.status === "queued")).toHaveLength(1);
		await runtime.abort();
		expect((await root.jobs())[0]?.status).toBe("running");
		await root.stopJob("job-1");
		await expect(sendRound(harness, root.id, id, "late", "late", context)).rejects.toThrow();
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 30_000);

it("recovers parallel frontend and backend work and wakes wait on a blocker before final delivery", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "orchestration-"));
	const faux = fauxProvider();
	const options = {
		cwd,
		storagePath: join(cwd, "test.sqlite"),
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "ask" as const },
	};
	let runtime = await createNekoRuntime(options);
	const rounds = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
	const approvals = async () =>
		(await runtime.approvals.list(runtime.root.id, runtime.context)).filter((a) => a.status === "pending");
	const call = (name: string, args: Record<string, string | number | number[]>) =>
		fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
	let woke = false;
	let finished = 0;
	let steered = false;
	let backend = 0;
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
		const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
		const results = ctx.messages.filter((m) => m.role === "toolResult");
		const content = JSON.stringify(ctx.messages);
		if (first.includes("coordinate-fe-be")) {
			if (!results.length)
				return fauxAssistantMessage(
					["frontend", "backend"].map((task) =>
						fauxToolCall("subagent", { type: "coder", mode: "background", title: task, task }),
					),
					{ stopReason: "toolUse" },
				);
			if (content.includes("verified-backend")) {
				finished++;
				return fauxAssistantMessage("integrated");
			}
			if (content.includes("need-contract")) {
				woke = true;
				return fauxAssistantMessage("checking contract");
			}
			const ids = results
				.slice(0, 2)
				.map((r) => JSON.parse(r.content[0]!.type === "text" ? r.content[0]!.text : "{}").roundId);
			return call("subagent", { action: "wait", roundIds: ids, policy: "all" });
		}
		if (!results.length) return call("job", { action: "start", command: "printf checked > checked.txt" });
		if (results.length === 1) {
			steered = content.includes("review-model");
			return call("report_progress", { kind: "blocked", message: "need-contract" });
		}
		if (results.length === 2) return call("bash", { command: "printf ready > ready.txt" });
		return fauxAssistantMessage("verified-backend");
	};
	faux.setResponses(Array.from({ length: 30 }, () => respond));
	try {
		await runtime.submit("coordinate-fe-be");
		await expect.poll(approvals, { timeout: 10_000 }).toHaveLength(2);
		await expect.poll(async () => (await rounds()).every((r) => r.waiting?.length), { timeout: 10_000 }).toBe(true);
		backend = (await rounds()).find((r) => r.title === "backend")!.taskId;
		await runtime.root.sendRound(backend, "review-model", "one");
		await runtime.close();
		runtime = await createNekoRuntime(options);
		const frontend = (await rounds()).find((r) => r.title === "frontend")!;
		await runtime.harness.abortTask(frontend.runnerId as never, runtime.context);
		const approve = async () => {
			const a = (await approvals()).find((a) => a.delegationTaskId === backend)!;
			await runtime.approvals.decide(runtime.root.id, backend, a.id, a.version, "allowed", runtime.context);
		};
		await approve();
		await expect.poll(() => woke, { timeout: 10_000 }).toBe(true);
		expect(steered).toBe(true);
		expect((await rounds()).find((r) => r.taskId === backend)?.status).toBe("running");
		await expect.poll(approvals, { timeout: 10_000 }).toHaveLength(1);
		await approve();
		await expect.poll(() => finished, { timeout: 10_000 }).toBe(1);
		expect((await rounds()).map((r) => r.status).sort()).toEqual(["cancelled", "completed"]);
		expect(await runtime.root.jobs()).toMatchObject([{ status: "exited", roundId: backend }]);
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 45_000);

it("wakes a waiting parent on a progress report instead of holding it until the round ends", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "progress-wait-"));
	const faux = fauxProvider();
	const reports: string[] = [];
	const runtime = await createNekoRuntime({
		cwd,
		storage: "memory",
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "ask" as const },
		onReport: (error) => reports.push(error instanceof Error ? error.message : String(error)),
	});
	const rounds = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
	const approvals = async () =>
		(await runtime.approvals.list(runtime.root.id, runtime.context)).filter((a) => a.status === "pending");
	const call = (name: string, args: Record<string, string | number | number[]>) =>
		fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
	let sawProgress = 0;
	let finished = 0;
	const waitResults: string[] = [];
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
		const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
		const results = ctx.messages.filter((m) => m.role === "toolResult");
		const content = JSON.stringify(ctx.messages);
		if (first.includes("progress-parent")) {
			if (!results.length)
				return call("subagent", { type: "coder", mode: "background", title: "worker", task: "progress-child" });
			if (content.includes("child-verified")) {
				finished++;
				return fauxAssistantMessage("integrated");
			}
			if (content.includes("halfway")) {
				sawProgress++;
				waitResults.push(JSON.stringify(results.at(-1)?.content));
				return fauxAssistantMessage("saw progress");
			}
			const text = results[0]!.content[0];
			return call("subagent", {
				action: "wait",
				roundIds: [JSON.parse(text?.type === "text" ? text.text : "{}").roundId],
				policy: "all",
			});
		}
		if (!results.length) return call("report_progress", { message: "halfway" });
		if (results.length === 1) return call("bash", { command: "printf ready > ready.txt" });
		return fauxAssistantMessage("child-verified");
	};
	faux.setResponses(Array.from({ length: 30 }, () => respond));
	try {
		await runtime.submit("progress-parent");
		await expect.poll(approvals, { timeout: 5000 }).toHaveLength(1);
		// The coder is still waiting for approval, so the round has not ended; the parent must already have the report.
		await expect.poll(() => sawProgress, { timeout: 5000 }).toBe(1);
		expect((await rounds())[0]).toMatchObject({ status: "running", progress: [{ text: "halfway" }] });
		expect(waitResults[0]).toContain("The wait ended early");
		expect(finished).toBe(0);
		const [pending] = await approvals();
		await runtime.approvals.decide(
			runtime.root.id,
			pending!.delegationTaskId,
			pending!.id,
			pending!.version,
			"allowed",
			runtime.context,
		);
		await expect.poll(() => finished, { timeout: 5000 }).toBe(1);
		expect(reports.filter((message) => message.includes("structuredOutput"))).toEqual([]);
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 15000);

it("returns structured output from every subagent action so the harness reports no contract break", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "structured-"));
	const faux = fauxProvider();
	const reports: string[] = [];
	const runtime = await createNekoRuntime({
		cwd,
		storage: "memory",
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "ask" as const },
		onReport: (error) => reports.push(error instanceof Error ? error.message : String(error)),
	});
	const rounds = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
	const approvals = async () =>
		(await runtime.approvals.list(runtime.root.id, runtime.context)).filter((a) => a.status === "pending");
	const call = (name: string, args: Record<string, string | number | number[]>) =>
		fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
	const actions: string[] = [];
	let finished = 0;
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
		const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
		if (!first.includes("structured-parent"))
			return ctx.messages.some((m) => m.role === "toolResult")
				? fauxAssistantMessage("child done")
				: call("bash", { command: "printf ready > ready.txt" });
		const last = ctx.messages.findLastIndex((m) => m.role === "user");
		const results = ctx.messages.slice(last + 1).filter((m) => m.role === "toolResult");
		if (JSON.stringify(ctx.messages[last]).includes("step-two")) {
			const receipt = ctx.messages.find((m) => m.role === "toolResult")?.content[0];
			const roundId = JSON.parse(receipt?.type === "text" ? receipt.text : "{}").roundId as number;
			const steps: Record<string, string | number | number[]>[] = [
				{ action: "send", roundId, message: "extra detail" },
				{ action: "result", roundId },
				{ action: "stop", roundId },
				{ action: "wait", roundIds: [roundId], policy: "all" },
			];
			const next = steps[results.length];
			if (next) {
				actions.push(String(next.action));
				return call("subagent", next);
			}
			finished++;
			return fauxAssistantMessage("all actions done");
		}
		return results.length
			? fauxAssistantMessage("started")
			: call("subagent", { type: "coder", mode: "background", title: "worker", task: "structured-child" });
	};
	faux.setResponses(Array.from({ length: 30 }, () => respond));
	try {
		await runtime.waitAnswer(await runtime.submit("structured-parent"));
		await expect.poll(approvals, { timeout: 5000 }).toHaveLength(1);
		await runtime.waitAnswer(await runtime.submit("step-two"));
		expect(actions).toEqual(["send", "result", "stop", "wait"]);
		expect(finished).toBe(1);
		expect((await rounds())[0]).toMatchObject({ status: "cancelled" });
		expect(reports.filter((message) => message.includes("structuredOutput"))).toEqual([]);
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 15000);

it("tells the parent and a coder how delegation, reports and job ownership work", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "mechanics-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		cwd,
		storage: "memory",
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
	});
	const seen: Record<"parent" | "child", { system: string; tools: Record<string, string> }> = {
		parent: { system: "", tools: {} },
		child: { system: "", tools: {} },
	};
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
		const who = JSON.stringify(ctx.messages.find((m) => m.role === "user")).includes("mechanics-parent")
			? "parent"
			: "child";
		const system = ctx.messages.filter((m) => m.role === "system");
		seen[who] = {
			system: system.map((m) => Object.values(m.sections ?? {}).join("\n")).join("\n"),
			tools: Object.fromEntries(system.flatMap((m) => m.toolsAdded ?? []).map((t) => [t.name, t.description])),
		};
		if (who === "child") return fauxAssistantMessage("child done");
		return ctx.messages.some((m) => m.role === "toolResult")
			? fauxAssistantMessage("integrated")
			: fauxAssistantMessage(
					[fauxToolCall("subagent", { type: "coder", mode: "background", title: "Worker", task: "mechanics-child" })],
					{ stopReason: "toolUse" },
				);
	};
	faux.setResponses(Array.from({ length: 10 }, () => respond));
	try {
		await runtime.waitAnswer(await runtime.submit("mechanics-parent"));
		await expect.poll(() => seen.child.system, { timeout: 5000 }).not.toBe("");
		const tool = seen.parent.tools.subagent ?? "";
		for (const word of ["self-contained", "wait", "send", "result", "stop", "takeover", "disjoint files", "default 4"])
			expect(tool, word).toContain(word);
		expect(seen.parent.system).toContain("Available subagent roles for create's type");
		expect(seen.parent.system).toContain("self-contained brief");
		expect(seen.parent.system).toContain('{action:"takeover", jobId, roundId}');
		expect(seen.child.system).toContain("Jobs you start belong to this round");
		expect(seen.child.system).toContain("extra instructions while you work");
		expect(seen.child.tools.report_progress).toContain("kind=blocked");
		expect(seen.child.tools.subagent).toBeUndefined();
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 15000);

it("reports the answer to an instruction sent while the round was still running", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "send-answer-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		cwd,
		storage: "memory",
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
	});
	const rounds = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let childCalls = 0;
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = async (ctx) => {
		const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
		if (first.includes("send-parent"))
			return ctx.messages.some((m) => m.role === "toolResult")
				? fauxAssistantMessage("parent done")
				: fauxAssistantMessage(
						[fauxToolCall("subagent", { type: "explore", mode: "background", title: "w", task: "send-child" })],
						{ stopReason: "toolUse" },
					);
		childCalls++;
		if (JSON.stringify(ctx.messages).includes("steer-me")) return fauxAssistantMessage("answer after the instruction");
		await gate;
		return fauxAssistantMessage("answer before the instruction");
	};
	faux.setResponses(Array.from({ length: 30 }, () => respond));
	try {
		await runtime.waitAnswer(await runtime.submit("send-parent"));
		await expect.poll(() => childCalls).toBe(1);
		const [round] = await rounds();
		await sendRound(runtime.harness, runtime.root.id, round!.taskId, "steer-me", "key", runtime.context);
		release();
		await expect.poll(async () => (await rounds())[0]?.status, { timeout: 5000 }).toBe("completed");
		expect(childCalls).toBe(2);
		expect((await rounds())[0]?.report).toBe("answer after the instruction");
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 15000);

it("does not resume a waiting parent while a cancel stops the background rounds", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "cancel-wait-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		cwd,
		storage: "memory",
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "ask" as const },
	});
	const rounds = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
	const approvals = async () =>
		(await runtime.approvals.list(runtime.root.id, runtime.context)).filter((a) => a.status === "pending");
	let resumed = 0;
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = async (ctx) => {
		const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
		const results = ctx.messages.filter((m) => m.role === "toolResult");
		if (first.includes("cancel-parent")) {
			if (!results.length)
				return fauxAssistantMessage(
					["fast", "slow"].map((title) =>
						fauxToolCall("subagent", { type: "coder", mode: "background", title, task: `${title}-child` }),
					),
					{ stopReason: "toolUse" },
				);
			if (results.length === 2) {
				const ids = results.map((r) => JSON.parse(r.content[0]!.type === "text" ? r.content[0]!.text : "{}").roundId);
				return fauxAssistantMessage([fauxToolCall("subagent", { action: "wait", roundIds: ids, policy: "any" })], {
					stopReason: "toolUse",
				});
			}
			resumed++;
			return fauxAssistantMessage("parent resumed");
		}
		// The slow child is still inside a model call when the cancel arrives, so it stops later than the fast one.
		if (first.includes("slow-child"))
			return new Promise((resolve) => setTimeout(() => resolve(fauxAssistantMessage("slow done")), 800));
		return results.length
			? fauxAssistantMessage("fast done")
			: fauxAssistantMessage([fauxToolCall("bash", { command: "printf ready > ready.txt" })], {
					stopReason: "toolUse",
				});
	};
	faux.setResponses(Array.from({ length: 30 }, () => respond));
	try {
		await runtime.submit("cancel-parent");
		await expect.poll(approvals, { timeout: 5000 }).toHaveLength(1);
		await expect.poll(async () => (await rounds()).every((r) => r.waiting?.length)).toBe(true);
		await runtime.abort();
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect((await rounds()).map((r) => r.status)).toEqual(["cancelled", "cancelled"]);
		expect(resumed).toBe(0);
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 15000);

it("ends a wait at once when a report arrived before the wait registered", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "early-report-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		cwd,
		storage: "memory",
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
		permissionSettings: { defaultMode: "ask" as const },
	});
	const rounds = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
	const call = (name: string, args: Record<string, string | number | number[]>) =>
		fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
	const waitResults: string[] = [];
	let sawReport = 0;
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = async (ctx) => {
		const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
		const results = ctx.messages.filter((m) => m.role === "toolResult");
		if (first.includes("early-parent")) {
			if (!results.length)
				return call("subagent", { type: "coder", mode: "background", title: "worker", task: "early-child" });
			if (results.length === 1) {
				// The parent is still composing its wait call while the child reports, so the report lands first.
				for (let i = 0; i < 300 && !(await rounds())[0]?.progress?.length; i++)
					await new Promise((resolve) => setTimeout(resolve, 10));
				const receipt = results[0]!.content[0];
				const roundId = JSON.parse(receipt?.type === "text" ? receipt.text : "{}").roundId as number;
				return call("subagent", { action: "wait", roundIds: [roundId], policy: "all" });
			}
			waitResults.push(JSON.stringify(results.at(-1)?.content));
			if (JSON.stringify(ctx.messages).includes("halfway")) sawReport++;
			return fauxAssistantMessage("saw the report");
		}
		if (!results.length) return call("report_progress", { message: "halfway" });
		return call("bash", { command: "printf ready > ready.txt" });
	};
	faux.setResponses(Array.from({ length: 30 }, () => respond));
	try {
		await runtime.submit("early-parent");
		await expect.poll(() => sawReport, { timeout: 5000 }).toBe(1);
		expect(waitResults[0]).toContain("The wait ended early");
		expect((await rounds())[0]).toMatchObject({ status: "running", progress: [{ text: "halfway" }] });
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 15000);

it("does not report a round again when the model already fetched its outcome", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "no-dup-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		cwd,
		storage: "memory",
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
	});
	const rounds = () => listDelegations(runtime.harness, runtime.root.id, runtime.context);
	const lastUser: string[] = [];
	let fetched = 0;
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = async (ctx) => {
		const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
		const results = ctx.messages.filter((m) => m.role === "toolResult");
		if (!first.includes("dup-parent")) return fauxAssistantMessage("DUP-FINAL");
		const last = ctx.messages.at(-1)!;
		if (last.role === "user") lastUser.push(JSON.stringify(last.content));
		if (!results.length)
			return fauxAssistantMessage(
				[fauxToolCall("subagent", { type: "explore", mode: "background", title: "w", task: "go" })],
				{
					stopReason: "toolUse",
				},
			);
		if (results.length === 1) {
			// The round ends while the parent is still busy, so its automatic report is already queued behind this turn.
			for (let i = 0; i < 300; i++) {
				const [round] = await rounds();
				if (round && !["queued", "running"].includes(round.status) && round.reportSubmission !== undefined) break;
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
			const receipt = results[0]!.content[0];
			const roundId = JSON.parse(receipt?.type === "text" ? receipt.text : "{}").roundId as number;
			fetched++;
			return fauxAssistantMessage([fauxToolCall("subagent", { action: "result", roundId })], { stopReason: "toolUse" });
		}
		return fauxAssistantMessage("parent answer");
	};
	faux.setResponses(Array.from({ length: 30 }, () => respond));
	try {
		await runtime.waitAnswer(await runtime.submit("dup-parent"));
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(fetched).toBe(1);
		expect(lastUser.filter((text) => text.includes("DUP-FINAL"))).toEqual([]);
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 15000);

it("rejects a role whose model does not exist before any subagent is created", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "ghost-model-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		cwd,
		storage: "memory",
		providers: [faux.provider],
		apiKey: "test-key",
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
	});
	const results: { isError: boolean; text: string }[] = [];
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
		const result = ctx.messages.findLast((m) => m.role === "toolResult");
		if (result) {
			results.push({ isError: result.isError, text: JSON.stringify(result.content) });
			return fauxAssistantMessage("gave up");
		}
		return fauxAssistantMessage([fauxToolCall("subagent", { type: "user:ghost", title: "g", task: "go" })], {
			stopReason: "toolUse",
		});
	};
	faux.setResponses(Array.from({ length: 4 }, () => respond));
	try {
		await runtime.roles.change(
			{
				action: "save",
				version: "",
				id: "user:ghost",
				profile: { ...profile, model: { provider: "deepseek", modelId: "no-such-model" } },
			},
			cwd,
		);
		await runtime.waitAnswer(await runtime.submit("Go"));
		expect(results).toHaveLength(1);
		expect(results[0]).toMatchObject({ isError: true });
		expect(results[0]!.text).toContain("deepseek/no-such-model");
		expect(results[0]!.text).toContain("Change the role's model in Web settings");
		expect(await listDelegations(runtime.harness, runtime.root.id, runtime.context)).toEqual([]);
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 15000);

it("shows an instruction sent to a busy subagent as queued until the child places it", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "queued-send-"));
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		cwd,
		storage: "memory",
		providers: [faux.provider],
		credentials: new InMemoryCredentialStore(),
		model: { provider: "faux", modelId: "faux-1" },
		timings: { jobStartWindowMs: 500 },
		permissionSettings: { defaultMode: "ask" },
	});
	const { harness, context, root } = runtime;
	const pending = async () => (await runtime.approvals.list(root.id, context)).filter((a) => a.status === "pending");
	const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
		const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
		const results = ctx.messages.filter((m) => m.role === "toolResult");
		if (first.includes("queued-parent"))
			return results.length
				? fauxAssistantMessage("parent free")
				: fauxAssistantMessage(
						[fauxToolCall("subagent", { type: "coder", mode: "background", title: "Worker", task: "work" })],
						{ stopReason: "toolUse" },
					);
		return results.length
			? fauxAssistantMessage("done")
			: fauxAssistantMessage([fauxToolCall("job", { action: "start", command: "sleep 30" })], {
					stopReason: "toolUse",
				});
	};
	faux.setResponses(Array.from({ length: 30 }, () => respond));
	try {
		await runtime.waitAnswer(await runtime.submit("queued-parent"));
		await expect.poll(pending).toHaveLength(1);
		const approval = (await pending())[0]!;
		const [round] = await listDelegations(harness, root.id, context);
		const queuedIn = async (id: number) => {
			const native = await (await harness.conversation(id as never, context))!.watch(context);
			try {
				return projectChatView({ ...native.value }, "faux/faux-1").queued;
			} finally {
				await native.stop();
			}
		};
		const queuedOf = () => queuedIn(round!.childId);
		expect(await queuedOf()).toEqual([]);
		await sendRound(harness, root.id, approval.delegationTaskId, "also check the docs", "k1", context);
		expect(await queuedOf()).toEqual([
			{ id: expect.any(Number), mode: "steer", preview: "also check the docs", images: 0 },
		]);
		expect(await queuedIn(root.id)).toEqual([]);
		await runtime.approvals.decide(
			root.id,
			approval.delegationTaskId,
			approval.id,
			approval.version,
			"allowed",
			context,
		);
		await expect.poll(queuedOf, { timeout: 5000 }).toEqual([]);
		await runtime.abort();
		for (const job of await root.jobs()) await root.stopJob(job.jobId);
	} finally {
		await runtime.close();
		await rm(cwd, { force: true, recursive: true });
	}
}, 15000);
