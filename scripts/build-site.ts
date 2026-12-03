import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_GITHUB_REPO } from "../apps/desktop/src/updater-key.ts";
import { WHALE_GRID, WHALE_PALETTE, WHALE_SPRITE, type WhalePixelCode } from "../packages/core/src/whale-art.ts";
import { deriveOssBaseUrl } from "./generate-desktop-latest.ts";
import { manifest } from "./manifest.ts";

const DEFAULT_REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const STABLE_VERSION_RE = /^\d+\.\d+\.\d+$/;

const WHALE_CSS_VAR: Readonly<Record<WhalePixelCode, string>> = {
	K: "var(--whale-outline, #12265e)",
	E: "var(--whale-eye, #0b1942)",
	B: "var(--whale-body, #356bf6)",
	H: "var(--whale-shine, #82b4ff)",
	M: "var(--whale-spout, #7cc8ff)",
	W: "var(--whale-belly, #ffffff)",
	S: "var(--whale-belly-shade, #bce4ff)",
	P: "var(--whale-cheek, #ff9bb3)",
};

export type SiteDownloads = {
	readonly version: string;
	readonly tag: string;
	readonly ossEnabled: boolean;
	readonly macUrl: string;
	readonly winUrl: string;
	readonly winArm64Url: string;
	readonly macFallbackUrl: string;
	readonly winFallbackUrl: string;
	readonly winArm64FallbackUrl: string;
	readonly androidApkUrl: string;
	readonly releasePageUrl: string;
	readonly releasesUrl: string;
	readonly repoUrl: string;
};

export type BuildSiteResult = {
	readonly outDir: string;
	readonly downloads: SiteDownloads;
	readonly htmlPath: string;
};

function compareSemverDesc(a: string, b: string): number {
	const pa = a.split(".").map((n) => Number.parseInt(n, 10));
	const pb = b.split(".").map((n) => Number.parseInt(n, 10));
	for (let i = 0; i < 3; i++) {
		const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
		if (diff !== 0) return diff;
	}
	return 0;
}

function normalizeVersion(raw: string): string {
	const cleaned = raw.trim().replace(/^v/, "");
	if (!STABLE_VERSION_RE.test(cleaned)) {
		throw new Error(`Invalid stable version "${raw}"; expected X.Y.Z`);
	}
	return cleaned;
}

function listStableGitTags(repoRoot: string): string[] {
	const res = spawnSync("git", ["tag", "--list", "v*.*.*"], {
		cwd: repoRoot,
		encoding: "utf8",
	});
	if (res.status !== 0) return [];
	return res.stdout
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

/**
 * 解析官网展示与下载链接使用的已发布稳定版本号：
 * 显式参数 / SITE_RELEASE_VERSION > 仓库最新 vX.Y.Z Git 标签 > 根 package.json 版本。
 */
export function resolveSiteVersion(
	options: {
		readonly version?: string;
		readonly env?: Readonly<Record<string, string | undefined>>;
		readonly gitTags?: readonly string[];
		readonly fallbackVersion?: string;
		readonly repoRoot?: string;
	} = {},
): string {
	const explicit = options.version ?? options.env?.SITE_RELEASE_VERSION;
	if (explicit !== undefined && explicit.trim() !== "") {
		return normalizeVersion(explicit);
	}
	const tags = options.gitTags ?? listStableGitTags(options.repoRoot ?? DEFAULT_REPO_ROOT);
	const stableVersions = tags
		.map((tag) => tag.trim())
		.filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag))
		.map((tag) => tag.slice(1))
		.sort(compareSemverDesc);
	if (stableVersions[0] !== undefined) {
		return stableVersions[0];
	}
	return normalizeVersion(options.fallbackVersion ?? manifest.version);
}

