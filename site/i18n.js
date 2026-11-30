/**
 * 官网双语文案与语言应用逻辑。纯 ES module：浏览器经 app.js 引入，Node 测试可直接 import。
 * 语言切换只改文本与 title/aria-label，绝不触碰 href、版本号或下载链接。
 */
export const SITE_I18N = {
	zh: {
		"meta.title": "neko harness — 本地 AI 编码助手",
		"nav.download": "下载",
		"theme.dark": "夜墨",
		"theme.sakura": "樱花",
		"theme.light": "纸白",
		"hero.kicker": "开源 · 本地优先 · 全端互通",
		"hero.title": "你的本地 AI 编码助手",
		"hero.subtitle": "一个 harness，驱动终端、Web、桌面与移动端。下载桌面版，即刻开始。",
		"download.recommended": "推荐",
		"download.mac": "下载 macOS 版",
		"download.mac.note": "Apple Silicon · .dmg",
		"download.win": "下载 Windows 版",
		"download.win.note": "64 位 · -setup.exe",
		"download.channel.oss": "阿里云 OSS 高速通道 · 无需登录，点击即下",
		"download.channel.github": "GitHub Releases 直接下载 · 无需登录，点击即下",
		"download.fallback": "GitHub Releases 备用下载",
		"download.android": "Android APK（beta）",
		"download.unsigned.summary": "首次打开提示「未签名」？",
		"download.unsigned.mac.title": "macOS",
		"download.unsigned.mac.body":
			"将 neko harness.app 拖入「应用程序」后启动；若被 Gatekeeper 拦截，在 系统设置 → 隐私与安全性 → 仍要打开 中放行一次即可。",
		"download.unsigned.win.title": "Windows",
		"download.unsigned.win.body":
			"若 SmartScreen 提示，点击「更多信息」→「仍要运行」。安装包未购买代码签名证书，不影响后续应用内更新。",
		"preview.session1": "官网下载页",
		"preview.session2": "修复网关重连",
		"preview.user": "帮我对比两个版本的下载速度，给出报告",
		"preview.assistant": "好的，我会先制定计划，再委派子 Agent 并行测速。",
		"preview.composer": "输入消息，Enter 发送…",
		"features.title": "为真实的编码工作流而生",
		"features.subtitle": "从规划到执行，从本机到手机，一个运行时全部覆盖。",
		"feature.plan.step1": "调研代码库",
		"feature.plan.step2": "提交结构化计划",
		"feature.plan.approve": "批准后自动执行",
		"feature.plan.title": "Plan 只读规划与审批",
		"feature.plan.body": "Agent 先调研、提交计划，你批准后才获得写权限。每一步都可回看、可要求修改。",
		"feature.extend.title": "MCP / 技能 / Codemode 扩展",
		"feature.extend.body": "接入全局 MCP 服务器与项目技能，或用 Codemode 让模型写脚本批量调用工具。",
		"feature.agents.task1": "子 Agent：检索文档",
		"feature.agents.task2": "后台任务：跑测试",
		"feature.agents.done": "已完成",
		"feature.agents.running": "运行中",
		"feature.agents.title": "子 Agent 委派与后台任务",
		"feature.agents.body": "把探索与实现拆给子 Agent 并行推进，长命令丢进后台，完成后自动回报。",
		"feature.everywhere.title": "全端互通与 33 家模型服务",
		"feature.everywhere.body": "终端、浏览器、桌面与手机共享同一网关与会话；33 家模型服务即配即用。",
		"cli.title": "开发者快速上手",
		"cli.subtitle": "Node.js ≥ 22.19，一条命令即可启动。",
		"cli.install.title": "全局安装 CLI",
		"cli.install.note": "设置 DEEPSEEK_API_KEY 后运行 neko tui 或 neko web。",
		"cli.source.title": "源码运行",
		"cli.source.note": "pnpm install 之后，pnpm neko tui 直接启动终端 UI。",
		"cli.copy": "复制",
		"cli.copied": "已复制",
		"footer.releases": "Releases",
		"footer.docs": "文档",
		"footer.android": "Android APK",
	},
	en: {
		"meta.title": "neko harness — Your local AI coding assistant",
		"nav.download": "Download",
		"theme.dark": "Dark",
		"theme.sakura": "Sakura",
		"theme.light": "Light",
		"hero.kicker": "Open source · Local-first · Everywhere",
		"hero.title": "Your local AI coding assistant",
		"hero.subtitle": "One harness for terminal, web, desktop and mobile. Download the desktop app and start now.",
		"download.recommended": "Recommended",
		"download.mac": "Download for macOS",
		"download.mac.note": "Apple Silicon · .dmg",
		"download.win": "Download for Windows",
		"download.win.note": "64-bit · -setup.exe",
		"download.channel.oss": "Aliyun OSS high-speed channel · No sign-in, click to download",
		"download.channel.github": "Direct from GitHub Releases · No sign-in, click to download",
		"download.fallback": "Alternate downloads on GitHub Releases",
		"download.android": "Android APK (beta)",
		"download.unsigned.summary": "Seeing an “unsigned” warning on first launch?",
		"download.unsigned.mac.title": "macOS",
		"download.unsigned.mac.body":
			"Drag neko harness.app into Applications before launching. If Gatekeeper blocks it, allow it once in System Settings → Privacy & Security → Open Anyway.",
		"download.unsigned.win.title": "Windows",
		"download.unsigned.win.body":
			"If SmartScreen warns you, choose “More info” → “Run anyway”. The installer is not code-signed; in-app updates are unaffected.",
		"preview.session1": "Website download page",
		"preview.session2": "Fix gateway reconnect",
		"preview.user": "Compare download speeds of the two releases and give me a report",
		"preview.assistant": "Sure — I'll draft a plan first, then delegate parallel speed tests to sub-agents.",
		"preview.composer": "Type a message, Enter to send…",
		"features.title": "Built for real coding workflows",
		"features.subtitle": "From planning to execution, from your machine to your phone — one runtime covers it all.",
		"feature.plan.step1": "Explore the codebase",
		"feature.plan.step2": "Submit a structured plan",
		"feature.plan.approve": "Executes once approved",
		"feature.plan.title": "Read-only planning & approval",
		"feature.plan.body":
			"The agent explores and submits a plan first; write access is granted only after you approve. Every step is reviewable and revisable.",
		"feature.extend.title": "MCP / Skills / Codemode",
		"feature.extend.body":
			"Plug in global MCP servers and project skills, or let the model batch tool calls with Codemode scripts.",
		"feature.agents.task1": "Sub-agent: search docs",
		"feature.agents.task2": "Background job: run tests",
		"feature.agents.done": "Done",
		"feature.agents.running": "Running",
		"feature.agents.title": "Sub-agents & background jobs",
		"feature.agents.body":
			"Delegate exploration and implementation to parallel sub-agents; long commands run in the background and report back.",
		"feature.everywhere.title": "Everywhere, with 33 model providers",
		"feature.everywhere.body":
			"Terminal, browser, desktop and phone share one gateway and sessions; 33 model providers ready to configure.",
		"cli.title": "Quick start for developers",
		"cli.subtitle": "Node.js ≥ 22.19. One command to get going.",
		"cli.install.title": "Install the CLI globally",
		"cli.install.note": "Set DEEPSEEK_API_KEY, then run neko tui or neko web.",
		"cli.source.title": "Run from source",
		"cli.source.note": "After pnpm install, pnpm neko tui launches the terminal UI.",
		"cli.copy": "Copy",
		"cli.copied": "Copied",
		"footer.releases": "Releases",
		"footer.docs": "Docs",
		"footer.android": "Android APK",
	},
};

