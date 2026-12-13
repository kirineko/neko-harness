---
title: 客户端开发约定
type: reference
audience: [A2, A3]
runs: no
verified_on: 2026-12-13
sources:
  - packages/core/src/i18n/protected-terms.json
  - packages/web/src/client/styles.css
  - packages/web/src/client/components/session-list.tsx
  - packages/web/src/local-api.ts
  - packages/tui/src/language-settings.ts
  - apps/mobile/lib/l10n/app_zh.arb
  - apps/desktop/src/updater.ts
  - scripts/stage-desktop-runtime.ts
---

# 客户端开发约定

## 界面语言

各端语言偏好独立，默认 `zh`，不经网关。core 不感知界面语言。

| 客户端 | 文案入口 | 偏好 |
| --- | --- | --- |
| Web | `packages/web/src/client/lib/i18n/{zh,en}.ts` | `neko.language` |
| TUI | `packages/tui/src/i18n/{zh,en}.ts` | `--lang` > `NEKO_LANG` > `~/.neko/tui.json` |
| 移动端 | `apps/mobile/lib/l10n/app_{zh,en}.arb`，提交 gen-l10n 生成物 | `PrefsStore` |

- Web / TUI 用 `t(key, params)`；日期集中在各端 `format`。英文简短、首字母大写、句末不加句号，统一写 `sub-agent`。
- 命令、协议字段、工具名等同步 `packages/core/src/i18n/protected-terms.json`。双语都保留受保护术语。CJK 扫描白名单必须注明理由。
- core 推送文案变更同步 `packages/core/test/fixtures/core-ui-strings.json` 与相应客户端 `core-text` 映射。检查 `core-ui-strings.test.ts`、字典和硬编码扫描。已知遗留：英文模式仍可能显示网关拼接的中文错误。
- 问题、选项、计划标题和反馈用纯文本。计划步骤和备注用各端 Markdown 组件；Web 经 DOMPurify，TUI 先去控制字符。pi-tui 的 `render` 可返回缓存的只读数组，追加前先浅拷贝。

## Web 外观与布局

以下路径相对 `packages/web/src/client/`。偏好只存浏览器，跨标签同步使用 `storage` 事件。

| 偏好 | 维护入口 | 约束 |
| --- | --- | --- |
| `neko.appearance` | `lib/appearance.ts`、`index.html`、`styles.css` | 首屏与运行时属性保持一致，非法值逐项回落。聊天排版只改正文与输入框，不影响代码块、工具卡或侧栏 |
| `neko.panelWidth` | `lib/layout.ts`、`lib/panel-width.ts` | 工作区、任务、子 agent 互斥且共用宽度。拖动只改内存，结束才持久化。窄屏抽屉不用该宽度 |
| `neko.sidebarWorkspaces` | `lib/sidebar-state.ts` | 默认只展开当前工作区；切换用 `follow`，成功移除后 `forget` |
| `neko.workspaceFilter` | `lib/workspace-filter.ts` | 先筛选再搜索，始终保留当前工作区。近 7 天边界、活跃时间与分组和排序共用 |

- **主题**：组件用 token，禁止 `text-white` / `bg-white` 等字面量色（二维码除外）。默认色阶在 `@theme` 与 light 块保持一致；阴影在各主题块写字面量。改色跑 `theme-contrast.test.ts`。
- **右面板**：复用 `components/resize-handle.tsx`，保留键盘、双击恢复与 ARIA。根元素 `lg:relative` 贴右，`lg:max-w-[60vw]` 兜底，调整柄仅宽屏显示。
- **工作区树**：`components/session-list.tsx` 编排。箭头只折叠，不切换；非当前工作区名称打开最近会话，不新建。跨工作区打开会话用 `openSession`，`attachTo` 仅限当前工作区。
- **新建入口**：行入口只在当前展开面板且非搜索时显示；面板头的加号可在其他工作区新建。添加工作区用 `folder-plus`。修改操作按钮显隐时同时检查 hover、键盘聚焦和触屏常驻规则。

## 本机接口

- `packages/web/src/local-api.ts` 同时服务回环 HTTP 与桌面 `neko-app://app`。`/api/open` 与 `/api/mobile/*` 共用 `checkLocalRequestOrigin` 和 `readGuardedRequestJson`。改守卫同时跑 `local-api.test.ts`、`mobile-admin.test.ts`。
- 打开工作区不经网关。`GET /api/local/session` 提供 CSRF 与可用目标，非本机访问隐藏入口。`POST /api/open` 只接受存在的绝对目录。`open-target.ts` 每次重新探测，直接 spawn，不用 shell，路径只作参数。WSL 按 Windows 处理。

## Electron 桌面端

- `apps/desktop` 的版本取根 `package.json`，和 CLI 共用 `~/.neko`。主进程托管静态前端与本机接口，不开本地 HTTP 端口。外链仅允许 HTTP(S) 交给系统浏览器。
- `scripts/stage-desktop-runtime.ts` 组装 `extraResources/runtime/`，依锁文件展开实体依赖，按平台裁剪二进制。`ELECTRON_RUN_AS_NODE=1` 只传给网关子进程，入口立即删除，不污染工具与外部应用。
- 更新经受限 preload 推送状态。下载优先 OSS，回退 GitHub Release；用 Ed25519 校验版本、平台与归档摘要。更新前草稿短期保存，读取后清除。
- macOS 拒绝直接从只读卷更新，独立替换脚本等待应用退出。Windows 优先同盘暂存和原生替换器，失败回滚；不可写或旧清单回退 NSIS。产物与签名见[发布维护](releasing.md)。
