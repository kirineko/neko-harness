import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WatchedJsonConfigFile } from "../src/json-config-file.ts";

describe("WatchedJsonConfigFile", () => {
	const tempDirs: string[] = [];

	async function makeFilePath() {
		const dir = await mkdtemp(join(tmpdir(), "neko-json-cfg-"));
		tempDirs.push(dir);
		return join(dir, "config.json");
	}

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("reclaims a stale lock file and writes atomically", async () => {
		const filePath = await makeFilePath();
		const lockPath = `${filePath}.lock`;
		await writeFile(lockPath, "", "utf8");
		const stale = new Date(Date.now() - 60_000);
		await utimes(lockPath, stale, stale);

		const file = new WatchedJsonConfigFile(filePath, {
			busyMessage: "File is busy.",
			debounceMs: 20,
			lock: { lockAttempts: 2, lockRetryMs: 5 },
		});
		try {
			await file.writeAtomic(async () => '{"ok":true}\n');
			expect(await readFile(filePath, "utf8")).toBe('{"ok":true}\n');
		} finally {
			file.close();
		}
	});

	it("throws busyMessage when an active lock is not released before attempts exhaust", async () => {
		const filePath = await makeFilePath();
		const lockPath = `${filePath}.lock`;
		await writeFile(lockPath, "", "utf8");

		const file = new WatchedJsonConfigFile(filePath, {
			busyMessage: "Custom busy error.",
			debounceMs: 20,
			lock: { lockAttempts: 2, lockRetryMs: 5 },
		});
		try {
			await expect(file.writeAtomic(async () => "{}\n")).rejects.toThrow("Custom busy error.");
		} finally {
			file.close();
		}
	});

	it("does not fire onExternalChange callbacks after close()", async () => {
		const filePath = await makeFilePath();
		const file = new WatchedJsonConfigFile(filePath, {
			busyMessage: "File is busy.",
			debounceMs: 20,
		});
		await file.writeAtomic(async () => '{"v":1}\n');
		let fired = 0;
		file.startWatching(() => {
			fired += 1;
		});
		file.close();
		await writeFile(filePath, '{"v":2}\n', "utf8");
		await new Promise((r) => setTimeout(r, 80));
		expect(fired).toBe(0);
	});
});
