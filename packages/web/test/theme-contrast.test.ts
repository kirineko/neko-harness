import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../src/client/styles.css", import.meta.url), "utf8");

const THEMES = ["sakura", "light", "dark"] as const;

type Theme = (typeof THEMES)[number];
type Tokens = Map<string, string>;

function declarations(block: string): Tokens {
	const tokens: Tokens = new Map();
	for (const match of block.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) {
		const name = match[1];
		const value = match[2];
		if (name !== undefined && value !== undefined) tokens.set(name, value.trim());
	}
	return tokens;
}

function blockAfter(selector: RegExp): string {
	const match = selector.exec(css);
	if (!match) throw new Error(`missing block: ${selector}`);
	const start = css.indexOf("{", match.index);
	let depth = 0;
	for (let index = start; index < css.length; index++) {
		if (css[index] === "{") depth++;
		if (css[index] === "}" && --depth === 0) return css.slice(start + 1, index);
	}
	throw new Error(`unterminated block: ${selector}`);
}

const themeTokens: Record<Theme, Tokens> = {
	light: declarations(blockAfter(/:root,\s*\[data-theme="light"\]\s*\{/)),
	sakura: declarations(blockAfter(/^\[data-theme="sakura"\]\s*\{/m)),
	dark: declarations(blockAfter(/^\[data-theme="dark"\]\s*\{/m)),
};

function channel(value: number): number {
	const unit = value / 255;
	return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
}

type Rgb = readonly [number, number, number];
type Rgba = readonly [number, number, number, number];

function parseColor(raw: string): Rgba {
	const hexMatch = /^#([0-9a-f]{6})$/i.exec(raw);
	if (hexMatch?.[1]) {
		return [
			Number.parseInt(hexMatch[1].slice(0, 2), 16),
			Number.parseInt(hexMatch[1].slice(2, 4), 16),
			Number.parseInt(hexMatch[1].slice(4, 6), 16),
			1,
		];
	}
	const rgbMatch = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*([0-9.]+)\s*\)$/i.exec(raw);
	if (rgbMatch) {
		return [
			Number.parseInt(rgbMatch[1]!, 10),
			Number.parseInt(rgbMatch[2]!, 10),
			Number.parseInt(rgbMatch[3]!, 10),
			Number.parseFloat(rgbMatch[4]!),
		];
	}
	throw new Error(`unsupported color format: ${raw}`);
}

function compositeOver(top: Rgba, bottom: Rgb): Rgb {
	const a = top[3];
	return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a)];
}

