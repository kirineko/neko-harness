# Design

## Context

`packages/web` 同时服务浏览器 Web 端与 Electron 桌面端（主进程经 `neko-app://app` 托管同一份静态前端产物）。当前聊天区由 `packages/web/src/client/components/message-list.tsx` 渲染，输入数据为 `@neko-harness/core` 投影出的 `ChatView`（包含 `items: ChatItem[]`、`streaming: StreamingView | null`、`busy`、`status`、`approvals`、`questions`、`plan`、`subagents`），并同时被主会话页面（`chat-page.tsx`）与子智能体侧栏（`subagent-panel.tsx`）复用。

现有外观偏好由 `packages/web/src/client/lib/appearance.ts` 管理（`neko.appearance` 存 `localStorage`，跨标签页经 `storage` 事件同步，并与 `packages/web/index.html` 首屏脚本对拍），设计体系统一使用 `styles.css` 定义的三套主题 tokens（纸白 `light`、樱花 `sakura`、夜墨 `dark`）与 `prefers-reduced-motion` 逐项降级约束。参见 `proposal.md` 与 `specs/` 获取需求动机与契约边界。

## Goals / Non-Goals

**Goals:**
- 在不改动 `packages/core` 投影协议或网关接口的前提下，完全在 Web 前端实现可预测、纯函数式的 `light`（精简，默认）与 `raw`（完整）双视图切换。
- 保证过程胶囊的 React key 在 TTFT -> 流式思考/工具 -> 已提交 -> 收敛全生命周期内稳定，不丢失计时器与用户手动展开状态。
- 提供丰富的多维防假死动效活动卡（三套主题原生适配、WCAG AA 达标、`prefers-reduced-motion` 完整降级），并支持 20–30+ 步长任务的单行滑动窗口省略时间线。
- 保持计时器刷新隔离在叶子组件内，避免引起整个 `MessageList` 高频重渲染。

**Non-Goals:**
- 不修改 `packages/core/src/projection.ts`、会话持久化存储或任何网关/移动端/TUI 协议与界面。
- 不改变 `raw` 模式下已有卡片（`ThinkingBlock`、`ToolOrCodemodeCard`、`ComputerCard`、`SubagentCallCard` 等）的结构与交互语义。
- 不提供“不可展开的纯摘要视图”——`light` 模式下所有过程条目均保留原地展开与切回 `raw` 的完整入口。

## Decisions

### 1. 偏好存储归属：`neko.appearance` 扩展 `transcriptMode`

- **选择**：在 `packages/web/src/client/lib/appearance.ts` 的 `Appearance` 中新增 `transcriptMode: "light" | "raw"`（默认 `"light"`），并同步纳入 `ATTRIBUTES`（`data-transcript-mode`）与 `packages/web/index.html` 首屏脚本。
- **理由**：复用既有 `parseAppearance` 逐项非法值回落、`useAppearance`、`storage` 跨标签页同步、以及 `/settings/appearance`「恢复默认」能力，同时保持 `appearance.test.ts` 中“首屏脚本与 `ATTRIBUTES` 键名全量对拍”的不变式，避免特殊分支。
- **备选方案**：独立维护 `neko.transcriptMode` 存储键。放弃原因：会在 `/settings/appearance` 引入第二套 store 与恢复默认联动逻辑，增加状态同步复杂度。

### 2. 纯函数式精简视图投影（`packages/web/src/client/lib/transcript-view.ts`）

在 `mode === "raw"` 时直接走既有平铺渲染路径；在 `mode === "light"` 时，由纯函数 `buildLightTranscript(input)` 将 `items` + `streaming` + `busy` 转换为按时间序排列的 `TranscriptSegment[]`：

```text
TranscriptSegment =
  | { kind: "item"; item: ChatItem; stripThinking?: boolean }
  | { kind: "process"; key: string; entries: ProcessEntry[]; live: boolean; ... }
  | { kind: "tool-images"; key: string; images: ChatImage[] }
  | { kind: "streaming-answer"; text: string }
```

