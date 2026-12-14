import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compile } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import { spawnProcess } from "../../../test/process.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import { GIT_UNSUPPORTED, workspaceClient } from "../src/client-session.ts";
import {
	ChatViewSchema,
	GitCommitResultSchema,
	GitDiffSchema,
	GitStatusSchema,
	GitSummarySchema,
	type NekoChat,
} from "../src/contract.ts";
import { cleanup, connectTestClient, makeGateway, waitFor } from "./helpers.ts";

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
	const proc = spawnProcess(["git", ...args], { cwd });
	const [exitCode, stdout, stderr] = await Promise.all([proc.exited, proc.stdout, proc.stderr]);
	if (exitCode !== 0) throw new Error(`git ${args.join(" ")} failed (${exitCode}): ${stderr}`);
	return stdout;
}

async function initTempGitRepo(): Promise<string> {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "neko-gw-git-")));
	await runGit(dir, ["init", "-b", "main"]);
	await runGit(dir, ["config", "user.name", "Gateway Test"]);
	await runGit(dir, ["config", "user.email", "gw@example.com"]);
	await runGit(dir, ["config", "commit.gpgsign", "false"]);
	writeFileSync(join(dir, "app.ts"), "export const version = 1;\n");
	await runGit(dir, ["add", "app.ts"]);
	await runGit(dir, ["commit", "-m", "initial"]);
	return dir;
}

it("serves workspace Git status, protected diff, staging, discard, commit, and live watcher revisions over the gateway", async () => {
	const work = await initTempGitRepo();
	const target = await makeGateway();
	const client = await connectTestClient(target);
	try {
		writeFileSync(join(work, "app.ts"), "export const version = 2;\n");
		writeFileSync(join(work, ".env"), "API_KEY=secret-value\n");
		writeFileSync(join(work, "extra.txt"), "untracked line\n");

		const session = await target.gateway.runtime.createConversation({ cwd: work });
		const chat = await client.attach(String(session.id));
		const ws = workspaceClient(chat, client.host);

		expect(ws.supported).toBe(true);
		expect(ws.gitSupported).toBe(true);
		expect(compile(ChatViewSchema).check(chat.view.value)).toBe(true);

		// Async initial Git summary publishes without blocking attach()
		await waitFor(() => ws.gitSummary()?.available === true, "initial async gitSummary");
		expect(compile(GitSummarySchema).check(ws.gitSummary())).toBe(true);
		expect(ws.gitSummary()).toMatchObject({
			available: true,
			branch: "main",
			files: 3,
			added: null,
			removed: null,
		});

		const status = await ws.gitStatus();
		expect(compile(GitStatusSchema).check(status)).toBe(true);
		expect(status.unstagedFiles.map((f) => f.path)).toEqual(["app.ts"]);
		expect(status.untrackedFiles.map((f) => f.path).sort()).toEqual([".env", "extra.txt"]);

		const diff = await ws.gitDiff("app.ts", "unstaged");
		expect(compile(GitDiffSchema).check(diff)).toBe(true);
		expect(diff.kind).toBe("diff");
		expect(diff.diff).toContain("+export const version = 2;");

		const secretDiff = await ws.gitDiff(".env", "untracked");
		expect(secretDiff.kind).toBe("protected");
		expect(JSON.stringify(secretDiff)).not.toContain("secret-value");

		await expect(ws.gitDiff("../escape.ts", "unstaged")).rejects.toThrow();
		await expect(ws.gitDiscard({ path: "extra.txt", scope: "untracked" })).rejects.toThrow("GIT_CONFIRM_REQUIRED");

		const afterDel = await ws.gitDiscard({ path: "extra.txt", scope: "untracked", confirmUntracked: true });
		expect(afterDel.untrackedFiles.map((f) => f.path)).toEqual([".env"]);

		// Explicit paths bulk discard works over gateway contract
		const afterBulkDiscard = await ws.gitDiscard({ paths: ["app.ts"], scope: "unstaged" });
		expect(afterBulkDiscard.unstaged).toBe(0);

		// External filesystem edit advances gitChanges.revision even though ws.dir() was never called
		await waitFor(
			() => target.gateway.runtime.workspaceFiles.stats.watchers >= 1,
			"attached workspace watcher ready",
			10_000,
		);
		const revBeforeExternal = ws.gitSummary()?.revision ?? 0;
		await new Promise((r) => setTimeout(r, 150));
		writeFileSync(join(work, "app.ts"), "export const version = 3;\n");
		await waitFor(
			() => (ws.gitSummary()?.revision ?? 0) > revBeforeExternal && (ws.gitSummary()?.unstaged ?? 0) === 1,
			"external edit advances gitChanges revision via attached workspace watcher",
			12_000,
		);

		const prevRev = ws.gitSummary()?.revision ?? 0;
		const staged = await ws.gitStage({ paths: ["app.ts"] });
		expect(staged.staged).toBe(1);
		await waitFor(() => (ws.gitSummary()?.revision ?? 0) > prevRev, "gitChanges revision advances");

		const committed = await ws.gitCommit("feat: bump version");
		expect(compile(GitCommitResultSchema).check(committed)).toBe(true);
		expect(committed.sha).toMatch(/^[0-9a-f]{7,}$/);
		expect(committed.status.staged).toBe(0);
	} finally {
		await client.close();
		await cleanup(target);
		removeDirSync(work);
	}
}, 30_000);

