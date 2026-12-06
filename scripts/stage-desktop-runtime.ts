import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { manifest } from "./manifest.ts";

const DEFAULT_REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

export const DESKTOP_RUNTIME_PACKAGE_NAME = "neko-harness-desktop-runtime";

/** 仅用于前端构建的包绝不允许混入桌面端内置运行时 node_modules。 */
export const DISALLOWED_FRONTEND_RUNTIME_PACKAGES = [
	"mermaid",
	"@mermaid-js/parser",
	"highlight.js",
	"katex",
	"react",
	"react-dom",
	"es-toolkit",
	"cytoscape",
	"elkjs",
] as const;

const NON_RUNTIME_FILE_RE = /(\.d\.[cm]?ts|\.map)$/i;
const PRUNABLE_DOC_FILE_RE = /^(readme|changelog|changes|history)(\.(md|markdown|txt|rst))?$/i;

export function piEnvTargetDirName(platform: NodeJS.Platform, arch: string): string {
	const osName = platform === "win32" ? "windows" : platform;
	return `pi-env-${osName}-${arch}`;
}

export function sharpPlatformSuffix(platform: NodeJS.Platform, arch: string): string {
	return `${platform}-${arch}`;
}

export async function findSymlinks(dir: string): Promise<string[]> {
	const found: string[] = [];
	const walk = async (current: string): Promise<void> => {
		const entries = await readdir(current);
		for (const name of entries) {
			const full = join(current, name);
			const info = await lstat(full);
			if (info.isSymbolicLink()) {
				found.push(full);
			} else if (info.isDirectory()) {
				await walk(full);
			}
		}
	};
	if (existsSync(dir)) await walk(dir);
	return found;
}

type PackageManifest = {
	readonly main?: unknown;
	readonly module?: unknown;
	readonly exports?: unknown;
	readonly bin?: unknown;
	readonly dependencies?: Readonly<Record<string, string>>;
	readonly optionalDependencies?: Readonly<Record<string, string>>;
};

async function readPackageManifest(pkgDir: string): Promise<PackageManifest | null> {
	const pkgPath = join(pkgDir, "package.json");
	if (!existsSync(pkgPath)) return null;
	try {
		return JSON.parse(await readFile(pkgPath, "utf8")) as PackageManifest;
	} catch {
		return null;
	}
}

async function listPackageDirs(nodeModulesDir: string): Promise<{ readonly name: string; readonly dir: string }[]> {
	if (!existsSync(nodeModulesDir)) return [];
	const results: { name: string; dir: string }[] = [];
	for (const entry of await readdir(nodeModulesDir)) {
		if (entry.startsWith(".")) continue;
		const full = join(nodeModulesDir, entry);
		const info = await lstat(full);
		if (!info.isDirectory()) continue;
		if (entry.startsWith("@")) {
			for (const sub of await readdir(full)) {
				const subFull = join(full, sub);
				const subInfo = await lstat(subFull);
				if (subInfo.isDirectory()) {
					results.push({ name: `${entry}/${sub}`, dir: subFull });
				}
			}
		} else {
			results.push({ name: entry, dir: full });
		}
	}
	return results;
}

function enqueueManifestDeps(pkg: PackageManifest, queue: string[], visited: ReadonlySet<string>): void {
	for (const dep of [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})]) {
		if (!visited.has(dep)) queue.push(dep);
	}
}

async function collectNestedManifestDeps(pkgDir: string, queue: string[], visited: ReadonlySet<string>): Promise<void> {
	const nestedNm = join(pkgDir, "node_modules");
	if (!existsSync(nestedNm)) return;
	for (const nested of await listPackageDirs(nestedNm)) {
		const nestedPkg = await readPackageManifest(nested.dir);
		if (nestedPkg) enqueueManifestDeps(nestedPkg, queue, visited);
		await collectNestedManifestDeps(nested.dir, queue, visited);
	}
}

