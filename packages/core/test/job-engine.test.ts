import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { NekoInput } from "../src/input.ts";
import { type JobIo, JobManager } from "../src/job-engine.ts";
import { jobLogsDirForStorage } from "../src/job-logs.ts";
import { JOB_LIMITS } from "../src/jobs.ts";
import { createNekoRuntime, type NekoRuntime } from "../src/runtime.ts";
import { listDelegations } from "../src/subagents.ts";
import type { WindowsShellResolver } from "../src/windows-shell.ts";
import { WorkspaceFiles } from "../src/workspace-files.ts";

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

const quoteShell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** Forward slashes so Git Bash does not treat a quoted Windows path as literal backslashes. */
const shellPath = (value: string) => quoteShell(value.replaceAll("\\", "/"));

/** A shell command that prints the OS pid of a grandchild, then waits.
 * Git Bash's `$!` is an MSYS pid, so `process.kill` cannot see that process on Windows.
 */
const hangingTreeCommand = (): string => {
	const script = [
		'const {spawn}=require("node:child_process");',
		'const child=spawn(process.execPath,["-e","setInterval(()=>{},1e9)"],{stdio:"ignore"});',
		'process.stdout.write(String(child.pid)+"\\n");',
		"setInterval(()=>{},1e9)",
	].join("");
	return `${shellPath(process.execPath)} -e ${quoteShell(script)}`;
};

const until = async (check: () => boolean | Promise<boolean>, ms = 15000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error("timed out");
};

const call = (...inputs: Parameters<typeof fauxToolCall>[1][]) =>
	fauxAssistantMessage(
		inputs.map((input) => fauxToolCall("job", input)),
		{ stopReason: "toolUse" },
	);

const answer = (text: string) => fauxAssistantMessage([fauxText(text)]);

async function open(
	dir: string,
	responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],
	tokensPerSecond?: number,
) {
	const faux = fauxProvider(tokensPerSecond ? { tokensPerSecond } : undefined);
	faux.setResponses(responses);
	return createNekoRuntime({
		storagePath: join(dir, "db.sqlite"),
		cwd: dir,
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		timings: { jobStartWindowMs: 500 },
	});
}

const entries = async (runtime: NekoRuntime) =>
	(await runtime.root.conversation.entries({}, 200, undefined, runtime.context)).items;

const jobReportOf = (entry: { data?: unknown }) => (entry.data as { jobReport?: unknown } | undefined)?.jobReport;

const reports = async (runtime: NekoRuntime) =>
	(await entries(runtime)).filter((entry) => entry.kind === NekoInput.kind && jobReportOf(entry));

const toolTexts = async (runtime: NekoRuntime) =>
	(await entries(runtime))
		.filter((entry) => entry.model?.[0]?.role === "toolResult")
		.map((entry) => JSON.stringify(entry.model![0]));

async function withDir<T>(fn: (dir: string) => Promise<T>) {
	const dir = await mkdtemp(join(tmpdir(), "neko-jobs-"));
	try {
		return await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

it("returns an early exit directly and produces no report", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [call({ action: "start", command: "echo hello; exit 3" }), answer("saw it")]);
		try {
			expect(await runtime.waitAnswer(await runtime.submit("go"))).toEqual({ status: "done", text: "saw it" });
			const [job] = await runtime.root.jobs();
			expect(job).toMatchObject({ jobId: "job-1", status: "failed", exitCode: 3, command: "echo hello; exit 3" });
			expect((await toolTexts(runtime))[0]).toContain("hello");
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(await reports(runtime)).toHaveLength(0);
			expect(await runtime.root.jobOutput("job-1")).toMatchObject({ output: { text: "hello\n" } });
		} finally {
			await runtime.close();
		}
	}));

it("marks a zero exit exited and a timeout failed with its reason", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [
			call({ action: "start", command: "echo ok" }, { action: "start", command: "sleep 30", timeout: 1 }),
			answer("done"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("go"));
			const started = await runtime.root.jobs();
			const exitedId = started.find((j) => j.command === "echo ok")!.jobId;
			const timeoutId = started.find((j) => j.command === "sleep 30")!.jobId;
			await until(async () => (await runtime.root.jobs()).find((j) => j.jobId === timeoutId)?.status === "failed");
			const jobs = await runtime.root.jobs();
			expect(jobs.find((j) => j.jobId === exitedId)).toMatchObject({ status: "exited", exitCode: 0 });
			expect(jobs.find((j) => j.jobId === timeoutId)).toMatchObject({
				status: "failed",
				reason: "timeout",
				exitCode: null,
			});
			await until(async () => (await reports(runtime)).length === 1);
			expect(JSON.stringify(await reports(runtime))).not.toContain("shell exited");
		} finally {
			await runtime.close();
		}
	}));

