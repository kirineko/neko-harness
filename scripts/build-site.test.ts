import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { applySiteLanguage, SITE_I18N, type SiteI18nDocument, type SiteI18nElement } from "../site/i18n.js";
import { applyWindowsArch, detectPlatform, detectWindowsArch } from "../site/platform.js";
import { buildSite, renderWhaleSvg, resolveSiteDownloads, resolveSiteVersion } from "./build-site.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const tempDirs: string[] = [];

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "neko-site-test-"));
	tempDirs.push(dir);
	return dir;
}

describe("resolveSiteVersion", () => {
	it("prefers the explicit --version over env, tags and fallback", () => {
		expect(
			resolveSiteVersion({
				version: "v1.2.3",
				env: { SITE_RELEASE_VERSION: "2.0.0" },
				gitTags: ["v3.0.0"],
				fallbackVersion: "0.0.1",
			}),
		).toBe("1.2.3");
	});

	it("uses SITE_RELEASE_VERSION before git tags", () => {
		expect(
			resolveSiteVersion({ env: { SITE_RELEASE_VERSION: "v2.0.0" }, gitTags: ["v3.0.0"], fallbackVersion: "0.0.1" }),
		).toBe("2.0.0");
	});

	it("picks the newest stable tag by numeric semver order, skipping non-stable tags", () => {
		expect(
			resolveSiteVersion({
				env: {},
				gitTags: ["v0.9.9", "v0.10.0", "v0.6.0", "v1.0.0-rc.1", "not-a-tag", "v0.10.0-hotfix"],
				fallbackVersion: "0.0.1",
			}),
		).toBe("0.10.0");
	});

	it("falls back to the package manifest version when no stable tag exists", () => {
		expect(resolveSiteVersion({ env: {}, gitTags: [], fallbackVersion: "0.6.0" })).toBe("0.6.0");
		expect(resolveSiteVersion({ env: { SITE_RELEASE_VERSION: "  " }, gitTags: [], fallbackVersion: "0.6.0" })).toBe(
			"0.6.0",
		);
	});

	it("rejects non stable versions", () => {
		expect(() => resolveSiteVersion({ version: "1.2" })).toThrow(/Invalid stable version/);
		expect(() => resolveSiteVersion({ version: "1.2.3-beta" })).toThrow(/Invalid stable version/);
	});
});

describe("resolveSiteDownloads", () => {
	it("uses Aliyun OSS primary links with GitHub fallbacks when OSS is configured", () => {
		const downloads = resolveSiteDownloads({
			version: "0.6.0",
			ossBaseUrl: "https://neko-harness.oss-cn-guangzhou.aliyuncs.com/",
		});
		expect(downloads.ossEnabled).toBe(true);
		expect(downloads.macUrl).toBe(
			"https://neko-harness.oss-cn-guangzhou.aliyuncs.com/releases/v0.6.0/neko-harness_0.6.0_arm64.dmg",
		);
		expect(downloads.winUrl).toBe(
			"https://neko-harness.oss-cn-guangzhou.aliyuncs.com/releases/v0.6.0/neko-harness_0.6.0_x64-setup.exe",
		);
		expect(downloads.winArm64Url).toBe(
			"https://neko-harness.oss-cn-guangzhou.aliyuncs.com/releases/v0.6.0/neko-harness_0.6.0_arm64-setup.exe",
		);
		expect(downloads.macFallbackUrl).toBe(
			"https://github.com/kirineko/neko-harness/releases/download/v0.6.0/neko-harness_0.6.0_arm64.dmg",
		);
		expect(downloads.winFallbackUrl).toBe(
			"https://github.com/kirineko/neko-harness/releases/download/v0.6.0/neko-harness_0.6.0_x64-setup.exe",
		);
		expect(downloads.winArm64FallbackUrl).toBe(
			"https://github.com/kirineko/neko-harness/releases/download/v0.6.0/neko-harness_0.6.0_arm64-setup.exe",
		);
		expect(downloads.releasePageUrl).toBe("https://github.com/kirineko/neko-harness/releases/tag/v0.6.0");
		expect(downloads.androidApkUrl).toBe(
			"https://github.com/kirineko/neko-harness/releases/download/v0.6.0/NekoAI-v0.6.0-arm64-v8a.apk",
		);
	});

	it("falls back to GitHub Releases primary links without OSS", () => {
		const downloads = resolveSiteDownloads({ version: "0.6.0", ossBaseUrl: null });
		expect(downloads.ossEnabled).toBe(false);
		expect(downloads.macUrl).toBe(downloads.macFallbackUrl);
		expect(downloads.winUrl).toBe(downloads.winFallbackUrl);
		expect(downloads.winArm64Url).toBe(downloads.winArm64FallbackUrl);
	});
});

