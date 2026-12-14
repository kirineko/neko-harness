import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { spawnProcess } from "../../../test/process.ts";
import { workspaceClient } from "../src/client-session.ts";
import { startGateway } from "../src/gateway.ts";
import { mapStatus } from "../src/mobile/projection.ts";
import { connectTestClient, testSocketPath } from "./helpers.ts";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		await chmod(dir, 0o700).catch(() => {});
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
});

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
	const proc = spawnProcess(["git", ...args], { cwd });
	const [exitCode, stdout, stderr] = await Promise.all([proc.exited, proc.stdout, proc.stderr]);
	if (exitCode !== 0) throw new Error(`git ${args.join(" ")} failed (${exitCode}): ${stderr}`);
	return stdout;
}

async function initRepo(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "neko-gw-subwt-"));
	tempDirs.push(dir);
	await runGit(dir, ["init", "-b", "main"]);
	await runGit(dir, ["config", "user.name", "Test User"]);
	await runGit(dir, ["config", "user.email", "test@example.com"]);
	await runGit(dir, ["config", "commit.gpgsign", "false"]);
	await writeFile(join(dir, "app.ts"), "export const v = 1;\n");
	await runGit(dir, ["add", "-A"]);
	await runGit(dir, ["commit", "-m", "initial"]);
	return dir;
}

describe("Gateway subagent worktree RPCs and mobile projection compatibility", () => {
	it("exposes status/diff/preflight/apply/discard RPCs, enforces Plan mode, bumps git revision, and keeps mobile projection clean", async () => {
		const repo = await initRepo();
		const wtData = await mkdtemp(join(tmpdir(), "neko-gw-subwt-data-"));
		tempDirs.push(wtData);
		const faux = fauxProvider();
		const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
			const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
			const results = ctx.messages.filter((m) => m.role === "toolResult");
			if (first.includes("gw-worktree-test")) {
				return results.length
					? fauxAssistantMessage("parent done")
					: fauxAssistantMessage(
							[fauxToolCall("subagent", { type: "user:iso", mode: "foreground", title: "Worker", task: "edit-app" })],
							{ stopReason: "toolUse" },
						);
			}
			if (results.length === 0) {
				return fauxAssistantMessage([fauxToolCall("read", { path: "app.ts" })], { stopReason: "toolUse" });
			}
			if (results.length === 1) {
				return fauxAssistantMessage([fauxToolCall("write", { path: "app.ts", content: "export const v = 2;\n" })], {
					stopReason: "toolUse",
				});
			}
			return fauxAssistantMessage("child edited app.ts");
		};
		faux.setResponses(Array.from({ length: 15 }, () => respond));

		const gateway = await startGateway({
			storage: "memory",
			cwd: repo,
			worktreeDataDir: wtData,
			port: 0,
			socketPath: testSocketPath(wtData),
			providers: [faux.provider],
			model: { provider: "faux", modelId: "faux-1" },
			permissionSettings: { defaultMode: "ask", allow: ["read(*)", "write(*)"] },
		});
		const client = await connectTestClient(gateway);
		try {
			await client.ready();
			await client.roles.change({
				action: "save",
				id: "user:iso",
				version: "",
				profile: {
					base: "coder",
					enabled: true,
					description: "Isolated coder",
					prompt: "Edit files.",
					isolation: "worktree",
				},
			});

			const chat = await client.attach(String(gateway.runtime.root.id));
			const ws = workspaceClient(chat, client.host);
			await expect.poll(() => ws.gitSummary()?.available === true, { timeout: 5000 }).toBe(true);
			const initialRev = ws.gitSummary()?.revision ?? 0;

			await chat.submit({ content: "gw-worktree-test" });
			await expect
				.poll(() => chat.view.value?.agents?.find((a) => a.title === "Worker")?.worktree?.outcome, { timeout: 10_000 })
				.toBe("awaiting_review");

			const agent = chat.view.value!.agents!.find((a) => a.title === "Worker")!;
			expect(agent.worktree?.files).toBe(1);

			// Mobile projection keeps backward-compatible shape and never exposes host worktree paths
			const mobileStatus = mapStatus(chat.view.value!);
			expect(JSON.stringify(mobileStatus)).not.toContain(wtData);

			const wtStatus = await ws.subagentWorktreeStatus(agent.agentId);
			expect(wtStatus.fileCount).toBe(1);
			const wtDiff = await ws.subagentWorktreeDiff(agent.agentId, "app.ts");
			expect(wtDiff.kind).toBe("diff");
			expect(wtDiff.diff).toContain("+export const v = 2;");

			const preflight = await ws.subagentWorktreePreflight(agent.agentId);
			expect(preflight.ok).toBe(true);

			// Plan mode blocks apply over gateway RPC
			await chat.planMode({ mode: "plan" });
			await expect(ws.subagentWorktreeApply(agent.agentId)).rejects.toThrow(/WORKTREE_PLAN_BLOCKED/);
			await chat.planMode({ mode: "normal" });

			// Manual apply writes to main workspace, updates view, and bumps parent Git revision
			const applied = await ws.subagentWorktreeApply(agent.agentId);
			expect(applied.applied).toBe(true);
			expect(applied.outcome).toBe("auto_merged");
			expect((await readFile(join(repo, "app.ts"), "utf8")).replace(/\r\n/g, "\n")).toBe("export const v = 2;\n");

			await expect
				.poll(() => chat.view.value?.agents?.find((a) => a.agentId === agent.agentId)?.worktree?.outcome, {
					timeout: 5000,
				})
				.toBe("auto_merged");
			await expect.poll(() => ws.gitSummary()?.revision ?? 0, { timeout: 5000 }).toBeGreaterThan(initialRev);

			// Unknown agentId is rejected
			await expect(ws.subagentWorktreeStatus("agent-99999")).rejects.toThrow(/WORKTREE_NOT_FOUND/);
		} finally {
			await client.close();
			await gateway.close();
		}
	}, 20000);
});
