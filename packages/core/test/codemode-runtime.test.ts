import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { err, FileError } from "@earendil-works/pi-durable/env";
import { LocalExecutionEnv } from "@earendil-works/pi-env";
import { afterEach, expect, it, vi } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import { CodemodeDoc } from "../src/codemode.ts";
import type { CodemodeMode } from "../src/codemode-mode.ts";
import { codemodeResultView } from "../src/projection.ts";
import { createNekoRuntime, type NekoRuntime } from "../src/runtime.ts";
import { listDelegations } from "../src/subagents.ts";
import type { ToolApproval } from "../src/tool-approvals.ts";

const model = { provider: "faux", modelId: "faux-1" };
const dirs: string[] = [];

const directory = () => {
	const d = realpathSync(mkdtempSync(join(tmpdir(), "neko-codemode-")));
	dirs.push(d);
	return d;
};

afterEach(() => {
	for (const d of dirs.splice(0)) removeDirSync(d);
});

const open = (
	faux: ReturnType<typeof fauxProvider>,
	mode: CodemodeMode | undefined,
	extra: Record<string, unknown> = {},
) =>
	createNekoRuntime({
		storage: "memory",
		providers: [faux.provider],
		model,
		cwd: directory(),
		...(mode ? { codemodeSettings: { mode } } : {}),
		...extra,
	});

const toolNames = async (runtime: NekoRuntime, id?: number) => {
	const target =
		id === undefined ? runtime.conversation : (await runtime.harness.conversation(id as never, runtime.context))!;
	return (await target.agent(runtime.context)).tools.map((t) => t.name);
};

const extensionNames = async (runtime: NekoRuntime) =>
	(await runtime.conversation.agent(runtime.context)).extensions.map((e) => e.name);

type Args = Parameters<typeof fauxToolCall>[1];

const call = (name: string, args: Args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

const toolResults = async (runtime: NekoRuntime) =>
	(await runtime.conversation.entries({ order: "ascending" }, 500, undefined, runtime.context)).items
		.flatMap((entry) => entry.model ?? [])
		.flatMap((m) => (m.role === "toolResult" ? [m] : []));

const resultText = (m: { content: { type: string; text?: string }[] }) => m.content.map((c) => c.text ?? "").join("");

it("is off by default: no codemode tool or extension", async () => {
	const faux = fauxProvider();
	faux.setResponses([fauxAssistantMessage("hi")]);
	const runtime = await open(faux, undefined);
	try {
		await runtime.waitAnswer(await runtime.submit("hello"));
		expect(await toolNames(runtime)).not.toContain("codemode");
		expect(await extensionNames(runtime)).not.toContain("codemode");
		expect(await runtime.codemodeSettings()).toEqual({ effective: { mode: "off" }, source: "default" });
	} finally {
		await runtime.close();
	}
}, 30_000);

it("runs a script that reads a file in on mode and hands back only its output", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "on");
	const cwd = (await runtime.conversation.agent(runtime.context)).cwd!;
	writeFileSync(join(cwd, "a.txt"), "one\ntwo\nthree\n");
	faux.setResponses([
		call("codemode", {
			code: `const text = await tools.read({ path: ${JSON.stringify(join(cwd, "a.txt"))} });\nreturn "chars=" + text.length;`,
		}),
		fauxAssistantMessage("done"),
	]);
	try {
		const names = await toolNames(runtime);
		expect(names).toContain("codemode");
		expect(names).toContain("bash");
		await runtime.waitAnswer(await runtime.submit("count"));
		const [result] = await toolResults(runtime);
		expect(result!.isError).toBe(false);
		expect(resultText(result as never)).toContain("chars=");
		expect(resultText(result as never)).not.toContain("three");
		expect(codemodeResultView((result as { details?: unknown }).details)?.calls).toMatchObject([
			{ name: "read", path: join(cwd, "a.txt") },
		]);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("in only mode offers codemode and main-only tools; other tools are reachable from scripts only", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "only");
	await runtime.root.setPermissionMode("auto-edit");
	const cwd = (await runtime.conversation.agent(runtime.context)).cwd!;
	faux.setResponses([
		call("bash", { command: "echo direct" }),
		call("codemode", { code: `const out = await tools.bash({ command: "echo scripted" });\nreturn out.output;` }),
		fauxAssistantMessage("done"),
	]);
	try {
		expect(await toolNames(runtime)).toEqual(["codemode", "todo", "ask_user", "subagent"]);
		const agent = await runtime.conversation.agent(runtime.context);
		expect(agent.callable.map((t) => t.name)).toEqual(expect.arrayContaining(["bash", "read", "edit", "write"]));
		expect(agent.callable.map((t) => t.name)).not.toContain("subagent");
		expect(agent.callable.map((t) => t.name)).not.toContain("codemode");
		expect(agent.callable.map((t) => t.name)).not.toContain("todo");
		await runtime.waitAnswer(await runtime.submit("go"));
		const [direct, scripted] = await toolResults(runtime);
		expect(direct!.isError).toBe(true);
		expect(scripted!.isError).toBe(false);
		expect(resultText(scripted as never)).toContain("scripted");
		expect(cwd).toBeTruthy();
	} finally {
		await runtime.close();
	}
}, 30_000);

