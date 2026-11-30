# Proposal

## Why

当前 `neko-harness` 仅能通过本机预装 Node.js（`>= 22.19.0`）与 npm 全局安装命令行（`neko tui` / `neko web`）使用，用户需要自行准备 Node 环境、在终端启停服务，并在浏览器中打开本地端口，也无法获得独立桌面应用的窗口体验与应用内版本推送升级闭环。现有的 `packages/web` 前端 SPA 已与 `gateway` 通过 Chord v2 协议解耦，`core` 与 `gateway` 构建产物也已完备，适合在不改变网关协议的前提下引入基于 Electron 的一体化跨端桌面应用 `neko harness`，并复用成熟的 Ed25519 应用层签名与阿里云 OSS + GitHub Release 双通道分发实现推送更新与一键重启升级。

## What Changes

- 新增独立桌面端包 `apps/desktop`（产品显示名 `neko harness`，应用标识 `com.kirineko.neko-harness`）：
  - 基于 Electron 一体化打包内置 Chromium 与 Node（`>= 22.19.0`）运行时，UI 与功能完整复用 `packages/web` 客户端与本机能力（打开外部工作区、手机扫码配对管理、MCP、Codemode、Plan 模式、文件浏览与改动等），不提升网关 `APPLICATION_PROTOCOL`。
  - 注册特权协议 `neko-app://app` 承载静态前端并在主进程内存路由本机 `/api/*` 接口（`/api/info`、`/api/local/session`、`/api/open`、`/api/mobile/*`），固定浏览器 `origin` 以持久化 `localStorage` 外观、语言、面板宽度与打开目标偏好，无需额外暴露随机 HTTP 端口；严格拦截窗口向外部站点导航，外链统一交由系统默认浏览器打开。
  - 与本机 CLI（`neko tui` / `neko web`）共用 `~/.neko` 数据目录：启动时优先复用已有且协议兼容的本机 `gateway`，无活跃网关时通过 `ELECTRON_RUN_AS_NODE=1` 拉起内置 `extraResources/runtime/gateway.js`；采用标准桌面窗口生命周期（Windows / Linux 关闭末窗退出并停止自管网关，macOS 关窗留驻 Dock、`Cmd+Q` 退出并停止自管网关）。
  - 在 macOS / Linux 从图形界面启动时自动探测并注入用户登录 Shell 环境变量（`PATH`、API Key 等），保证 Agent 的 `bash` 工具、MCP `stdio` 子进程与外部编辑器探测行为与终端启动一致。
  - 复用 `packages/web` 与 `packages/tui` 同源像素小鲸鱼矩阵（`28x21` 主精灵与 `24x16` 小尺寸紧凑精灵），在构建期经 `sharp` 最近邻整数倍缩放生成锐利的 macOS `.icns`、Windows 多尺寸 `.ico` 与窗口 PNG 图标。
- 新增无商业系统证书依赖的桌面端推送版本更新机制（对齐 `doc_agent` 签名与分发策略）：
  - 基于 Node 原生 `node:crypto` Ed25519 非对称密钥对对更新产物签名（CI 私钥 `NEKO_UPDATER_PRIVATE_KEY` 生成 `.sig`，客户端内置公钥离线验签），不依赖 Apple Developer ID 公证或 Windows Authenticode 证书。
  - 静态更新清单 `latest.json`（`Cache-Control: no-cache`）与安装包采用「阿里云 OSS 主渠道 + GitHub Releases 备渠道」，客户端拉取清单与下载更新包均按 OSS 优先、失败自动回退 GitHub Releases 执行。
  - 主进程在启动后延迟检查、后台定时轮询及窗口恢复活跃时检查 `latest.json`，将新版本状态经 `preload` IPC 实时推送到前端 Store；顶栏 `UpdateNotice` 与设置中心「关于与更新」页由浏览器端的「复制 `neko update` 命令」切换为「立即更新并重启」动作。
  - 用户触发更新后展示不可穿透的全局进度遮罩（下载字节百分比 / 无总大小旋转态 ->「正在安装，即将重启…」），验签通过后先优雅停止桌面端自管的 `gateway`，再执行平台原子替换与重启（`darwin-arm64` 解压 `.app.tar.gz` 清理隔离属性并通过独立脚本替换 `.app` 后 `open -n`，识别只读 `.dmg` 挂载盘运行并提示移入 `/Applications`；`win32-x64` 被动模式拉起 NSIS `*-setup.exe` 覆盖安装并重启），下次启动异步清理超过 24 小时的残留临时更新产物。
