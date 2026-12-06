# Design

## Context

本次变更全部作用域在 `packages/web`（Web 与桌面端共用前端），不涉及网关协议、核心运行时或 TUI/移动端。动机与目标能力见 `proposal.md` 与两份变更规范（`specs/web-ui/spec.md`、`specs/user-questions/spec.md`）。

现有实现的关键约束：
- `packages/web/src/client/lib/layout.ts` 保持 DOM-free，并与 `styles.css` 由 `test/layout-tokens.test.ts` 对拍；
- 右侧三面板已通过 `ResizeHandle` + `panel-width.ts` 实现拖拽调宽与本地持久化，既有测试 `workspace-sidebar.test.tsx` 在默认 jsdom 宽度（`1024px`）下验证右侧调整柄按 `End` 键可达 `SIDE_PANEL_WIDTH.max`（`960px`）；
- 三套主题（`light`、`sakura`、`dark`）的文本/背景对比度由 `test/theme-contrast.test.ts` 严格校验 WCAG AA；
- `projection.ts` 投影用户消息与工具结果时 `images` 始终为数组（无图时为 `[]` 而非 `undefined`），当前 `ImageGallery` 未判空导致在每个纯文本用户气泡与无图工具卡下渲染了空的 `<div className="my-2 flex flex-wrap gap-2" />`。

## Goals / Non-Goals

**Goals:**
- 为桌面端左侧会话栏提供与右侧面板体验一致的拖拽调宽、键盘调宽、首屏无闪烁恢复与 `Cmd/Ctrl + B` 折叠；
- 以精简 3 分组和去冗余细节提升左侧栏可读性，消除固定悬浮提示遮挡和底部路径迷你滚动条；
- 将 `Subagents` 入口迁入 `TopBar` 右上角，与 `Todos`、`Jobs` 形成一致的顶栏入口视觉与激活态；
- 修复用户气泡底部异常空白的根因（空 `ImageGallery` 占位与多余下外边距），并按方案 A 轻量收敛用户气泡尺寸与阴影；
- 消除 `ask_user` / `submit_plan` 回答或决定后的持久回执残留与输入框等待提示竞态残留。

**Non-Goals:**
- 不改动助手 `.bubble-assistant` 卡片形态、不重构全局主题色系与边框体系；
- 不改变 `Todos` 的顶栏下方内联展开形式，不将其并入右侧栏；
- 不新增后端接口、不提升网关应用协议版本、不改动 TUI 与移动端。

## Decisions

### 1. 左侧会话栏调宽复用与双侧空间保护
- **方案**：在 `layout.ts` 新增 `SIDEBAR_WIDTH = { min: 200, max: 440, initial: 256, step: 16 }`、`SIDEBAR_MAX_VIEWPORT = 0.4` 与 `MAIN_COLUMN_MIN_WIDTH = 380`；将 `panel-width.ts` 抽离通用工厂 `createWidthStore({ key, bounds, clamp })`，派生 `panelWidthStore()`（`neko.panelWidth`）与 `sidebarWidthStore()`（`neko.sidebarWidth`）。`ResizeHandle` 增加 `side?: "left" | "right"`（默认 `"right"` 保持向后兼容）：
  - `side="left"` 置于左侧栏右边缘（`resize-handle-right`），拖动增量 `delta = clientX - startX`，键盘 `ArrowRight` 加宽、`ArrowLeft` 收窄；
  - `maxAvailable()` 仅在指针拖拽（`onPointerMove`）时限制主内容列保留至少 `380px`，不拦截键盘 `End` 键（保持既有右侧面板单测行为与样式 `max-width` 兜底一致）；
  - `client/index.html` 内联首屏脚本同步读取 `neko.sidebarWidth` 并写入 CSS 变量 `--sidebar-width`，避免首屏闪烁；
  - 桌面端补充 `[data-desktop-platform] .resize-handle { -webkit-app-region: no-drag; }`；
  - `ChatPage` 注册全局 `keydown` 监听 `Cmd/Ctrl + B`（忽略含 `Alt`/`Shift` 组合及无修饰场景），在桌面端切换 `sidebarOpen`。