it("does not let scripts start subagents or ask the user", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "on");
	faux.setResponses([
		call("codemode", {
			code: [
				`const failures = [];`,
				`for (const name of ["subagent", "ask_user", "todo", "codemode"]) {`,
				`  try { await tools[name]({}); failures.push(name + ":called"); } catch (error) { failures.push(name + ":missing"); }`,
				`}`,
				`return failures.join(",");`,
			].join("\n"),
		}),
		fauxAssistantMessage("done"),
	]);
	try {
		await runtime.waitAnswer(await runtime.submit("go"));
		const [result] = await toolResults(runtime);
		expect(resultText(result as never)).toContain("subagent:missing,ask_user:missing,todo:missing,codemode:missing");
		expect(await runtime.root.questions()).toEqual({ revision: 0, pending: [] });
	} finally {
		await runtime.close();
	}
}, 30_000);

const modeOf = async (runtime: NekoRuntime, id: number) =>
	(await runtime.harness.snapshot(CodemodeDoc, id as never, runtime.context))?.mode;

const sessionTools = async (runtime: NekoRuntime, id: number) => toolNames(runtime, id);

it("resolves saved > config > off, validates, and survives a reopen", async () => {
	const dir = directory();
	const faux = fauxProvider();
	const options = { storagePath: join(dir, "state.sqlite"), providers: [faux.provider], model, cwd: dir };
	let runtime = await createNekoRuntime({ ...options, codemodeSettings: { mode: "on" } });
	try {
		expect(await runtime.codemodeSettings()).toEqual({ effective: { mode: "on" }, source: "config" });
		expect(await runtime.setCodemodeMode("only")).toEqual({ effective: { mode: "only" }, source: "saved" });
		await expect(runtime.setCodemodeMode("auto" as never)).rejects.toThrow(/off, on, only/);
		expect((await runtime.codemodeSettings()).effective.mode).toBe("only");
		await runtime.close();
		runtime = await createNekoRuntime({ ...options, codemodeSettings: { mode: "on" } });
		expect(await runtime.codemodeSettings()).toEqual({ effective: { mode: "only" }, source: "saved" });
		expect(await runtime.resetCodemodeMode()).toEqual({ effective: { mode: "on" }, source: "config" });
		expect(await runtime.setCodemodeMode("off")).toEqual({ effective: { mode: "off" }, source: "saved" });
	} finally {
		await runtime.close();
	}
}, 30_000);