- **外露关键条目判定**：
  - `user`、`system`（含 `CompactionCard`、`SubagentReportCard`、`JobReportCard`、`SystemRow` 与 `planDecision`）、`tool`（`interaction?.kind === "ask_user" | "submit_plan"`）始终作为 `kind: "item"` 外露，并自然切分前后的过程分段，确保因果时间线不被打乱。
  - `assistant` 条目：
    - `stopReason === "toolUse"`：归入当前过程分段（非空 `thinking` 记思考步，非空 `text` 记过渡话术条目）。
    - `stopReason === "stop"` 或带 `text`/`note` 的 `length`/`aborted`/`error`：若其自身带有 `thinking`，先将该 `thinking` 归入紧邻其前的过程分段（不存在则新建单段思考胶囊），再将本 `assistant` 条目以 `stripThinking: true` 外露为纯净最终回答气泡（保留 `CopyButton` 与 `ForkButton` 锚点，即使 `bare` 也不丢分叉点）。
- **工具生成的非 CUA 图片外露**：
  - 当折叠过程内的某个非 `cua__*` 工具包含 `images.length > 0` 时，工具卡片本体仍留在过程分段内，同时将该工具产出的 `images` 聚合输出为紧随该过程胶囊之后的 `kind: "tool-images"` 段，使图片无需展开胶囊即可在主干直接查看；CUA 截图继续由 `ComputerCard` 在展开后展示。
- **稳定分段 Key（防闪烁与保状态）**：
  - 每个过程分段以所属轮次锚点（最近一条 `user` 的 `key`，无则 `"root"`）加该轮次内过程段序号命名为 `proc:${turnKey}:${segmentIndex}`。
  - 当轮次从 TTFT（`busy === true` 且尚未提交任何条目）演进到 `streaming` 再到多条已提交过程项并最终收敛时，分段 Key 保持恒定：React 不会卸载重建组件，耗时计时器不断档，用户手动展开集合 `expandedKeys: Set<string>` 也不会丢失。
- **流式最终回答与过渡话术衔接**：
  - 当 `streaming !== null` 且 `streaming.text.trim() !== ""` 且 `streaming.toolCalls.length === 0` 时，将已提交过程及本次 `streaming.thinking` 归入收敛态胶囊，并在其下方立即输出 `{ kind: "streaming-answer", text: streaming.text }` 实时流式渲染 Markdown。
  - 一旦同一步出现 `streaming.toolCalls.length > 0` 或提交为 `stopReason === "toolUse"`，投影自动回到进行中 `process` 段，将过渡话术收进过程条目。
- **等待交互语义判定**：
  - 若当前会话存在未决 `approvals`（`status === "pending"`）、未决 `questions.pending` 或 `plan.current.status === "pending"`，标记活动段 `activePhase = "waiting"`，放缓动效与视觉强度，避免与下方 `ApprovalInbox` / `QuestionDock` / `PlanDock` 争抢焦点。

### 3. 防假死进行中活动卡与长步骤滑动窗口时间线（`components/process-group-card.tsx`）

```text
+----------------------------------------------------------------------+
| [::before 2px 流动极光条: sakura <-> tianyi]                          |
| (●) 语义状态标题(shimmer)        [思考 N] [工具 M] [⚠ E]      12.4s   |
| -------------------------------------------------------------------- |
| 最近步骤动态轨道 (固定最多 3 行，新步骤淡入上推)                        |
| 思考流式尾部单行预览 (仅 streaming.thinking 活跃时显示，边缘渐隐)       |
| -------------------------------------------------------------------- |
| [+18 ⚠2] · ● ── ● ── × ── ● ── (◎)                 [ 展开完整过程 v ] |
+----------------------------------------------------------------------+
```