describe("renderWhaleSvg", () => {
	it("renders the shared pixel grid as crisp rects with the static palette", () => {
		const svg = renderWhaleSvg();
		expect(svg).toContain('viewBox="0 0 28 21"');
		expect(svg).toContain('shape-rendering="crispEdges"');
		expect(svg).toContain('role="img"');
		expect(svg).toContain('fill="#356bf6"');
		// 首行 ".......MM...MM..."：第一个 M 在 x=7，连续 2 像素合并为一条 rect。
		expect(svg).toContain('<rect x="7" y="0" width="2" height="1" fill="#7cc8ff"/>');
	});

	it("supports the compact sprite, css variable palette and decorative mode", () => {
		const svg = renderWhaleSvg({ sprite: "compact", cssVars: true, decorative: true, className: "whale-mark" });
		expect(svg).toContain('viewBox="0 0 24 16"');
		expect(svg).toContain("var(--whale-body, #356bf6)");
		expect(svg).toContain('aria-hidden="true"');
		expect(svg).toContain('class="whale-mark"');
	});

	it("centers the sprite on a square favicon canvas", () => {
		const svg = renderWhaleSvg({ squareCanvas: 32 });
		expect(svg).toContain('viewBox="0 0 32 32"');
		expect(svg).toContain('<rect x="9" y="5" width="2" height="1" fill="#7cc8ff"/>');
	});
});

describe("buildSite", () => {
	it("renders a complete artifact without leftover placeholders", async () => {
		const outDir = await makeTempDir();
		const result = await buildSite({
			repoRoot: REPO_ROOT,
			outDir,
			version: "9.9.9",
			env: {},
			gitTags: [],
		});
		expect(result.downloads.version).toBe("9.9.9");
		const html = await readFile(join(outDir, "index.html"), "utf8");
		expect(html).not.toMatch(/\{\{[A-Z0-9_]+\}\}/);
		expect(html).toContain("v9.9.9");
		expect(html).toContain("neko-harness_9.9.9_arm64.dmg");
		expect(html).toContain("neko-harness_9.9.9_x64-setup.exe");
		expect(html).toContain("neko-harness_9.9.9_arm64-setup.exe");
		expect(html).toContain("NekoAI-v9.9.9-arm64-v8a.apk");
		expect(html).not.toContain("download-channel");
		expect(html).toContain('data-theme="dark"');
		await expect(readFile(join(outDir, ".nojekyll"), "utf8")).resolves.toBe("");
		const favicon = await readFile(join(outDir, "favicon.svg"), "utf8");
		expect(favicon).toContain("<svg");
		expect(favicon).toContain("<rect");
		for (const asset of ["styles.css", "app.js", "i18n.js", "platform.js"]) {
			await expect(readFile(join(outDir, asset), "utf8")).resolves.toContain("");
		}
	});

	it("bakes OSS primary links and channel into the page when configured", async () => {
		const outDir = await makeTempDir();
		await buildSite({
			repoRoot: REPO_ROOT,
			outDir,
			version: "9.9.9",
			env: { NEKO_OSS_BASE_URL: "https://oss.example.com" },
			gitTags: [],
		});
		const html = await readFile(join(outDir, "index.html"), "utf8");
		expect(html).toContain("https://oss.example.com/releases/v9.9.9/neko-harness_9.9.9_arm64.dmg");
		expect(html).toContain("https://oss.example.com/releases/v9.9.9/neko-harness_9.9.9_x64-setup.exe");
		expect(html).toContain("https://oss.example.com/releases/v9.9.9/neko-harness_9.9.9_arm64-setup.exe");
	});

	it("fails on unknown template placeholders", async () => {
		const srcDir = await makeTempDir();
		await writeFile(join(srcDir, "index.html"), "<html><body>{{UNKNOWN_TOKEN}}</body></html>", "utf8");
		await expect(
			buildSite({ repoRoot: REPO_ROOT, srcDir, outDir: join(srcDir, "dist"), version: "9.9.9", env: {}, gitTags: [] }),
		).rejects.toThrow(/Unreplaced site template placeholders: \{\{UNKNOWN_TOKEN\}\}/);
	});
});