it("fixes the mode at creation: later changes leave sessions alone, forks inherit, restarts keep it", async () => {
	const dir = directory();
	const faux = fauxProvider();
	const options = { storagePath: join(dir, "state.sqlite"), providers: [faux.provider], model, cwd: dir };
	let runtime = await createNekoRuntime(options);
	try {
		const first = runtime.root.id;
		expect(await modeOf(runtime, first)).toBe("off");
		await runtime.setCodemodeMode("on");
		const second = await runtime.createConversation();
		await runtime.setCodemodeMode("only");
		const third = await runtime.createConversation();
		const fork = await runtime.forkConversation(second.id);
		await runtime.setCodemodeMode("off");
		const check = async () => {
			expect(await modeOf(runtime, first)).toBe("off");
			expect(await modeOf(runtime, second.id)).toBe("on");
			expect(await modeOf(runtime, third.id)).toBe("only");
			expect(await modeOf(runtime, fork.id)).toBe("on");
			expect(await sessionTools(runtime, first)).not.toContain("codemode");
			expect(await sessionTools(runtime, second.id)).toContain("codemode");
			expect(await sessionTools(runtime, second.id)).toContain("bash");
			expect(await sessionTools(runtime, third.id)).toEqual(["codemode", "todo", "ask_user", "subagent"]);
		};
		await check();
		await runtime.close();
		runtime = await createNekoRuntime(options);
		await check();
		// A fork gets its tools reconciled before its first input.
		faux.setResponses([fauxAssistantMessage("hi")]);
		await runtime.waitAnswer(await (await runtime.getConversation(fork.id))!.submit("hello"));
		expect(await sessionTools(runtime, fork.id)).toContain("codemode");
	} finally {
		await runtime.close();
	}
}, 30_000);

it("treats a session without a mode record as off, even though the extension is selected by default", async () => {
	const faux = fauxProvider();
	faux.setResponses([fauxAssistantMessage("hi")]);
	const runtime = await open(faux, "only");
	try {
		const legacy = await runtime.harness.createConversation(
			{
				ownership: { kind: "ownerless" },
				agent: { model, cwd: (await runtime.conversation.agent(runtime.context)).cwd! },
			},
			runtime.context,
		);
		const before = await legacy.agent(runtime.context);
		// New extensions apply to every session that does not name its extensions.
		expect(before.extensions.map((e) => e.name)).toContain("codemode");
		expect(before.tools.map((t) => t.name)).toContain("codemode");
		expect(await modeOf(runtime, legacy.id)).toBeUndefined();
		const session = await runtime.getConversation(legacy.id);
		expect(session).toBeDefined();
		await runtime.waitAnswer(await session!.submit("hello"));
		const after = await legacy.agent(runtime.context);
		expect(after.extensions.map((e) => e.name)).not.toContain("codemode");
		expect(after.tools.map((t) => t.name)).not.toContain("codemode");
		expect(after.tools.map((t) => t.name)).toContain("bash");
	} finally {
		await runtime.close();
	}
}, 30_000);

