# Proposal

## Why

在多步代理执行场景（如连续思考、`codemode`、联网检索与失败重试）下，当前 Web 端与桌面端 transcript 区域会将每一段思考过程与每一次工具调用平铺为独立卡片，迅速占满屏幕并淹没用户提问与最终回答；同时，在等待首字节或执行慢工具期间，转录区缺乏集中而持续的活力反馈，容易让用户产生“假死”错觉。为此需要引入以阅读结果为核心、默认启用的 `light`（精简）视图模式，并保留完整的 `raw`（完整）模式按需切换。

## What Changes

- **新增双模式 transcript 视图并默认启用 `light`**：为 Web 端与 Electron 桌面端（共用 `packages/web` 前端）提供 `light`（中文「精简」/ 英文 `Light`，默认）与 `raw`（中文「完整」/ 英文 `Raw`，保持当前平铺呈现）两种显示模式，用户可在顶栏 `TopBar` 与 `/settings/appearance` 外观设置页一键切换，状态随 `neko.appearance` 本地持久化并跨标签页同步。
- **精简模式（Light）关键信息外露与中间过程分段折叠**：
  - 始终在主干外露：用户提问、最终回答（纯净 Markdown，不含思考块）、异常/中断/截断提示、`ask_user` 问答、`submit_plan` 计划卡与审批结论（`planDecision`）、上下文压缩摘要卡（`CompactionCard`）、子智能体回报卡（`SubagentReportCard`）、后台任务回报卡（`JobReportCard`）、系统通知行，以及**工具生成的非 CUA 图片**。
  - 按上述关键节点自然分段折叠为过程胶囊：思考过程（含最终回答自身的 `thinking`）、调工具前的过渡话术（`stopReason === "toolUse"`）、普通工具 / `codemode` / `todo` / `cua__*` / 子智能体派发卡（`SubagentCallCard`）及已结算审批小字。点击胶囊可原地展开完整原始条目，且用户手动展开状态在运行及完成期间不被自动合上。
- **最终回答前的多维防假死动效活动卡**：在当前轮次尚未产出最终回答前，将活跃的中间过程收束为固定紧凑高度的实时活动卡片，提供首字节前（TTFT）立即占位、三套主题适配的顶边流动极光与语义色呼吸光晕、雷达脉冲状态点与微光状态标题、实时跳动耗时（`tabular-nums`）、固定高度的最近步骤动态轨道与思考尾行实时预览，以及支持 20–30+ 步优雅省略（左侧 `+N` 聚合计数并保留早期错误警示）的底部迷你步骤时间线；当最终回答开始流式输出时立即流式呈现正文并将过程平滑收敛为紧凑单行胶囊，同时完整支持 `prefers-reduced-motion` 降级。
- **主会话与子智能体侧栏保持一致**：`SubagentPanel` 复用的 `MessageList` 跟随全局 `light` / `raw` 模式，确保主/子会话的视觉语言与展开交互一致，且全量过程仍可随时展开或切至 `raw` 完整查看。

## Capabilities

### New Capabilities

<!-- 无新增独立 capability，复用既有 web-ui 与 web-appearance 规格边界 -->

### Modified Capabilities

- `web-ui`: 新增 Web/桌面端 transcript 的 `light`（精简，默认）与 `raw`（完整）双视图模式、顶栏快捷切换、精简模式关键信息外露与过程分段折叠规则、最终回答前的防假死实时活动卡片与长步骤滑动窗口省略时间线，以及子智能体侧栏跟随全局模式的行为要求。
- `web-appearance`: 在外观偏好（`neko.appearance`）与 `/settings/appearance` 设置页中纳入聊天视图模式（`light` / `raw`，默认 `light`），覆盖本地持久化、非法值回落、多标签页同步与恢复默认。

## Impact

- **受影响代码**：
  - `packages/web/src/client/lib/appearance.ts` 与 `packages/web/index.html`（扩展 `Appearance` 偏好与首屏/存储同步）
  - `packages/web/src/client/lib/`（新增纯函数式的 transcript 分组与过程投影模块，如 `transcript-view.ts`）
  - `packages/web/src/client/components/`（`message-list.tsx`、`top-bar.tsx`、`appearance-panel.tsx`，以及新增过程胶囊与进行中活动卡组件）
  - `packages/web/src/client/styles.css`（三套主题兼容的活动卡动效、微光、脉冲、时间线与 `prefers-reduced-motion` 降级）
  - `packages/web/src/client/lib/i18n/{zh,en}.ts`（双语文案）
  - `packages/web/test/`（新增精简模式分组/渲染/动效降级/长步骤省略测试，并同步更新依赖默认 `MessageList` / `Appearance` 结构的既有测试）
  - `docs/dev/clients.md`（同步记录 Web 外观与聊天视图模式约定）
- **不影响范围**：不修改 `packages/core` 投影协议或网关接口、不修改 TUI 与移动端、不修改 `openspec/` 之外的会话落盘格式；Electron 桌面端通过托管 `packages/web` 产物自动获得一致能力。
