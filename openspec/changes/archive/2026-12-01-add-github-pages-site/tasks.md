# Tasks

## 1. 静态站点构建脚本与产物校验

- [x] 1.1 新增 `scripts/build-site.ts`（支持 `--version` / `SITE_RELEASE_VERSION` > 最新 `vX.Y.Z` Git 标签 > 根 `package.json` 的版本解析链，复用 `scripts/generate-desktop-latest.ts` 的 `deriveOssBaseUrl` 生成阿里云 OSS 主链与 GitHub Releases 备用链，并由 `packages/core/src/whale-art.ts` 渲染像素小鲸鱼品牌 SVG 与 `favicon.svg`），在 `.gitignore` 中忽略 `site/dist/`；通过 `node scripts/build-site.ts` 验证产物生成完整
- [x] 1.2 为 `scripts/build-site.ts` 补充单元测试（覆盖版本号解析优先级、OSS 主链与无 OSS 时 GitHub 回落链接、SVG 像素矩阵输出、无残留模板占位符与 `.nojekyll` 产出），验证 `pnpm test` 中新增用例全部通过

## 2. 官网页面视觉、交互与双语/主题系统

- [x] 2.1 编写 `site/index.html` 与 `site/styles.css`：参考 DeepSeek Harness 布局节奏实现吸顶导航、Hero 双平台主下载按钮（macOS Apple Silicon `.dmg` 与 Windows x64 `-setup.exe`）与可折叠未签名放行说明、纯 HTML/CSS 桌面窗口预览、4 张核心能力 Bento 卡片、2 张开发者 CLI 快速上手卡片与极简页脚；内建夜墨（默认）/ 樱花 / 纸白三套主题 CSS 变量并确保桌面端与 375px 移动端无横向溢出，验证构建产物在浏览器中渲染正常且无残留占位符
- [x] 2.2 编写 `site/app.js` 与 `site/i18n.js`：实现访问者操作系统识别与推荐下载高亮、首绘前同步恢复 `localStorage` 主题与语言偏好、无刷新三主题与「中文（默认）/ EN」全站双语切换、以及 CLI 命令一键复制反馈；补充构建产物与双语字典一致性测试（校验所有 `data-i18n` 键在中英字典均有定义且下载链接/版本号在切换语言后保持不变）并验证测试通过

## 3. GitHub Pages 自动部署与文档同步

- [x] 3.1 新增 `.github/workflows/pages.yml`（监听 `site/**` / `scripts/build-site.ts` / `packages/core/src/whale-art.ts` / `pages.yml` 推送、`Release` workflow 正式发版成功后的 `workflow_run` 及 `workflow_dispatch`，通过官方 `actions/configure-pages` / `upload-pages-artifact` / `deploy-pages` 部署并传入 OSS Secrets），并在 `biome.json`（如需）及 `pnpm check` 中确认零报错
- [x] 3.2 同步更新 `AGENTS.md`、`docs/dev/releasing.md`、`README.md` 与 `docs/README.zh-CN.md`（补充 GitHub Pages 官网地址 `https://kirineko.github.io/neko-harness/`、`pages.yml` 职责与触发边界说明），确认英文文档不含中文且 `pnpm check` 与受影响测试全绿

## 4. 端到端集成验证

- [x] 4.1 运行 `pnpm check`、`node scripts/build-site.ts` 及相关测试套件，并在真实无头浏览器（或本地静态预览）检查桌面端（1440px）与移动端（375px）三种主题与中英双语切换、OS 推荐高亮及复制按钮均无报错与布局溢出

## Workflow follow-up

- 推送变更至 `main` 后观察 GitHub Actions `pages.yml` 自动部署并在 `https://kirineko.github.io/neko-harness/` 实测 macOS / Windows 阿里云高速下载按钮。
- 确认线上效果无误后归档 `add-github-pages-site` 变更。
