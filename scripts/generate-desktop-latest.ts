import { readFile, stat, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
	type DesktopPlatformKey,
	isDesktopPlatformKey,
	type LatestManifest,
	type LatestManifestAsset,
	type LatestManifestPlatform,
} from "../apps/desktop/src/updater-crypto.ts";
import { DEFAULT_GITHUB_REPO } from "../apps/desktop/src/updater-key.ts";

export type { LatestManifest, LatestManifestAsset, LatestManifestPlatform };

export type AssetInput = {
	readonly fileName: string;
	readonly signature: string;
	readonly size: number;
};

export type PlatformArtifactInput = AssetInput & {
	readonly platform: DesktopPlatformKey;
	/** Windows 应用内解压更新归档（.win.tar.gz）；保留顶层安装器以向后兼容旧版客户端。 */
	readonly archive?: AssetInput;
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

function buildManifestAsset(asset: AssetInput, tag: string, repo: string, ossBase: string | null): LatestManifestAsset {
	const encodedName = encodeURIComponent(asset.fileName);
	const fallbackUrl = `https://github.com/${repo}/releases/download/${tag}/${encodedName}`;
	const url = ossBase ? `${ossBase}/releases/${tag}/${encodedName}` : fallbackUrl;
	return {
		url,
		fallbackUrl,
		signature: asset.signature.trim(),
		size: asset.size,
	};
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
		const primary = buildManifestAsset(artifact, tag, repo, ossBase);
		platforms[artifact.platform] =
			artifact.archive !== undefined
				? { ...primary, archive: buildManifestAsset(artifact.archive, tag, repo, ossBase) }
				: primary;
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

async function parseArtifactSpec(
	spec: string,
	flagName: string,
): Promise<{ readonly platform: DesktopPlatformKey; readonly asset: AssetInput }> {
	const eq = spec.indexOf("=");
	const colon = spec.lastIndexOf(":");
	if (eq <= 0 || colon <= eq + 1) {
		throw new Error(`Invalid ${flagName} format: ${spec}`);
	}
	const platform = spec.slice(0, eq);
	if (!isDesktopPlatformKey(platform)) {
		throw new Error(`Unsupported platform key: ${platform}`);
	}
	const bundlePath = resolve(spec.slice(eq + 1, colon));
	const sigPath = resolve(spec.slice(colon + 1));
	const [fileStats, signature] = await Promise.all([stat(bundlePath), readFile(sigPath, "utf8")]);
	return {
		platform,
		asset: {
			fileName: basename(bundlePath),
			signature: signature.trim(),
			size: fileStats.size,
		},
	};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const argv = process.argv.slice(2);
	const version = singleFlag(argv, "--version");
	const out = singleFlag(argv, "--out");
	const notesFile = singleFlag(argv, "--notes-file");
	const githubRepo = singleFlag(argv, "--github-repo") ?? process.env.GH_REPO ?? DEFAULT_GITHUB_REPO;
	const ossBaseUrl = singleFlag(argv, "--oss-base-url") ?? deriveOssBaseUrl(process.env);
	const rawArtifacts = collectFlagValues(argv, "--artifact");
	const rawArchives = collectFlagValues(argv, "--archive");

	if (!version || !out || rawArtifacts.length === 0) {
		throw new Error(
			"Usage: node scripts/generate-desktop-latest.ts --version <X.Y.Z> --out <latest.json> --artifact <platform>=<bundlePath>:<sigPath> [--archive <platform>=<archivePath>:<sigPath>] [--notes-file <md>]",
		);
	}

	const notes = notesFile ? await readFile(resolve(notesFile), "utf8") : "";
	const archiveByPlatform = new Map<DesktopPlatformKey, AssetInput>();
	for (const spec of rawArchives) {
		const parsed = await parseArtifactSpec(spec, "--archive");
		archiveByPlatform.set(parsed.platform, parsed.asset);
	}

	const artifacts: PlatformArtifactInput[] = [];
	const seenPlatforms = new Set<DesktopPlatformKey>();
	for (const spec of rawArtifacts) {
		const parsed = await parseArtifactSpec(spec, "--artifact");
		seenPlatforms.add(parsed.platform);
		const archive = archiveByPlatform.get(parsed.platform);
		artifacts.push({
			platform: parsed.platform,
			...parsed.asset,
			...(archive !== undefined ? { archive } : {}),
		});
	}
	for (const platform of archiveByPlatform.keys()) {
		if (!seenPlatforms.has(platform)) {
			throw new Error(`--archive specified for platform ${platform} without matching --artifact`);
		}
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