it("repairs the configuration on restart when the record was written but the configuration was not applied", async () => {
	const dir = directory();
	const faux = fauxProvider();
	const options = { storagePath: join(dir, "state.sqlite"), providers: [faux.provider], model, cwd: dir };
	let runtime = await createNekoRuntime(options);
	try {
		const created = await runtime.createConversation();
		expect(await sessionTools(runtime, created.id)).not.toContain("codemode");
		await runtime.harness.commit(async (tx) => {
			(await tx.doc(CodemodeDoc, created.id)).mode = "only";
		}, runtime.context);
		await runtime.close();
		runtime = await createNekoRuntime(options);
		expect(await sessionTools(runtime, created.id)).toEqual(["codemode", "todo", "ask_user", "subagent"]);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("keeps both records in effect when an only-mode session enters and leaves plan mode", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "only");
	try {
		const normal = ["codemode", "todo", "ask_user", "subagent"];
		expect(await toolNames(runtime)).toEqual(normal);
		await runtime.root.setPlanMode("plan");
		expect(await toolNames(runtime)).toEqual([...normal, "submit_plan"]);
		await runtime.root.setPlanMode("normal");
		expect(await toolNames(runtime)).toEqual(normal);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("keeps codemode when an on-mode session leaves plan mode, and a plan-mode script cannot write", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "on");
	const cwd = (await runtime.conversation.agent(runtime.context)).cwd!;
	const target = join(cwd, "guarded.txt");
	writeFileSync(target, "original");
	faux.setResponses([
		call("codemode", {
			code: [
				`const outcomes = [];`,
				`try { await tools.edit({ path: ${JSON.stringify(target)}, edits: [{ oldText: "original", newText: "changed" }] }); outcomes.push("edit:ran"); } catch (error) { outcomes.push("edit:rejected"); }`,
				`try { await tools.bash({ command: "rm -rf build && echo hi > guarded.txt" }); outcomes.push("bash:ran"); } catch (error) { outcomes.push("bash:rejected"); }`,
				`const ok = await tools.bash({ command: "echo safe" });`,
				`outcomes.push("safe:" + ok.output.trim());`,
				`return outcomes.join(",");`,
			].join("\n"),
		}),
		fauxAssistantMessage("done"),
	]);
	try {
		await runtime.root.setPlanMode("plan");
		const planTools = await toolNames(runtime);
		expect(planTools).toContain("codemode");
		expect(planTools).toContain("submit_plan");
		await runtime.waitAnswer(await runtime.submit("go"));
		const [result] = await toolResults(runtime);
		expect(resultText(result as never)).toContain("edit:rejected,bash:rejected,safe:safe");
		expect(await readFile(target, "utf8")).toBe("original");
		await runtime.root.setPlanMode("normal");
		expect(await toolNames(runtime)).toContain("codemode");
		expect(await toolNames(runtime)).not.toContain("submit_plan");
		expect(await toolNames(runtime)).toContain("edit");
	} finally {
		await runtime.close();
	}
}, 30_000);

it("gives subagents the parent's mode and gates an explore script's bash behind approval", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "only");
	await runtime.root.setPermissionMode("auto-edit");
	const cwd = (await runtime.conversation.agent(runtime.context)).cwd!;
	faux.setResponses([
		call("subagent", { type: "explore", title: "Inspect", task: "Inspect" }),
		call("codemode", {
			code: [
				`try { await tools.bash({ command: "printf approved > result.txt" }); return "ran"; }`,
				`catch (error) { return "blocked: " + error.message; }`,
			].join("\n"),
		}),
		fauxAssistantMessage("Child report"),
		fauxAssistantMessage("Main report"),
	]);
	try {
		const job = await runtime.submit("Investigate");
		let approval: ToolApproval | undefined;
		for (let i = 0; i < 500 && !approval; i++) {
			approval = (await runtime.approvals.list(runtime.root.id, runtime.context)).find((a) => a.status === "pending");
			if (!approval) await sleep(10);
		}
		expect(approval).toBeDefined();
		expect(existsSync(join(cwd, "result.txt"))).toBe(false);
		await runtime.approvals.decide(
			runtime.root.id,
			approval!.delegationTaskId,
			approval!.id,
			approval!.version,
			"denied",
			runtime.context,
		);
		await runtime.waitAnswer(job);
		expect(existsSync(join(cwd, "result.txt"))).toBe(false);
		const [round] = await listDelegations(runtime.harness, runtime.conversation.id, runtime.context);
		expect(await modeOf(runtime, round!.childId)).toBe("only");
		expect(await toolNames(runtime, round!.childId)).toEqual(["codemode", "report_progress"]);
		const child = await (await runtime.harness.conversation(round!.childId as never, runtime.context))!.agent(
			runtime.context,
		);
		const callable = child.callable.map((t) => t.name);
		expect(callable).toEqual(expect.arrayContaining(["read", "bash"]));
		for (const name of ["edit", "write", "job", "subagent", "todo"]) expect(callable).not.toContain(name);
		const results = (
			await (await runtime.harness.conversation(round!.childId as never, runtime.context))!.entries(
				{ order: "ascending" },
				100,
				undefined,
				runtime.context,
			)
		).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((m) => (m.role === "toolResult" ? [resultText(m as never)] : []));
		expect(results.join("\n")).toContain("blocked:");
	} finally {
		await runtime.close();
	}
}, 30_000);

