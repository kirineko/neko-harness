# Tasks

## 1. 左侧会话栏拖拽调宽与快捷键

- [x] 1.1 在 `packages/web/src/client/lib/layout.ts` 新增 `SIDEBAR_WIDTH`、`SIDEBAR_MAX_VIEWPORT`、`MAIN_COLUMN_MIN_WIDTH` 与 `clampSidebarWidth`，在 `packages/web/src/client/lib/panel-width.ts` 抽离通用宽度存储工厂并导出 `sidebarWidthStore` / `useSidebarWidth`（本地存储键 `neko.sidebarWidth`），更新 `packages/web/test/panel-width.test.ts` 与 `packages/web/test/layout-tokens.test.ts` 验证边界夹紧、跨标签同步与首屏/CSS token 一致
- [x] 1.2 扩展 `packages/web/src/client/components/resize-handle.tsx` 支持 `side?: "left" | "right"`（左边缘拖拽与方向键方向、指针拖拽期间按 `MAIN_COLUMN_MIN_WIDTH` 保护主列但不阻断键盘 `End`），同步样式 `styles.css`（含桌面端 `[data-desktop-platform] .resize-handle { -webkit-app-region: no-drag; }`）与 `packages/web/src/client/index.html` 首屏 `--sidebar-width` 同步，在 `SessionList` 桌面端接入调整柄并在 `ChatPage` 接入 `Cmd/Ctrl + B` 折叠快捷键；补充对应单元测试并通过 `pnpm test packages/web/test/workspace-sidebar.test.tsx`

## 2. 侧栏精简分组与细节优化

- [x] 2.1 新增纯函数模块 `packages/web/src/client/lib/session-groups.ts` 实现按本地日历日划分的 3 组会话分组（`今天` / `近 7 天` / `更早`，省略空组，组内保序）并在 `packages/web/src/client/lib/i18n/{zh,en}.ts` 补齐对应双语文案，新增单测 `packages/web/test/session-groups.test.ts` 验证跨日、跨周、空组与搜索过滤场景
- [x] 2.2 更新 `packages/web/src/client/components/session-list.tsx` 与 `styles.css`：接入精简分组渲染；移除每行重复 `chat` 图标改为仅活动/等待状态显示语义圆点；增强新建按钮对比度与搜索框清除 `×` 按钮；用不遮挡布局的原生 `title` + `sr-only`（`aria-describedby`）替代固定定位 `.session-tooltip`；将底部 `.path-text` 改为单行 `truncate` + `title` 悬浮；在 `packages/web/test/` 补齐或更新对应断言并验证通过

## 3. 顶栏右上角入口统一

- [x] 3.1 将 `Subagents` 切换入口从 `MessageList` 底部 `tray` 迁移至 `packages/web/src/client/components/top-bar.tsx`，在 `ChatPage` 中接入顶栏开关切换逻辑（再次点击收起右侧子智能体面板）并移除 `MessageList` 的底部 `tray`；为 `TopBar` 中的 `Todos`、`Subagents`、`Jobs` 统一胶囊样式与 `aria-expanded` 激活态（含待审批高亮），保持 `Todos` 顶栏下方内联展开不变；更新并运行 `packages/web/test/workspace-sidebar.test.tsx` 与相关顶栏/子智能体测试验证

## 4. 用户输入气泡优化与底部空白修复

- [x] 4.1 修复 `packages/web/src/client/components/image-gallery.tsx` 在 `images.length === 0` 时返回 `null` 并将外边距调整为 `mt-2 first:mt-0`，同步更新 `packages/web/src/client/components/message-list.tsx` 仅在存在图片时渲染画廊；新增回归测试验证纯文本用户气泡与无图工具卡不渲染空画廊节点，且带图用户气泡正常显示
- [x] 4.2 按方案 A 更新 `packages/web/src/client/styles.css` 与 `message-list.tsx` 中的用户气泡尺寸与样式（桌面宽度上限 `min(68%, 36rem)`、窄屏 `85%`、内边距 `px-3.5 py-2`、柔和浅渐变 `sakura-50 -> sakura-100`、轻边框 `sakura-200`、轻阴影 `--shadow-soft`、圆角 `1rem` + 右下 `0.375rem`），保持 `.bubble-assistant` 不变；运行 `pnpm test packages/web/test/theme-contrast.test.ts` 与 `packages/web/test/layout-tokens.test.ts` 验证三套主题对比度与布局 token 通过

## 5. 问答与计划结算后的 UI 残留修复

- [x] 5.1 扩展 `packages/web/src/client/lib/question-ui.ts` 维护本端已结算问题 key 集合（自动清理草稿/折叠/焦点状态并在服务端 `pending` 移除后回收）与 `filterPendingQuestions` 辅助函数，同时接入新消息提交时的通知清理信号；在 `QuestionDock` 与 `Composer` 共用该过滤结果以即时同步收起输入框等待提示
- [x] 5.2 在 `packages/web/src/client/components/question-card.tsx` 与 `plan-card.tsx` 中将回执提示结构化为 `{ text, autoDismiss }`：本端结算（`mine === true`）约 `3.5s` 自动消失并在新问题/新计划到达或新消息发送时立即清空；跨端结算/取消（`mine === false`）保持可见直至手动关闭；更新 `packages/web/test/question-card.test.tsx` 与 `packages/web/test/plan-card.test.tsx` 覆盖自动消失、新问题清旧提示、跨端保留与 `Composer` 同步收起并验证通过

## 6. 集成验证

- [x] 6.1 运行 `pnpm build`、`pnpm test packages/web` 与 `pnpm check`（含 Biome 与 root/web 类型检查），确认全部构建、测试与静态检查通过且无新增告警