it("rejects invalid arguments without starting a process", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [
			call(
				{ action: "start" },
				{ action: "start", command: "echo x", timeout: -1 },
				{ action: "stop" },
				{ action: "output", jobId: "job-9" },
				{ action: "output", jobId: "job-9", waitSeconds: -1 },
				{ action: "stop", jobId: "job-9" },
			),
			answer("done"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("go"));
			expect(await runtime.root.jobs()).toEqual([]);
			const text = (await toolTexts(runtime)).join("\n");
			expect(text).toContain("command must be a nonempty string");
			expect(text).toContain("timeout must be a positive number");
			expect(text).toContain("jobId must be a nonempty string");
			expect(text).toContain("waitSeconds must be a non-negative number");
			expect(text).toContain("Unknown job job-9");
		} finally {
			await runtime.close();
		}
	}));

it(
	"waits for new output or the end of a job when output is given waitSeconds",
	() =>
		withDir(async (dir) => {
			const runtime = await open(dir, [
				call({ action: "start", command: "sleep 1; echo late; sleep 1.5; echo last" }),
				call({ action: "output", jobId: "job-1", since: 0, waitSeconds: 20 }),
				call({ action: "output", jobId: "job-1", since: 5, waitSeconds: 20 }),
				call({ action: "output", jobId: "job-1", since: 10, waitSeconds: 20 }),
				answer("saw both"),
			]);
			try {
				const started = Date.now();
				expect(await runtime.waitAnswer(await runtime.submit("go"))).toEqual({ status: "done", text: "saw both" });
				expect(Date.now() - started).toBeLessThan(15_000);
				const results = (await toolTexts(runtime)).reverse();
				expect(results[1]).toContain("late");
				expect(results[2]).toContain("last");
				expect(results[3]).toContain("exited");
			} finally {
				await runtime.close();
			}
		}),
	30_000,
);

it(
	"returns from a wait when nothing arrives in time, and ignores waiting on a finished job",
	() =>
		withDir(async (dir) => {
			const runtime = await open(dir, [
				call({ action: "start", command: "sleep 30" }),
				call({ action: "output", jobId: "job-1", waitSeconds: 1 }),
				call({ action: "stop", jobId: "job-1" }),
				call({ action: "output", jobId: "job-1", waitSeconds: 30 }),
				answer("done"),
			]);
			try {
				const started = Date.now();
				await runtime.waitAnswer(await runtime.submit("go"));
				expect(Date.now() - started).toBeLessThan(15_000);
				const results = (await toolTexts(runtime)).reverse();
				expect(results[1]).toContain("No new output");
				expect(results[3]).toContain("stopped");
			} finally {
				await runtime.close();
			}
		}),
	30_000,
);

it("returns immediately for a long-running job, reports a user stop, and kills the process tree", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [
			call({ action: "start", command: hangingTreeCommand(), title: "server" }),
			answer("running"),
			answer("noted stop"),
		]);
		let child = 0;
		try {
			const started = Date.now();
			expect(await runtime.waitAnswer(await runtime.submit("go"))).toEqual({ status: "done", text: "running" });
			expect(Date.now() - started).toBeLessThan(JOB_LIMITS.startWindowMs + 3000);
			const [job] = await runtime.root.jobs();
			expect(job).toMatchObject({ status: "running", title: "server" });
			child = Number.parseInt((await runtime.root.jobOutput("job-1")).output.text.trim(), 10);
			expect(alive(child)).toBe(true);

			const stopped = await runtime.root.stopJob("job-1");
			expect(stopped.status).toBe("stopped");
			await until(() => !alive(child));
			// A user stop is reported and opens a new turn.
			await until(async () => (await reports(runtime)).length === 1);
			expect(jobReportOf((await reports(runtime))[0]!)).toMatchObject({ jobId: "job-1", status: "stopped" });
			// Stopping again returns the ended state and kills nothing.
			expect((await runtime.root.stopJob("job-1")).status).toBe("stopped");
			await expect(runtime.root.stopJob("job-404")).rejects.toThrow("Unknown job");
		} finally {
			if (child && alive(child)) process.kill(child, "SIGKILL");
			await runtime.close();
		}
	}));

it("keeps a terminal state immutable when stop races with exit", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [call({ action: "start", command: "sleep 300" }), answer("ok"), answer("noted")]);
		try {
			await runtime.waitAnswer(await runtime.submit("go"));
			const results = await Promise.all([runtime.root.stopJob("job-1"), runtime.root.stopJob("job-1")]);
			expect(results.map((r) => r.status)).toEqual(["stopped", "stopped"]);
			await until(async () => (await reports(runtime)).length === 1);
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(await reports(runtime)).toHaveLength(1);
		} finally {
			await runtime.close();
		}
	}));

