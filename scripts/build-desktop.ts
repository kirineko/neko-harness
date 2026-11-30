import { readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { rolldown } from "rolldown";
import { assertNodeVersionSatisfies, probeElectronNodeVersion } from "../apps/desktop/src/node-version.ts";
import { DEFAULT_UPDATER_PUBLIC_KEY } from "../apps/desktop/src/updater-key.ts";
import { deriveOssBaseUrl } from "./generate-desktop-latest.ts";
import { manifest } from "./manifest.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

export async function buildDesktop(
	options: {
		readonly release?: boolean;
		readonly publicKeyOverride?: string;
		readonly ossBaseUrl?: string | null;
		readonly verifyElectronNode?: boolean;
	} = {},
): Promise<{ readonly mainPath: string; readonly preloadPath: string; readonly publicKey: string }> {
	const release = options.release ?? process.env.NEKO_DESKTOP_RELEASE === "1";
	const overrideKey = options.publicKeyOverride ?? process.env.NEKO_UPDATER_PUBLIC_KEY;
	// 正式 tag 构建忽略 NEKO_UPDATER_PUBLIC_KEY 覆盖，确保内置公钥与源码常量完全一致。
	const effectivePublicKey =
		!release && overrideKey && overrideKey.trim() !== "" ? overrideKey.trim() : DEFAULT_UPDATER_PUBLIC_KEY;
	const ossBaseUrl = options.ossBaseUrl !== undefined ? options.ossBaseUrl : deriveOssBaseUrl(process.env);

	if (options.verifyElectronNode) {
		const req = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
		const electronBin = req("electron") as unknown as string;
		const nodeVersion = probeElectronNodeVersion(electronBin);
		assertNodeVersionSatisfies(nodeVersion, manifest.engines.node);
	}

	const distDir = resolve(REPO_ROOT, "apps/desktop/dist");
	await rm(distDir, { recursive: true, force: true });

	const externalMain = (id: string): boolean =>
		id === "electron" || id.startsWith("electron/") || id.startsWith("node:");

	const mainBundle = await rolldown({
		input: resolve(REPO_ROOT, "apps/desktop/src/main.ts"),
		platform: "node",
		external: externalMain,
		resolve: { conditionNames: ["neko-source", "import", "node", "default"] },
		transform: {
			define: {
				NEKO_BUILD_VERSION: JSON.stringify(manifest.version),
				"process.env.NEKO_RELEASE_BUILD": JSON.stringify(release ? "1" : "0"),
				__NEKO_UPDATER_PUBLIC_KEY__: JSON.stringify(effectivePublicKey),
				__NEKO_OSS_BASE_URL__: JSON.stringify(ossBaseUrl ?? ""),
			},
		},
		logLevel: "warn",
	});
	const mainPath = resolve(distDir, "main.js");
	await mainBundle.write({ file: mainPath, format: "esm", codeSplitting: false });
	await mainBundle.close();

	const mainCode = await readFile(mainPath, "utf8");
	for (const forbidden of ['Could not load the "sharp" module', "@img/sharp-", "node-addon-api"]) {
		if (mainCode.includes(forbidden)) {
			throw new Error(`Desktop main bundle unexpectedly pulled native module marker: ${forbidden}`);
		}
	}
	if (release) {
		if (!mainCode.includes(DEFAULT_UPDATER_PUBLIC_KEY)) {
			throw new Error("Release desktop main bundle does not embed DEFAULT_UPDATER_PUBLIC_KEY");
		}
	}

	const preloadBundle = await rolldown({
		input: resolve(REPO_ROOT, "apps/desktop/src/preload.ts"),
		platform: "node",
		external: (id) => id === "electron" || id.startsWith("node:"),
		resolve: { conditionNames: ["neko-source", "import", "node", "default"] },
		logLevel: "warn",
	});
	const preloadPath = resolve(distDir, "preload.cjs");
	await preloadBundle.write({ file: preloadPath, format: "cjs", codeSplitting: false });
	await preloadBundle.close();

	return { mainPath, preloadPath, publicKey: effectivePublicKey };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const verifyElectron = process.argv.includes("--verify-electron");
	const result = await buildDesktop({ verifyElectronNode: verifyElectron });
	console.log(`Built @neko-harness/desktop ${manifest.version} -> ${result.mainPath}, ${result.preloadPath}`);
}
