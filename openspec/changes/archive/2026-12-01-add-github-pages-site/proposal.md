# Proposal

## Why

`neko harness` v0.6.0 已发布 macOS Apple Silicon（`.dmg`）与 Windows x64（`-setup.exe`）独立桌面安装包并同步至阿里云 OSS，但当前用户只能通过 GitHub Releases 页面在多个产物文件中手工寻找下载链接。需要一个简洁美观、下载入口直观的 GitHub Pages 官网（参考 DeepSeek Harness 官网的布局节奏与精致感），让用户打开页面即可一键从阿里云高速下载桌面安装包，并快速了解 `neko harness` 的核心能力与 CLI 用法。

## What Changes

- 新增独立静态官网目录 `site/` 与零新增依赖构建脚本 `scripts/build-site.ts`：
  - 首屏聚焦下载：并排提供 **macOS（Apple Silicon `.dmg`）** 与 **Windows（64 位 `-setup.exe`）** 阿里云 OSS 主下载按钮，自动识别访问者操作系统并高亮推荐项，附带最新版本号徽章、GitHub Releases 备用下载链接、Android APK 入口及可折叠的未签名首次打开说明。
  - 首屏内嵌纯 HTML/CSS 绘制的 `neko harness` 桌面窗口预览，下方以精炼的 4 张核心能力卡片（Plan 只读规划与审批、MCP / 技能 / Codemode 扩展、子 Agent 委派与后台任务、全端互通与 33 家模型服务）与 2 张可一键复制的开发者 CLI 快速上手卡片简洁展示产品价值。
  - 复用 `packages/core/src/whale-art.ts` 的像素小鲸鱼矩阵生成无损品牌 SVG 与 favicon；默认采用夜墨深色科技风，支持顶栏一键切换「夜墨 / 樱花 / 纸白」三套主题（沿用 Web 端色板）与「中文（默认）/ EN」无刷新双语切换。
- 新增 `.github/workflows/pages.yml`（通过 GitHub Actions 部署至 `https://kirineko.github.io/neko-harness/`）：
  - 在 `site/**` / 构建脚本变更、手动触发，或 `Release` workflow 正式发版成功完成后（`workflow_run`）自动构建并发布，将最新已发布 `vX.Y.Z` 标签版本号与仓库 OSS Secrets 经 `deriveOssBaseUrl` 烘焙进静态页面，零前端 CORS 依赖且永不指向未发布版本。
- 补充构建脚本单元测试（校验版本号解析、OSS 主链与 GitHub 回落链接、SVG 渲染及双语/主题完整性），并同步更新 `AGENTS.md`、`docs/dev/releasing.md`、`README.md` 与 `docs/README.zh-CN.md` 中关于官网地址与 `pages.yml` 的说明。

## Capabilities

### New Capabilities

- `project-website`: 面向终端用户与开发者的 `neko harness` 项目官网，提供阿里云 OSS 优先的跨平台桌面端一键下载、产品核心能力简介、三主题与中英双语切换以及发版自动同步部署能力。

### Modified Capabilities

<!-- 无既有规格的需求变更；不修改桌面应用、网关、Web 客户端或 npm 发布流程的行为。 -->

## Impact

- **新增文件**：`site/`（模板、样式、脚本与双语文案）、`scripts/build-site.ts`、站点构建测试、`.github/workflows/pages.yml`
- **构建与依赖**：零新增 npm 依赖，不改动 `pnpm-lock.yaml`，不改动 `.github/workflows/release.yml` 与 npm 发布链路
- **文档与索引**：更新 `AGENTS.md`、`docs/dev/releasing.md`、`README.md`、`docs/README.zh-CN.md`、`.gitignore`（忽略 `site/dist/`）