it("does not report a model-initiated stop", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [
			call({ action: "start", command: "sleep 300" }),
			call({ action: "stop", jobId: "job-1" }),
			answer("stopped it"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("go"));
			expect((await runtime.root.jobs())[0]).toMatchObject({ status: "stopped" });
			await new Promise((resolve) => setTimeout(resolve, 400));
			expect(await reports(runtime)).toHaveLength(0);
		} finally {
			await runtime.close();
		}
	}));

it(
	"reports a job that ends on its own after the start window, queued behind a busy answer",
	() =>
		withDir(async (dir) => {
			const runtime = await open(
				dir,
				[
					call({ action: "start", command: "sleep 0.9; echo boom; exit 2" }),
					answer(`${"waiting ".repeat(40)}`),
					answer("handled the report"),
				],
				80,
			);
			try {
				const first = await runtime.submit("go");
				await until(async () => (await runtime.root.jobs())[0]?.status === "failed", 20000);
				expect(await runtime.waitAnswer(first)).toMatchObject({ status: "done" });
				await until(async () => (await reports(runtime)).length === 1);
				await until(async () =>
					(await entries(runtime)).some((e) => JSON.stringify(e.model?.[0] ?? "").includes("handled the report")),
				);
				const list = await entries(runtime);
				const report = list.find((e) => e.kind === NekoInput.kind && jobReportOf(e))!;
				expect(jobReportOf(report)).toEqual({ jobId: "job-1", status: "failed", exitCode: 2 });
				expect(JSON.stringify(report)).toContain("boom");
				const answers = list.filter((e) => e.model?.[0]?.role === "assistant").map((e) => JSON.stringify(e.model![0]));
				expect(answers.some((a) => a.includes("handled the report"))).toBe(true);
			} finally {
				await runtime.close();
			}
		}),
	40000,
);

it(
	"limits running jobs and lists only the newest terminal ones",
	() =>
		withDir(async (dir) => {
			const starts = Array.from({ length: 5 }, () => ({ action: "start", command: "sleep 300" }));
			const runtime = await open(dir, [call(...starts), answer("done")]);
			try {
				await runtime.waitAnswer(await runtime.submit("go"));
				const jobs = await runtime.root.jobs();
				expect(jobs.filter((j) => j.status === "running")).toHaveLength(JOB_LIMITS.maxRunning);
				expect((await toolTexts(runtime)).join("\n")).toContain("Too many running jobs");
			} finally {
				await runtime.close();
			}
		}),
	40000,
);

it(
	"settles a running job as lost after a restart, reports it once and never re-runs it",
	() =>
		withDir(async (dir) => {
			const counter = join(dir, "runs");
			const first = await open(dir, [
				call({ action: "start", command: `echo run >> ${shellPath(counter)}; printf recovered; sleep 300` }),
				answer("started"),
			]);
			await first.waitAnswer(await first.submit("go"));
			expect((await first.root.jobs())[0]!.status).toBe("running");
			await first.close();

			const second = await open(dir, [answer("saw lost")]);
			try {
				await until(async () => (await second.root.jobs())[0]?.status === "lost");
				await until(async () => (await reports(second)).length === 1);
				expect(jobReportOf((await reports(second))[0]!)).toMatchObject({ jobId: "job-1", status: "lost" });
				const recovered = await second.root.jobOutput("job-1");
				expect(recovered.output).toMatchObject({ text: "recovered", offset: 9 });
				expect((await readFile(counter, "utf8")).trim().split("\n")).toHaveLength(1);
			} finally {
				await second.close();
			}
			const third = await open(dir, [call({ action: "output", jobId: "job-1", pattern: "recovered" }), answer("done")]);
			try {
				await third.waitAnswer(await third.submit("inspect"));
				expect((await toolTexts(third))[0]).toContain("Output (next offset 9):");
				expect((await third.root.jobOutput("job-1", 9)).output.text).toBe("");
				expect(await reports(third)).toHaveLength(1);
				expect((await third.root.jobs())[0]!.status).toBe("lost");
			} finally {
				await third.close();
			}
		}),
	40000,
);

it("kills running processes on close without leaving orphans", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [call({ action: "start", command: hangingTreeCommand() }), answer("ok")]);
		await runtime.waitAnswer(await runtime.submit("go"));
		const child = Number.parseInt((await runtime.root.jobOutput("job-1")).output.text.trim(), 10);
		expect(alive(child)).toBe(true);
		try {
			await runtime.close();
			await until(() => !alive(child));
		} finally {
			if (alive(child)) process.kill(child, "SIGKILL");
		}
	}));