it("lets a second script wait for a free worker and fails it as busy after the wait limit", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "on", { codemodeLimits: { maxWorkers: 1, waitMs: 300 } });
	faux.setResponses([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", { code: `await tools.bash({ command: "sleep 1.2" });\nreturn "first done";` }),
				fauxToolCall("codemode", { code: `return "second done";` }),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage("done"),
	]);
	try {
		await runtime.waitAnswer(await runtime.submit("go"));
		const texts = (await toolResults(runtime)).map((m) => resultText(m as never));
		expect(texts.some((t) => t.includes("first done"))).toBe(true);
		expect(texts.some((t) => t.includes("Codemode sandbox is busy"))).toBe(true);
		expect(texts.some((t) => t.includes("second done"))).toBe(false);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("lets a woken script wait for a worker past the limit, since its calls already took effect", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "on", {
		codemodeLimits: { maxWorkers: 1, waitMs: 300 },
		permissionSettings: { defaultMode: "ask", allow: ["bash(sleep *)"] },
	});
	const cwd = (await runtime.conversation.agent(runtime.context)).cwd!;
	faux.setResponses([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code: `await tools.write({ path: "a.txt", content: "x" });\nreturn "first done";`,
				}),
				fauxToolCall("codemode", { code: `await tools.bash({ command: "sleep 1.5" });\nreturn "second done";` }),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage("done"),
	]);
	try {
		const job = await runtime.submit("go");
		let approval: ToolApproval | undefined;
		for (let i = 0; i < 500 && !approval; i++) {
			approval = (await runtime.approvals.list(runtime.root.id, runtime.context)).find((a) => a.status === "pending");
			if (!approval) await sleep(10);
		}
		// Past the wait limit: the second script is only still running if the parked one freed the single worker.
		await sleep(600);
		await runtime.root.decideApproval({ id: approval!.id, version: approval!.version, decision: "allow_once" });
		await runtime.waitAnswer(job);
		expect(await readFile(join(cwd, "a.txt"), "utf8")).toBe("x");
		const texts = (await toolResults(runtime)).map((m) => resultText(m as never));
		expect(texts.join("\n")).not.toContain("Codemode sandbox is busy");
		expect(texts.some((t) => t.includes("first done"))).toBe(true);
		expect(texts.some((t) => t.includes("second done"))).toBe(true);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("ends a parked script at its timeout_ms deadline and cancels the approval it waited on", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "on", { permissionSettings: { defaultMode: "ask" } });
	const cwd = (await runtime.conversation.agent(runtime.context)).cwd!;
	faux.setResponses([
		call("codemode", {
			code: [
				`// @options: {"timeout_ms": 1500}`,
				`await tools.write({ path: "a.txt", content: "x" });`,
				`await tools.write({ path: "b.txt", content: "y" });`,
				`return "wrote";`,
			].join("\n"),
		}),
		fauxAssistantMessage("done"),
	]);
	try {
		await runtime.waitAnswer(await runtime.submit("go"));
		const [result] = await toolResults(runtime);
		expect(result!.isError).toBe(true);
		expect(resultText(result as never)).toContain("its deadline passed");
		expect(await runtime.root.approvals()).toMatchObject([{ status: "cancelled", viaCodemode: true }]);
		expect(existsSync(join(cwd, "a.txt"))).toBe(false);
		expect(existsSync(join(cwd, "b.txt"))).toBe(false);
	} finally {
		await runtime.close();
	}
}, 30_000);

it("stops a script when the runtime closes while it is running, and closes promptly", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "on");
	faux.setResponses([call("codemode", { code: `await tools.bash({ command: "sleep 30" });\nreturn "never";` })]);
	const job = await runtime.submit("go");
	await sleep(300);
	const started = Date.now();
	await runtime.close();
	expect(Date.now() - started).toBeLessThan(10_000);
	void job;
}, 30_000);

