import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { GatewayHandle } from "@neko-harness/web";
import { afterEach, describe, expect, it } from "vitest";
import {
	inspectPeBinary,
	PE_MACHINE_ARM64,
	PE_MACHINE_X64,
	PE_SUBSYSTEM_WINDOWS_GUI,
	verifyWindowsUpdaterBinary,
} from "../../../scripts/build-windows-updater.ts";
import {
	resolvePackagedDesktopLayout,
	resolveTargetArch,
	smokeTestPackagedGateway,
	verifyInstallerOutputs,
	verifyPackagedDesktopRuntime,
} from "../../../scripts/package-desktop.ts";
import {
	DESKTOP_RUNTIME_PACKAGE_NAME,
	piEnvTargetDirName,
	pruneRuntimeDependencies,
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
		extraResources?: { from: string; to: string }[];
		target: { target: string; arch?: string[] }[];
	};
	nsis: {
		oneClick: boolean;
		perMachine: boolean;
		allowToChangeInstallationDirectory: boolean;
		include?: string;
		artifactName: string;
	};
};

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

	it("declares productName, appId, ad-hoc macOS arm64, Windows x64/arm64 NSIS, and non-ASAR extraResources/runtime", () => {
		expect(builderConfig.appId).toBe("com.kirineko.neko-harness");
		expect(builderConfig.productName).toBe("neko harness");
		expect(builderConfig.asar).toBe(true);
		expect(builderConfig.extraResources).toContainEqual({ from: "build/runtime", to: "runtime" });
		expect(builderConfig.extraResources).toContainEqual({
			from: "build/runtime/node_modules",
			to: "runtime/node_modules",
		});
		expect(builderConfig.mac.identity).toBe("-");
		expect(builderConfig.mac.artifactName).toMatch(/^neko-harness_/);
		expect(builderConfig.mac.artifactName).not.toContain(" ");
		expect(builderConfig.mac.target).toEqual([{ target: "dmg", arch: ["arm64"] }]);
		// A per-target arch list overrides --x64/--arm64 and makes every Windows job build both architectures.
		expect(builderConfig.win.target).toEqual([{ target: "nsis" }]);
		// false also skips rcedit, leaving the exe with Electron's default icon and version info.
		expect(builderConfig.win.signAndEditExecutable).not.toBe(false);
		expect(builderConfig.win.signExecutable).toBe(false);
		expect(builderConfig.win.extraResources).toContainEqual({
			from: "build/updater/neko-updater.exe",
			to: "updater/neko-updater.exe",
		});
		expect(builderConfig.nsis.oneClick).toBe(false);
		expect(builderConfig.nsis.perMachine).toBe(false);
		expect(builderConfig.nsis.allowToChangeInstallationDirectory).toBe(true);
		expect(builderConfig.nsis.include).toBe("native/installer.nsh");
		expect(builderConfig.nsis.artifactName).toMatch(/^neko-harness_.*-setup\./);
		expect(builderConfig.nsis.artifactName).not.toContain(" ");

		const nsh = readFileSync(new URL("../native/installer.nsh", import.meta.url), "utf8");
		expect(nsh).toContain("!macro customInstallMode");
		expect(nsh).toContain("!macro customFinishPage");
		expect(nsh).toContain("!insertmacro skipPageIfUpdated");
		expect(nsh).toContain("SetAutoClose true");
		expect(nsh).toContain("Call StartApp");
	});

	it("validates Windows updater PE architecture and GUI subsystem", async () => {
		const dir = await mkdtemp(join(tmpdir(), "neko-pe-verify-"));
		tempDirs.push(dir);

		const makePe = (machine: number, subsystem: number): Buffer => {
			const peOffset = 0x80;
			const buf = Buffer.alloc(peOffset + 24 + 96);
			buf.writeUInt16LE(0x5a4d, 0); // MZ
			buf.writeUInt32LE(peOffset, 0x3c);
			buf.writeUInt32LE(0x00004550, peOffset); // PE\0\0
			buf.writeUInt16LE(machine, peOffset + 4);
			buf.writeUInt16LE(96, peOffset + 20); // SizeOfOptionalHeader
			buf.writeUInt16LE(0x20b, peOffset + 24); // PE32+
			buf.writeUInt16LE(subsystem, peOffset + 24 + 68);
			return buf;
		};

		const x64Gui = join(dir, "x64-gui.exe");
		const arm64Gui = join(dir, "arm64-gui.exe");
		const x64Cui = join(dir, "x64-cui.exe");
		await writeFile(x64Gui, makePe(PE_MACHINE_X64, PE_SUBSYSTEM_WINDOWS_GUI));
		await writeFile(arm64Gui, makePe(PE_MACHINE_ARM64, PE_SUBSYSTEM_WINDOWS_GUI));
		await writeFile(x64Cui, makePe(PE_MACHINE_X64, 3)); // IMAGE_SUBSYSTEM_WINDOWS_CUI

		expect(await inspectPeBinary(x64Gui)).toEqual({
			machine: PE_MACHINE_X64,
			subsystem: PE_SUBSYSTEM_WINDOWS_GUI,
			arch: "x64",
		});
		await expect(verifyWindowsUpdaterBinary(x64Gui, "x64")).resolves.toMatchObject({ arch: "x64", subsystem: 2 });
		await expect(verifyWindowsUpdaterBinary(arm64Gui, "arm64")).resolves.toMatchObject({
			arch: "arm64",
			subsystem: 2,
		});
		await expect(verifyWindowsUpdaterBinary(x64Gui, "arm64")).rejects.toThrow(/architecture mismatch/i);
		await expect(verifyWindowsUpdaterBinary(x64Cui, "x64")).rejects.toThrow(/GUI subsystem/i);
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
		await mkdir(join(nm, "@earendil-works/pi-images"), { recursive: true });
		await writeFile(join(nm, "@earendil-works/pi-images/pi-images.wasm"), "wasm");
		await mkdir(join(nm, "@earendil-works/pi-durable/dist/images/pi-images"), { recursive: true });
		await writeFile(join(nm, "@earendil-works/pi-durable/dist/images/pi-images/node-worker.js"), "export {};\n");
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
		expect(piEnvTargetDirName("win32", "arm64")).toBe("pi-env-windows-arm64");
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

		// Reject if frontend-only package or unpruned .d.ts / .map files leak into node_modules
		await mkdir(join(nm, "mermaid"), { recursive: true });
		await writeFile(join(nm, "mermaid", "package.json"), JSON.stringify({ name: "mermaid", version: "12.4.0" }));
		await expect(
			verifyStagedRuntime(runtimeDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).rejects.toThrow(/frontend-only packages: mermaid/);
		await rm(join(nm, "mermaid"), { recursive: true, force: true });

		await writeFile(join(nm, "ws", "index.d.ts"), "export type WS = unknown;\n");
		await expect(
			verifyStagedRuntime(runtimeDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).rejects.toThrow(/unpruned declaration\/sourcemap files/);
		await rm(join(nm, "ws", "index.d.ts"));

		await writeFile(join(nm, "ws", "index.js.map"), "{}");
		await expect(
			verifyStagedRuntime(runtimeDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).rejects.toThrow(/unpruned declaration\/sourcemap files/);
		await rm(join(nm, "ws", "index.js.map"));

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

	it("prunes unreachable frontend packages and non-runtime files while preserving transitive deps, LICENSE, and runtime entries", async () => {
		const nm = await mkdtemp(join(tmpdir(), "neko-runtime-prune-"));
		tempDirs.push(nm);

		// Reachable root dep: root-a -> trans-b (and optional dep opt-c, plus nested dep -> hoisted-d)
		await mkdir(join(nm, "root-a", "dist"), { recursive: true });
		await mkdir(join(nm, "root-a", "src"), { recursive: true });
		await mkdir(join(nm, "root-a", "node_modules", "nested-x"), { recursive: true });
		await writeFile(
			join(nm, "root-a", "package.json"),
			JSON.stringify({
				name: "root-a",
				version: "1.0.0",
				main: "dist/index.js",
				dependencies: { "trans-b": "1.0.0" },
				optionalDependencies: { "opt-c": "1.0.0" },
			}),
		);
		await writeFile(join(nm, "root-a", "dist", "index.js"), "export const a = 1;\n");
		await writeFile(join(nm, "root-a", "dist", "history.js"), "export const history = [];\n");
		await writeFile(join(nm, "root-a", "dist", "changes.mjs"), "export const changes = [];\n");
		await writeFile(join(nm, "root-a", "readme.json"), '{"keep":true}\n');
		await writeFile(join(nm, "root-a", "dist", "index.d.ts"), "export declare const a: number;\n");
		await writeFile(join(nm, "root-a", "dist", "index.js.map"), "{}");
		await writeFile(join(nm, "root-a", "src", "index.ts"), "export const a: number = 1;\n");
		await writeFile(join(nm, "root-a", "README.md"), "# root-a\n");
		await writeFile(join(nm, "root-a", "CHANGELOG.md"), "# changes\n");
		await writeFile(join(nm, "root-a", "HISTORY"), "v1.0.0\n");
		await writeFile(join(nm, "root-a", "LICENSE"), "MIT\n");
		await writeFile(
			join(nm, "root-a", "node_modules", "nested-x", "package.json"),
			JSON.stringify({ name: "nested-x", version: "1.0.0", dependencies: { "hoisted-d": "1.0.0" } }),
		);
		await writeFile(join(nm, "root-a", "node_modules", "nested-x", "types.d.mts"), "export {};\n");

		// Package whose main explicitly points into src/ must keep src/
		await mkdir(join(nm, "trans-b", "src"), { recursive: true });
		await writeFile(
			join(nm, "trans-b", "package.json"),
			JSON.stringify({ name: "trans-b", version: "1.0.0", main: "src/index.js" }),
		);
		await writeFile(join(nm, "trans-b", "src", "index.js"), "export const b = 2;\n");

		await mkdir(join(nm, "opt-c"), { recursive: true });
		await writeFile(join(nm, "opt-c", "package.json"), JSON.stringify({ name: "opt-c", version: "1.0.0" }));
		await writeFile(join(nm, "opt-c", "index.cjs"), "module.exports = 3;\n");

		await mkdir(join(nm, "hoisted-d"), { recursive: true });
		await writeFile(join(nm, "hoisted-d", "package.json"), JSON.stringify({ name: "hoisted-d", version: "1.0.0" }));
		await writeFile(join(nm, "hoisted-d", "index.js"), "export const d = 4;\n");

		// Unreachable workspace frontend packages & pnpm dot metadata
		await mkdir(join(nm, "mermaid", "dist"), { recursive: true });
		await writeFile(join(nm, "mermaid", "package.json"), JSON.stringify({ name: "mermaid", version: "12.4.0" }));
		await mkdir(join(nm, "@mermaid-js", "parser"), { recursive: true });
		await writeFile(
			join(nm, "@mermaid-js", "parser", "package.json"),
			JSON.stringify({ name: "@mermaid-js/parser", version: "0.6.0" }),
		);
		await writeFile(join(nm, ".modules.yaml"), "hoisted: true\n");

		await pruneRuntimeDependencies(nm, { "root-a": "1.0.0" });

		// Unreachable frontend packages and empty scopes are removed
		expect(existsSync(join(nm, "mermaid"))).toBe(false);
		expect(existsSync(join(nm, "@mermaid-js"))).toBe(false);
		expect(existsSync(join(nm, ".modules.yaml"))).toBe(false);

		// Reachable packages, runtime JS/JSON (even named history.js/changes.mjs/readme.json), LICENSE, and referenced src/ are preserved
		expect(existsSync(join(nm, "root-a", "dist", "index.js"))).toBe(true);
		expect(existsSync(join(nm, "root-a", "dist", "history.js"))).toBe(true);
		expect(existsSync(join(nm, "root-a", "dist", "changes.mjs"))).toBe(true);
		expect(existsSync(join(nm, "root-a", "readme.json"))).toBe(true);
		expect(existsSync(join(nm, "root-a", "LICENSE"))).toBe(true);
		expect(existsSync(join(nm, "trans-b", "src", "index.js"))).toBe(true);
		expect(existsSync(join(nm, "opt-c", "index.cjs"))).toBe(true);
		expect(existsSync(join(nm, "hoisted-d", "index.js"))).toBe(true);

		// Non-runtime files and unreferenced src/ are removed
		expect(existsSync(join(nm, "root-a", "dist", "index.d.ts"))).toBe(false);
		expect(existsSync(join(nm, "root-a", "dist", "index.js.map"))).toBe(false);
		expect(existsSync(join(nm, "root-a", "src"))).toBe(false);
		expect(existsSync(join(nm, "root-a", "README.md"))).toBe(false);
		expect(existsSync(join(nm, "root-a", "CHANGELOG.md"))).toBe(false);
		expect(existsSync(join(nm, "root-a", "HISTORY"))).toBe(false);
		expect(existsSync(join(nm, "root-a", "node_modules", "nested-x", "types.d.mts"))).toBe(false);
	});

	it("resolves packaged desktop layouts across platforms and catches missing runtime node_modules after packing", async () => {
		const releaseDir = await mkdtemp(join(tmpdir(), "neko-packaged-verify-"));
		tempDirs.push(releaseDir);

		expect(resolveTargetArch("darwin", "arm64")).toBe("arm64");
		expect(resolveTargetArch("win32", "x64")).toBe("x64");
		expect(resolveTargetArch("win32", "arm64")).toBe("arm64");
		expect(resolveTargetArch("linux", "x64")).toBe("x64");

		const macLayout = resolvePackagedDesktopLayout(releaseDir, "darwin", "arm64");
		expect(macLayout).toEqual({
			appDir: join(releaseDir, "mac-arm64", "neko harness.app"),
			runtimeDir: join(releaseDir, "mac-arm64", "neko harness.app", "Contents", "Resources", "runtime"),
			binaryPath: join(releaseDir, "mac-arm64", "neko harness.app", "Contents", "MacOS", "neko harness"),
		});
		const winLayout = resolvePackagedDesktopLayout(releaseDir, "win32", "x64");
		expect(winLayout).toEqual({
			appDir: join(releaseDir, "win-unpacked"),
			runtimeDir: join(releaseDir, "win-unpacked", "resources", "runtime"),
			binaryPath: join(releaseDir, "win-unpacked", "neko harness.exe"),
		});
		const winArm64Layout = resolvePackagedDesktopLayout(releaseDir, "win32", "arm64");
		expect(winArm64Layout).toEqual({
			appDir: join(releaseDir, "win-arm64-unpacked"),
			runtimeDir: join(releaseDir, "win-arm64-unpacked", "resources", "runtime"),
			binaryPath: join(releaseDir, "win-arm64-unpacked", "neko harness.exe"),
		});
		const linuxLayout = resolvePackagedDesktopLayout(releaseDir, "linux", "x64");
		expect(linuxLayout).toEqual({
			appDir: join(releaseDir, "linux-unpacked"),
			runtimeDir: join(releaseDir, "linux-unpacked", "resources", "runtime"),
			binaryPath: join(releaseDir, "linux-unpacked", "neko harness"),
		});

		// Missing packaged app fails cleanly
		await expect(
			verifyPackagedDesktopRuntime(releaseDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).rejects.toThrow(/Packaged desktop app directory not found/);

		// Create packaged macOS bundle WITHOUT runtime/node_modules (reproduces the electron-builder filter bug)
		await mkdir(join(macLayout.runtimeDir, "skills"), { recursive: true });
		await mkdir(join(macLayout.runtimeDir, "client"), { recursive: true });
		await mkdir(dirname(macLayout.binaryPath), { recursive: true });
		await writeFile(macLayout.binaryPath, "bin");
		await writeFile(join(macLayout.runtimeDir, "gateway.js"), "export {};\n");
		await writeFile(join(macLayout.runtimeDir, "gateway-main.js"), "export {};\n");
		await writeFile(join(macLayout.runtimeDir, "client", "index.html"), "<!doctype html>");
		await writeFile(
			join(macLayout.runtimeDir, "package.json"),
			JSON.stringify({ name: DESKTOP_RUNTIME_PACKAGE_NAME, type: "module", version: "0.6.0" }),
		);

		await expect(
			verifyPackagedDesktopRuntime(releaseDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).rejects.toThrow(/missing required path: node_modules/);

		// Populate runtime/node_modules -> post-pack verification passes
		const nm = join(macLayout.runtimeDir, "node_modules");
		await mkdir(join(nm, "@earendil-works/pi-codemode/dist/runtime"), { recursive: true });
		await writeFile(join(nm, "@earendil-works/pi-codemode/dist/runtime/worker.js"), "export {};\n");
		await mkdir(join(nm, "@earendil-works/pi-images"), { recursive: true });
		await writeFile(join(nm, "@earendil-works/pi-images/pi-images.wasm"), "wasm");
		await mkdir(join(nm, "@earendil-works/pi-durable/dist/images/pi-images"), { recursive: true });
		await writeFile(join(nm, "@earendil-works/pi-durable/dist/images/pi-images/node-worker.js"), "export {};\n");
		await mkdir(join(nm, "@earendil-works/pi-env/bin/pi-env-darwin-arm64"), { recursive: true });
		await writeFile(join(nm, "@earendil-works/pi-env/bin/pi-env-darwin-arm64/pi-env"), "bin");
		await mkdir(join(nm, "@img/sharp-darwin-arm64"), { recursive: true });
		await mkdir(join(nm, "ws"), { recursive: true });
		await writeFile(join(nm, "ws/package.json"), JSON.stringify({ name: "ws", version: "8.21.0" }));

		await expect(
			verifyPackagedDesktopRuntime(releaseDir, {
				platform: "darwin",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).resolves.toEqual(macLayout);

		// Verify win32-arm64 packaged runtime layout + native binaries (pi-env-windows-arm64 & @img/sharp-win32-arm64)
		await mkdir(join(winArm64Layout.runtimeDir, "skills"), { recursive: true });
		await mkdir(join(winArm64Layout.runtimeDir, "client"), { recursive: true });
		await writeFile(winArm64Layout.binaryPath, "exe");
		await writeFile(join(winArm64Layout.runtimeDir, "gateway.js"), "export {};\n");
		await writeFile(join(winArm64Layout.runtimeDir, "gateway-main.js"), "export {};\n");
		await writeFile(join(winArm64Layout.runtimeDir, "client", "index.html"), "<!doctype html>");
		await writeFile(
			join(winArm64Layout.runtimeDir, "package.json"),
			JSON.stringify({ name: DESKTOP_RUNTIME_PACKAGE_NAME, type: "module", version: "0.6.3" }),
		);
		const winArmNm = join(winArm64Layout.runtimeDir, "node_modules");
		await mkdir(join(winArmNm, "@earendil-works/pi-codemode/dist/runtime"), { recursive: true });
		await writeFile(join(winArmNm, "@earendil-works/pi-codemode/dist/runtime/worker.js"), "export {};\n");
		await mkdir(join(winArmNm, "@earendil-works/pi-images"), { recursive: true });
		await writeFile(join(winArmNm, "@earendil-works/pi-images/pi-images.wasm"), "wasm");
		await mkdir(join(winArmNm, "@earendil-works/pi-durable/dist/images/pi-images"), { recursive: true });
		await writeFile(join(winArmNm, "@earendil-works/pi-durable/dist/images/pi-images/node-worker.js"), "export {};\n");
		for (const p of ["pi-env-windows-arm64", "pi-env-windows-x64", "pi-env-darwin-arm64"]) {
			await mkdir(join(winArmNm, "@earendil-works/pi-env/bin", p), { recursive: true });
			await writeFile(join(winArmNm, "@earendil-works/pi-env/bin", p, "pi-env.exe"), "bin");
		}
		for (const s of ["sharp-win32-arm64", "sharp-win32-x64", "colour"]) {
			await mkdir(join(winArmNm, "@img", s), { recursive: true });
		}
		await mkdir(join(winArmNm, "ws"), { recursive: true });
		await writeFile(join(winArmNm, "ws/package.json"), JSON.stringify({ name: "ws", version: "8.21.0" }));
		await pruneRuntimePlatformBinaries(winArmNm, "win32", "arm64");

		// Missing neko-updater.exe fails Windows post-pack verification
		await expect(
			verifyPackagedDesktopRuntime(releaseDir, {
				platform: "win32",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).rejects.toThrow(/Windows updater helper binary not found/);

		// Populate valid arm64 GUI PE helper -> passes
		const arm64Pe = Buffer.alloc(0x80 + 24 + 96);
		arm64Pe.writeUInt16LE(0x5a4d, 0);
		arm64Pe.writeUInt32LE(0x80, 0x3c);
		arm64Pe.writeUInt32LE(0x00004550, 0x80);
		arm64Pe.writeUInt16LE(PE_MACHINE_ARM64, 0x80 + 4);
		arm64Pe.writeUInt16LE(96, 0x80 + 20);
		arm64Pe.writeUInt16LE(0x20b, 0x80 + 24);
		arm64Pe.writeUInt16LE(PE_SUBSYSTEM_WINDOWS_GUI, 0x80 + 24 + 68);
		await mkdir(join(winArm64Layout.appDir, "resources", "updater"), { recursive: true });
		await writeFile(join(winArm64Layout.appDir, "resources", "updater", "neko-updater.exe"), arm64Pe);

		await expect(
			verifyPackagedDesktopRuntime(releaseDir, {
				platform: "win32",
				arch: "arm64",
				expectedDependencies: { ws: "8.21.0" },
			}),
		).resolves.toEqual(winArm64Layout);
	});

	it("accepts a Windows release directory holding only the target-arch installer and unpacked app", async () => {
		for (const [arch, unpacked] of [
			["x64", "win-unpacked"],
			["arm64", "win-arm64-unpacked"],
		] as const) {
			const releaseDir = await mkdtemp(join(tmpdir(), "neko-installer-ok-"));
			tempDirs.push(releaseDir);
			await mkdir(join(releaseDir, unpacked));
			await writeFile(join(releaseDir, `neko-harness_1.2.3_${arch}-setup.exe`), "x");
			await writeFile(join(releaseDir, `neko-harness_1.2.3_${arch}-setup.exe.blockmap`), "x");
			await expect(
				verifyInstallerOutputs(releaseDir, { platform: "win32", arch, version: "1.2.3" }),
			).resolves.toBeUndefined();
		}
	});

	it("rejects Windows builds that also produced another architecture, a merged installer, or a foreign unpacked app", async () => {
		const build = async (files: readonly string[], dirs: readonly string[]): Promise<string> => {
			const releaseDir = await mkdtemp(join(tmpdir(), "neko-installer-bad-"));
			tempDirs.push(releaseDir);
			for (const dir of dirs) await mkdir(join(releaseDir, dir));
			for (const file of files) await writeFile(join(releaseDir, file), "x");
			return releaseDir;
		};
		const options = { platform: "win32", arch: "x64", version: "1.2.3" } as const;

		const extraArm64 = await build(
			["neko-harness_1.2.3_x64-setup.exe", "neko-harness_1.2.3_arm64-setup.exe"],
			["win-unpacked"],
		);
		await expect(verifyInstallerOutputs(extraArm64, options)).rejects.toThrow(
			/unexpected installer neko-harness_1\.2\.3_arm64-setup\.exe/,
		);

		const merged = await build(["neko-harness_1.2.3_x64-setup.exe", "neko-harness_1.2.3-setup.exe"], ["win-unpacked"]);
		await expect(verifyInstallerOutputs(merged, options)).rejects.toThrow(
			/unexpected installer neko-harness_1\.2\.3-setup\.exe/,
		);

		const strayExe = await build(
			["neko-harness_1.2.3_x64-setup.exe", "neko harness Setup 1.2.3.exe"],
			["win-unpacked"],
		);
		await expect(verifyInstallerOutputs(strayExe, options)).rejects.toThrow(
			/unexpected installer neko harness Setup 1\.2\.3\.exe/,
		);

		const foreignUnpacked = await build(["neko-harness_1.2.3_x64-setup.exe"], ["win-unpacked", "win-arm64-unpacked"]);
		await expect(verifyInstallerOutputs(foreignUnpacked, options)).rejects.toThrow(
			/unexpected unpacked directory win-arm64-unpacked/,
		);

		const missing = await build([], ["win-unpacked"]);
		await expect(verifyInstallerOutputs(missing, options)).rejects.toThrow(
			/missing neko-harness_1\.2\.3_x64-setup\.exe/,
		);

		// arm64 job must not leave the x64 app behind either
		const arm64WithX64 = await build(
			["neko-harness_1.2.3_arm64-setup.exe", "neko-harness_1.2.3_x64-setup.exe"],
			["win-arm64-unpacked", "win-unpacked"],
		);
		await expect(verifyInstallerOutputs(arm64WithX64, { ...options, arch: "arm64" })).rejects.toThrow(
			/unexpected unpacked directory win-unpacked/,
		);
	});

	it("does not inspect installers on non-Windows platforms", async () => {
		const releaseDir = await mkdtemp(join(tmpdir(), "neko-installer-mac-"));
		tempDirs.push(releaseDir);
		await writeFile(join(releaseDir, "neko-harness_1.2.3_x64-setup.exe"), "x");
		await expect(
			verifyInstallerOutputs(releaseDir, { platform: "darwin", arch: "arm64", version: "1.2.3" }),
		).resolves.toBeUndefined();
	});

	it("runs packaged gateway smoke test with ELECTRON_RUN_AS_NODE, isolated storage, and clear failure diagnostics", async () => {
		const layout = resolvePackagedDesktopLayout("/fake/release", "darwin", "arm64");
		let closed = 0;
		let observedTempDir = "";

		await smokeTestPackagedGateway(layout, {
			platform: "darwin",
			port: 19999,
			ensureGateway: async (opts) => {
				observedTempDir = dirname(opts.storagePath);
				expect(existsSync(observedTempDir)).toBe(true);
				expect(opts.env?.ELECTRON_RUN_AS_NODE).toBe("1");
				expect(opts.env?.HOME).toBe(join(observedTempDir, "home"));
				expect(opts.env?.USERPROFILE).toBe(join(observedTempDir, "home"));
				expect(opts.credentialsPath).toBe(join(observedTempDir, "credentials.json"));
				expect(opts.port).toBe(19999);
				expect(opts.command?.(["--host", "127.0.0.1"])).toEqual({
					binary: layout.binaryPath,
					args: [join(layout.runtimeDir, "gateway.js"), "--host", "127.0.0.1"],
				});
				return {
					serverId: "smoke-srv",
					socketPath: join(observedTempDir, "smoke-srv.sock"),
					wsUrl: "ws://127.0.0.1:19999",
					spawned: {} as GatewayHandle["spawned"],
					async close() {
						closed++;
					},
				};
			},
		});
		expect(closed).toBe(1);
		expect(existsSync(observedTempDir)).toBe(false);

		// Reusing an existing gateway must be rejected
		await expect(
			smokeTestPackagedGateway(layout, {
				platform: "win32",
				ensureGateway: async (opts) => {
					expect(opts.port).toBeUndefined();
					return {
						serverId: "reused-srv",
						socketPath: undefined,
						wsUrl: "ws://127.0.0.1:45678",
						spawned: null,
						async close() {},
					};
				},
			}),
		).rejects.toThrow(/reused an existing gateway/);

		// Startup failure includes captured gateway log tail and cleans up temp dir
		let failedTempDir = "";
		await expect(
			smokeTestPackagedGateway(layout, {
				platform: "darwin",
				port: 19998,
				ensureGateway: async (opts) => {
					failedTempDir = dirname(opts.storagePath);
					opts.onLog?.("ERR_MODULE_NOT_FOUND: Cannot find package '@earendil-works/chord'");
					throw new Error("neko gateway 子进程提前退出（code 1）");
				},
			}),
		).rejects.toThrow(/Packaged desktop gateway smoke test failed:.*ERR_MODULE_NOT_FOUND/s);
		expect(existsSync(failedTempDir)).toBe(false);
	});
});
