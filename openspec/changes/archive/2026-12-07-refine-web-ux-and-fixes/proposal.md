# Proposal

## Why

Web 与桌面端当前存在几处影响日常使用体验的交互割裂与视觉缺陷：左侧会话栏固定宽度不可拖拽、长会话列表缺少轻量化分组且底部路径与悬浮提示存在遮挡；子智能体入口孤立悬停在消息列表底部，与顶栏右上角的 `Todos`、`Jobs`、`Workspace` 不统一；用户输入气泡因空图片画廊占位导致下方多出明显空白，且气泡宽度与阴影偏重；用户回答 `ask_user` 问题后，输入框上方的回执提示条永不自动消失，且输入框的等待提示在网关推送前可能短暂残留。本次变更在保留当前主题色系与助手气泡卡片设计的前提下，集中完成上述体验打磨与缺陷修复。

## What Changes

- **左侧边栏拖拽调宽与快捷键**：复用并泛化现有的面板调宽柄与本地宽度持久化能力，为桌面端左侧会话栏提供右边缘拖拽调宽（`200px–440px`，默认 `256px`，视口上限 `40%`，拖拽时保障主内容列最小 `380px`）、键盘调节、双击复位、首屏宽度同步及 `Cmd/Ctrl + B` 折叠快捷键；窄屏保持抽屉不显示调宽柄。
- **侧栏轻量会话分组与细节优化**：按本地日历日将当前工作区会话分为精简的 3 组（`今天` / `近 7 天` / `更早`，空组不渲染）；去掉每行重复的聊天气泡图标，仅在运行中/等待回答/等待计划时显示状态圆点以释放标题空间；增强新建按钮对比度与搜索框清除按钮；用不遮挡布局的原生 `title` 与无障碍 `sr-only` 精确时间替代左下角固定悬浮层 `.session-tooltip`；将侧栏底部工作区路径改为单行省略号并悬浮显示完整路径。
- **右上角 `TopBar` 入口统一**：将 `Subagents` 入口从 `MessageList` 底部 `tray` 移至 `TopBar` 右上角，与 `Todos`、`Jobs` 并列并统一胶囊按钮与 `aria-expanded` 激活态样式；`Todos` 继续保持顶栏下方内联展开，`Subagents` 保持切换右侧共享面板槽位。
- **用户输入气泡优化与底部异常空白修复**：
  - 修复 `ImageGallery` 在 `images` 为空数组时仍渲染 `<div className="my-2 flex flex-wrap gap-2" />` 导致每条纯文本用户气泡（及工具卡）下方多出 `16px` 异常空白的缺陷，并收紧有图片时的顶部/底部间距使其上下对称；
  - 保留助手 `.bubble-assistant` 卡片与三套主题外观不变，按方案 A 微调 `.bubble-user`：柔和浅渐变（`sakura-50 -> sakura-100`）、轻边框（`sakura-200`）、轻阴影（`--shadow-soft`）、更紧凑的尺寸上限（桌面 `min(68%, 36rem)`、窄屏 `85%`）、内边距 `px-3.5 py-2` 与圆角 `1rem`（右下角 `0.375rem`）。
- **问答与计划结算后的 UI 残留修复**：
  - 将本端已结算的问题 key 纳入共享 `questionUi` 状态，使 `Composer` 的等待提示条与 `QuestionDock` 同步清除，不再滞后于下一次网关视图推送；
  - 为 `QuestionDock` 与 `PlanDock` 的本端操作回执条（`mine === true`）增加约 3.5 秒自动消失机制，并在收到新问题/新计划或用户发起新操作时立即清空；跨端抢先结算或任务取消的提示（`mine === false`）保持常驻至手动关闭。

## Capabilities

### New Capabilities

（无新增独立能力，全部变更归属既有能力演进。）

### Modified Capabilities

- `web-ui`: 增加左侧会话栏桌面端调宽、轻量 3 组时间分组与侧栏细节优化；将子智能体入口迁至顶栏右上角与 `Todos`/`Jobs` 统一呈现；微调用户气泡宽度与方案 A 视觉样式并消除空图片画廊导致的底部空白；计划卡片本端决定回执条支持自动消失。
- `user-questions`: 明确 Web 端本端提交/跳过后的回执提示自动消失与清理规则，以及输入框等待提示与本地结算状态的即时同步，消除回答后的 UI 残留。

## Impact

- **受影响代码**：全部位于 `packages/web`（含 `client/components/`、`client/pages/chat-page.tsx`、`client/lib/`、`client/styles.css`、`client/index.html`、`client/lib/i18n/{zh,en}.ts` 及 `packages/web/test/`）。
- **协议与后端影响**：无协议版本提升，无 gateway / core / TUI / 移动端变更。
- **测试影响**：需同步更新或补充 `workspace-sidebar.test.tsx`、`question-card.test.tsx`、`plan-card.test.tsx`、`layout-tokens.test.ts`、`theme-contrast.test.ts` 及新增侧栏调宽、会话分组与用户气泡回归测试。