it("fails a script that computes without calling a tool, and frees its worker", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "on", { codemodeLimits: { maxWorkers: 1, spinMs: 400 } });
	faux.setResponses([
		call("codemode", {
			code: `text("before");\nconst t = Date.now(); while (Date.now() - t < 5000) {}\nreturn "never";`,
		}),
		call("codemode", { code: `return "next script ran";` }),
		fauxAssistantMessage("done"),
	]);
	try {
		const started = Date.now();
		await runtime.waitAnswer(await runtime.submit("go"));
		expect(Date.now() - started).toBeLessThan(10_000);
		const texts = (await toolResults(runtime)).map((m) => resultText(m as never));
		expect(texts[0]).toContain("Script timed out");
		expect(texts[0]).toContain("without calling a tool");
		expect(texts[0]).toContain("before");
		expect(texts[1]).toContain("next script ran");
	} finally {
		await runtime.close();
	}
}, 30_000);

it("does not count the time a script waits for a tool as computation", async () => {
	const faux = fauxProvider();
	const runtime = await open(faux, "on", { codemodeLimits: { spinMs: 400 } });
	faux.setResponses([
		call("codemode", {
			code: `await tools.bash({ command: "sleep 1.2" });\nlet n = 0; for (let i = 0; i < 1000; i++) n += i;\nawait tools.bash({ command: "sleep 1.2" });\nreturn "waited " + n;`,
		}),
		fauxAssistantMessage("done"),
	]);
	try {
		await runtime.waitAnswer(await runtime.submit("go"));
		const [result] = (await toolResults(runtime)).map((m) => resultText(m as never));
		expect(result).toContain("waited 499500");
		expect(result).not.toContain("timed out");
	} finally {
		await runtime.close();
	}
}, 30_000);

it.each(["off", "on", "only"] as const)("keeps history bounded in plan and %s mode", async (mode) => {
	const faux = fauxProvider();
	const runtime = await open(faux, mode);
	try {
		await runtime.root.setPlanMode("plan");
		const names = await toolNames(runtime);
		for (const name of ["search_history", "read_history"]) expect(names.includes(name)).toBe(mode !== "only");
		faux.setResponses([
			call(
				mode === "off" ? "search_history" : "codemode",
				mode === "off" ? { query: "needle" } : { code: 'return await tools.search_history({query:"needle"});' },
			),
			fauxAssistantMessage("done"),
		]);
		await runtime.waitAnswer(await runtime.submit(`needle${"a".repeat(6000)}`));
		const message = (await toolResults(runtime))[0]!;
		expect(resultText(message)).toContain("needle");
		expect(resultText(message).length).toBeLessThanOrEqual(4000);
		expect(message.isError).toBe(false);
	} finally {
		await runtime.close();
	}
});

it.each([
	[100 * 1024, false],
	[1024 * 1024, false],
	[1024 * 1024 + 1024, false],
	[100 * 1024, true],
] as const)(
	"bounds nested Bash output separately from direct output (%i bytes, missing=%s)",
	async (size, missing) => {
		const faux = fauxProvider();
		const runtime = await open(faux, "on", { permissionSettings: { defaultMode: "yolo" } });
		const command = `node -e 'process.stdout.write("HEAD"+"x".repeat(${size}-8)+"TAIL")'`;
		const read = missing
			? vi
					.spyOn(LocalExecutionEnv.prototype, "openBinaryReader")
					.mockResolvedValue(err(new FileError("not_found", "missing")))
			: undefined;
		faux.setResponses([
			call("bash", { command }),
			call("codemode", {
				code: `
 const {output,truncated}=await tools.bash({command:${JSON.stringify(command)}});
 return [output.startsWith("HEAD"),output.endsWith("TAIL"),truncated,output.includes("bytes omitted"),output.length===${size}].join(",");
 `,
			}),
			fauxAssistantMessage("done"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("go"));
			const [direct, nested] = await toolResults(runtime);
			const text = resultText(direct as never);
			expect(text).not.toContain("HEAD");
			expect(text).toContain("TAIL");
			expect(text.length).toBeLessThan(53000);
			const over = size > 1024 * 1024;
			expect(resultText(nested as never)).toContain(
				[!missing, true, missing || over, over, !missing && !over].join(","),
			);
		} finally {
			read?.mockRestore();
			await runtime.close();
		}
	},
	30000,
);