it("stops a conversation's running jobs when it is archived, without a report", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [call({ action: "start", command: hangingTreeCommand() }), answer("ok")]);
		let child = 0;
		try {
			const session = await runtime.createConversation();
			await session.waitAnswer(await session.submit("go"));
			child = Number.parseInt((await session.jobOutput("job-1")).output.text.trim(), 10);
			expect(alive(child)).toBe(true);
			await runtime.archiveConversation(session.id);
			await until(() => !alive(child));
			const after = await runtime.getConversation(session.id);
			expect(after).toBeUndefined();
			expect(await runtime.root.jobs()).toEqual([]);
		} finally {
			if (child && alive(child)) process.kill(child, "SIGKILL");
			await runtime.close();
		}
	}));

it("forks a conversation without its running jobs", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [call({ action: "start", command: "sleep 300" }), answer("ok")]);
		try {
			await runtime.waitAnswer(await runtime.submit("go"));
			expect((await runtime.root.jobs()).map((j) => j.status)).toEqual(["running"]);
			const fork = await runtime.forkConversation(runtime.root.id);
			expect(await fork.jobs()).toEqual([]);
			expect((await runtime.root.jobs()).map((j) => j.status)).toEqual(["running"]);
		} finally {
			await runtime.close();
		}
	}));

it(
	"offers jobs only to coder subagents",
	() =>
		withDir(async (dir) => {
			const runtime = await open(dir, [
				fauxAssistantMessage(
					[
						fauxToolCall("subagent", { type: "explore", title: "A", task: "look" }),
						fauxToolCall("subagent", { type: "plan", title: "B", task: "plan" }),
						fauxToolCall("subagent", { type: "coder", title: "C", task: "code" }),
					],
					{ stopReason: "toolUse" },
				),
				answer("r1"),
				answer("r2"),
				answer("r3"),
				answer("integrated"),
			]);
			try {
				expect(await runtime.waitAnswer(await runtime.submit("delegate"))).toMatchObject({ status: "done" });
				const parent = await runtime.root.conversation.agent(runtime.context);
				expect(parent.tools.map((tool) => tool.name)).toContain("job");
				const records = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
				expect(records.map((r) => r.role).sort()).toEqual(["coder", "explore", "plan"]);
				for (const record of records) {
					const child = await runtime.harness.conversation(record.childId as never, runtime.context);
					const names = (await child!.agent(runtime.context)).tools.map((tool) => tool.name);
					expect(names.includes("job")).toBe(record.role === "coder");
					expect(names).not.toContain("subagent");
				}
			} finally {
				await runtime.close();
			}
		}),
	30000,
);

it("cleans up a coder's running process before delivering the report", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [
			fauxAssistantMessage([fauxToolCall("subagent", { type: "coder", task: "run checks", title: "check" })], {
				stopReason: "toolUse",
			}),
			call({ action: "start", command: "sleep 30" }),
			answer("done"),
			answer("integrated"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("delegate"));
			const [round] = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
			expect(await runtime.root.jobs()).toMatchObject([{ roundId: round!.taskId, status: "stopped" }]);
			expect(await reports(runtime)).toHaveLength(0);
		} finally {
			await runtime.close();
		}
	}));

