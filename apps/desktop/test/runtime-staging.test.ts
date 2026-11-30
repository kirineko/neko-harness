import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	DESKTOP_RUNTIME_PACKAGE_NAME,
	piEnvTargetDirName,
	pruneRuntimePlatformBinaries,
	verifyStagedRuntime,
} from "../../../scripts/stage-desktop-runtime.ts";

const builderConfig = JSON.parse(readFileSyncHelper()) as {
	appId: string;
	productName: string;
	asar: boolean;
	extraResources: { from: string; to: string }[];
	mac: { identity: string; artifactName: string; target: { target: string; arch: string[] }[] };
	win: {
		artifactName: string;
		signAndEditExecutable?: boolean;
		signExecutable?: boolean;
		target: { target: string; arch: string[] }[];
	};
	nsis: { oneClick: boolean; perMachine: boolean; allowToChangeInstallationDirectory: boolean; artifactName: string };
};

import { readFileSync } from "node:fs";

function readFileSyncHelper(): string {
	return readFileSync(new URL("../electron-builder.json", import.meta.url), "utf8");
}

describe("desktop runtime staging validation and electron-builder configuration", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});

	it("declares productName, appId, ad-hoc macOS arm64, Windows x64 NSIS, and non-ASAR extraResources/runtime", () => {
		expect(builderConfig.appId).toBe("com.kirineko.neko-harness");
		expect(builderConfig.productName).toBe("neko harness");
		expect(builderConfig.asar).toBe(true);
		expect(builderConfig.extraResources).toContainEqual({ from: "build/runtime", to: "runtime" });
		expect(builderConfig.mac.identity).toBe("-");
		expect(builderConfig.mac.artifactName).toMatch(/^neko-harness_/);
		expect(builderConfig.mac.artifactName).not.toContain(" ");
		expect(builderConfig.mac.target).toEqual([{ target: "dmg", arch: ["arm64"] }]);
		expect(builderConfig.win.target).toEqual([{ target: "nsis", arch: ["x64"] }]);
		// false also skips rcedit, leaving the exe with Electron's default icon and version info.
		expect(builderConfig.win.signAndEditExecutable).not.toBe(false);
		expect(builderConfig.win.signExecutable).toBe(false);
		expect(builderConfig.nsis.oneClick).toBe(false);
		expect(builderConfig.nsis.perMachine).toBe(false);
		expect(builderConfig.nsis.allowToChangeInstallationDirectory).toBe(true);
		expect(builderConfig.nsis.artifactName).toMatch(/^neko-harness_.*-setup\./);
		expect(builderConfig.nsis.artifactName).not.toContain(" ");
	});

	it("prunes foreign sharp/pi-env binaries and rejects symlinks, wrong package name, or missing assets", async () => {
		const runtimeDir = await mkdtemp(join(tmpdir(), "neko-runtime-verify-"));
		tempDirs.push(runtimeDir);

		const nm = join(runtimeDir, "node_modules");
		await mkdir(join(runtimeDir, "skills"), { recursive: true });
		await mkdir(join(runtimeDir, "client"), { recursive: true });
		await writeFile(join(runtimeDir, "gateway.js"), "export {};\n");
		await writeFile(join(runtimeDir, "gateway-main.js"), "export {};\n");
		await writeFile(join(runtimeDir, "client", "index.html"), "<!doctype html>");
		await writeFile(
			join(runtimeDir, "package.json"),
			JSON.stringify({ name: DESKTOP_RUNTIME_PACKAGE_NAME, type: "module", version: "0.5.9" }),
		);

		// Create required worker, wasm, dep package, plus multi-platform sharp & pi-env dirs
		await mkdir(join(nm, "@earendil-works/pi-codemode/dist/runtime"), { recursive: true });
		await writeFile(join(nm, "@earendil-works/pi-codemode/dist/runtime/worker.js"), "export {};\n");
		await mkdir(join(nm, "@silvia-odwyer/photon"), { recursive: true });
		await writeFile(join(nm, "@silvia-odwyer/photon/photon_rs_bg.wasm"), "wasm");
		await mkdir(join(nm, "ws"), { recursive: true });
		await writeFile(join(nm, "ws/package.json"), JSON.stringify({ name: "ws", version: "8.21.0" }));

		for (const p of ["pi-env-darwin-arm64", "pi-env-windows-x64", "pi-env-linux-x64"]) {
			await mkdir(join(nm, "@earendil-works/pi-env/bin", p), { recursive: true });
			await writeFile(join(nm, "@earendil-works/pi-env/bin", p, "pi-env"), "bin");
		}
		for (const s of ["sharp-darwin-arm64", "sharp-libvips-darwin-arm64", "sharp-win32-x64", "colour"]) {
			await mkdir(join(nm, "@img", s), { recursive: true });
		}
		await mkdir(join(nm, ".bin"), { recursive: true });

		// Before pruning: foreign binaries cause verifyStagedRuntime to fail
		await expect(
			verifyStagedRuntime(runtimeDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).rejects.toThrow();

		// Prune for darwin-arm64 -> passes!
		await pruneRuntimePlatformBinaries(nm, "darwin", "arm64");
		expect(piEnvTargetDirName("win32", "x64")).toBe("pi-env-windows-x64");
		await expect(
			verifyStagedRuntime(runtimeDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).resolves.toBeUndefined();

		// Reject if package.json name is "neko-harness"
		await writeFile(join(runtimeDir, "package.json"), JSON.stringify({ name: "neko-harness", type: "module" }));
		await expect(
			verifyStagedRuntime(runtimeDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).rejects.toThrow(/neko-harness/);
		await writeFile(
			join(runtimeDir, "package.json"),
			JSON.stringify({ name: DESKTOP_RUNTIME_PACKAGE_NAME, type: "module" }),
		);

		// Reject if symlink is present inside node_modules
		if (process.platform !== "win32") {
			await symlink(join(nm, "ws"), join(nm, "ws-link"));
			await expect(
				verifyStagedRuntime(runtimeDir, {
					platform: "darwin",
					arch: "arm64",
					expectedDependencies: { ws: "8.21.0" },
				}),
			).rejects.toThrow(/symlink/i);
			await rm(join(nm, "ws-link"));
		}

		// Verify version mismatch rejection
		await expect(
			verifyStagedRuntime(runtimeDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "9.9.9" },
			}),
		).rejects.toThrow(/version mismatch/);

		const pkgJson = JSON.parse(await readFile(join(runtimeDir, "package.json"), "utf8")) as { name: string };
		expect(pkgJson.name).toBe(DESKTOP_RUNTIME_PACKAGE_NAME);
	});
});