export function resolveSiteDownloads(options: {
	readonly version: string;
	readonly ossBaseUrl: string | null;
	readonly githubRepo?: string;
}): SiteDownloads {
	const version = normalizeVersion(options.version);
	const tag = `v${version}`;
	const repo = (options.githubRepo ?? DEFAULT_GITHUB_REPO).replace(/^\/+|\/+$/g, "");
	const repoUrl = `https://github.com/${repo}`;
	const releasesUrl = `${repoUrl}/releases`;
	const releasePageUrl = `${releasesUrl}/tag/${tag}`;
	const macFile = `neko-harness_${version}_arm64.dmg`;
	const winFile = `neko-harness_${version}_x64-setup.exe`;
	const winArm64File = `neko-harness_${version}_arm64-setup.exe`;
	const macFallbackUrl = `${releasesUrl}/download/${tag}/${macFile}`;
	const winFallbackUrl = `${releasesUrl}/download/${tag}/${winFile}`;
	const winArm64FallbackUrl = `${releasesUrl}/download/${tag}/${winArm64File}`;
	// Android APK 只发布在 GitHub Releases（release.yml 不上传 OSS），主流设备取 arm64-v8a。
	const androidApkUrl = `${releasesUrl}/download/${tag}/NekoAI-v${version}-arm64-v8a.apk`;
	const ossBase = options.ossBaseUrl?.trim().replace(/\/+$/, "") || null;
	const ossEnabled = ossBase !== null;
	return {
		version,
		tag,
		ossEnabled,
		macUrl: ossEnabled ? `${ossBase}/releases/${tag}/${macFile}` : macFallbackUrl,
		winUrl: ossEnabled ? `${ossBase}/releases/${tag}/${winFile}` : winFallbackUrl,
		winArm64Url: ossEnabled ? `${ossBase}/releases/${tag}/${winArm64File}` : winArm64FallbackUrl,
		macFallbackUrl,
		winFallbackUrl,
		winArm64FallbackUrl,
		androidApkUrl,
		releasePageUrl,
		releasesUrl,
		repoUrl,
	};
}

/** 将共享像素小鲸鱼矩阵渲染为无损 SVG（支持内联 CSS 变量主题色或静态色板 favicon）。 */
export function renderWhaleSvg(
	options: {
		readonly sprite?: "grid" | "compact";
		readonly className?: string;
		readonly decorative?: boolean;
		readonly label?: string;
		readonly cssVars?: boolean;
		readonly squareCanvas?: number;
	} = {},
): string {
	const grid = options.sprite === "compact" ? WHALE_SPRITE : WHALE_GRID;
	const height = grid.length;
	const width = grid[0]?.length ?? 0;
	const useVars = options.cssVars ?? false;

	const rects: string[] = [];
	const offsetX = options.squareCanvas ? Math.floor((options.squareCanvas - width) / 2) : 0;
	const offsetY = options.squareCanvas ? Math.floor((options.squareCanvas - height) / 2) : 0;

	for (let y = 0; y < height; y++) {
		const row = grid[y] ?? "";
		let x = 0;
		while (x < row.length) {
			const ch = row[x];
			if (!ch || ch === "." || !(ch in WHALE_PALETTE)) {
				x++;
				continue;
			}
			let run = 1;
			while (x + run < row.length && row[x + run] === ch) {
				run++;
			}
			const code = ch as WhalePixelCode;
			const fill = useVars ? WHALE_CSS_VAR[code] : WHALE_PALETTE[code];
			rects.push(`<rect x="${x + offsetX}" y="${y + offsetY}" width="${run}" height="1" fill="${fill}"/>`);
			x += run;
		}
	}

	const viewW = options.squareCanvas ?? width;
	const viewH = options.squareCanvas ?? height;
	const attrs = [
		'xmlns="http://www.w3.org/2000/svg"',
		`viewBox="0 0 ${viewW} ${viewH}"`,
		'shape-rendering="crispEdges"',
		...(options.className ? [`class="${options.className}"`] : []),
		...(options.decorative
			? ['aria-hidden="true"']
			: ['role="img"', `aria-label="${options.label ?? "neko harness"}"`]),
	];
	return `<svg ${attrs.join(" ")}>${rects.join("")}</svg>`;
}

