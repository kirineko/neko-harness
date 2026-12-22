import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Connection } from "@earendil-works/pi-env";
import { expect, it, vi } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { createNekoRuntime, type NekoRuntime } from "../src/runtime.ts";
import type { WindowsShellResolver, WindowsShellStatus } from "../src/windows-shell.ts";
import { FILE_CACHE_LIMITS, WorkspaceFiles } from "../src/workspace-files.ts";

const MISSING: WindowsShellStatus = {
	kind: "missing",
	reason: "not_found",
	detail: "No Git Bash was found.",
	searched: ["C:\\Program Files\\Git\\bin\\bash.exe"],
};

const resolverOf = (status: WindowsShellStatus): WindowsShellResolver => ({ status: () => status });

it.each(["linux", "win32"] as const)(
	"fails shell strings with guidance but still runs argv commands when Git Bash is missing (%s)",
	async (platform) => {
		const files = new WorkspaceFiles(undefined, resolverOf(MISSING), platform);
		try {
			const env = files.env(process.cwd());
			const shell = await env.exec("echo hi", undefined, BACKGROUND_CONTEXT);
			expect(shell.ok).toBe(false);
			if (shell.ok) throw new Error("expected failure");
			expect(shell.error.code).toBe("shell_unavailable");
			expect(shell.error.message).toContain("Git for Windows");
			expect(shell.error.message).toContain("shell.path");
			expect(shell.error.message).toContain("C:\\Program Files\\Git\\bin\\bash.exe");

			const argv = await env.exec(
				[process.execPath, "-e", "process.stdout.write('argv-ok')"],
				undefined,
				BACKGROUND_CONTEXT,
			);
			expect(argv.ok).toBe(true);
			if (!argv.ok) throw new Error("expected success");
			expect(argv.value.exitCode).toBe(0);
		} finally {
			await files.close();
		}
	},
);

it("passes the discovered bash as shellPath and runs commands through the daemon only on Windows", async () => {
	const bash = process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : "/bin/sh";
	const resolver = resolverOf({ kind: "found", path: bash, source: "auto" });
	for (const [platform, type] of [
		["linux", "LocalExecutionEnv"],
		["win32", "DaemonCommandsExecutionEnv"],
	] as const) {
		const files = new WorkspaceFiles(undefined, resolver, platform);
		try {
			expect(files.shellStatus()).toEqual({ kind: "found", path: bash, source: "auto" });
			const env = files.env(process.cwd());
			expect(env.constructor.name).toBe(type);
		} finally {
			await files.close();
		}
	}
});

it("keeps a running command alive when file discovery discards its connection", async () => {
	const files = new WorkspaceFiles({ ...FILE_CACHE_LIMITS, startupMs: 0 }, undefined, "win32");
	try {
		let output = "";
		const started = Promise.withResolvers<void>();
		const running = files.env(process.cwd()).exec(
			[process.execPath, "-e", "process.stdout.write('up ');setTimeout(()=>process.stdout.write('done'),1500)"],
			{
				onOutput: (text) => {
					output += text;
					started.resolve();
				},
			},
			BACKGROUND_CONTEXT,
		);
		await started.promise;
		await expect(files.search(process.cwd(), "", new AbortController().signal)).rejects.toThrow("timed out");
		const result = await running;
		expect(result.ok && result.value.exitCode).toBe(0);
		expect(output).toBe("up done");
	} finally {
		await files.close();
	}
});

it("ends the whole process tree of running commands when closed", async () => {
	const files = new WorkspaceFiles(undefined, undefined, "win32");
	// Windows job objects also own detached children; a Unix process group does not.
	const script =
		`const c=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1e9)"],{detached:${process.platform === "win32"},stdio:"ignore"});` +
		'process.stdout.write(String(c.pid)+"\\n");setInterval(()=>{},1e9)';
	let child = 0;
	const started = Promise.withResolvers<void>();
	const running = files.env(process.cwd()).exec(
		[process.execPath, "-e", script],
		{
			onOutput: (text) => {
				child = Number.parseInt(text, 10);
				started.resolve();
			},
		},
		BACKGROUND_CONTEXT,
	);
	await started.promise;
	await files.close();
	const result = await running;
	expect(result.ok).toBe(false);
	await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow());
});

it("keeps the command connection open for a shutdown reply beyond pi-env's one-second abort grace", async () => {
	const files = new WorkspaceFiles(undefined, undefined, "win32");
	const started = Promise.withResolvers<void>();
	const kill = Connection.prototype.kill;
	let release: (() => void) | undefined;
	const delayed = vi.spyOn(Connection.prototype, "kill").mockImplementation(function (this: Connection, id, session) {
		release = () => kill.call(this, id, session);
	});
	try {
		const running = files
			.env(process.cwd())
			.exec(
				[process.execPath, "-e", "process.stdout.write('up');setInterval(()=>{},1e9)"],
				{ onOutput: () => started.resolve() },
				BACKGROUND_CONTEXT,
			);
		await started.promise;
		const closing = files.close();
		await vi.waitFor(() => expect(delayed).toHaveBeenCalledOnce());
		expect(await Promise.race([closing.then(() => "closed"), sleep(1200, "waiting")])).toBe("waiting");
		release?.();
		release = undefined;
		await closing;
		expect(await running).toMatchObject({ ok: false, error: { code: "aborted" } });
	} finally {
		delayed.mockRestore();
		release?.();
		await files.close();
	}
});