export function normalizeSiteLang(lang) {
	return lang === "en" ? "en" : "zh";
}

/**
 * 把字典应用到文档：更新 <html lang/data-lang>、所有 data-i18n 文本、data-i18n-title 的 title/aria-label、
 * 下载渠道行（按构建注入的 data-channel 选择 OSS / GitHub 文案）与语言切换按钮自身。
 */
export function applySiteLanguage(doc, lang) {
	const normalized = normalizeSiteLang(lang);
	const dict = SITE_I18N[normalized];
	const root = doc.documentElement;
	root.dataset.lang = normalized;
	root.lang = normalized === "zh" ? "zh-CN" : "en";

	for (const el of doc.querySelectorAll("[data-i18n]")) {
		const value = dict[el.getAttribute("data-i18n")];
		if (value !== undefined) el.textContent = value;
	}
	for (const el of doc.querySelectorAll("[data-i18n-title]")) {
		const value = dict[el.getAttribute("data-i18n-title")];
		if (value !== undefined) {
			el.setAttribute("title", value);
			el.setAttribute("aria-label", value);
		}
	}
	const channel = root.dataset.channel === "github" ? "github" : "oss";
	for (const el of doc.querySelectorAll("[data-i18n-channel]")) {
		el.textContent = dict[`download.channel.${channel}`];
	}
	const toggle = doc.getElementById("lang-toggle");
	if (toggle) toggle.textContent = normalized === "zh" ? "EN" : "中文";
	doc.title = dict["meta.title"];
	return normalized;
}
