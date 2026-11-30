import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	type DesktopPlatformKey,
	isDesktopPlatformKey,
	type LatestManifest,
	type LatestManifestPlatform,
} from "../apps/desktop/src/updater-crypto.ts";
import { DEFAULT_GITHUB_REPO } from "../apps/desktop/src/updater-key.ts";

export type { LatestManifest, LatestManifestPlatform };

export type PlatformArtifactInput = {
	readonly platform: DesktopPlatformKey;
	readonly fileName: string;
	readonly signature: string;
	readonly size: number;
};

export function deriveOssBaseUrl(env: Readonly<Record<string, string | undefined>>): string | null {
	const explicit = env.NEKO_OSS_BASE_URL?.trim();
	if (explicit) return explicit.replace(/\/+$/, "");
	const bucket = env.OSS_BUCKET?.trim();
	const region = env.OSS_REGION?.trim();
	if (bucket && region) {
		const normalizedRegion = region.startsWith("oss-") ? region : `oss-${region}`;
		return `https://${bucket}.${normalizedRegion}.aliyuncs.com`;
	}
	return null;
}

export function buildLatestManifest(input: {
	readonly version: string;
	readonly notes: string;
	readonly pubDate?: string;
	readonly ossBaseUrl?: string | null;
	readonly githubRepo?: string;
	readonly artifacts: readonly PlatformArtifactInput[];
}): LatestManifest {
	if (!/^\d+\.\d+\.\d+$/.test(input.version)) {
		throw new Error(`Invalid release version for latest.json: ${input.version}`);
	}
	const repo = (input.githubRepo ?? DEFAULT_GITHUB_REPO).replace(/^\/+|\/+$/g, "");
	const ossBase = input.ossBaseUrl ? input.ossBaseUrl.replace(/\/+$/, "") : null;
	const tag = `v${input.version}`;

	const platforms: Partial<Record<DesktopPlatformKey, LatestManifestPlatform>> = {};
	for (const artifact of input.artifacts) {
		const encodedName = encodeURIComponent(artifact.fileName);
		const fallbackUrl = `https://github.com/${repo}/releases/download/${tag}/${encodedName}`;
		const url = ossBase ? `${ossBase}/releases/${tag}/${encodedName}` : fallbackUrl;
		platforms[artifact.platform] = {
			url,
			fallbackUrl,
			signature: artifact.signature.trim(),
			size: artifact.size,
		};
	}

	return {
		version: input.version,
		notes: input.notes.trim(),
		pub_date: input.pubDate ?? new Date().toISOString(),
		platforms,
	};
}

function collectFlagValues(argv: readonly string[], flag: string): string[] {
	const values: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === flag && argv[i + 1] !== undefined) {
			values.push(argv[i + 1]!);
			i++;
		}
	}
	return values;
}

function singleFlag(argv: readonly string[], flag: string): string | undefined {
	const idx = argv.indexOf(flag);
	return idx >= 0 ? argv[idx + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const argv = process.argv.slice(2);
	const version = singleFlag(argv, "--version");
	const out = singleFlag(argv, "--out");
	const notesFile = singleFlag(argv, "--notes-file");
	const githubRepo = singleFlag(argv, "--github-repo") ?? process.env.GH_REPO ?? DEFAULT_GITHUB_REPO;
	const ossBaseUrl = singleFlag(argv, "--oss-base-url") ?? deriveOssBaseUrl(process.env);
	const rawArtifacts = collectFlagValues(argv, "--artifact");

	if (!version || !out || rawArtifacts.length === 0) {
		throw new Error(
			"Usage: node scripts/generate-desktop-latest.ts --version <X.Y.Z> --out <latest.json> --artifact <platform>=<bundlePath>:<sigPath> [--notes-file <md>]",
		);
	}

	const notes = notesFile ? await readFile(resolve(notesFile), "utf8") : "";
	const artifacts: PlatformArtifactInput[] = [];
	for (const spec of rawArtifacts) {
		const eq = spec.indexOf("=");
		const colon = spec.lastIndexOf(":");
		if (eq <= 0 || colon <= eq + 1) {
			throw new Error(`Invalid --artifact format: ${spec}`);
		}
		const platform = spec.slice(0, eq);
		if (!isDesktopPlatformKey(platform)) {
			throw new Error(`Unsupported platform key: ${platform}`);
		}
		const bundlePath = resolve(spec.slice(eq + 1, colon));
		const sigPath = resolve(spec.slice(colon + 1));
		const [fileStats, signature] = await Promise.all([stat(bundlePath), readFile(sigPath, "utf8")]);
		artifacts.push({
			platform,
			fileName: basename(bundlePath),
			signature: signature.trim(),
			size: fileStats.size,
		});
	}

	const manifest = buildLatestManifest({
		version,
		notes,
		ossBaseUrl,
		githubRepo,
		artifacts,
	});
	await writeFile(resolve(out), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
	console.log(`Generated ${resolve(out)} for v${version} (${Object.keys(manifest.platforms).join(", ")})`);
}