export async function buildSite(
	options: {
		readonly repoRoot?: string;
		readonly srcDir?: string;
		readonly outDir?: string;
		readonly version?: string;
		readonly env?: Readonly<Record<string, string | undefined>>;
		readonly githubRepo?: string;
		readonly gitTags?: readonly string[];
	} = {},
): Promise<BuildSiteResult> {
	const repoRoot = resolve(options.repoRoot ?? DEFAULT_REPO_ROOT);
	const srcDir = resolve(options.srcDir ?? join(repoRoot, "site"));
	const outDir = resolve(options.outDir ?? join(srcDir, "dist"));
	const env = options.env ?? process.env;

	const version = resolveSiteVersion({
		...(options.version !== undefined ? { version: options.version } : {}),
		env,
		...(options.gitTags !== undefined ? { gitTags: options.gitTags } : {}),
		repoRoot,
	});
	const ossBaseUrl = deriveOssBaseUrl(env);
	const downloads = resolveSiteDownloads({
		version,
		ossBaseUrl,
		...(options.githubRepo !== undefined ? { githubRepo: options.githubRepo } : {}),
	});

	const templatePath = join(srcDir, "index.html");
	if (!existsSync(templatePath)) {
		throw new Error(`Missing site template: ${templatePath}`);
	}
	const template = await readFile(templatePath, "utf8");

	const brandSvg = renderWhaleSvg({ sprite: "compact", className: "whale-mark", decorative: true, cssVars: true });
	const heroSvg = renderWhaleSvg({
		sprite: "grid",
		className: "whale-hero",
		label: "neko harness pixel whale",
		cssVars: true,
	});
	const faviconSvg = `${renderWhaleSvg({ sprite: "grid", label: "neko harness", cssVars: false, squareCanvas: 32 })}\n`;

	const replacements: Readonly<Record<string, string>> = {
		"{{VERSION}}": downloads.version,
		"{{TAG}}": downloads.tag,
		"{{MAC_DOWNLOAD_URL}}": downloads.macUrl,
		"{{WIN_DOWNLOAD_URL}}": downloads.winUrl,
		"{{WIN_ARM64_DOWNLOAD_URL}}": downloads.winArm64Url,
		"{{MAC_FALLBACK_URL}}": downloads.macFallbackUrl,
		"{{WIN_FALLBACK_URL}}": downloads.winFallbackUrl,
		"{{WIN_ARM64_FALLBACK_URL}}": downloads.winArm64FallbackUrl,
		"{{ANDROID_APK_URL}}": downloads.androidApkUrl,
		"{{RELEASE_PAGE_URL}}": downloads.releasePageUrl,
		"{{RELEASES_URL}}": downloads.releasesUrl,
		"{{REPO_URL}}": downloads.repoUrl,
		"{{WHALE_BRAND_SVG}}": brandSvg,
		"{{WHALE_HERO_SVG}}": heroSvg,
	};

	let renderedHtml = template;
	for (const [token, value] of Object.entries(replacements)) {
		renderedHtml = renderedHtml.replaceAll(token, value);
	}
	const leftover = renderedHtml.match(/\{\{[A-Z0-9_]+\}\}/g);
	if (leftover !== null) {
		throw new Error(`Unreplaced site template placeholders: ${[...new Set(leftover)].join(", ")}`);
	}

	await rm(outDir, { recursive: true, force: true });
	await mkdir(outDir, { recursive: true });

	const htmlPath = join(outDir, "index.html");
	await writeFile(htmlPath, renderedHtml, "utf8");
	await writeFile(join(outDir, "favicon.svg"), faviconSvg, "utf8");
	await writeFile(join(outDir, ".nojekyll"), "", "utf8");

	for (const asset of ["styles.css", "i18n.js", "platform.js", "app.js"]) {
		const srcAsset = join(srcDir, asset);
		if (!existsSync(srcAsset)) {
			throw new Error(`Missing required site asset: ${srcAsset}`);
		}
		await cp(srcAsset, join(outDir, asset));
	}

	return { outDir, downloads, htmlPath };
}

function argValue(argv: readonly string[], flag: string): string | undefined {
	const idx = argv.indexOf(flag);
	return idx >= 0 ? argv[idx + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const argv = process.argv.slice(2);
	const version = argValue(argv, "--version");
	const outDir = argValue(argv, "--out");
	const result = await buildSite({
		...(version ? { version } : {}),
		...(outDir ? { outDir } : {}),
	});
	const channel = result.downloads.ossEnabled ? "Aliyun OSS" : "GitHub Releases";
	console.log(`Built neko harness site v${result.downloads.version} (${channel}) -> ${result.outDir}`);
}
