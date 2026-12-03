/**
 * 官网访客操作系统与 Windows 架构探测及下载按钮切换。
 * 纯 ES module，无顶层 DOM 副作用：浏览器经 app.js 引入，Node 测试可直接 import。
 */

/** 按访问者操作系统判定推荐平台；逐来源判定避免拼接出同时含两个平台名的假阳性。 */
export function detectPlatform(nav) {
	const sources = [nav?.userAgent ?? "", nav?.userAgentData?.platform ?? "", nav?.platform ?? ""];
	for (const source of sources) {
		const normalized = String(source).toLowerCase();
		if (normalized.includes("win")) return "win";
		if (normalized.includes("mac")) return "mac";
	}
	return null;
}

/**
 * 通过 Chromium UA Client Hints 探测 Windows ARM64；
 * Firefox 等不提供高熵架构提示的浏览器静默回落 "x64"（用户仍可点下方 ARM64 直链）。
 */
export async function detectWindowsArch(nav) {
	const getHighEntropy = nav?.userAgentData?.getHighEntropyValues;
	if (typeof getHighEntropy !== "function") return "x64";
	try {
		const hints = await getHighEntropy.call(nav.userAgentData, ["architecture", "bitness"]);
		const arch = String(hints?.architecture ?? "")
			.trim()
			.toLowerCase();
		const bitness = String(hints?.bitness ?? "").trim();
		if ((arch === "arm" || arch === "arm64") && bitness !== "32") {
			return "arm64";
		}
	} catch {
		// 浏览器拒绝或不支持高熵提示时回落 x64。
	}
	return "x64";
}

/**
 * 同步 Windows 主下载按钮与次级架构直达链接的 href 与 data-i18n 键。
 * 调用后再执行 applySiteLanguage 即可同时刷新当前文案，并在后续语言切换中保持架构状态。
 */
export function applyWindowsArch(doc, arch) {
	const normalized = arch === "arm64" ? "arm64" : "x64";
	const winButton = doc.getElementById("download-win");
	const winNote = doc.getElementById("download-win-note");
	const winAlt = doc.getElementById("download-win-alt");

	if (winButton) {
		const targetUrl = winButton.getAttribute(normalized === "arm64" ? "data-arm64-url" : "data-x64-url");
		if (targetUrl) winButton.setAttribute("href", targetUrl);
		winButton.setAttribute("data-arch", normalized);
	}
	if (winNote) {
		winNote.setAttribute("data-i18n", normalized === "arm64" ? "download.win.arm64.note" : "download.win.note");
	}
	if (winAlt) {
		const altUrl = winAlt.getAttribute(normalized === "arm64" ? "data-x64-url" : "data-arm64-url");
		if (altUrl) winAlt.setAttribute("href", altUrl);
		winAlt.setAttribute("data-i18n", normalized === "arm64" ? "download.win.alt.x64" : "download.win.alt.arm64");
	}
	return normalized;
}
