import { spawnSync } from "node:child_process";

export type SemverTuple = readonly [number, number, number];

export function parseMinimumNodeRange(range: string): SemverTuple {
	const match = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(range.trim());
	if (!match) {
		throw new Error(`Unsupported engines.node range: ${range}`);
	}
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function parseSemver(version: string): SemverTuple {
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
	if (!match) {
		throw new Error(`Invalid Node version: ${version}`);
	}
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function isVersionAtLeast(actual: SemverTuple, minimum: SemverTuple): boolean {
	for (let i = 0; i < 3; i++) {
		const a = actual[i] ?? 0;
		const m = minimum[i] ?? 0;
		if (a !== m) return a > m;
	}
	return true;
}

export function assertNodeVersionSatisfies(actualVersion: string, minimumRange: string): void {
	const actual = parseSemver(actualVersion);
	const minimum = parseMinimumNodeRange(minimumRange);
	if (!isVersionAtLeast(actual, minimum)) {
		throw new Error(`Electron Node runtime ${actualVersion} does not satisfy engines.node ${minimumRange}`);
	}
}

export function probeElectronNodeVersion(electronBinary: string): string {
	const result = spawnSync(electronBinary, ["-p", "process.versions.node"], {
		env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
		encoding: "utf8",
		timeout: 15_000,
	});
	if (result.error) {
		throw new Error(`Failed to run Electron binary ${electronBinary}: ${result.error.message}`);
	}
	if (result.status !== 0) {
		throw new Error(`Electron Node probe exited with status ${result.status}: ${result.stderr.trim()}`);
	}
	const version = result.stdout.trim();
	parseSemver(version);
	return version;
}
