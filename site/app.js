import { SITE_I18N, applySiteLanguage } from "./i18n.js";

const doc = document;
const root = doc.documentElement;

function persist(key, value) {
	try {
		localStorage.setItem(key, value);
	} catch {
		// 隐私模式等场景下存储不可用：偏好仅在本次页面内生效。
	}
}

// 语言：首绘前的内联脚本已恢复 data-lang，这里把字典应用到静态中文 HTML 上。
let lang = applySiteLanguage(doc, root.dataset.lang);

doc.getElementById("lang-toggle")?.addEventListener("click", () => {
	lang = applySiteLanguage(doc, lang === "zh" ? "en" : "zh");
	persist("neko.site.lang", lang);
});

for (const button of doc.querySelectorAll("[data-theme-choice]")) {
	button.addEventListener("click", () => {
		root.dataset.theme = button.getAttribute("data-theme-choice");
		persist("neko.site.theme", root.dataset.theme);
	});
}

// 按访问者操作系统高亮推荐下载项；识别不到时两个按钮保持同样权重。
// UA 冻结后仍保留 Windows / macOS 标识，逐来源判定避免拼接出同时含两个平台名的假阳性。
function detectPlatform() {
	const sources = [navigator.userAgent ?? "", navigator.userAgentData?.platform ?? "", navigator.platform ?? ""];
	for (const source of sources) {
		const normalized = source.toLowerCase();
		if (normalized.includes("win")) return "win";
		if (normalized.includes("mac")) return "mac";
	}
	return null;
}

const platform = detectPlatform();
if (platform !== null) {
	const button = doc.querySelector(`.download-button[data-platform="${platform}"]`);
	if (button) {
		button.classList.add("is-recommended");
		const badge = button.querySelector(".download-recommend");
		if (badge) badge.hidden = false;
	}
}

async function copyText(text) {
	if (navigator.clipboard?.writeText) {
		await navigator.clipboard.writeText(text);
		return;
	}
	const area = doc.createElement("textarea");
	area.value = text;
	area.style.position = "fixed";
	area.style.opacity = "0";
	doc.body.appendChild(area);
	area.select();
	try {
		doc.execCommand("copy");
	} finally {
		area.remove();
	}
}

for (const button of doc.querySelectorAll(".copy-button[data-copy]")) {
	button.addEventListener("click", async () => {
		try {
			await copyText(button.getAttribute("data-copy"));
		} catch {
			return;
		}
		button.textContent = SITE_I18N[lang]["cli.copied"];
		button.classList.add("is-copied");
		setTimeout(() => {
			button.textContent = SITE_I18N[lang]["cli.copy"];
			button.classList.remove("is-copied");
		}, 1600);
	});
}