it("degrades cleanly when connected to a gateway view without gitChanges", async () => {
	const fakeChat = {
		view: {
			value: {
				changes: { revision: 0, files: 0, added: 0, removed: 0 },
			},
		},
	} as unknown as NekoChat;

	const ws = workspaceClient(fakeChat);
	expect(ws.supported).toBe(true);
	expect(ws.gitSupported).toBe(false);
	expect(ws.gitSummary()).toBeUndefined();
	await expect(ws.gitStatus()).rejects.toThrow(GIT_UNSUPPORTED);
	await expect(ws.gitCommit("msg")).rejects.toThrow(GIT_UNSUPPORTED);
});

it("watches real .git index changes for subdirectory workspaces and linked worktrees", async () => {
	const repo = await initTempGitRepo();
	const sub = join(repo, "packages", "sub");
	mkdirSync(sub, { recursive: true });
	writeFileSync(join(sub, "mod.ts"), "export const v = 1;\n");
	await runGit(repo, ["add", "packages/sub/mod.ts"]);
	await runGit(repo, ["commit", "-m", "add sub mod"]);

	const wt = `${repo}-wt`;
	await runGit(repo, ["worktree", "add", "-b", "wt-branch", wt]);

	const target = await makeGateway();
	const client = await connectTestClient(target);
	try {
		// 1. Subdirectory workspace: external `git add` updates index inside parent `.git`
		writeFileSync(join(sub, "mod.ts"), "export const v = 2;\n");
		const subSession = await target.gateway.runtime.createConversation({ cwd: sub });
		const subChat = await client.attach(String(subSession.id));
		const subWs = workspaceClient(subChat, client.host);
		await waitFor(() => subWs.gitSummary()?.available === true && subWs.gitSummary()?.unstaged === 1, "sub initial");
		await waitFor(
			() => target.gateway.runtime.workspaceFiles.stats.watchers >= 1,
			"subdirectory watcher ready",
			10_000,
		);
		const subRevBefore = subWs.gitSummary()?.revision ?? 0;
		await new Promise((r) => setTimeout(r, 150));
		await runGit(repo, ["add", "packages/sub/mod.ts"]);
		await waitFor(
			() => (subWs.gitSummary()?.revision ?? 0) > subRevBefore && (subWs.gitSummary()?.staged ?? 0) === 1,
			"external git add updates subdirectory watcher",
			12_000,
		);

		// 2. Linked worktree: `.git` is a gitdir pointer file; external `git add` still triggers watcher
		await client.close();
		await waitFor(() => target.gateway.runtime.workspaceFiles.stats.watchers === 0, "sub watcher released", 10_000);
		const wtClient = await connectTestClient(target);
		try {
			writeFileSync(join(wt, "app.ts"), "export const version = 99;\n");
			const wtSession = await target.gateway.runtime.createConversation({ cwd: wt });
			const wtChat = await wtClient.attach(String(wtSession.id));
			const wtWs = workspaceClient(wtChat, wtClient.host);
			await waitFor(() => wtWs.gitSummary()?.available === true && wtWs.gitSummary()?.unstaged === 1, "wt initial");
			await waitFor(
				() => target.gateway.runtime.workspaceFiles.stats.watchers >= 1,
				"linked worktree watcher ready",
				10_000,
			);
			const wtRevBefore = wtWs.gitSummary()?.revision ?? 0;
			await new Promise((r) => setTimeout(r, 150));
			await runGit(wt, ["add", "app.ts"]);
			await waitFor(
				() => (wtWs.gitSummary()?.revision ?? 0) > wtRevBefore && (wtWs.gitSummary()?.staged ?? 0) === 1,
				"external git add updates linked worktree watcher",
				12_000,
			);
		} finally {
			await wtClient.close();
		}
	} finally {
		await client.close();
		await cleanup(target);
		removeDirSync(wt);
		removeDirSync(repo);
	}
}, 30_000);