- 扩展 `.github/workflows/release.yml` 发版流水线（保留 `release.yml` 文件名与 `npm` environment 不变以维持 npm Trusted Publisher）：新增桌面端检查与 `darwin-arm64`（`.dmg` + `.app.tar.gz` + `.sig`）、`win32-x64`（NSIS `*-setup.exe` + `.sig`）构建门禁，生成 `latest.json` 并同步上传至阿里云 OSS 与 GitHub Release。

## Capabilities

### New Capabilities

- `desktop-app`：Electron 桌面应用宿主架构、产品标识与同源像素小鲸鱼图标生成、`neko-app://app` 特权协议与本机接口内存路由、登录 Shell 环境补齐、`~/.neko` 网关复用与自管子进程生命周期、窗口导航安全边界，以及基于 Ed25519 验签与 OSS + GitHub Release 双源回退的桌面推送更新检查、下载、验签、网关停机移交、跨平台原地安装重启与过期临时文件清理。

### Modified Capabilities

- `application-updates`：扩展版本检查与下一步状态判定，使桌面宿主环境下以签名 `latest.json` 清单驱动应用内下载安装并重启更新（浏览器 Web 与 TUI 保持 npm 稳定渠道检查与手动命令升级不变），并覆盖桌面端复用外部旧版 CLI 网关时的重启提示。
- `web-ui`：扩展顶栏升级提示与「关于与更新」页面在桌面宿主下的交互（由复制 `neko update` 命令切换为触发应用内更新并保存升级草稿），新增桌面端更新下载与安装的全局进度遮罩与错误恢复反馈。
- `workspace-open-external`：扩展本机打开工作区的同源安全边界，在原有本机回环 HTTP 页面之外显式纳入桌面端受信任特权协议 `neko-app://app` 的进程内调用，同时保持远程浏览器隐藏并拒绝访问不变。

## Impact

- 新增工作区包：`apps/desktop`（纳入 `pnpm-workspace.yaml`，包含 Electron 主进程、受限 `preload` 桥接、登录 Shell 环境加载、Ed25519 更新器、macOS 替换脚本、临时文件清理、像素小鲸鱼图标生成脚本与 `electron-builder` 打包配置）。
- `packages/web`：抽离可被 HTTP 服务与桌面主进程共用的本机接口处理器（`/api/info`、`/api/local/*`、`/api/open`、`/api/mobile/*`）及共享像素小鲸鱼数据模块；客户端新增可选 `window.nekoDesktop` 桥接订阅桌面更新状态流、更新动作与全局 `UpdateProgressOverlay` 组件，补齐中英双语 i18n 文案。浏览器 `neko web` 行为完全不变。
- `packages/core`：`application-version.ts` 补充桌面宿主更新状态类型与判定辅助（保持既有 `APPLICATION_PROTOCOL = 13` 不变）；`protected-terms.json` 按需登记新增保护词。
- 构建与 CI：`scripts/` 新增桌面运行时资源组装、Ed25519 签名与 `latest.json` 生成脚本；`.github/workflows/release.yml` 增加 `desktop-check`、`desktop-build` 任务并在 `github-release` 阶段汇总上传阿里云 OSS 与 GitHub Release（演练 `workflow_dispatch` 仅构建验证不上传发布）。
- 文档：更新 `AGENTS.md`、`docs/dev/releasing.md`（补充 `NEKO_UPDATER_PRIVATE_KEY` 与 OSS Secrets 配置说明）及根目录中英文 `README`。
- 不在范围内：Apple Developer ID / 公证与 Windows Authenticode 商业代码签名证书、Intel macOS（`darwin-x64`）与 Linux 安装包 CI 发布、系统托盘常驻后台模式、自定义无边框标题栏、网关或移动端协议版本升级。不发版，不主动 `git commit`。
