# Design

## Context

- `neko harness` v0.6.0 已通过 `.github/workflows/release.yml` 将 `neko-harness_<ver>_arm64.dmg`、`neko-harness_<ver>_x64-setup.exe` 与 `latest.json` 上传至阿里云 OSS（`https://neko-harness.oss-cn-guangzhou.aliyuncs.com/releases/v<ver>/...`）及 GitHub Releases。
- 实测发现阿里云 OSS 桶当前未配置跨源 CORS 响应头（浏览器 `fetch(latest.json)` 会被拦截），且 `latest.json` 中的 `darwin-arm64.url` 指向应用内更新归档 `.app.tar.gz` 而非首次安装用的 `.dmg`；而 `<a href>` 直接下载 `.dmg` / `-setup.exe` 返回 `200 OK`，无需 CORS。
- 仓库 GitHub Pages Source 已在仓库设置中切换为 **GitHub Actions**，部署后默认地址为 `https://kirineko.github.io/neko-harness/`。
- 项目不希望增加新的前端构建框架依赖或修改 `pnpm-lock.yaml`，也不应修改 `.github/workflows/release.yml` 文件名及 npm Trusted Publisher 绑定。

## Goals / Non-Goals

**Goals:**
- 构建零新增依赖、极快首屏的纯静态官网（`site/` 源码 → `scripts/build-site.ts` → `site/dist/`），在视觉质感、留白与信息节奏上参考 `https://www.deepseek.com/harness/`。
- 将最新已发布版本号与阿里云 OSS `.dmg` / `-setup.exe` 直链在构建期烘焙进静态页面，零前端 CORS 依赖、零加载闪烁。
- 复用 `packages/core/src/whale-art.ts` 的像素小鲸鱼矩阵生成 Crisp 矢量 SVG 品牌标识与 favicon，复用 `packages/web/src/client/styles.css` 的夜墨 / 樱花 / 纸白三套色板。
- 通过独立 `.github/workflows/pages.yml` 实现官网源码变更自动部署与 `Release` 发版完成自动同步。

**Non-Goals:**
- 不引入 React / Next.js / Astro / Tailwind 等额外前端构建栈到官网目录。
- 不搭建动态后端、下载统计服务或在线试玩沙箱。
- 不修改现有 `.github/workflows/release.yml` 的发布门禁、签名逻辑或 npm 发布环境。

## Decisions

### D1: 零依赖静态源码 + Node TS 构建脚本（`site/` + `scripts/build-site.ts`）
- **决策**：官网源码置于仓库根 `site/`（`index.html`、`styles.css`、`app.js`、`i18n.js`），由 `scripts/build-site.ts`（纯 Node 24 直接运行，复用 `scripts/generate-desktop-latest.ts` 的 `deriveOssBaseUrl` 与 `packages/core/src/whale-art.ts` 的 `WHALE_GRID` / `WHALE_PALETTE`）生成 `site/dist/`（包含注入好版本与下载链接的 `index.html`、`styles.css`、`app.js`、`favicon.svg`、`.nojekyll`）。
- **备选方案**：在 `packages/web` 里新增第二个 Vite 入口或独立 Astro/Next.js 子包。否决原因：官网是纯展示与下载单页，引入框架只会拖慢构建、污染工作区依赖且无交互复杂度收益。

### D2: 构建期注入版本号与 OSS 下载直链，而非前端 `fetch(latest.json)`
- **决策**：`scripts/build-site.ts` 按优先级解析已发布稳定版本号：
  1. 显式传入 `--version <X.Y.Z>` 或环境变量 `SITE_RELEASE_VERSION`（在 `pages.yml` 的 `workflow_run` 触发时由 `github.event.workflow_run.head_branch` 去 `v` 前缀传入，精确匹配刚发布的版本）；
  2. 否则执行 `git tag --list 'v*.*.*' --sort=-v:refname` 取最新稳定标签（去掉 `v` 前缀），确保修改 `site/` 时不会提前指向尚未发布的 `package.json` 草稿版本；
  3. 仅当仓库无任何 `vX.Y.Z` 标签时回落到根 `package.json` 版本。
  随后调用 `deriveOssBaseUrl(process.env)` 计算 OSS 基址：
  - 存在 OSS 基址时：
    - macOS 主链：`${ossBaseUrl}/releases/v${ver}/neko-harness_${ver}_arm64.dmg`
    - Windows 主链：`${ossBaseUrl}/releases/v${ver}/neko-harness_${ver}_x64-setup.exe`
  - 无 OSS 基址时：主链直接回落为 GitHub Releases 直链；备用链接始终指向 `https://github.com/kirineko/neko-harness/releases/tag/v${ver}`（及具体下载链接）。