- **三套主题与对比度**：全部使用既有语义 tokens（`--color-sakura-*`、`--color-tianyi-*`、`--color-ink-*`、`--color-surface`），文字统一落在 700–900 档，底色落在 50–100 / `surface` 档，同时以图标/形态 + 色彩双重编码（满足 WCAG AA 与色弱可读性）。
- **计时器渲染隔离**：独立 `<ElapsedTimer />` 叶子组件维护 250ms 刷新间隔与 `tabular-nums` 格式显示，不触发 `MessageList` 重渲染；当过程完成时直接汇总各已完成步骤耗时或冻结最终耗时。
- **长步骤滑动窗口算法（`sliceStepTimeline`）**：
  - 纯函数 `sliceStepTimeline(steps, maxVisible)` 返回 `{ omittedCount, omittedErrors, visibleSteps }`：
    - 当 `steps.length <= maxVisible`：`omittedCount = 0`，全量展示。
    - 当 `steps.length > maxVisible`：保留尾部 `maxVisible` 步（始终包含当前活跃步），统计前 `steps.length - maxVisible` 步的 `omittedCount` 与 `omittedErrors`。
  - 容器通过 `ResizeObserver`（不可用时按默认上限 `8` 回落）自适应计算 `maxVisible`（宽容器 `>= 520px` 取 `10`–`12`，中容器 `360–519px` 取 `7`–`8`，窄屏或子智能体侧栏 `< 360px` 取 `5`），外层 `flex-nowrap overflow-hidden` 严格禁止折行或横向溢出。
- **手动展开与收敛优先级**：
  - `MessageList` 按当前 `sessionId` 维护 `expandedGroups: Set<string>`（切换 `sessionId` 时清空）。
  - 只要某分段 Key 在 `expandedGroups` 中，无论其处于进行中、追加新步骤还是最终收敛完成，均保持展开渲染完整原始条目，直到用户手动收起。
- **减弱动态效果降级**：
  - 所有新增关键帧（顶边流光、雷达脉冲、文字扫光、轨道滑入、活跃圆点呼吸）均仅动 `opacity`/`transform`/`background-position`，并在 `styles.css` 末尾 `@media (prefers-reduced-motion: reduce)` 中逐项关闭动画与过渡。

### 4. 顶栏切换入口与子智能体一致性

- **顶栏切换**：在 `TopBar` 右侧功能区增加紧凑模式切换控件（桌面端双段切换「精简 / 完整」，窄屏 `<= 48rem` 收束为单按钮循环切换胶囊并保留图标与当前模式标签/`aria-label`），直接读写 `appearanceStore()`。
- **外观设置页**：`AppearancePanel` 在「主题」与「聊天排版」之间新增「聊天视图」单选组（复用既有 `ChipGroup` 键盘与 `aria` 语义），重置按钮联动还原为 `light`。
- **子智能体侧栏**：`MessageList` 内部直接订阅 `useAppearance().transcriptMode`（并允许测试通过可选 prop 显式指定），因此 `SubagentPanel` 自动跟随全局模式，同时保持 `focusEntry`（定位 `user` 锚点）、`onLoadEarlier`（向上补齐历史）与轮次分隔完全兼容。

## Risks / Trade-offs

- **[既有测试默认假设变更]** 默认模式切换为 `light` 后，部分直接断言 `MessageList` 或 `SubagentPanel` 初始 DOM 中可见中间工具卡/思考块的既有单测会受影响 → 缓解：在实施前逐一盘点 `packages/web/test/` 中挂载 `MessageList`/`SubagentPanel`/`TopBar`/`AppearancePanel` 的 12 个测试文件，面向原始平铺能力的测试显式切为 `raw` 或点击展开胶囊，同时新增覆盖 `light` 默认行为的专项测试。
- **[高频流式思考导致的文本截取开销]** `streaming.thinking` 长文本每次增量更新若做全文正则切分会有额外开销 → 缓解：仅截取 `thinking.slice(-400)` 取最后一条非空行做预览，复杂度保持 $O(1)$。
- **[顶栏 375px 窄屏拥挤]** 顶栏右侧已有连接点、待办、子智能体、后台任务、打开工作区、工作区面板与导出按钮 → 缓解：窄屏下视图切换收为紧凑单按钮并在 375px 宽度下做无溢出与无重叠验证。
- **[过渡话术短暂显现后回流]** 选项 A 在 `streaming.text` 出现且无工具调用时即时吐字，若该步随后发起工具调用会回流进活动卡 → 缓解：这是最终回答零延迟体验的刻意权衡，通过稳定分段 Key 与平滑过渡将视觉跳动降到最低。