async function shouldPrunePackageSrcDir(pkgDir: string, pkg: PackageManifest | null): Promise<boolean> {
	const srcDir = join(pkgDir, "src");
	if (!existsSync(srcDir)) return false;
	const srcInfo = await lstat(srcDir);
	if (!srcInfo.isDirectory()) return false;
	if (!pkg) return false;
	const entryRefs = JSON.stringify({
		main: pkg.main ?? null,
		module: pkg.module ?? null,
		exports: pkg.exports ?? null,
		bin: pkg.bin ?? null,
	});
	if (/["'./]src(?:["'/\\]|$)/i.test(entryRefs)) return false;
	const entries = await readdir(pkgDir);
	const hasCompiledOutput = entries.some(
		(name) => name === "dist" || name === "lib" || name === "build" || /\.[cm]?js$/i.test(name),
	);
	return hasCompiledOutput;
}

async function prunePackageNonRuntimeFiles(pkgDir: string): Promise<void> {
	const pkg = await readPackageManifest(pkgDir);
	if (await shouldPrunePackageSrcDir(pkgDir, pkg)) {
		await rm(join(pkgDir, "src"), { recursive: true, force: true });
	}
	const walk = async (current: string): Promise<void> => {
		for (const name of await readdir(current)) {
			const full = join(current, name);
			const info = await lstat(full);
			if (info.isDirectory()) {
				if (name === "node_modules") {
					for (const nested of await listPackageDirs(full)) {
						await prunePackageNonRuntimeFiles(nested.dir);
					}
				} else {
					await walk(full);
				}
			} else if (info.isFile()) {
				if (NON_RUNTIME_FILE_RE.test(name) || PRUNABLE_DOC_FILE_RE.test(name)) {
					await rm(full, { force: true });
				}
			}
		}
	};
	await walk(pkgDir);
}

/**
 * 精简桌面内置运行时 node_modules：
 * 1. 从根生产依赖出发沿 dependencies / optionalDependencies 做 BFS，只保留可达包，剔除被 workspace hoist 进来的前端构建包；
 * 2. 在保留的包内安全删除 .d.ts / .d.mts / .d.cts / .map、文档与未被引用的 TypeScript src/ 源码目录（保留 LICENSE / package.json）。
 */
export async function pruneRuntimeDependencies(
	nodeModulesDir: string,
	rootDependencies: Readonly<Record<string, string>> = manifest.dependencies,
): Promise<void> {
	if (!existsSync(nodeModulesDir)) return;

	const reachable = new Set<string>();
	const queue = Object.keys(rootDependencies);
	while (queue.length > 0) {
		const name = queue.shift();
		if (!name || reachable.has(name)) continue;
		const pkgDir = join(nodeModulesDir, ...name.split("/"));
		const pkg = await readPackageManifest(pkgDir);
		if (!pkg) continue;
		reachable.add(name);
		enqueueManifestDeps(pkg, queue, reachable);
		await collectNestedManifestDeps(pkgDir, queue, reachable);
	}

	for (const entry of await readdir(nodeModulesDir)) {
		const full = join(nodeModulesDir, entry);
		if (entry.startsWith(".")) {
			await rm(full, { recursive: true, force: true });
			continue;
		}
		const info = await lstat(full);
		if (!info.isDirectory()) {
			await rm(full, { force: true });
			continue;
		}
		if (entry.startsWith("@")) {
			const subs = await readdir(full);
			for (const sub of subs) {
				const pkgName = `${entry}/${sub}`;
				if (!reachable.has(pkgName)) {
					await rm(join(full, sub), { recursive: true, force: true });
				}
			}
			const remaining = await readdir(full);
			if (remaining.length === 0) {
				await rm(full, { recursive: true, force: true });
			}
		} else if (!reachable.has(entry)) {
			await rm(full, { recursive: true, force: true });
		}
	}

	for (const pkg of await listPackageDirs(nodeModulesDir)) {
		await prunePackageNonRuntimeFiles(pkg.dir);
	}
}

async function findDisallowedNonRuntimeFiles(dir: string): Promise<string[]> {
	const found: string[] = [];
	const walk = async (current: string): Promise<void> => {
		for (const name of await readdir(current)) {
			const full = join(current, name);
			const info = await lstat(full);
			if (info.isDirectory()) {
				await walk(full);
			} else if (info.isFile() && NON_RUNTIME_FILE_RE.test(name)) {
				found.push(full);
				if (found.length >= 10) return;
			}
		}
	};
	if (existsSync(dir)) await walk(dir);
	return found;
}

export async function pruneRuntimePlatformBinaries(
	nodeModulesDir: string,
	platform: NodeJS.Platform,
	arch: string,
): Promise<void> {
	// 1. 删除无用的 .bin 符号链接目录
	await rm(join(nodeModulesDir, ".bin"), { recursive: true, force: true });

	// 2. 裁剪 @earendil-works/pi-env/bin/，只保留目标平台目录
	const piEnvBinDir = join(nodeModulesDir, "@earendil-works", "pi-env", "bin");
	if (existsSync(piEnvBinDir)) {
		const keep = piEnvTargetDirName(platform, arch);
		for (const entry of await readdir(piEnvBinDir)) {
			if (entry.startsWith("pi-env-") && entry !== keep) {
				await rm(join(piEnvBinDir, entry), { recursive: true, force: true });
			}
		}
	}

	// 3. 裁剪 @img/，只保留 colour 与目标平台的 sharp-* / sharp-libvips-*
	const imgDir = join(nodeModulesDir, "@img");
	if (existsSync(imgDir)) {
		const suffix = sharpPlatformSuffix(platform, arch);
		const keepNames = new Set([`sharp-${suffix}`, `sharp-libvips-${suffix}`, "colour"]);
		for (const entry of await readdir(imgDir)) {
			if ((entry.startsWith("sharp-") || entry.startsWith("sharp-libvips-")) && !keepNames.has(entry)) {
				await rm(join(imgDir, entry), { recursive: true, force: true });
			}
		}
	}
}

export async function verifyStagedRuntime(
	runtimeDir: string,
	options: {
		readonly platform?: NodeJS.Platform;
		readonly arch?: string;
		readonly expectedDependencies?: Readonly<Record<string, string>>;
	} = {},
): Promise<void> {
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const expectedDependencies = options.expectedDependencies ?? manifest.dependencies;

	const requiredPaths = [
		"gateway.js",
		"gateway-main.js",
		"skills",
		"client/index.html",
		"package.json",
		"node_modules/@earendil-works/pi-codemode/dist/runtime/worker.js",
		"node_modules/@earendil-works/pi-images/pi-images.wasm",
		"node_modules/@earendil-works/pi-durable/dist/images/pi-images/node-worker.js",
	];
	for (const rel of requiredPaths) {
		const full = join(runtimeDir, rel);
		if (!existsSync(full)) {
			throw new Error(`Staged desktop runtime missing required path: ${rel}`);
		}
	}

	const pkg = JSON.parse(await readFile(join(runtimeDir, "package.json"), "utf8")) as {
		name?: string;
		type?: string;
	};
	if (pkg.type !== "module") {
		throw new Error(`Staged runtime package.json must declare "type": "module", got ${String(pkg.type)}`);
	}
	if (pkg.name === "neko-harness") {
		throw new Error('Staged runtime package.json name must not be "neko-harness"');
	}

	const nodeModulesDir = join(runtimeDir, "node_modules");
	const symlinks = await findSymlinks(nodeModulesDir);
	if (symlinks.length > 0) {
		throw new Error(`Staged runtime node_modules contains symlinks: ${symlinks.slice(0, 5).join(", ")}`);
	}

	const leakedFrontend = DISALLOWED_FRONTEND_RUNTIME_PACKAGES.filter((name) =>
		existsSync(join(nodeModulesDir, ...name.split("/"))),
	);
	if (leakedFrontend.length > 0) {
		throw new Error(`Staged runtime node_modules contains frontend-only packages: ${leakedFrontend.join(", ")}`);
	}

	const nonRuntimeFiles = await findDisallowedNonRuntimeFiles(nodeModulesDir);
	if (nonRuntimeFiles.length > 0) {
		throw new Error(
			`Staged runtime node_modules contains unpruned declaration/sourcemap files: ${nonRuntimeFiles.slice(0, 5).join(", ")}`,
		);
	}

	// 验证目标平台 pi-env 守护进程二进制存在且无异平台残留
	const piEnvBinDir = join(nodeModulesDir, "@earendil-works", "pi-env", "bin");
	const expectedPiEnv = piEnvTargetDirName(platform, arch);
	const piEnvEntries = existsSync(piEnvBinDir)
		? (await readdir(piEnvBinDir)).filter((name) => name.startsWith("pi-env-"))
		: [];
	if (!piEnvEntries.includes(expectedPiEnv) || piEnvEntries.length !== 1) {
		throw new Error(`Expected only ${expectedPiEnv} in pi-env/bin, found: ${piEnvEntries.join(", ") || "(none)"}`);
	}

	// 验证目标平台 @img/sharp-* 存在且无异平台残留
	const imgDir = join(nodeModulesDir, "@img");
	const suffix = sharpPlatformSuffix(platform, arch);
	const expectedSharp = `sharp-${suffix}`;
	const sharpEntries = existsSync(imgDir) ? (await readdir(imgDir)).filter((name) => name.startsWith("sharp-")) : [];
	if (!sharpEntries.includes(expectedSharp)) {
		throw new Error(`Expected ${expectedSharp} in @img, found: ${sharpEntries.join(", ") || "(none)"}`);
	}
	for (const entry of sharpEntries) {
		if (!entry.endsWith(`-${suffix}`)) {
			throw new Error(`Unexpected foreign sharp binary in @img: ${entry}`);
		}
	}

	// 验证全部根生产依赖版本与锁定版本精确一致
	for (const [depName, expectedVersion] of Object.entries(expectedDependencies)) {
		const depPkgPath = join(nodeModulesDir, depName, "package.json");
		if (!existsSync(depPkgPath)) {
			throw new Error(`Staged runtime missing production dependency: ${depName}`);
		}
		const depPkg = JSON.parse(await readFile(depPkgPath, "utf8")) as { version?: string };
		if (depPkg.version !== expectedVersion) {
			throw new Error(
				`Staged dependency ${depName} version mismatch: expected ${expectedVersion}, got ${depPkg.version ?? "unknown"}`,
			);
		}
	}
}

function resolvePnpmStoreDir(repoRoot: string): string | undefined {
	const pnpmExec = process.env.npm_execpath;
	const cmd = pnpmExec ? process.execPath : process.platform === "win32" ? "pnpm.cmd" : "pnpm";
	const args = [...(pnpmExec ? [pnpmExec] : []), "store", "path", "--silent"];
	const res = spawnSync(cmd, args, {
		cwd: repoRoot,
		encoding: "utf8",
		shell: !pnpmExec && process.platform === "win32",
	});
	if (res.status !== 0) return undefined;
	const lines = res.stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
	const candidate = lines.at(-1);
	return candidate && existsSync(candidate) ? candidate : undefined;
}

async function runPnpmHoistedProdInstall(
	repoRoot: string,
	targetNodeModulesDir: string,
	offline: boolean,
): Promise<void> {
	// Windows 上仓库在 D: 盘而 os.tmpdir() 在 C: 盘，pnpm 按盘符选 store，
	// 必须复用仓库所在盘符的 store（否则 --offline 找不到刚下载的包）。
	const storeDir = resolvePnpmStoreDir(repoRoot);
	// Windows 上 os.tmpdir() 可能返回 8.3 短路径（RUNNER~1），pnpm 解析长路径后 `--filter .` 会失配；
	// 先 realpath 规范化路径，并按根包名 `--filter neko-harness` 过滤。
	const stageDir = await realpath(await mkdtemp(join(tmpdir(), "neko-stage-pnpm-")));
	try {
		await cp(join(repoRoot, "package.json"), join(stageDir, "package.json"));
		await cp(join(repoRoot, "pnpm-lock.yaml"), join(stageDir, "pnpm-lock.yaml"));
		await cp(join(repoRoot, "pnpm-workspace.yaml"), join(stageDir, "pnpm-workspace.yaml"));

		const pkgDirs = [
			"packages/cli",
			"packages/core",
			"packages/gateway",
			"packages/tui",
			"packages/web",
			"apps/desktop",
		];
		for (const relDir of pkgDirs) {
			const srcManifest = join(repoRoot, relDir, "package.json");
			if (!existsSync(srcManifest)) continue;
			const destDir = join(stageDir, relDir);
			await mkdir(destDir, { recursive: true });
			await cp(srcManifest, join(destDir, "package.json"));
		}

		const pnpmExec = process.env.npm_execpath;
		const cmd = pnpmExec ? process.execPath : process.platform === "win32" ? "pnpm.cmd" : "pnpm";
		const args = [
			...(pnpmExec ? [pnpmExec] : []),
			"install",
			"--prod",
			"--frozen-lockfile",
			...(offline ? ["--offline"] : []),
			"--ignore-scripts",
			"--config.node-linker=hoisted",
			"--filter",
			"neko-harness",
		];
		const res = spawnSync(cmd, args, {
			cwd: stageDir,
			env: {
				...process.env,
				...(storeDir ? { npm_config_store_dir: storeDir } : {}),
			},
			stdio: "inherit",
			shell: !pnpmExec && process.platform === "win32",
		});
		if (res.status !== 0) {
			throw new Error(`pnpm hoisted production install failed with exit code ${String(res.status)}`);
		}
		const stagedNodeModules = join(stageDir, "node_modules");
		if (!existsSync(stagedNodeModules)) {
			throw new Error(`pnpm hoisted production install produced no node_modules in ${stageDir}`);
		}

		await cp(stagedNodeModules, targetNodeModulesDir, { recursive: true, dereference: true });
	} finally {
		await rm(stageDir, { recursive: true, force: true }).catch(() => {});
	}
}

export async function stageDesktopRuntime(
	options: {
		readonly repoRoot?: string;
		readonly outDir?: string;
		readonly platform?: NodeJS.Platform;
		readonly arch?: string;
		readonly offline?: boolean;
	} = {},
): Promise<string> {
	const repoRoot = resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
	const runtimeDir = resolve(options.outDir ?? join(repoRoot, "apps/desktop/build/runtime"));
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const distDir = join(repoRoot, "dist");

	for (const required of ["gateway.js", "gateway-main.js", "skills", "client"]) {
		if (!existsSync(join(distDir, required))) {
			throw new Error(`Missing release artifact dist/${required}; run "pnpm build:release" first`);
		}
	}

	await rm(runtimeDir, { recursive: true, force: true });
	await mkdir(runtimeDir, { recursive: true });

	await Promise.all([
		cp(join(distDir, "gateway.js"), join(runtimeDir, "gateway.js")),
		cp(join(distDir, "gateway-main.js"), join(runtimeDir, "gateway-main.js")),
		cp(join(distDir, "skills"), join(runtimeDir, "skills"), { recursive: true }),
		cp(join(distDir, "client"), join(runtimeDir, "client"), { recursive: true }),
	]);

	await writeFile(
		join(runtimeDir, "package.json"),
		`${JSON.stringify(
			{
				name: DESKTOP_RUNTIME_PACKAGE_NAME,
				version: manifest.version,
				private: true,
				type: "module",
				dependencies: manifest.dependencies,
			},
			null,
			"\t",
		)}\n`,
		"utf8",
	);

	const nodeModulesDir = join(runtimeDir, "node_modules");
	await mkdir(dirname(nodeModulesDir), { recursive: true });
	await runPnpmHoistedProdInstall(repoRoot, nodeModulesDir, options.offline ?? true);
	await pruneRuntimePlatformBinaries(nodeModulesDir, platform, arch);
	await pruneRuntimeDependencies(nodeModulesDir, manifest.dependencies);
	await verifyStagedRuntime(runtimeDir, { platform, arch });
	return runtimeDir;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const offline = !process.argv.includes("--online");
	const outIndex = process.argv.indexOf("--out");
	const outDir = outIndex >= 0 && process.argv[outIndex + 1] ? resolve(process.argv[outIndex + 1]!) : undefined;
	const runtimeDir = await stageDesktopRuntime({ ...(outDir ? { outDir } : {}), offline });
	console.log(`Staged desktop runtime -> ${runtimeDir}`);
}