describe("site i18n consistency", () => {
	it("defines every data-i18n key in both dictionaries, with identical key sets", async () => {
		const outDir = await makeTempDir();
		const { htmlPath } = await buildSite({ repoRoot: REPO_ROOT, outDir, version: "9.9.9", env: {}, gitTags: [] });
		const html = await readFile(htmlPath, "utf8");
		const keys = new Set<string>();
		for (const match of html.matchAll(/data-i18n(?:-title)?="([^"]+)"/g)) {
			keys.add(match[1]!);
		}
		expect(keys.size).toBeGreaterThan(30);
		for (const key of keys) {
			expect(SITE_I18N.zh[key], `zh missing ${key}`).toBeTypeOf("string");
			expect(SITE_I18N.en[key], `en missing ${key}`).toBeTypeOf("string");
		}
		expect(Object.keys(SITE_I18N.zh).sort()).toEqual(Object.keys(SITE_I18N.en).sort());
	});
});

type FakeElement = SiteI18nElement & { attrs: Record<string, string> };

function fakeElement(attrs: Record<string, string>, textContent = ""): FakeElement {
	return {
		attrs: { ...attrs },
		textContent,
		getAttribute(name: string) {
			return this.attrs[name] ?? null;
		},
		setAttribute(name: string, value: string) {
			this.attrs[name] = value;
		},
	};
}

function fakeDocument(elements: FakeElement[]): SiteI18nDocument {
	return {
		documentElement: { dataset: { lang: "zh" }, lang: "zh-CN" },
		title: "",
		querySelectorAll(selector: string) {
			const attr = /^\[([a-z0-9-]+)\]$/.exec(selector)?.[1];
			if (!attr) return [];
			return elements.filter((el) => attr in el.attrs);
		},
		getElementById(id: string) {
			return elements.find((el) => el.attrs.id === id) ?? null;
		},
	};
}

describe("applySiteLanguage", () => {
	it("switches all texts without touching download links or the version badge", () => {
		const nav = fakeElement({ "data-i18n": "nav.download" }, "下载");
		const badge = fakeElement({}, "v9.9.9");
		const mac = fakeElement(
			{ "data-i18n": "download.mac", href: "https://oss.example.com/releases/v9.9.9/neko-harness_9.9.9_arm64.dmg" },
			"下载 macOS 版",
		);
		const toggle = fakeElement({ id: "lang-toggle" }, "EN");
		const doc = fakeDocument([nav, badge, mac, toggle]);

		expect(applySiteLanguage(doc, "en")).toBe("en");
		expect(nav.textContent).toBe("Download");
		expect(mac.textContent).toBe("Download for macOS");
		expect(mac.attrs.href).toBe("https://oss.example.com/releases/v9.9.9/neko-harness_9.9.9_arm64.dmg");
		expect(badge.textContent).toBe("v9.9.9");
		expect(toggle.textContent).toBe("中文");
		expect(doc.documentElement.lang).toBe("en");
		expect(doc.title).toBe(SITE_I18N.en["meta.title"]);

		expect(applySiteLanguage(doc, "zh")).toBe("zh");
		expect(nav.textContent).toBe("下载");
		expect(mac.textContent).toBe("下载 macOS 版");
		expect(mac.attrs.href).toBe("https://oss.example.com/releases/v9.9.9/neko-harness_9.9.9_arm64.dmg");
		expect(badge.textContent).toBe("v9.9.9");
		expect(toggle.textContent).toBe("EN");
	});
});