- **替代方案**：为左侧栏单独写一套拖拽组件。放弃原因：与现有 `ResizeHandle` 逻辑高度重复，且容易在指针捕获、取消事件和无障碍属性上产生分叉。

### 2. 精简 3 组会话分组与侧栏细节优化
- **方案**：新增纯函数模块 `client/lib/session-groups.ts`，按用户本地日历日零点计算分组：
  - `today`（今天：`updatedAt >= 今日 00:00`）
  - `week`（近 7 天：`updatedAt >= 6 天前 00:00`）
  - `earlier`（更早：其余）
  空组不输出，组内维持原有顺序，搜索过滤后复用同一分组逻辑。
- **细节调整**：
  - 移除每条会话左侧重复的 `chat` 图标，仅在 `running` / `awaitingAnswer` / `awaitingPlan` 时渲染语义状态点（释放约 `24px` 标题宽度）；
  - 新建会话按钮采用更明确的边框/背景对比度，搜索框补上清晰底色边界并在非空时显示清除 `×` 按钮；
  - 移除固定定位在左下角遮挡底部的 `.session-tooltip` 浮层，改用按钮原生 `title` 展示完整标题与准确时间，并保留 `sr-only` 节点配合 `aria-describedby` 满足无障碍朗读要求（菜单内的 `.session-details` 照常保留）；
  - 侧栏底部 `.path-text` 改为单行 `truncate` + `title={workspaceRoot}`，消除 `10px` 迷你滚动条。
- **替代方案**：按 `今天 / 昨天 / 近 7 天 / 更早` 4 组划分。放弃原因：用户明确反馈分组不需要太多，3 组已足够区分近期与历史会话，视觉噪音更低。

### 3. `TopBar` 右上角入口统一
- **方案**：
  - 将原 `ChatPage` 传给 `MessageList` 的 `tray` 子智能体按钮移至 `TopBar`，紧挨 `Todos` 与 `Jobs` 组成统一的顶栏状态胶囊区；
  - 为 `Todos`、`Subagents`、`Jobs` 定义统一的顶栏胶囊样式类（如 `.topbar-pill` 与 `[aria-expanded="true"]` 激活态，以及待审批强调态），保持紧凑且在窄屏下可优雅压缩；
  - `Subagents` 点击逻辑改为切换开关：当前右侧面板已是 `subagents` 时关闭，否则打开并定位到上次选中或首个子智能体；
  - `MessageList` 移除底部 `tray` 区域，底部只保留滚动回底按钮。
- **替代方案**：把 `Todos` 也改成右侧面板。放弃原因：`Todos` 在顶栏下方展开可与代码 diff/工作区栏同时查看，用户已确认保留现有 `Todos` 内联下拉交互。

### 4. 用户气泡底部异常空白根因修复与方案 A 微调
- **根因**：`projection.ts` 始终为每条 `user` 消息输出 `images: []`（工具项同理），`message-list.tsx` 使用 `{images && <ImageGallery images={images} />}`，空数组为真值，导致 `ImageGallery` 在纯文本用户气泡内渲染了 `<div className="my-2 flex flex-wrap gap-2"></div>`。由于 `display: flex` 创建独立格式化上下文，空容器的 `margin-top: 8px` 与 `margin-bottom: 8px` 不折叠，直接在气泡底部平白多出 `16px` 空白。
- **方案**：
  - `ImageGallery` 入口增加 `if (images.length === 0) return null;`，同时在 `message-list.tsx` 仅当 `images && images.length > 0` 时渲染；
  - 将 `ImageGallery` 外边距改为 `mt-2 first:mt-0`（取消底部 `mb-2`），确保无论纯文本、仅图片还是图文混排，用户气泡的上下内边距均对称；
  - `.bubble-user` 与 `.chat-bubble` 采用方案 A 微调：
    - 宽度：移动端 `max-width: 85%`，`sm`（`40rem`）及以上 `max-width: min(68%, 36rem)`；
    - 内边距与圆角：`px-3.5 py-2`，`border-radius: 1rem`、`border-bottom-right-radius: 0.375rem`；
    - 色彩与层次：`background-image: linear-gradient(135deg, var(--color-sakura-50) 0%, var(--color-sakura-100) 100%)`、`border: 1px solid var(--color-sakura-200)`、`box-shadow: var(--shadow-soft)`、`color: var(--color-sakura-900)`（在三套主题下继续满足 WCAG AA）；
    - `.bubble-assistant` 保持原样不动。

