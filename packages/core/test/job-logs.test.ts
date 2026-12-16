import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { JobLogStore, jobLogsDirForStorage } from "../src/job-logs.ts";

describe("JobLogStore", () => {
	const dirs: string[] = [];

	const makeDir = async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-job-logs-"));
		dirs.push(dir);
		return dir;
	};

	afterEach(async () => {
		for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
	});

	it("appends, reads, and cleans up individual job and conversation logs", async () => {
		const root = await makeDir();
		const store = new JobLogStore(root, 4096);
		store.append(1, "job-1", "line 1\n");
		store.append(1, "job-1", "line 2\n");
		store.append(1, "job-2", "other\n");

		const read1 = await store.readText(1, "job-1");
		expect(read1).toEqual({ text: "line 1\nline 2\n", truncated: false, offset: 14 });

		await store.removeJob(1, "job-1");
		expect(await store.readText(1, "job-1")).toBeUndefined();
		expect((await store.readText(1, "job-2"))?.text).toBe("other\n");

		await store.removeConversation(1);
		expect(await store.readText(1, "job-2")).toBeUndefined();
		await expect(stat(store.conversationDir(1))).rejects.toThrow();
	});

	it("lazily trims logs that exceed maxBytes without splitting multibyte UTF-8 characters", async () => {
		const root = await makeDir();
		const store = new JobLogStore(root, 64);
		for (let i = 0; i < 30; i++) store.append(7, "job-utf8", `第${i}行你好世界\n`);

		const read = await store.readText(7, "job-utf8");
		expect(read).toBeDefined();
		expect(read!.truncated).toBe(true);
		expect(read!.text).not.toContain("\uFFFD");
		expect(Buffer.byteLength(read!.text, "utf8")).toBeLessThanOrEqual(64);
		expect(read!.text).toContain("第29行");
	});

	it("preserves absolute offsets across rotations, queued drops and reopen", async () => {
		const root = await makeDir();
		const store = new JobLogStore(root, 128);
		const chunks = ["旧".repeat(100), "b".repeat(100), "c".repeat(80), "终点"];
		for (const chunk of chunks) {
			store.append(1, "job-1", chunk);
			await store.flush(1, "job-1");
		}
		const offset = Buffer.byteLength(chunks.join(""));
		const reopened = new JobLogStore(root, 128);
		const snapshot = await reopened.readText(1, "job-1", { endOffset: offset - 6 });
		expect(snapshot?.text.endsWith("c".repeat(80))).toBe(true);
		expect(snapshot?.offset).toBe(offset - 6);
		await reopened.finalize(1, "job-1");
		const final = await reopened.readText(1, "job-1");
		expect(final).toMatchObject({ offset, truncated: true });
		expect(final?.text.endsWith("终点")).toBe(true);
		expect((await stat(store.pathFor(1, "job-1"))).size).toBeLessThanOrEqual(128);
	});

	it("degrades gracefully when root path cannot be written", async () => {
		const root = await makeDir();
		const store = new JobLogStore(join(root, "\0invalid"), 1024);
		store.append(1, "job-1", "hello\n");
		await expect(store.flush(1, "job-1")).resolves.toBeUndefined();
		expect(await store.readText(1, "job-1")).toBeUndefined();
	});

	it("isolates log roots per SQLite database in the same directory", () => {
		const a = jobLogsDirForStorage("/tmp/data/a.sqlite");
		const b = jobLogsDirForStorage("/tmp/data/b.sqlite");
		expect(a).not.toBe(b);
		expect(a).toBe(join("/tmp/data", "job-logs", "a.sqlite"));
		expect(b).toBe(join("/tmp/data", "job-logs", "b.sqlite"));
	});

	it("bounds pending queued bytes during bursts and flushes the newest tail", async () => {
		const root = await makeDir();
		const store = new JobLogStore(root, 128, 128);
		for (let i = 0; i < 100; i++) {
			store.append(1, "job-burst", `chunk-${String(i).padStart(3, "0")}-${"x".repeat(20)}\n`);
			expect(store.pendingBytes(1, "job-burst")).toBeLessThanOrEqual(128);
		}
		const read = await store.readText(1, "job-burst");
		expect(read).toBeDefined();
		expect(read!.truncated).toBe(true);
		expect(Buffer.byteLength(read!.text, "utf8")).toBeLessThanOrEqual(128);
		expect(read!.text).toContain("chunk-099");
	});

	it("returns undefined after append failure and cleans up the stale file across restarts", async () => {
		const root = await makeDir();
		const store = new JobLogStore(root, 1024);
		store.append(1, "job-fail", "initial\n");
		await store.flush(1, "job-fail");
		const filePath = store.pathFor(1, "job-fail");
		await chmod(filePath, 0o444);
		try {
			store.append(1, "job-fail", "latest error\n");
			await store.flush(1, "job-fail");
			expect(await store.readText(1, "job-fail")).toBeUndefined();
			// A fresh store instance after restart must also not see the stale incomplete log file.
			const restarted = new JobLogStore(root, 1024);
			expect(await restarted.readText(1, "job-fail")).toBeUndefined();
		} finally {
			await chmod(filePath, 0o644).catch(() => {});
		}
	});

	it("does not block readText indefinitely during continuous high-frequency appends", async () => {
		const root = await makeDir();
		const store = new JobLogStore(root, 4096);
		let seq = 0;
		store.append(1, "job-stream", `line-${seq++}\n`);
		const writer = setInterval(() => {
			for (let i = 0; i < 5; i++) store.append(1, "job-stream", `line-${seq++}\n`);
		}, 1);
		try {
			const start = Date.now();
			const read = await store.readText(1, "job-stream", { maxWaitMs: 250 });
			const elapsed = Date.now() - start;
			expect(elapsed).toBeLessThan(250);
			// Even while writes keep arriving, snapshot waiting either returns fresh disk content or times out quickly.
			expect(read).toBeDefined();
			expect(read!.text).toContain("line-0");

			// Explicitly zero wait budget or aborted signal returns undefined immediately when writes are pending.
			store.append(1, "job-stream", `burst-${seq++}\n`);
			expect(await store.readText(1, "job-stream", { maxWaitMs: 0 })).toBeUndefined();
			const controller = new AbortController();
			controller.abort();
			store.append(1, "job-stream", `burst-${seq++}\n`);
			expect(await store.readText(1, "job-stream", { signal: controller.signal })).toBeUndefined();
		} finally {
			clearInterval(writer);
			await store.flush(1, "job-stream");
		}
	});

	it("trims terminal log files down to maxBytes on finalize even below the lazy trim threshold", async () => {
		const root = await makeDir();
		const store = new JobLogStore(root, 1024);
		store.append(1, "job-cap", `${"a".repeat(799)}\n`);
		await store.flush(1, "job-cap");
		store.append(1, "job-cap", `${"b".repeat(599)}\n`);
		await store.flush(1, "job-cap");
		// Between 1.0x and 1.5x maxBytes before finalize, then strictly <= maxBytes once finalized.
		expect((await stat(store.pathFor(1, "job-cap"))).size).toBe(1400);
		await store.finalize(1, "job-cap");
		expect((await stat(store.pathFor(1, "job-cap"))).size).toBeLessThanOrEqual(1024);
		const read = await store.readText(1, "job-cap");
		expect(read).toBeDefined();
		expect(read!.truncated).toBe(true);
		expect(read!.text).toContain("b".repeat(599));
	});
});
