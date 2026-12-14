import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { spawnProcess } from "../../../test/process.ts";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { createNekoRuntime } from "../src/runtime.ts";
import { listDelegations, listSubagents } from "../src/subagents.ts";

const tempDirs: string[] = [];

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		await chmod(dir, 0o700).catch(() => {});
		await rm(dir, { recursive: true, force: true }).catch(() => {});
	}
});

async function readText(path: string): Promise<string> {
	return (await readFile(path, "utf8")).replace(/\r\n/g, "\n");
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
	const proc = spawnProcess(["git", ...args], { cwd });
	const [exitCode, stdout, stderr] = await Promise.all([proc.exited, proc.stdout, proc.stderr]);
	if (exitCode !== 0) throw new Error(`git ${args.join(" ")} failed (${exitCode}): ${stderr}`);
	return stdout;
}

async function createGitRepo(options?: { commit?: boolean }): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "neko-subwt-repo-"));
	tempDirs.push(dir);
	await runGit(dir, ["init", "-b", "main"]);
	await runGit(dir, ["config", "user.name", "Test User"]);
	await runGit(dir, ["config", "user.email", "test@example.com"]);
	await runGit(dir, ["config", "commit.gpgsign", "false"]);
	if (options?.commit !== false) {
		await writeFile(join(dir, "shared.ts"), "export const value = 1;\n");
		await runGit(dir, ["add", "-A"]);
		await runGit(dir, ["commit", "-m", "initial"]);
	}
	return dir;
}

