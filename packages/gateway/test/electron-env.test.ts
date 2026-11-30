import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const BIN_ENTRY = fileURLToPath(new URL("../src/bin.ts", import.meta.url));
const MAIN_ENTRY = fileURLToPath(new URL("../src/main.ts", import.meta.url));

describe("gateway strips ELECTRON_RUN_AS_NODE on startup", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	it("removes ELECTRON_RUN_AS_NODE before child processes (bash/job) are spawned from bin.ts and main.ts", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-gw-strip-"));
		tempDirs.push(dir);
		const probeScript = join(dir, "probe.mjs");
		await writeFile(
			probeScript,
			[
				'import { execFileSync } from "node:child_process";',
				'import { pathToFileURL } from "node:url";',
				"const target = process.argv[2];",
				"const origExit = process.exit;",
				"process.exit = ((code) => {",
				'  const childVal = execFileSync(process.execPath, ["-p", "process.env.ELECTRON_RUN_AS_NODE ?? \'CLEAN\'"], { encoding: "utf8" }).trim();',
				'  process.stdout.write(`CHILD=${childVal}\\nSELF=${process.env.ELECTRON_RUN_AS_NODE ?? "CLEAN"}\\n`);',
				"  origExit.call(process, code);",
				"});",
				'process.argv = [process.execPath, target, "--help"];',
				"await import(pathToFileURL(target).href);",
			].join("\n"),
		);

		for (const entry of [BIN_ENTRY, MAIN_ENTRY]) {
			const result = spawnSync(process.execPath, ["--conditions=neko-source", probeScript, entry], {
				env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
				encoding: "utf8",
				timeout: 15_000,
			});
			expect(result.status, result.stderr).toBe(0);
			expect(result.stdout).toContain("SELF=CLEAN");
			expect(result.stdout).toContain("CHILD=CLEAN");
		}

		// Sanity check that without stripping, a child process WOULD inherit ELECTRON_RUN_AS_NODE.
		const control = execFileSync(process.execPath, ["-p", "process.env.ELECTRON_RUN_AS_NODE ?? 'CLEAN'"], {
			env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
			encoding: "utf8",
		}).trim();
		expect(control).toBe("1");
	});
});