describe("site platform and Windows architecture detection", () => {
	it("detects macOS, Windows, and unknown platforms from navigator hints", () => {
		expect(detectPlatform({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" })).toBe("win");
		expect(detectPlatform({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" })).toBe("mac");
		expect(detectPlatform({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBeNull();
		expect(detectPlatform({ userAgentData: { platform: "Windows" } })).toBe("win");
	});

	it("detects Windows ARM64 via UA client hints and safely falls back to x64 otherwise", async () => {
		await expect(
			detectWindowsArch({
				userAgentData: {
					platform: "Windows",
					async getHighEntropyValues() {
						return { architecture: "arm", bitness: "64" };
					},
				},
			}),
		).resolves.toBe("arm64");
		await expect(
			detectWindowsArch({
				userAgentData: {
					platform: "Windows",
					async getHighEntropyValues() {
						return { architecture: "arm", bitness: "32" };
					},
				},
			}),
		).resolves.toBe("x64");
		await expect(
			detectWindowsArch({
				userAgentData: {
					platform: "Windows",
					async getHighEntropyValues() {
						return { architecture: "x86", bitness: "64" };
					},
				},
			}),
		).resolves.toBe("x64");
		await expect(detectWindowsArch({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" })).resolves.toBe("x64");
		await expect(
			detectWindowsArch({
				userAgentData: {
					async getHighEntropyValues() {
						throw new Error("denied");
					},
				},
			}),
		).resolves.toBe("x64");
	});

	it("swaps primary and alternate Windows links for ARM64 and keeps state across language switches", () => {
		const x64Url = "https://oss.example.com/releases/v9.9.9/neko-harness_9.9.9_x64-setup.exe";
		const arm64Url = "https://oss.example.com/releases/v9.9.9/neko-harness_9.9.9_arm64-setup.exe";
		const winBtn = fakeElement({
			id: "download-win",
			href: x64Url,
			"data-arch": "x64",
			"data-x64-url": x64Url,
			"data-arm64-url": arm64Url,
		});
		const winNote = fakeElement({ id: "download-win-note", "data-i18n": "download.win.note" }, "x64 · -setup.exe");
		const winAlt = fakeElement(
			{
				id: "download-win-alt",
				href: arm64Url,
				"data-x64-url": x64Url,
				"data-arm64-url": arm64Url,
				"data-i18n": "download.win.alt.arm64",
			},
			"Windows ARM64 (.exe)",
		);
		const doc = fakeDocument([winBtn, winNote, winAlt]);

		expect(applyWindowsArch(doc, "arm64")).toBe("arm64");
		applySiteLanguage(doc, "zh");
		expect(winBtn.attrs.href).toBe(arm64Url);
		expect(winBtn.attrs["data-arch"]).toBe("arm64");
		expect(winNote.textContent).toBe("ARM64 · -setup.exe");
		expect(winAlt.attrs.href).toBe(x64Url);
		expect(winAlt.textContent).toBe("Windows x64 (.exe)");

		// Switching language preserves ARM64 links and labels.
		applySiteLanguage(doc, "en");
		expect(winBtn.attrs.href).toBe(arm64Url);
		expect(winNote.textContent).toBe("ARM64 · -setup.exe");
		expect(winAlt.attrs.href).toBe(x64Url);
		expect(winAlt.textContent).toBe("Windows x64 (.exe)");
	});
});