- **备选方案**：前端直接 `fetch` OSS `latest.json` 或 GitHub API。否决原因：OSS 未配 CORS 且 `latest.json` 的 macOS 条目是 `.app.tar.gz`；GitHub API 在未认证 IP 下有 60 次/小时限流且存在首屏闪烁。

### D3: 页面视觉架构与三主题 / 双语设计
- **决策**：
  - 布局节奏对标 `deepseek.com/harness/`：
    1. 吸顶半透明顶栏：像素小鲸鱼 + `neko harness` + 版本徽章 | 主题切换（夜墨 / 樱花 / 纸白）+ `中文 / EN` + GitHub + 「下载」锚点按钮。
    2. Hero 首屏：顶部微光氛围背景 + 居中主标题与一句话定位 + **并排双主下载按钮**（macOS Apple Silicon `.dmg` / Windows 64 位 `-setup.exe`，前端按 `navigator.userAgentData?.platform || navigator.platform` 给当前系统按钮加「推荐」徽章与主强调样式）+ 轻量次级行（GitHub Releases 备用、Android APK、可折叠未签名放行指引）+ 纯 HTML/CSS 渲染的 `neko harness` 桌面窗口预览（侧边栏 + 聊天流 + Plan/Codemode/MCP 芯片 + 底部输入栏）。
    3. 核心能力 Bento 4 卡（2×2 网格，窄屏 1 列）：每张卡配极简微视觉示意图（Plan 审批流、MCP/Codemode 工具列表、子 Agent/后台任务状态条、多端互通徽标）+ 1–2 句精炼说明。
    4. 开发者快速上手（2 列终端卡片）：`npm install -g neko-harness` 与 `git clone` 一键复制。
    5. 极简页脚：MIT License、GitHub、Releases、文档、Android APK。
  - 主题与语言：`<html data-theme="dark" data-lang="zh">` 默认夜墨深色 + 中文；顶部 `<head>` 放极短内联脚本在首绘前同步读取 `localStorage`（`neko.site.theme` / `neko.site.lang`），避免刷新闪白或闪语；所有双语文案集中于字典并通过 `data-i18n` 属性驱动，构建时保留中文默认静态 HTML（对 SEO 与无 JS 环境友好）。

### D4: 独立 `.github/workflows/pages.yml` 与 `workflow_run` 自动联动
- **决策**：新增 `.github/workflows/pages.yml`：
  - 触发条件：
    1. `push` 到 `main`，限定 `paths: ["site/**", "scripts/build-site.ts", "packages/core/src/whale-art.ts", ".github/workflows/pages.yml"]`（普通业务代码提交不触发）；
    2. `workflow_run`: `workflows: ["Release"]`, `types: [completed]`，并在 job 条件限定 `github.event_name != 'workflow_run' || (github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push')`（仅在正式 tag 发版全绿后自动更新，演练不触发）；
    3. `workflow_dispatch`（支持随时手动重建发布）。
  - 使用官方 `actions/configure-pages@v5`、`actions/upload-pages-artifact@v4`、`actions/deploy-pages@v4`，`permissions: { contents: read, pages: write, id-token: write }`；传入 `OSS_BUCKET`、`OSS_REGION`、`NEKO_OSS_BASE_URL` Secrets 供 `build-site.ts` 生成阿里云主下载链接。
  - `checkout` 时加 `fetch-depth: 0`（或拉取 tags），确保 `git tag --list 'v*.*.*'` 在 `push`/`workflow_dispatch` 路径下可用。

## Risks / Trade-offs

- **[Risk] `workflow_run` 触发时默认检出的是默认分支 `main` 而非 tag 提交** → **Mitigation**：正式发版 `preflight` 已强制要求 tag 必须在 `origin/main` 上；`pages.yml` 通过 `SITE_RELEASE_VERSION` 显式传入 `github.event.workflow_run.head_branch` 去掉 `v` 前缀后的版本号，同时检出最新 `main` 上的官网模板，兼顾最新版本与最新官网样式。
- **[Risk] 仓库后续若改动 OSS 桶名或切换自定义域名 `NEKO_OSS_BASE_URL`** → **Mitigation**：`scripts/build-site.ts` 直接复用 `scripts/generate-desktop-latest.ts` 的 `deriveOssBaseUrl`，与 `release.yml` 保持单一事实来源，不硬编码桶名。
- **[Risk] `AGENTS.md` / `docs/dev/releasing.md` 原文写有「`release.yml` 是唯一的 workflow」** → **Mitigation**：在本次变更内同步更新两处文档说明，明确 `release.yml` 负责发版验证与发布、`pages.yml` 仅负责 GitHub Pages 官网部署（仍无普通代码 push / PR CI）。
