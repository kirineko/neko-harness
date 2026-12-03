import { SITE_I18N, applySiteLanguage } from "./i18n.js";
import { applyWindowsArch, detectPlatform, detectWindowsArch } from "./platform.js";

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

const platform = detectPlatform(navigator);
if (platform !== null) {
	const button = doc.querySelector(`.download-button[data-platform="${platform}"]`);
	if (button) {
		button.classList.add("is-recommended");
		const badge = button.querySelector(".download-recommend");
		if (badge) badge.hidden = false;
	}
}

if (platform === "win") {
	detectWindowsArch(navigator).then((arch) => {
		if (arch === "arm64") {
			applyWindowsArch(doc, "arm64");
			applySiteLanguage(doc, lang);
		}
	});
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