describe("Subagent worktree isolation lifecycle", () => {
	it("runs parallel isolated coders in yolo, auto-applies both cleanly, retains branches, and reconstructs same-path on continue", async () => {
		const repo = await createGitRepo();
		const wtData = await mkdtemp(join(tmpdir(), "neko-subwt-data-"));
		tempDirs.push(wtData);
		const faux = fauxProvider();
		const runtime = await createNekoRuntime({
			storage: "memory",
			cwd: repo,
			worktreeDataDir: wtData,
			providers: [faux.provider],
			credentials: new InMemoryCredentialStore(),
			model: { provider: "faux", modelId: "faux-1" },
			permissionSettings: { defaultMode: "yolo" },
		});

		const childSystemPrompts: string[] = [];
		const childCwds: string[] = [];
		const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
			const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
			const lastUser = JSON.stringify(ctx.messages.findLast((m) => m.role === "user"));
			const lastUserIdx = ctx.messages.findLastIndex((m) => m.role === "user");
			const turnResults = ctx.messages.slice(lastUserIdx + 1).filter((m) => m.role === "toolResult");
			const sys = ctx.messages
				.filter((m) => m.role === "system")
				.map((m) => Object.values(m.sections ?? {}).join("\n"))
				.join("\n");

			if (lastUser.includes("continue-alpha")) {
				if (turnResults.length === 0) {
					const agentId = /agent-\d+/.exec(lastUser)?.[0] ?? "";
					return fauxAssistantMessage(
						[
							fauxToolCall("subagent", {
								action: "continue",
								agentId,
								mode: "foreground",
								title: "Alpha R2",
								task: "write-alpha-r2",
							}),
						],
						{ stopReason: "toolUse" },
					);
				}
				return fauxAssistantMessage("alpha r2 done");
			}
			if (first.includes("run-two-coders")) {
				if (turnResults.length === 0) {
					return fauxAssistantMessage(
						[
							fauxToolCall("subagent", { type: "user:iso", mode: "foreground", title: "Alpha", task: "write-alpha" }),
							fauxToolCall("subagent", { type: "user:iso", mode: "foreground", title: "Beta", task: "write-beta" }),
						],
						{ stopReason: "toolUse" },
					);
				}
				return fauxAssistantMessage("both done");
			}

			childSystemPrompts.push(sys);
			const cwdMatch = /isolated working copy \(([^)]+)\)/.exec(sys);
			if (cwdMatch?.[1]) childCwds.push(cwdMatch[1]);

			if (lastUser.includes("write-alpha-r2")) {
				if (turnResults.length === 0) {
					return fauxAssistantMessage(
						[fauxToolCall("write", { path: "alpha2.ts", content: "export const a2 = 2;\n" })],
						{ stopReason: "toolUse" },
					);
				}
				return fauxAssistantMessage("alpha round 2 complete");
			}
			if (first.includes("write-alpha")) {
				if (turnResults.length === 0) {
					return fauxAssistantMessage([fauxToolCall("write", { path: "alpha.ts", content: "export const a = 1;\n" })], {
						stopReason: "toolUse",
					});
				}
				return fauxAssistantMessage("alpha complete");
			}
			if (first.includes("write-beta")) {
				if (turnResults.length === 0) {
					return fauxAssistantMessage([fauxToolCall("write", { path: "beta.ts", content: "export const b = 1;\n" })], {
						stopReason: "toolUse",
					});
				}
				return fauxAssistantMessage("beta complete");
			}
			return fauxAssistantMessage("ok");
		};
		faux.setResponses(Array.from({ length: 30 }, () => respond));

		try {
			await runtime.roles.change(
				{
					action: "save",
					id: "user:iso",
					version: "",
					profile: {
						base: "coder",
						enabled: true,
						description: "Isolated coder",
						prompt: "Write scoped files.",
						isolation: "worktree",
					},
				},
				repo,
			);

			await runtime.waitAnswer(await runtime.submit("run-two-coders"));

			// Both files auto-applied cleanly to the main repository!
			expect(await readText(join(repo, "alpha.ts"))).toBe("export const a = 1;\n");
			expect(await readText(join(repo, "beta.ts"))).toBe("export const b = 1;\n");

			// Child prompts included honest uninitialized-dependency & isolation boundary notice
			expect(childSystemPrompts.some((s) => s.includes("node_modules") && s.includes("isolated working copy"))).toBe(
				true,
			);

			const summaries = await listSubagents(runtime.harness, runtime.root.id, runtime.context);
			expect(summaries).toHaveLength(2);
			for (const s of summaries) {
				expect(s.worktree?.outcome).toBe("auto_merged");
				expect(s.worktree?.status).toBe("directory_cleaned");
				expect(s.worktree?.files).toBe(1);
			}

			// Retained directories are cleaned, while safety-net branches exist in Git
			const records = await runtime.worktrees.list();
			expect(records).toHaveLength(2);
			for (const rec of records) {
				expect(existsSync(rec.worktreeRoot)).toBe(false);
				expect((await runGit(repo, ["branch", "--list", rec.branch])).trim()).toContain(rec.branch);
			}

			// Session changes normalize isolated subagent edits to workspace-relative paths (not "outside workspace" / no raw worktree path)
			const sessionChanges = await runtime.root.changes();
			expect(sessionChanges.files.some((f) => f.path === "alpha.ts" && !f.outside)).toBe(true);
			expect(JSON.stringify(sessionChanges)).not.toContain(wtData);

			// Registered workspaces never include internal managed worktree directories
			const workspaces = await runtime.listWorkspaces();
			expect(await Promise.all(workspaces.map((w) => realpath(w.path)))).toEqual([await realpath(repo)]);

			// Round 2 continue on Alpha: reconstructs at the EXACT SAME path and applies ONLY Round 2 delta
			const alpha = summaries.find((s) => s.title === "Alpha")!;
			const alphaRecord = records.find((r) => r.id === alpha.worktree?.worktreeId)!;
			await runtime.waitAnswer(await runtime.submit(`continue-alpha ${alpha.agentId}`));

			expect(await readText(join(repo, "alpha2.ts"))).toBe("export const a2 = 2;\n");
			expect(existsSync(alphaRecord.worktreeRoot)).toBe(false);
			// Same deterministic cwd was reused in Round 2
			expect(childCwds.filter((c) => c === alphaRecord.effectiveCwd).length).toBeGreaterThanOrEqual(2);
		} finally {
			await runtime.close();
		}
	}, 20000);

	it("gracefully falls back to shared workspace in non-Git or unborn repos with explicit fallbackReason", async () => {
		const nonGit = await mkdtemp(join(tmpdir(), "neko-subwt-nongit-"));
		tempDirs.push(nonGit);
		const faux = fauxProvider();
		const runtime = await createNekoRuntime({
			storage: "memory",
			cwd: nonGit,
			providers: [faux.provider],
			credentials: new InMemoryCredentialStore(),
			model: { provider: "faux", modelId: "faux-1" },
		});

		const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
			const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
			const results = ctx.messages.filter((m) => m.role === "toolResult");
			if (first.includes("fallback-test")) {
				return results.length
					? fauxAssistantMessage("parent done")
					: fauxAssistantMessage(
							[fauxToolCall("subagent", { type: "user:iso", mode: "foreground", title: "Fallback", task: "write-fb" })],
							{ stopReason: "toolUse" },
						);
			}
			if (results.length === 0) {
				return fauxAssistantMessage([fauxToolCall("write", { path: "fb.txt", content: "shared ok\n" })], {
					stopReason: "toolUse",
				});
			}
			return fauxAssistantMessage("child done");
		};
		faux.setResponses(Array.from({ length: 10 }, () => respond));

		try {
			await runtime.roles.change(
				{
					action: "save",
					id: "user:iso",
					version: "",
					profile: {
						base: "coder",
						enabled: true,
						description: "Isolated coder",
						prompt: "Write files.",
						isolation: "worktree",
					},
				},
				nonGit,
			);
			await runtime.waitAnswer(await runtime.submit("fallback-test"));

			expect(await readText(join(nonGit, "fb.txt"))).toBe("shared ok\n");
			const [summary] = await listSubagents(runtime.harness, runtime.root.id, runtime.context);
			expect(summary?.worktree).toEqual({
				isolation: "worktree",
				outcome: "fallback_shared",
				fallbackReason: "not_repo",
			});
			const [round] = await listDelegations(runtime.harness, runtime.root.id, runtime.context);
			expect(round?.worktree?.outcome).toBe("fallback_shared");
			expect(round?.worktree?.fallbackReason).toBe("not_repo");
		} finally {
			await runtime.close();
		}
	}, 15000);

	it("keeps worktree for review in ask, blocks apply in Plan mode, protects conflicts, and blocks continue after discard", async () => {
		const repo = await createGitRepo();
		const wtData = await mkdtemp(join(tmpdir(), "neko-subwt-data2-"));
		tempDirs.push(wtData);
		const faux = fauxProvider();
		const runtime = await createNekoRuntime({
			storage: "memory",
			cwd: repo,
			worktreeDataDir: wtData,
			providers: [faux.provider],
			credentials: new InMemoryCredentialStore(),
			model: { provider: "faux", modelId: "faux-1" },
			permissionSettings: { defaultMode: "ask", allow: ["read(*)", "write(*)"] },
		});

		const continueErrors: string[] = [];
		const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
			const first = JSON.stringify(ctx.messages.find((m) => m.role === "user"));
			const lastUser = JSON.stringify(ctx.messages.findLast((m) => m.role === "user"));
			const lastUserIdx = ctx.messages.findLastIndex((m) => m.role === "user");
			const turnResults = ctx.messages.slice(lastUserIdx + 1).filter((m) => m.role === "toolResult");
			if (lastUser.includes("try-continue")) {
				if (turnResults.length > 0) {
					continueErrors.push(JSON.stringify(turnResults[0]));
					return fauxAssistantMessage("continue rejected");
				}
				const agentId = /agent-\d+/.exec(lastUser)?.[0] ?? "";
				return fauxAssistantMessage(
					[fauxToolCall("subagent", { action: "continue", agentId, mode: "foreground", title: "Again", task: "more" })],
					{ stopReason: "toolUse" },
				);
			}
			if (first.includes("review-coder")) {
				return turnResults.length
					? fauxAssistantMessage("done")
					: fauxAssistantMessage(
							[
								fauxToolCall("subagent", {
									type: "user:iso",
									mode: "foreground",
									title: "Reviewer",
									task: "edit-shared",
								}),
							],
							{ stopReason: "toolUse" },
						);
			}
			// Read before write (required by existing shared-baseline guard)
			if (turnResults.length === 0) {
				return fauxAssistantMessage([fauxToolCall("read", { path: "shared.ts" })], { stopReason: "toolUse" });
			}
			if (turnResults.length === 1) {
				return fauxAssistantMessage(
					[fauxToolCall("write", { path: "shared.ts", content: "export const value = 42;\n" })],
					{ stopReason: "toolUse" },
				);
			}
			return fauxAssistantMessage("edited in isolated copy");
		};
		faux.setResponses(Array.from({ length: 20 }, () => respond));

		try {
			await runtime.roles.change(
				{
					action: "save",
					id: "user:iso",
					version: "",
					profile: {
						base: "coder",
						enabled: true,
						description: "Isolated coder",
						prompt: "Write files.",
						isolation: "worktree",
					},
				},
				repo,
			);
			await runtime.waitAnswer(await runtime.submit("review-coder"));

			// In auto-edit mode, edits inside the isolated copy succeeded without approval,
			// while settlement retained the copy as `awaiting_review` without touching parent!
			expect(await readText(join(repo, "shared.ts"))).toBe("export const value = 1;\n");
			const [sub] = await listSubagents(runtime.harness, runtime.root.id, runtime.context);
			expect(sub?.worktree?.outcome).toBe("awaiting_review");
			expect(sub?.worktree?.status).toBe("active");

			const wtStatus = await runtime.root.subagentWorktreeStatus(sub!.agentId);
			expect(wtStatus.fileCount).toBe(1);
			const wtDiff = await runtime.root.subagentWorktreeDiff(sub!.agentId, "shared.ts");
			expect(wtDiff.kind).toBe("diff");
			expect(wtDiff.diff).toContain("+export const value = 42;");

			// Enter Plan mode -> manual apply MUST be blocked, while read-only status/diff still works!
			await runtime.root.setPlanMode("plan");
			await expect(runtime.root.subagentWorktreeApply(sub!.agentId)).rejects.toThrow(/WORKTREE_PLAN_BLOCKED/);
			expect((await runtime.root.subagentWorktreeStatus(sub!.agentId)).fileCount).toBe(1);
			await runtime.root.setPlanMode("normal");

			// Overlapping edit in parent -> preflight & apply detect conflict without corrupting parent
			await writeFile(join(repo, "shared.ts"), "export const value = 999;\n");
			const pre = await runtime.root.subagentWorktreePreflight(sub!.agentId);
			expect(pre.ok).toBe(false);
			expect(pre.reason).toBe("conflict");
			const applyConflict = await runtime.root.subagentWorktreeApply(sub!.agentId);
			expect(applyConflict.applied).toBe(false);
			expect(applyConflict.outcome).toBe("conflict");
			expect(await readText(join(repo, "shared.ts"))).toBe("export const value = 999;\n");

			// Discard requires force confirmation when unmerged; after discard, continue MUST be rejected (never falls back)
			await expect(runtime.root.subagentWorktreeDiscard(sub!.agentId)).rejects.toThrow(/WORKTREE_CONFIRM_REQUIRED/);
			await runtime.root.subagentWorktreeDiscard(sub!.agentId, { force: true });
			const [afterDiscard] = await listSubagents(runtime.harness, runtime.root.id, runtime.context);
			expect(afterDiscard?.worktree?.outcome).toBe("discarded");

			await runtime.waitAnswer(await runtime.submit(`try-continue ${sub!.agentId}`));
			expect(continueErrors[0]).toContain("WORKTREE_DISCARDED");
		} finally {
			await runtime.close();
		}
	}, 20000);

	it("auto-applies ordinary edits in auto-edit, prevents worktree leak across SQLite restart, and resolves conflicts via subagent resolve", async () => {
		const repo = await createGitRepo();
		const wtData = await mkdtemp(join(tmpdir(), "neko-subwt-data3-"));
		const dbDir = await mkdtemp(join(tmpdir(), "neko-subwt-db-"));
		const storagePath = join(dbDir, "neko.sqlite");
		tempDirs.push(wtData, dbDir);
		const faux = fauxProvider();

		const respond: import("@earendil-works/pi-ai").FauxResponseFactory = (ctx) => {
			const lastUser = JSON.stringify(ctx.messages.findLast((m) => m.role === "user"));
			const lastUserIdx = ctx.messages.findLastIndex((m) => m.role === "user");
			const turnResults = ctx.messages.slice(lastUserIdx + 1).filter((m) => m.role === "toolResult");
			if (lastUser.includes("auto-edit-plain")) {
				return turnResults.length
					? fauxAssistantMessage("done auto-edit")
					: fauxAssistantMessage(
							[fauxToolCall("subagent", { type: "user:iso", mode: "foreground", title: "Plain", task: "write-plain" })],
							{ stopReason: "toolUse" },
						);
			}
			if (lastUser.includes("conflict-and-resolve")) {
				if (turnResults.length === 0) {
					return fauxAssistantMessage(
						[
							fauxToolCall("subagent", {
								type: "user:iso",
								mode: "foreground",
								title: "Conflicter",
								task: "edit-shared-conflict",
							}),
						],
						{ stopReason: "toolUse" },
					);
				}
				if (turnResults.length === 1) {
					const text = JSON.stringify(turnResults[0]);
					const agentId = /agent-\d+/.exec(text)?.[0] ?? "";
					return fauxAssistantMessage([fauxToolCall("subagent", { action: "resolve", agentId })], {
						stopReason: "toolUse",
					});
				}
				return fauxAssistantMessage("resolved conflict");
			}
			if (lastUser.includes("write-plain")) {
				return turnResults.length
					? fauxAssistantMessage("wrote plain.ts")
					: fauxAssistantMessage([fauxToolCall("write", { path: "plain.ts", content: "export const ok = 1;\n" })], {
							stopReason: "toolUse",
						});
			}
			if (lastUser.includes("edit-shared-conflict")) {
				if (turnResults.length === 0) {
					return fauxAssistantMessage([fauxToolCall("read", { path: "shared.ts" })], { stopReason: "toolUse" });
				}
				if (turnResults.length === 1) {
					return fauxAssistantMessage(
						[fauxToolCall("write", { path: "shared.ts", content: "export const n = 777;\n" })],
						{ stopReason: "toolUse" },
					);
				}
				return fauxAssistantMessage("edited shared.ts");
			}
			return fauxAssistantMessage("ok");
		};
		faux.setResponses(Array.from({ length: 20 }, () => respond));

		const rt1 = await createNekoRuntime({
			storage: "sqlite",
			storagePath,
			cwd: repo,
			worktreeDataDir: wtData,
			providers: [faux.provider],
			credentials: new InMemoryCredentialStore(),
			model: { provider: "faux", modelId: "faux-1" },
			permissionSettings: { defaultMode: "auto-edit" },
		});
		try {
			await rt1.roles.change(
				{
					action: "save",
					id: "user:iso",
					version: "",
					profile: {
						base: "coder",
						enabled: true,
						description: "Isolated coder",
						prompt: "Write files.",
						isolation: "worktree",
					},
				},
				repo,
			);
			// 1) In auto-edit, ordinary file edits auto-apply without manual confirmation
			await rt1.waitAnswer(await rt1.submit("auto-edit-plain"));
			expect(await readText(join(repo, "plain.ts"))).toBe("export const ok = 1;\n");

			// 2) Conflict triggers conflict diff delivery; main agent resolves & calls `subagent action="resolve"`
			await writeFile(join(repo, "shared.ts"), "export const n = 111;\n");
			await rt1.waitAnswer(await rt1.submit("conflict-and-resolve"));
			const summaries = await listSubagents(rt1.harness, rt1.root.id, rt1.context);
			const conflicter = summaries.find((s) => s.title === "Conflicter")!;
			expect(conflicter.worktree?.outcome).toBe("auto_merged");
			expect(conflicter.worktree?.status).toBe("directory_cleaned");
		} finally {
			await rt1.close();
		}

		// 3) Reopening SQLite runtime MUST NOT register any child `wt-*` worktree path as a workspace
		const rt2 = await createNekoRuntime({
			storage: "sqlite",
			storagePath,
			cwd: repo,
			worktreeDataDir: wtData,
			providers: [faux.provider],
			credentials: new InMemoryCredentialStore(),
			model: { provider: "faux", modelId: "faux-1" },
		});
		try {
			const workspaces = await rt2.listWorkspaces();
			expect(await Promise.all(workspaces.map((w) => realpath(w.path)))).toEqual([await realpath(repo)]);
		} finally {
			await rt2.close();
		}
	}, 25000);
});