it("finishes or aborts starting commands on close and leaves no suspended Git process on Windows", {
	timeout: 30_000,
}, async () => {
	const marker = `neko.close-test=${process.pid}`;
	for (let delay = 0; delay < 16; delay += 2) {
		const files = new WorkspaceFiles(undefined, undefined, "win32");
		const env = files.env(process.cwd());
		let starting: ReturnType<typeof env.exec>[];
		try {
			const warmup = await env.exec(["git", "-c", marker, "--version"], undefined, BACKGROUND_CONTEXT);
			expect(warmup).toMatchObject({ ok: true, value: { exitCode: 0 } });
			starting = Array.from({ length: 4 }, () =>
				env.exec(["git", "-c", marker, "--version"], undefined, BACKGROUND_CONTEXT),
			);
			await sleep(delay);
		} finally {
			await files.close();
		}
		for (const result of await Promise.all(starting)) {
			if (result.ok) expect(result.value.exitCode).toBe(0);
			else expect(result.error.code).toBe("aborted");
		}
	}
	if (process.platform !== "win32") return;
	const left = execFileSync(
		"powershell.exe",
		[
			"-NoProfile",
			"-Command",
			`Get-CimInstance Win32_Process -ErrorAction Stop -Filter "Name='git.exe'" | Where-Object CommandLine -like '*${marker} *' | ForEach-Object ProcessId`,
		],
		{ encoding: "utf8" },
	)
		.split(/\s+/)
		.filter(Boolean)
		.map(Number);
	for (const pid of left) process.kill(pid);
	expect(left).toEqual([]);
});

const toolCall = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
	fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

it("closes with commands running without reporting their results as unknown", { timeout: 30_000 }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-shell-close-"));
	const open = async (responses: ReturnType<typeof fauxAssistantMessage>[]) => {
		const faux = fauxProvider();
		faux.setResponses(responses);
		return createNekoRuntime({
			storagePath: join(dir, "db.sqlite"),
			cwd: dir,
			credentials: new InMemoryCredentialStore(),
			providers: [faux.provider],
			model: { provider: "faux", modelId: "faux-1" },
		});
	};
	let runtime = await open([
		toolCall("job", { action: "start", command: "echo job-up; sleep 60", title: "t" }),
		toolCall("bash", { command: "echo up > fg-started; sleep 60" }),
	]);
	try {
		await runtime.submit("go");
		await vi.waitFor(() => readFile(join(dir, "fg-started")), { timeout: 15_000 });
		await runtime.close();

		runtime = await open([fauxAssistantMessage([fauxText("a")]), fauxAssistantMessage([fauxText("b")])]);
		await vi.waitFor(async () => expect((await toolResults(runtime)).join()).toContain('"toolName":"bash"'));
		expect((await toolResults(runtime)).join()).not.toContain("Command result unknown");
		expect((await runtime.root.jobOutput("job-1")).output.text).toBe("job-up\n");
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
});

async function openWithoutShell(dir: string, responses: ReturnType<typeof fauxAssistantMessage>[]) {
	const faux = fauxProvider();
	faux.setResponses(responses);
	return createNekoRuntime({
		storagePath: join(dir, "db.sqlite"),
		cwd: dir,
		credentials: new InMemoryCredentialStore(),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		shellResolver: resolverOf(MISSING),
	});
}

const toolResults = async (runtime: NekoRuntime) =>
	(await runtime.root.conversation.entries({}, 200, undefined, runtime.context)).items
		.filter((entry) => entry.model?.[0]?.role === "toolResult")
		.map((entry) => JSON.stringify(entry.model![0]));

it("reports the same error from the bash tool and job start, keeps the session usable and file tools working", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-shell-missing-"));
	await writeFile(join(dir, "note.txt"), "file-content");
	const runtime = await openWithoutShell(dir, [
		toolCall("bash", { command: "echo hi" }),
		toolCall("job", { action: "start", command: "echo hi", title: "t" }),
		toolCall("read", { path: "note.txt" }),
		fauxAssistantMessage([fauxText("done")]),
	]);
	try {
		expect(await runtime.waitAnswer(await runtime.submit("go"))).toEqual({ status: "done", text: "done" });
		const results = await toolResults(runtime);
		const byTool = (name: string) => results.find((text) => text.includes(`"toolName":"${name}"`)) ?? "";
		const [bash, job, read] = [byTool("bash"), byTool("job"), byTool("read")];
		for (const text of [bash, job]) {
			expect(text).toContain("Git for Windows");
			expect(text).toContain("shell.path");
		}
		expect(read).toContain("file-content");
		expect((await runtime.root.jobs()).filter((item) => item.status === "running")).toEqual([]);
		expect(runtime.shellStatus()).toMatchObject({ status: "missing", reason: "not_found" });
	} finally {
		await runtime.close();
		await rm(dir, { recursive: true, force: true });
	}
});
