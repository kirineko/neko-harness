import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { assertNodeVersionSatisfies, isVersionAtLeast, probeElectronNodeVersion } from "../src/node-version.ts";

const rootManifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
	version: string;
	engines: { node: string };
};

const desktopManifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
	name: string;
	version: string;
	private?: boolean;
};

// pnpm 默认不运行依赖的安装脚本，干净检出没有 Electron 二进制（require 会抛错）；
// 本地跳过，CI 先执行 install-electron，缺失即失败。
const electronBinary = ((): string | null => {
	try {
		return createRequire(import.meta.url)("electron") as unknown as string;
	} catch {
		return null;
	}
})();

describe("desktop workspace scaffold and Electron runtime", () => {
	it("keeps desktop package private and delegates release version to root package.json", () => {
		expect(desktopManifest.name).toBe("@neko-harness/desktop");
		expect(desktopManifest.private).toBe(true);
		expect(desktopManifest.version).toBe("0.0.0");
		expect(rootManifest.version).toMatch(/^\d+\.\d+\.\d+$/);
	});

	it("compares semver tuples accurately", () => {
		expect(isVersionAtLeast([22, 19, 0], [22, 19, 0])).toBe(true);
		expect(isVersionAtLeast([22, 20, 0], [22, 19, 0])).toBe(true);
		expect(isVersionAtLeast([24, 0, 0], [22, 19, 0])).toBe(true);
		expect(isVersionAtLeast([22, 18, 9], [22, 19, 0])).toBe(false);
		expect(() => assertNodeVersionSatisfies("22.18.0", ">=22.19.0")).toThrow();
	});

	it.skipIf(electronBinary === null && !process.env.CI)(
		"ships an Electron binary whose embedded Node satisfies root engines.node",
		() => {
			expect(electronBinary, "run: pnpm --filter @neko-harness/desktop exec install-electron").toBeTypeOf("string");
			const nodeVersion = probeElectronNodeVersion(electronBinary!);
			expect(() => assertNodeVersionSatisfies(nodeVersion, rootManifest.engines.node)).not.toThrow();
		},
	);
});
