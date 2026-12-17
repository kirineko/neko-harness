import { win32 } from "node:path";
import { classifyComputerUseApp } from "./apps.ts";
import type { DriverHost } from "./driver.ts";
import { isWindowsAumid } from "./types.ts";

// Only query local registration metadata. Never interpolate model input into a command or use the shell for input delivery.
const PACKAGE_QUERY = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$family, $appId = $env:NEKO_CUA_AUMID.Split('!')
$package = Get-AppxPackage -Name ($family.Split('_')[0]) | Where-Object { $_.PackageFamilyName -eq $family }
if (@($package).Count -ne 1 -or $package.SignatureKind -ne 'Store' -or $package.Status -ne 'Ok') { exit 1 }
$apps = @(($package | Get-AppxPackageManifest).Package.Applications.Application)
$app = $apps | Where-Object { $_.Id -eq $appId }
if (!$app.Executable -or @($apps | Where-Object { $_.Executable -eq $app.Executable }).Count -ne 1) { exit 1 }
@{ root = $package.InstallLocation; binary = $app.Executable; aumid = $package.PackageFamilyName + '!' + $app.Id } | ConvertTo-Json -Compress
`;

export async function resolveWindowsPackage(host: DriverHost, id: string) {
	const unsupported = new Error(
		"Cannot verify a unique installed Store executable for this AUMID. Stop and report the limitation; do not use the shared frame host or shell automation.",
	);
	if (host.platform !== "win32" || !isWindowsAumid(id)) throw unsupported;
	const shell = win32.join(
		host.env.SystemRoot || "C:\\Windows",
		"System32",
		"WindowsPowerShell",
		"v1.0",
		"powershell.exe",
	);
	const result = await host.exec(shell, ["-NoProfile", "-NonInteractive", "-Command", PACKAGE_QUERY], {
		env: { ...host.env, NEKO_CUA_AUMID: id },
		timeoutMs: 5000,
	});
	if (result.exitCode !== 0) throw unsupported;
	let info: { root?: string; binary?: string; aumid?: string } | null;
	try {
		info = JSON.parse(result.stdout);
	} catch {
		throw unsupported;
	}
	if (
		typeof info?.aumid !== "string" ||
		info.aumid.toLowerCase() !== id.toLowerCase() ||
		typeof info.root !== "string" ||
		!win32.isAbsolute(info.root) ||
		typeof info.binary !== "string" ||
		!/\.exe$/i.test(info.binary) ||
		/[:%]/.test(info.binary) ||
		win32.isAbsolute(info.binary)
	) {
		throw unsupported;
	}
	const executable = win32.resolve(info.root, info.binary);
	if (
		!executable.toLowerCase().startsWith(`${win32.normalize(info.root).toLowerCase()}\\`) ||
		!host.exists(executable) ||
		classifyComputerUseApp({ id: executable, platform: "win32", hostExecutablePath: process.execPath }) === "forbidden"
	) {
		throw unsupported;
	}
	return { aumid: info.aumid, executable };
}
