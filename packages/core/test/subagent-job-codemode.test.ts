import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { listDelegations } from "../src/subagents.ts";

const dirs: string[] = [];

afterEach(() => {
	for (const d of dirs.splice(0)) removeDirSync(d);
});

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
	fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

it("ends a coder round whose script busy-waits for its job, which the model then waits for properly", async () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "neko-job-codemode-")));
	dirs.push(dir);
	const faux = fauxProvider();
	const runtime = await createNekoRuntime({
		storage: "memory",
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		cwd: dir,
		codemodeSettings: { mode: "on" },
		codemodeLimits: { spinMs: 300 },
		timings: { jobStartWindowMs: 200 },
	});
	faux.setResponses([
		call("subagent", { type: "coder", title: "Job", task: "Run a loop job" }),
		call("codemode", {
			code: 'return await tools.job({ action: "start", command: "sleep 1; echo ready", title: "loop" });',
		}),
		// The VM clock stands still, so this never ends on its own.
		call("codemode", { code: "const t = Date.now(); while (Date.now() - t < 3000) {}\nreturn 1;" }),
		call("job", { action: "output", jobId: "job-1", since: 0, waitSeconds: 20 }),
		fauxAssistantMessage("Child done"),
		fauxAssistantMessage("Main done"),
	]);
	try {
		const job = await runtime.submit("go");
		expect(await runtime.waitAnswer(job)).toEqual({ status: "done", text: "Main done" });
		const [round] = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
		expect(round).toMatchObject({ status: "completed", report: "Child done" });
		const child = await runtime.harness.conversation(round!.childId as never, runtime.context);
		const results = (await child!.entries({ order: "ascending" }, 100, undefined, runtime.context)).items
			.flatMap((entry) => entry.model ?? [])
			.flatMap((m) => (m.role === "toolResult" ? [JSON.stringify(m.content)] : []));
		expect(results[1]).toContain("Script timed out");
		expect(results[2]).toContain("ready");
	} finally {
		await runtime.close();
	}
}, 60_000);