it("rejects stale coder writes until the file is read again", () =>
	withDir(async (dir) => {
		const { writeFile } = await import("node:fs/promises");
		await writeFile(join(dir, "shared"), "start");
		const file = (name: string, content?: string) =>
			fauxAssistantMessage([fauxToolCall(name, { path: "shared", ...(content ? { content } : {}) })], {
				stopReason: "toolUse",
			});
		const runtime = await open(dir, [
			fauxAssistantMessage([fauxToolCall("subagent", { type: "coder", task: "edit", title: "edit" })], {
				stopReason: "toolUse",
			}),
			file("read"),
			// External change between the model's read and write.
			...[
				async () => {
					await writeFile(join(dir, "shared"), "external");
					return file("write", "stale");
				},
			],
			answer("done"),
			answer("integrated"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("delegate"));
			expect(await readFile(join(dir, "shared"), "utf8")).toBe("external");
			const [round] = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
			const child = await runtime.harness.conversation(round!.childId as never, runtime.context);
			expect(JSON.stringify((await child!.entries({}, 50, undefined, runtime.context)).items)).toContain(
				"File conflict",
			);
		} finally {
			await runtime.close();
		}
	}));

it("lets a coder recreate a file that was deleted outside after it read it", () =>
	withDir(async (dir) => {
		const { unlink, writeFile } = await import("node:fs/promises");
		await writeFile(join(dir, "shared"), "start");
		const file = (name: string, content?: string) =>
			fauxAssistantMessage([fauxToolCall(name, { path: "shared", ...(content ? { content } : {}) })], {
				stopReason: "toolUse",
			});
		const runtime = await open(dir, [
			fauxAssistantMessage([fauxToolCall("subagent", { type: "coder", task: "edit", title: "edit" })], {
				stopReason: "toolUse",
			}),
			file("read"),
			async () => {
				await unlink(join(dir, "shared"));
				return file("read");
			},
			file("write", "fresh"),
			answer("done"),
			answer("integrated"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("delegate"));
			expect(await readFile(join(dir, "shared"), "utf8")).toBe("fresh");
		} finally {
			await runtime.close();
		}
	}));

it("rejects a write over a file that was created after the writer saw it missing", () =>
	withDir(async (dir) => {
		const file = (name: string, content?: string) =>
			fauxAssistantMessage([fauxToolCall(name, { path: "shared", ...(content ? { content } : {}) })], {
				stopReason: "toolUse",
			});
		const runtime = await open(dir, [
			file("read"),
			fauxAssistantMessage([fauxToolCall("subagent", { type: "coder", task: "create", title: "create" })], {
				stopReason: "toolUse",
			}),
			file("write", "coder"),
			answer("done"),
			// The coder has finished, so only the parent's own record of the missing file can tell it was overtaken.
			file("write", "parent"),
			answer("integrated"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("delegate"));
			expect(await readFile(join(dir, "shared"), "utf8")).toBe("coder");
			expect((await toolTexts(runtime)).join("\n")).toContain("File conflict");
		} finally {
			await runtime.close();
		}
	}));

it("supports start cwd, waitSeconds: 0, and lists running jobs when maxRunning is reached", () =>
	withDir(async (dir) => {
		const { mkdir } = await import("node:fs/promises");
		const sub = join(dir, "sub");
		await mkdir(sub);
		const runtime = await open(dir, [
			call(
				{ action: "start", command: "pwd", cwd: "sub", title: "in-sub" },
				{ action: "start", command: "sleep 30", cwd: "missing-dir" },
			),
			call(
				{ action: "start", command: "sleep 30", waitSeconds: 0, title: "bg-1" },
				{ action: "start", command: "sleep 30", waitSeconds: 0, title: "bg-2" },
				{ action: "start", command: "sleep 30", waitSeconds: 0, title: "bg-3" },
				{ action: "start", command: "sleep 30", waitSeconds: 0, title: "bg-4" },
				{ action: "start", command: "sleep 30", waitSeconds: 0, title: "bg-5" },
			),
			answer("done"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("go"));
			const texts = (await toolTexts(runtime)).join("\n");
			expect(texts).toContain("sub");
			expect(texts).toContain("does not exist");
			expect(texts).toContain("Too many running jobs (limit 4):");
			// Parallel starts race, so any one of the five can be the rejected call; the error lists the four that won.
			const limitError = (await toolTexts(runtime)).find((text) => text.includes("Too many running jobs"));
			expect(limitError?.match(/bg-\d/g)).toHaveLength(4);
		} finally {
			await runtime.close();
		}
	}));

it(
	"supports output waitFor, waitExit, pattern filtering over disk logs past 64 KiB, restartJob, and long-poll readOutput",
	() =>
		withDir(async (dir) => {
			const bigScript = [
				'console.log("EARLY_ERROR_MARKER: root cause");',
				'for (let i = 0; i < 1200; i++) console.log("noise-" + i + "-" + "x".repeat(70));',
				'setTimeout(() => console.log("READY_PORT=5173"), 250);',
				'setTimeout(() => console.log("FINAL_LINE"), 500);',
			].join("");
			const cmd = `${shellPath(process.execPath)} -e ${quoteShell(bigScript)}`;
			const runtime = await open(dir, [
				call({ action: "start", command: cmd, waitSeconds: 0, title: "builder" }),
				call({ action: "output", jobId: "job-1", waitSeconds: 15, waitFor: "READY_PORT=\\d+" }),
				call({ action: "output", jobId: "job-1", waitSeconds: 15, waitExit: true }),
				call({ action: "output", jobId: "job-1", pattern: "EARLY_ERROR_MARKER|FINAL_LINE", tailLines: 5 }),
				answer("all checked"),
			]);
			try {
				expect(await runtime.waitAnswer(await runtime.submit("go"))).toEqual({ status: "done", text: "all checked" });
				const results = (await toolTexts(runtime)).reverse();
				expect(results[1]).toContain("READY_PORT=5173");
				expect(results[2]).toContain("exited");
				expect(results[3]).toContain("EARLY_ERROR_MARKER: root cause");
				expect(results[3]).toContain("FINAL_LINE");
				expect(results[3]).not.toContain("noise-500");

				// Explicit restart creates a new jobId with same command & cwd
				const restarted = await runtime.root.restartJob("job-1");
				expect(restarted.jobId).toBe("job-2");
				expect(restarted.status).toBe("running");
				expect(restarted.command).toBe(cmd);
				// Long-poll readOutput wakes when output arrives / job exits
				const polled = await runtime.root.jobOutput("job-2", 0, { waitMs: 5000 });
				expect(polled.output.text.length).toBeGreaterThan(0);
				await until(async () => (await runtime.root.jobs()).find((j) => j.jobId === "job-2")?.status === "exited");
			} finally {
				await runtime.close();
			}
		}),
	30_000,
);

it("transfers coder handoff jobs to parent on normal completion while stopping non-handoff jobs", () =>
	withDir(async (dir) => {
		const runtime = await open(dir, [
			fauxAssistantMessage([fauxToolCall("subagent", { type: "coder", task: "start dev server", title: "dev" })], {
				stopReason: "toolUse",
			}),
			call(
				{ action: "start", command: "sleep 30", waitSeconds: 0, title: "dev-server", handoff: true },
				{ action: "start", command: "sleep 30", waitSeconds: 0, title: "temp-watcher" },
			),
			answer("dev server running as job-1"),
			answer("integrated"),
		]);
		try {
			await runtime.waitAnswer(await runtime.submit("delegate"));
			const jobs = await runtime.root.jobs();
			const handedOff = jobs.find((j) => j.title === "dev-server")!;
			const temp = jobs.find((j) => j.title === "temp-watcher")!;
			expect(handedOff.status).toBe("running");
			expect(handedOff.roundId).toBeUndefined();
			expect(temp.status).toBe("stopped");
			await runtime.root.stopJob(handedOff.jobId);
		} finally {
			await runtime.close();
		}
	}));

it(
	"coalesces multiple main-session job completion reports arriving within the coalesce window",
	() =>
		withDir(async (dir) => {
			const faux = fauxProvider();
			faux.setResponses([
				call(
					{ action: "start", command: "sleep 0.6; echo one", waitSeconds: 0, title: "j1" },
					{ action: "start", command: "sleep 0.65; echo two", waitSeconds: 0, title: "j2" },
				),
				answer("started both"),
				answer("handled batch"),
			]);
			const runtime = await createNekoRuntime({
				storagePath: join(dir, "db.sqlite"),
				cwd: dir,
				credentials: new InMemoryCredentialStore(),
				providers: [faux.provider],
				model: { provider: "faux", modelId: "faux-1" },
				timings: { jobStartWindowMs: 100, jobReportCoalesceMs: 400 },
			});
			try {
				await runtime.waitAnswer(await runtime.submit("go"));
				await until(async () => (await runtime.root.jobs()).every((j) => j.status === "exited"), 15_000);
				await until(async () => (await reports(runtime)).length >= 1, 15_000);
				await new Promise((resolve) => setTimeout(resolve, 600));
				const list = await reports(runtime);
				expect(list).toHaveLength(1);
				const meta = jobReportOf(list[0]!) as { jobId: string; items?: Array<{ jobId: string }> };
				expect(meta.items?.map((i) => i.jobId)).toEqual(["job-1", "job-2"]);
				expect(JSON.stringify(list[0])).toContain("one");
				expect(JSON.stringify(list[0])).toContain("two");
			} finally {
				await runtime.close();
			}
		}),
	30_000,
);

it("falls back to persisted job tail after restart if a stale partial disk log survives on disk", () =>
	withDir(async (dir) => {
		const storagePath = join(dir, "db.sqlite");
		const faux1 = fauxProvider();
		faux1.setResponses([
			call({ action: "start", command: "printf 'initial\\nlatest error\\n'", waitSeconds: 5 }),
			answer("done"),
		]);
		const first = await createNekoRuntime({
			storagePath,
			cwd: dir,
			credentials: new InMemoryCredentialStore(),
			providers: [faux1.provider],
			model: { provider: "faux", modelId: "faux-1" },
		});
		const conversationId = first.root.id;
		try {
			await first.waitAnswer(await first.submit("run"));
			expect((await first.root.jobs())[0]?.status).toBe("exited");
		} finally {
			await first.close();
		}

		// Simulate a stale partial log file that survived an earlier write failure before restart.
		const logPath = join(jobLogsDirForStorage(storagePath), String(conversationId), "job-1.log");
		await writeFile(logPath, "initial\n", "utf8");

		const faux2 = fauxProvider();
		faux2.setResponses([
			call({ action: "output", jobId: "job-1", pattern: "latest error" }),
			call({ action: "output", jobId: "job-1", tailLines: 5 }),
			answer("checked"),
		]);
		const second = await createNekoRuntime({
			storagePath,
			cwd: dir,
			credentials: new InMemoryCredentialStore(),
			providers: [faux2.provider],
			model: { provider: "faux", modelId: "faux-1" },
		});
		try {
			await second.waitAnswer(await second.submit("inspect"));
			const texts = (await toolTexts(second)).reverse();
			expect(texts[texts.length - 2]).toContain("latest error");
			expect(texts[texts.length - 1]).toContain("latest error");
		} finally {
			await second.close();
		}
	}));

it("pins filtered disk output to the byte offset captured before concurrent appends", () =>
	withDir(async (logDir) => {
		const manager = new JobManager({ logDir });
		const store = manager.logStore!;
		const id = 1 as ConversationId;
		const jobId = "job-1";
		const io: JobIo = {
			commit: async () => {
				throw new Error("unexpected commit");
			},
			state: async () => ({
				next: 2,
				items: [
					{
						jobId,
						title: "test",
						command: "test",
						cwd: logDir,
						startedAt: 0,
						endedAt: null,
						exitCode: null,
						status: "running",
						runnerId: 1,
					},
				],
			}),
		};
		const entry = manager.registry.ensure(id, jobId);
		const append = (text: string) => {
			entry.buffer.append(text);
			store.append(id, jobId, text);
		};
		const initial = `early\n${"x".repeat(70000)}\n`;
		append(initial);
		const read = store.readText.bind(store);
		vi.spyOn(store, "readText").mockImplementationOnce((...args) => {
			append("later\n");
			return read(...args);
		});
		const result = await manager.output(io, id, jobId, undefined, { pattern: /early|later/ });
		expect(result).toContain(`Output (next offset ${initial.length}):\nearly`);
		expect(result).not.toContain("later");
		expect((await manager.readOutput(io, id, jobId, initial.length)).output.text).toBe("later\n");
	}));

/** Run the session's commands through the daemon, as on Windows. */
async function withHelperCommands(fn: (dir: string) => Promise<void>, shell?: WindowsShellResolver) {
	const helper = new WorkspaceFiles(undefined, shell, "win32");
	const env = WorkspaceFiles.prototype.env;
	const spy = vi.spyOn(WorkspaceFiles.prototype, "env").mockImplementation((cwd) => env.call(helper, cwd));
	try {
		await withDir(fn);
	} finally {
		spy.mockRestore();
		await helper.close();
	}
}

// `$PPID` of the job's shell is the daemon only for a native bash; on Windows it is an MSYS pid.
it.skipIf(process.platform === "win32")(
	"settles a job as lost when the command helper goes away, reports it once and does not run it again",
	() =>
		withHelperCommands(async (dir) => {
			const runtime = await open(dir, [
				call({ action: "start", command: "echo run >> marker; echo $PPID; sleep 5" }),
				answer("running"),
				answer("noted"),
				call({ action: "start", command: "echo again" }),
				answer("done"),
			]);
			try {
				await runtime.waitAnswer(await runtime.submit("go"));
				await until(async () => (await runtime.root.jobOutput("job-1")).output.text.includes("\n"));
				process.kill(Number.parseInt((await runtime.root.jobOutput("job-1")).output.text, 10), "SIGKILL");

				await until(async () => (await reports(runtime)).length === 1);
				const [job] = await runtime.root.jobs();
				expect(job).toMatchObject({ status: "lost", reason: "connection-lost" });
				expect((await runtime.root.jobOutput("job-1")).output.text).toContain("Command result unknown");
				await until(async () => (await entries(runtime)).some((e) => JSON.stringify(e.model).includes("noted")));

				await runtime.waitAnswer(await runtime.submit("again"));
				expect((await runtime.root.jobs()).find((j) => j.jobId === "job-2")).toMatchObject({ status: "exited" });
				expect(await readFile(join(dir, "marker"), "utf8")).toBe("run\n");
				expect(await reports(runtime)).toHaveLength(1);
			} finally {
				await runtime.close();
			}
		}),
	30_000,
);

it.skipIf(process.platform === "win32")(
	"tells the model a foreground command's result is unknown when the helper goes away, then runs the next one",
	() =>
		withHelperCommands(async (dir) => {
			const bash = (command: string) =>
				fauxAssistantMessage([fauxToolCall("bash", { command })], { stopReason: "toolUse" });
			const runtime = await open(dir, [
				bash("echo run >> marker; echo $PPID > pid; sleep 5"),
				bash("echo next-command"),
				answer("done"),
			]);
			try {
				const submitted = await runtime.submit("go");
				const pid = async () => Number.parseInt(await readFile(join(dir, "pid"), "utf8").catch(() => ""), 10);
				await until(async () => (await pid()) > 0);
				process.kill(await pid(), "SIGKILL");

				expect(await runtime.waitAnswer(submitted)).toEqual({ status: "done", text: "done" });
				const [next, lost] = await toolTexts(runtime);
				expect(lost).toContain("Command result unknown");
				expect(next).toContain("next-command");
				expect(await readFile(join(dir, "marker"), "utf8")).toBe("run\n");
			} finally {
				await runtime.close();
			}
		}),
	30_000,
);

it(
	"keeps timeout and stop outcomes for commands run by the helper",
	() =>
		withHelperCommands(async (dir) => {
			const runtime = await open(dir, [
				call({ action: "start", command: "sleep 30", timeout: 1 }, { action: "start", command: hangingTreeCommand() }),
				answer("running"),
				answer("noted"),
				answer("noted"),
			]);
			let child = 0;
			try {
				await runtime.waitAnswer(await runtime.submit("go"));
				const jobs = async () => new Map((await runtime.root.jobs()).map((j) => [j.command === "sleep 30", j]));
				// Both start in one turn, so which of them becomes job-1 is not fixed.
				const tree = (await jobs()).get(false)!.jobId;
				await until(async () => (await runtime.root.jobOutput(tree)).output.text.includes("\n"));
				child = Number.parseInt((await runtime.root.jobOutput(tree)).output.text.trim(), 10);
				await until(async () => (await jobs()).get(true)?.status === "failed");
				expect((await jobs()).get(true)).toMatchObject({ reason: "timeout" });

				expect((await runtime.root.stopJob((await jobs()).get(false)!.jobId)).status).toBe("stopped");
				await until(() => !alive(child));
				expect((await jobs()).get(false)).toMatchObject({ status: "stopped", reason: "aborted" });
			} finally {
				if (child && alive(child)) process.kill(child, "SIGKILL");
				await runtime.close();
			}
		}),
	30_000,
);

it("reports a shell that cannot start through the helper as could not start", () =>
	withHelperCommands(
		async (dir) => {
			const runtime = await open(dir, [call({ action: "start", command: "echo x" }), answer("done")]);
			try {
				await runtime.waitAnswer(await runtime.submit("go"));
				expect((await runtime.root.jobs())[0]).toMatchObject({ status: "failed", reason: "spawn-error" });
			} finally {
				await runtime.close();
			}
		},
		{ status: () => ({ kind: "found", path: "/nonexistent/bash", source: "config" }) },
	));

// Pi finishes after 100 ms of post-exit silence. Wait for the first write in this test's private cwd.
const lingeringOutput = (code: number) => {
	const script = [
		'process.stdout.write("tick\\n", () => require("node:fs").writeFileSync("ticker.ready", ""));',
		'setInterval(() => console.log("tick"), 20);',
		"setTimeout(() => process.exit(), 5000);",
	].join("");
	return `${shellPath(process.execPath)} -e ${quoteShell(script)} & while [ ! -f ticker.ready ]; do sleep 0.02; done; exit ${code}`;
};

it.each([
	[0, 5],
	[7, 0],
] as const)(
	"keeps job timeout failure when shell exited %i (waitSeconds %i)",
	(code, waitSeconds) =>
		withDir(async (dir) => {
			const command = lingeringOutput(code);
			const runtime = await open(dir, [
				call({ action: "start", command, timeout: 2, waitSeconds }),
				answer("ok"),
				answer("reported"),
			]);
			try {
				await runtime.waitAnswer(await runtime.submit("go"));
				if (!waitSeconds) await until(async () => (await reports(runtime)).length === 1);
				const [job] = await runtime.root.jobs();
				expect(job).toMatchObject({ status: "failed", reason: "timeout", exitCode: null });
				const completed = await reports(runtime);
				expect(completed).toHaveLength(waitSeconds ? 0 : 1);
				const description = waitSeconds ? (await toolTexts(runtime))[0] : JSON.stringify(completed[0]);
				expect(description).toContain("timed out after 2 seconds");
				expect(description).toMatch(new RegExp(`shell exited with code ${code} after [0-9]+ ms`));
			} finally {
				await runtime.close();
			}
		}),
	20000,
);

it(
	"includes the prior shell exit in foreground Bash timeout errors",
	() =>
		withDir(async (dir) => {
			const runtime = await open(dir, [
				fauxAssistantMessage([fauxToolCall("bash", { command: lingeringOutput(5), timeout: 2 })], {
					stopReason: "toolUse",
				}),
				answer("ok"),
			]);
			try {
				await runtime.waitAnswer(await runtime.submit("go"));
				const [text] = await toolTexts(runtime);
				expect(text).toContain("timed out");
				expect(text).toContain("shell exited with code 5 after");
			} finally {
				await runtime.close();
			}
		}),
	15000,
);
