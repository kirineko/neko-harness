import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

export const PE_MACHINE_X64 = 0x8664;
export const PE_MACHINE_ARM64 = 0xaa64;
export const PE_SUBSYSTEM_WINDOWS_GUI = 2;

export type PeBinaryInfo = {
	readonly machine: number;
	readonly subsystem: number;
	readonly arch: "x64" | "arm64" | "unknown";
};

/**
 * 解析 Windows PE/COFF 头部，提取 Machine 架构与 OptionalHeader.Subsystem，
 * 用于在构建和打包门禁阶段确认 neko-updater.exe 为目标架构的 GUI 子系统程序（绝不弹黑框）。
 */
export async function inspectPeBinary(filePath: string): Promise<PeBinaryInfo> {
	const fh = await open(filePath, "r");
	try {
		const dosHeader = Buffer.alloc(64);
		const dosRead = await fh.read(dosHeader, 0, 64, 0);
		if (dosRead.bytesRead < 64 || dosHeader.readUInt16LE(0) !== 0x5a4d) {
			throw new Error(`Not a valid PE binary (missing MZ signature): ${filePath}`);
		}
		const peOffset = dosHeader.readUInt32LE(0x3c);
		const peHeader = Buffer.alloc(24 + 96);
		const peRead = await fh.read(peHeader, 0, peHeader.byteLength, peOffset);
		if (peRead.bytesRead < 24 + 70 || peHeader.readUInt32LE(0) !== 0x00004550) {
			throw new Error(`Not a valid PE binary (missing PE signature): ${filePath}`);
		}
		const machine = peHeader.readUInt16LE(4);
		const optionalHeaderSize = peHeader.readUInt16LE(20);
		if (optionalHeaderSize < 70) {
			throw new Error(`PE optional header too small (${optionalHeaderSize} bytes): ${filePath}`);
		}
		const optionalMagic = peHeader.readUInt16LE(24);
		if (optionalMagic !== 0x10b && optionalMagic !== 0x20b) {
			throw new Error(`Unsupported PE optional header magic 0x${optionalMagic.toString(16)}: ${filePath}`);
		}
		const subsystem = peHeader.readUInt16LE(24 + 68);
		const arch = machine === PE_MACHINE_X64 ? "x64" : machine === PE_MACHINE_ARM64 ? "arm64" : "unknown";
		return { machine, subsystem, arch };
	} finally {
		await fh.close();
	}
}

export async function verifyWindowsUpdaterBinary(
	filePath: string,
	expectedArch: "x64" | "arm64",
): Promise<PeBinaryInfo> {
	if (!existsSync(filePath)) {
		throw new Error(`Windows updater helper binary not found: ${filePath}`);
	}
	const info = await inspectPeBinary(filePath);
	if (info.arch !== expectedArch) {
		throw new Error(
			`Windows updater helper architecture mismatch: expected ${expectedArch}, got ${info.arch} (machine=0x${info.machine.toString(16)})`,
		);
	}
	if (info.subsystem !== PE_SUBSYSTEM_WINDOWS_GUI) {
		throw new Error(
			`Windows updater helper must use GUI subsystem (${PE_SUBSYSTEM_WINDOWS_GUI}), got ${info.subsystem}`,
		);
	}
	return info;
}

function findVsVarsAll(): string | null {
	const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
	const vswhere = join(programFilesX86, "Microsoft Visual Studio", "Installer", "vswhere.exe");
	if (existsSync(vswhere)) {
		const res = spawnSync(vswhere, ["-latest", "-products", "*", "-property", "installationPath"], {
			encoding: "utf8",
		});
		if (res.status === 0) {
			const installPath = res.stdout.trim().split(/\r?\n/)[0]?.trim();
			if (installPath) {
				const vcvars = join(installPath, "VC", "Auxiliary", "Build", "vcvarsall.bat");
				if (existsSync(vcvars)) return vcvars;
			}
		}
	}
	for (const year of ["2026", "2022", "2019"]) {
		for (const edition of ["Enterprise", "Professional", "Community", "BuildTools"]) {
			const candidate = join(
				process.env.ProgramFiles ?? "C:\\Program Files",
				"Microsoft Visual Studio",
				year,
				edition,
				"VC",
				"Auxiliary",
				"Build",
				"vcvarsall.bat",
			);
			if (existsSync(candidate)) return candidate;
		}
	}
	return null;
}

function vcvarsArchCandidates(targetArch: "x64" | "arm64", hostArch: string = process.arch): readonly string[] {
	if (targetArch === "arm64") {
		return hostArch === "arm64" ? ["arm64", "amd64_arm64"] : ["amd64_arm64", "arm64"];
	}
	return ["amd64", "x64"];
}

export async function buildWindowsUpdater(
	options: { readonly arch?: "x64" | "arm64"; readonly outFile?: string; readonly sourceFile?: string } = {},
): Promise<string> {
	if (process.platform !== "win32") {
		throw new Error("buildWindowsUpdater must run on Windows");
	}
	const targetArch = options.arch ?? (process.arch === "arm64" ? "arm64" : "x64");
	const sourceFile = resolve(options.sourceFile ?? join(REPO_ROOT, "apps/desktop/native/windows-updater.c"));
	const outFile = resolve(options.outFile ?? join(REPO_ROOT, "apps/desktop/build/updater/neko-updater.exe"));
	if (!existsSync(sourceFile)) {
		throw new Error(`Windows updater source not found: ${sourceFile}`);
	}
	const outDir = dirname(outFile);
	await mkdir(outDir, { recursive: true });
	const objFile = join(outDir, "windows-updater.obj");

	const compileFlags = `/nologo /O2 /W4 /MT /DUNICODE /D_UNICODE /Fo:"${objFile}" /Fe:"${outFile}" "${sourceFile}" /link /SUBSYSTEM:WINDOWS kernel32.lib user32.lib advapi32.lib`;
	const vcvars = findVsVarsAll();
	const errors: string[] = [];

	if (vcvars !== null) {
		for (const vcArch of vcvarsArchCandidates(targetArch)) {
			const cmdLine = `call "${vcvars}" ${vcArch} && cl.exe ${compileFlags}`;
			const res = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${cmdLine}"`], {
				cwd: outDir,
				stdio: "inherit",
				windowsVerbatimArguments: true,
			});
			if (res.status === 0 && existsSync(outFile)) {
				await verifyWindowsUpdaterBinary(outFile, targetArch);
				return outFile;
			}
			errors.push(`vcvarsall(${vcArch}) exited ${String(res.status)}`);
		}
	}

	// Fallback: cl.exe already configured in PATH
	const direct = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"cl.exe ${compileFlags}"`], {
		cwd: outDir,
		stdio: "inherit",
		windowsVerbatimArguments: true,
	});
	if (direct.status === 0 && existsSync(outFile)) {
		await verifyWindowsUpdaterBinary(outFile, targetArch);
		return outFile;
	}
	errors.push(`direct cl.exe exited ${String(direct.status)}`);
	throw new Error(`Failed to build Windows updater helper (${targetArch}): ${errors.join("; ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const archArg = process.argv.includes("--arm64") ? "arm64" : process.argv.includes("--x64") ? "x64" : undefined;
	const built = await buildWindowsUpdater(archArg ? { arch: archArg } : {});
	console.log(`Built Windows updater helper -> ${built}`);
}