function rgbLuminance([r, g, b]: Rgb): number {
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRgb(a: Rgb, b: Rgb): number {
	const [high, low] = [rgbLuminance(a), rgbLuminance(b)].sort((x, y) => y - x);
	return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

function luminance(hex: string): number {
	const [r, g, b, a] = parseColor(hex);
	if (a !== 1) throw new Error(`expected opaque color: ${hex}`);
	return rgbLuminance([r, g, b]);
}

function contrast(a: string, b: string): number {
	const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

function stackBackground(theme: Theme, layers: readonly string[]): Rgb {
	const [r, g, b, a] = parseColor(value(theme, layers[0]!));
	if (a !== 1) throw new Error(`base layer must be opaque: ${layers[0]}`);
	let acc: Rgb = [r, g, b];
	for (const layer of layers.slice(1)) {
		acc = compositeOver(parseColor(value(theme, layer)), acc);
	}
	return acc;
}

// [前景, 背景, 最低对比度, 说明]；文本 4.5，焦点环等非文本 3
const PAIRS: readonly (readonly [string, string, number, string])[] = [
	["--color-ink-900", "--color-base", 4.5, "正文 / 页面底"],
	["--color-ink-900", "--color-surface", 4.5, "正文 / 卡片与助手气泡"],
	["--color-ink-500", "--color-surface", 4.5, "次要文字 / 卡片"],
	["--color-ink-500", "--color-base", 4.5, "次要文字 / 页面底"],
	["--color-ink-600", "--color-ink-100", 4.5, "辅助文字 / 浅底"],
	["--color-ink-700", "--color-ink-100", 4.5, "导航文字 / hover 底"],
	["--color-ink-800", "--color-ink-100", 4.5, "行内代码"],
	["--color-sakura-900", "--color-sakura-200", 4.5, "用户气泡文字（渐变深端）"],
	["--color-sakura-900", "--color-sakura-100", 4.5, "用户气泡文字（渐变浅端）"],
	["--color-sakura-900", "--color-sakura-50", 4.5, "用户气泡文字（方案 A 浅端）"],
	["--color-sakura-800", "--color-surface", 4.5, "强调文字 / 卡片"],
	["--color-sakura-800", "--color-base", 4.5, "命令菜单命中高亮 / 面板底"],
	["--color-sakura-700", "--color-surface", 4.5, "链接与强调 / 卡片"],
	["--color-sakura-800", "--color-sakura-100", 4.5, "选中项文字"],
	["--color-sakura-700", "--color-sakura-50", 4.5, "提示文字 / 浅强调底"],
	["--color-tianyi-800", "--color-surface", 4.5, "辅色文字 / 卡片"],
	["--color-tianyi-700", "--color-surface", 4.5, "辅色链接 / 卡片"],
	["--color-tianyi-900", "--color-tianyi-50", 4.5, "输入区提示 / 浅辅色底"],
	["--color-tianyi-800", "--color-tianyi-100", 4.5, "辅色徽章文字"],
	["--color-on-accent", "--color-tianyi-700", 4.5, "强调徽章文字"],
	["--color-ink-900", "--color-tianyi-50", 4.5, "代码块正文"],
	["--color-sakura-800", "--color-tianyi-50", 4.5, "代码高亮 keyword"],
	["--color-tianyi-800", "--color-tianyi-50", 4.5, "代码高亮 string"],
	["--color-tianyi-700", "--color-tianyi-50", 4.5, "代码高亮 number / built_in"],
	["--color-sakura-700", "--color-tianyi-50", 4.5, "代码高亮 title"],
	["--color-ink-600", "--color-tianyi-50", 4.5, "代码高亮 comment"],
	["--diff-add", "--color-tianyi-50", 4.5, "diff 增"],
	["--diff-del", "--color-tianyi-50", 4.5, "diff 删"],
	["--diff-add", "--color-surface", 4.5, "diff 增统计 / 卡片"],
	["--diff-del", "--color-surface", 4.5, "diff 删统计 / 卡片"],
	["--diff-add", "--color-base", 4.5, "diff 增统计 / 面板底"],
	["--diff-del", "--color-base", 4.5, "diff 删统计 / 面板底"],
	["--diff-hunk-text", "--diff-hunk-bg", 4.5, "diff hunk 标题"],
	["--git-modified", "--color-surface", 4.5, "git M 徽章 / 卡片"],
	["--git-added", "--color-surface", 4.5, "git A 徽章 / 卡片"],
	["--git-deleted", "--color-surface", 4.5, "git D 徽章 / 卡片"],
	["--git-renamed", "--color-surface", 4.5, "git R 徽章 / 卡片"],
	["--git-untracked", "--color-surface", 4.5, "git ? 徽章 / 卡片"],
	["--git-conflict", "--color-surface", 4.5, "git U 徽章 / 卡片"],
	["--git-modified", "--color-base", 4.5, "git M 徽章 / 面板底"],
	["--git-untracked", "--color-base", 4.5, "git ? 徽章 / 面板底"],
	["--focus-ring", "--color-surface", 3, "焦点环 / 卡片"],
	["--focus-ring", "--color-base", 3, "焦点环 / 页面底"],
];

function value(theme: Theme, token: string): string {
	const found = themeTokens[theme].get(token);
	if (found === undefined) throw new Error(`${theme} is missing ${token}`);
	return found;
}

const COMPOSITED_DIFF_PAIRS: readonly (readonly [string, readonly string[], number, string])[] = [
	["--color-ink-600", ["--color-surface"], 4.5, "diff 行号（普通行 / 卡片底）"],
	["--color-ink-600", ["--color-tianyi-50"], 4.5, "diff 行号（普通行 / 代码块底）"],
	["--diff-add", ["--color-surface", "--diff-add-bg", "--diff-add-gutter-bg"], 4.5, "diff 增行号与符号（卡片底叠层）"],
	["--diff-del", ["--color-surface", "--diff-del-bg", "--diff-del-gutter-bg"], 4.5, "diff 删行号与符号（卡片底叠层）"],
	[
		"--diff-add",
		["--color-tianyi-50", "--diff-add-bg", "--diff-add-gutter-bg"],
		4.5,
		"diff 增行号与符号（代码块底叠层）",
	],
	[
		"--diff-del",
		["--color-tianyi-50", "--diff-del-bg", "--diff-del-gutter-bg"],
		4.5,
		"diff 删行号与符号（代码块底叠层）",
	],
	["--color-ink-900", ["--color-surface", "--diff-add-bg"], 4.5, "diff 增行正文（卡片底）"],
	["--color-ink-900", ["--color-surface", "--diff-del-bg"], 4.5, "diff 删行正文（卡片底）"],
	["--color-ink-900", ["--color-surface", "--diff-add-bg", "--diff-add-word"], 4.5, "diff 增词级高亮（卡片底叠层）"],
	["--color-ink-900", ["--color-surface", "--diff-del-bg", "--diff-del-word"], 4.5, "diff 删词级高亮（卡片底叠层）"],
	[
		"--color-ink-900",
		["--color-tianyi-50", "--diff-add-bg", "--diff-add-word"],
		4.5,
		"diff 增词级高亮（代码块底叠层）",
	],
	[
		"--color-ink-900",
		["--color-tianyi-50", "--diff-del-bg", "--diff-del-word"],
		4.5,
		"diff 删词级高亮（代码块底叠层）",
	],
];

for (const theme of THEMES) {
	it(`${theme}: key color pairs meet WCAG contrast`, () => {
		const failures: string[] = [];
		for (const [foreground, background, minimum, label] of PAIRS) {
			const ratio = contrast(value(theme, foreground), value(theme, background));
			if (ratio < minimum) failures.push(`${label}: ${foreground} on ${background} = ${ratio.toFixed(2)} < ${minimum}`);
		}
		for (const [foreground, layers, minimum, label] of COMPOSITED_DIFF_PAIRS) {
			const [r, g, b] = parseColor(value(theme, foreground));
			const bg = stackBackground(theme, layers);
			const ratio = contrastRgb([r, g, b], bg);
			if (ratio < minimum) {
				failures.push(`${label}: ${foreground} on ${layers.join(" + ")} = ${ratio.toFixed(2)} < ${minimum}`);
			}
		}
		expect(failures).toEqual([]);
	});
}

it("keeps the light default copy of the palette identical to the @theme source", () => {
	const source = declarations(blockAfter(/@theme\s*\{/));
	for (const [name, color] of source) {
		if (name.startsWith("--color-")) expect(themeTokens.light.get(name)).toBe(color);
	}
});

it("defines the same tokens in every theme block", () => {
	const names = (theme: Theme) => [...themeTokens[theme].keys()].filter((name) => !name.startsWith("--shadow-"));
	expect(names("light").sort()).toEqual(names("sakura").sort());
	expect(names("dark").sort()).toEqual(names("sakura").sort());
	const shadows = (theme: Theme) => [...themeTokens[theme].keys()].filter((name) => name.startsWith("--shadow-"));
	expect(shadows("dark").sort()).toEqual(shadows("light").sort());
	expect(shadows("sakura").sort()).toEqual(shadows("light").sort());
});

it("switches the native color scheme with the theme", () => {
	expect(blockAfter(/:root,\s*\[data-theme="light"\]\s*\{/)).toContain("color-scheme: light");
	expect(blockAfter(/^\[data-theme="dark"\]\s*\{/m)).toContain("color-scheme: dark");
	expect(blockAfter(/^\[data-theme="sakura"\]\s*\{/m)).toContain("color-scheme: light");
});

it("dark: syntax highlight overrides stay readable on the code block background", () => {
	const background = value("dark", "--color-tianyi-50");
	const colors = [...css.matchAll(/\[data-theme="dark"\] \.hljs-[a-z_]+[^{]*\{\s*color:\s*(#[0-9a-f]{6});/gi)].map(
		(match) => match[1] ?? "",
	);
	expect(colors.length).toBeGreaterThanOrEqual(6);
	for (const color of colors) expect(contrast(color, background)).toBeGreaterThanOrEqual(4.5);
});