### 5. `ask_user` 与 `submit_plan` 结算后的界面清理
- **方案**：
  - 扩展 `client/lib/question-ui.ts`：
    - 新增 `settled: Readonly<Record<string, true>>`（按 `questionKey(sessionId, id, version)` 索引），提供 `markSettled(key)`（同时清理该 key 的 `drafts`、`fold`、`focus` 以及匹配该问题 id 的 `active`）与 `pruneSettled(sessionId, pendingKeys)`（当服务端推送的 `pending` 不再包含该 key 时回收内存）；
    - 提供 `filterPendingQuestions(sessionId, pending, settled)` 辅助函数，`QuestionDock` 与 `Composer` 共用它过滤待回答列表，彻底消除回答后 `Composer` 等待提示滞后残留的竞态；
    - 提供轻量 `clearSessionNotice` 信号（递增计数或事件），当用户在 `Composer` 成功提交新消息时通知当前会话清空本端回执条。
  - 在 `QuestionDock` 与 `PlanDock` 中将 `notice` 状态结构化为 `{ text: string; autoDismiss: boolean } | null`：
    - `mine === true` 时设为 `{ text, autoDismiss: true }`，`useEffect` 在 `3500ms` 后自动清空；
    - `mine === false`（跨端抢先或任务取消）设为 `{ text, autoDismiss: false }`，保留至用户点击关闭或切换会话；
    - 当新的未决问题 / 待批准计划到达，或用户发送新消息时，若当前是 `autoDismiss: true` 的旧回执则立即清除。
- **替代方案**：本端回答后完全不显示 `data-question-notice`。放弃原因：既有无障碍提示和 `question-card.test.tsx` 依赖提交后立即可见的确认反馈，短暂展示（`3.5s`）后自动消失既保留即时确认，又彻底解决长期残留问题。

## Risks / Trade-offs

- **[既有测试选择器变化]** → `workspace-sidebar.test.tsx` 通过按钮文案 `"子智能体 · 1 个 · 1 运行中"` 点击按钮，迁移到 `TopBar` 时保留相同文案（或明确同步测试），同时新增顶栏位置与开关切换断言；`question-card.test.tsx` 在提交后立即断言 `notice` 存在，自动消失采用 `3500ms` 定时器，既不破坏同步断言，也可通过 fake timers 覆盖自动消失行为。
- **[三套主题对比度回归]** → 方案 A 将用户气泡背景提浅至 `sakura-50 -> sakura-100`，需确认 `theme-contrast.test.ts` 对 `sakura-900` 在 `sakura-50` / `sakura-100` 上（含深色模式）均满足 ≥ 4.5:1 对比度。
- **[jsdom 环境边界]** → `ResizeHandle` 与键盘监听代码中避免直接使用未判空的全局 `instanceof Element`，统一采用节点属性安全检查，避免部分测试环境报错。
- **[窄屏顶栏拥挤]** → `TopBar` 新增 `Subagents` 按钮后，在 375px 窄屏上需确保按钮采用紧凑文案与 `shrink-0`，必要时通过 `max-sm` 隐藏冗长前缀并维持顶栏无横向溢出。
