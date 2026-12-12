# Design

## Context

动机与目标见 `proposal.md`；行为要求见 `specs/web-ui/spec.md`。作用域仅 `packages/web` 的前端。

现状：
- `CopyButton`（`client/components/copy-button.tsx`）渲染 `<span class="copy-row" data-state>`，依次是复制按钮、可选的 `extra`（分叉按钮）与 `<output class="copy-status" aria-live="polite">`；`.copy-row` 是 `display: flex; gap: 4px`，宽度由内容决定。
- `UserRow` 的容器是 `.chat-row … flex flex-col items-end`（操作行靠右贴齐），`AssistantRow` 是 `items-start`。普通气泡与 `/skill:` 调用两个分支都渲染 `<CopyButton text extra={fork} />`。
- 状态文字平时是空的，出现时才有宽度，但空 `<output>` 仍是 flex 项，其与前一项之间的 `gap` 常驻。
- `CopyButton` 另一处调用在 `mobile-pairing.tsx`，只有复制按钮，没有 `extra`。

## Goals / Non-Goals

**Goals:**
- 用户消息操作行里，状态文字出现与消失时，复制按钮与分叉按钮的位置不变。
- 助手消息操作行与 `mobile-pairing` 的行为与布局保持原样。
- 不引入新文案、不改变 aria-live 语义与 DOM 顺序。

**Non-Goals:**
- 不改动分叉的确认、防抖或重复提交保护（已有，见「Web 分叉后的切换与草稿回填」）。
- 不改动复制逻辑、`writeClipboard` 降级链、状态持续时间（1.5 秒）与图标切换。
- 不涉及 TUI 与移动端。

## Decisions

### 1. 用 CSS `order` 把状态文字排到按钮左侧

靠右对齐时右边缘是固定锚点，行只能向左生长。把状态文字视觉上放在最左，则状态出现只会向左多占空间，复制与分叉按钮相对右边缘的偏移不变。实现是 `.copy-row[data-align="end"] .copy-status { order: -1 }`，DOM 顺序不变。

- **替代方案 A：状态文字绝对定位。** 行宽恒定，更彻底，但要处理 `white-space`、溢出与窄屏下是否盖住别的元素，样式面更大。放弃。
- **替代方案 B：`flex-direction: row-reverse`。** 会把按钮的视觉顺序反成「分叉、复制」，与 Tab 顺序（DOM 顺序）不一致，且改变了现有布局。放弃。
- **替代方案 C：为状态预留固定宽度。** 宽度随语言与失败文案变化，需要硬编码上限。放弃。
- **替代方案 D：去掉可见文字，只换图标。** 与「全部失败时 MUST 显示可见的失败提示」冲突。放弃。

### 2. 对齐方向由 `CopyButton` 的显式属性决定

`CopyButton` 新增 `align?: "start" | "end"`（默认 `"start"`），写到 `.copy-row` 的 `data-align`。`UserRow` 的两个分支传 `align="end"`。

- **替代方案：** 在 CSS 里按父级的 Tailwind 工具类（`.items-end`）匹配。放弃：样式依赖布局工具类的偶然命名，改行布局就会悄悄失效。
- 默认 `start` 让助手消息与 `mobile-pairing` 零改动。`start` 时不输出 `data-align` 或输出 `start` 都可以，样式只匹配 `end`。

### 3. 无障碍与焦点顺序保持不变

`order` 只影响视觉顺序。可聚焦元素只有两个按钮，视觉顺序（复制、分叉）与 DOM / Tab 顺序一致；`<output>` 的位置在 DOM 里仍是最后一项，读屏读到的内容不变。

### 4. 验证方式

jsdom 不做布局，漂移在单测里测不到，所以只加一条接线测试（`fork-entry-ui.test.tsx`：用户消息两个分支的操作行是 `end`，助手消息不是），不单独测复制状态文案与计时（既有逻辑，本变更未改）。位置稳定性靠真实浏览器验证：点击复制，对比点击前、提示出现时、提示消失后两个按钮的 `getBoundingClientRect().left/right`，覆盖 zh / en 与成功 / 失败（失败可通过让 `navigator.clipboard.writeText` 拒绝并让备用复制返回失败来模拟），再各测一次窄屏。

## Risks / Trade-offs

- **[空闲态按钮整体右移 4px]** 现状里空的状态文字在行尾占一个 `gap`，用户消息的按钮没有贴齐气泡右缘；状态文字移到左侧后，这个空隙跑到按钮左侧，空闲态按钮会贴齐右缘。→ 视为预期的小副作用，验证时确认视觉可接受。
- **[窄屏下状态文字换行或溢出]** 状态文字向左长，窄屏下可用宽度更紧。→ 操作行宽度为气泡列宽，按钮约 68px，加上最长的「Copy failed」仍远小于最窄列宽；验证时覆盖窄屏，若出现换行再给状态文字加 `white-space: nowrap`。
- **[RTL 布局]** 当前产品没有 RTL 界面，`order` 方案按 LTR 设计。→ 无需处理，不列入验证。
