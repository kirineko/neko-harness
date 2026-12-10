import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { rm } from "../../../test/temp-dir.ts";
import { UpdateChecker } from "../../core/src/application-updates.ts";
import type { ProxyPlan } from "../../core/src/network-proxy-plan.ts";

// The supported flow is POSIX-only (see update.test.ts).
const posixIt = it.skipIf(process.platform === "win32");

afterEach(() => {
	vi.doUnmock("@neko-harness/core/network-dispatcher");
	vi.unstubAllGlobals();
	vi.resetModules();
});

posixIt("follows the system proxy for the registry check it makes itself, and only then", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-update-proxy-"));
	const home = process.env.HOME;
	process.env.HOME = dir;
	try {
		const globalRoot = join(dir, "lib/node_modules");
		const root = join(globalRoot, "neko-harness");
		await mkdir(join(root, "dist"), { recursive: true });
		await writeFile(join(root, "dist/cli.js"), "fixture");
		await writeFile(join(root, "package.json"), JSON.stringify({ name: "neko-harness", version: "1.0.0" }));
		const run = async () => globalRoot;
		const plan: ProxyPlan = { source: "environment", bypass: [] };
		const install = vi.fn();
		const uninstall = vi.fn(async () => {});
		const follow = vi.fn(async () => plan);
		vi.doMock("@neko-harness/core/network-dispatcher", () => ({
			followSystemPlan: follow,
			installNetworkDispatcher: install,
			uninstallNetworkDispatcher: uninstall,
		}));
		vi.stubGlobal("fetch", async () => Response.json({ name: "neko-harness", version: "1.0.0" }));
		const { updateCommand } = await import("../src/update.ts");
		const entry = join(root, "dist/cli.js");

		await expect(updateCommand({ entry, runningVersion: "1.0.0", run })).resolves.toContain("已是最新版");
		expect(install).toHaveBeenCalledTimes(1);
		expect(install).toHaveBeenCalledWith(plan);
		expect(uninstall).toHaveBeenCalledTimes(1);

		const checker = new UpdateChecker({
			runningVersion: "1.0.0",
			manifest: join(root, "package.json"),
			cachePath: join(dir, "cache"),
			fetch: async () => Response.json({ name: "neko-harness", version: "1.0.0" }),
		});
		await updateCommand({ entry, runningVersion: "1.0.0", run, checker });
		expect(install).toHaveBeenCalledTimes(1);
		expect(uninstall).toHaveBeenCalledTimes(1);
	} finally {
		if (home === undefined) delete process.env.HOME;
		else process.env.HOME = home;
		await rm(dir, { recursive: true, force: true });
	}
});
