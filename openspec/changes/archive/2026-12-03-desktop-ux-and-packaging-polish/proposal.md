# Proposal

## Why

桌面应用 0.6.1 在 Windows 实测中暴露出四类影响首装与日常使用的体验问题：首次启动直接将整个用户主目录（`~`）作为默认工作区权限面过大；Windows 上展开聊天页右侧面板（工作区 / 后台任务 / 子智能体）时，面板顶部「关闭」按钮与系统右上角窗口关闭按钮重合导致误触；桌面与 Web 默认主题仍为粉白的「樱花」，与简洁办公默认观感预期不符；以及桌面打包脚本把 `packages/web` 的大量前端构建依赖（`mermaid`、`highlight.js`、`katex`、`react-dom` 等共 11,600+ 文件 / 211 MB）与近万个 `.d.ts`/`.map` 非运行时文件一并打进了 `runtime/node_modules`，致使安装包膨胀至 202.5 MB、解压落盘 26,000+ 散落文件触发 Windows Defender 密集查杀，安装过程体感极慢。

## What Changes

- **桌面端默认工作区改为 `~/neko_workspace`（macOS 与 Windows 统一）**：未显式指定 `NEKO_DESKTOP_CWD` 时，桌面应用自动创建并使用用户目录下的 `neko_workspace` 子目录作为默认工作区，降低默认目录暴露面；CLI 仍沿用当前终端目录，老用户既有工作区记录保持原样。
- **修复右侧面板与桌面窗口按钮重叠**：聊天页三个右侧面板（工作区、后台任务、子智能体）顶栏统一与 44px 桌面标题栏对齐并支持拖拽；Windows 下预留右侧 138px 安全区避让原生最小化/最大化/关闭覆盖按钮（宽屏展开右侧面板时同步释放聊天顶栏右侧多余留白）；桌面端中窄屏（`< 1024px` 全屏覆盖态）同时为 macOS 预留左侧交通灯安全区。
- **桌面端与 Web 默认主题统一切换为「纸白」（`light`）**：更新 Web 默认外观常量、CSS 基准 `@theme` / `:root` 令牌、外观页主题顺序与中英文「默认」文案，以及桌面宿主冷启动默认主题与非法值回落；「樱花」与「夜墨」继续保留可选，已保存非默认主题的用户偏好保持不变。
- **精简桌面端内置 `runtime/node_modules` 以大幅提升 Windows 安装速度**：运行时组装脚本只保留根 `package.json` 生产依赖的可达子图（彻底排除 workspace 前端包），并安全剔除 `.d.ts` / `.map` / 文档与未引用源码目录，将内置运行时文件数从 ~26,000 降至 ~4,500、体积减少约 82%，同时保持 NSIS 默认压缩与现有打包后校验及真实网关冒烟门禁。

## Capabilities

### New Capabilities

（无新增能力目录，全部收口在现有能力规格内）

### Modified Capabilities

- `desktop-app`：新增桌面端默认 `~/neko_workspace` 隔离工作目录要求与内置运行时依赖精简门禁要求；更新一体化无白条标题栏要求，覆盖聊天页右侧面板避让系统窗口控制按钮及默认冷启动主题对齐纸白。
- `web-appearance`：修改「Web 主题选择」要求，将默认主题由「樱花」调整为「纸白」，并更新默认主题场景；「樱花」与「夜墨」保持可选。

## Impact

- **桌面宿主与打包**：`apps/desktop/src/main.ts`、`apps/desktop/src/window-chrome.ts`、`apps/desktop/test/desktop-host.test.ts`、`apps/desktop/test/runtime-staging.test.ts`、`scripts/stage-desktop-runtime.ts`。
- **Web 前端与外观**：`packages/web/src/client/lib/appearance.ts`、`packages/web/src/client/styles.css`、`packages/web/src/client/components/appearance-panel.tsx`、`packages/web/src/client/lib/i18n/{zh,en}.ts`、`packages/web/src/client/pages/chat-page.tsx`、`packages/web/src/client/components/{top-bar,workspace-panel,job-panel,subagent-panel}.tsx` 及对应 Web 测试。
- **协议与数据兼容**：不修改网关应用协议（维持 13）、不修改移动端 API（维持 v1）、不改动 `~/.neko/neko.sqlite` 格式；浏览器 `neko web` 除默认主题切换为纸白外，无桌面窗口布局副作用。
