# Proposal

## Why

Web 端存在两处明显的交互与视觉缺陷：第一，待办列表（`TodoPanel`）每条待办左侧的状态胶囊继承了 `text-xs` 的 `1.4` 行高并叠加 `py-0.5` 与 `mt-0.5`，导致胶囊高度（约 `22.8px`）大于右侧单行正文（`19.5px`）且整体偏下错位；第二，`ask_user` 新问题到达时，`composerEngaged` 将“空输入框持有焦点”误判为“用户正在输入”，而用户按 Enter 发完消息或回答完上一题后焦点仍留在空输入框中，导致新问题在绝大多数正常对话流程中默认折叠、无法自动展开选项。

## What Changes

- 收紧 Web 待办列表面板（`TodoPanel`）每条待办的状态胶囊排版：保持全站 `text-xs` 字号阶梯，移除 `mt-0.5`，改用 `leading-none` 与紧凑内边距/图标尺寸，使状态胶囊高度低于右侧单行正文且与正文首行垂直居中对齐，同时保留 `items-start` 兼容多行长待办。
- 修正 Web 问答停靠区（`QuestionDock`）自动展开时的“正在输入”判定（`composerEngaged`）：仅在当前会话聊天输入框存在非空文本草稿、待发附件或正在输入法组字（IME composition）时视为用户正在编辑并折叠显示提示条；空输入框即使持有焦点，新问题也自动展开展示问题与选项，同时继续保持不抢焦点。
- 补充对应单元测试，覆盖待办胶囊布局类和“空输入框留焦自动展开 / 有草稿或组字期间保持折叠 / 连续问答第二题自动展开”等场景。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `user-questions`: 细化 Web 端新问题自动展开的触发边界，明确空输入框持有焦点不阻止自动展开（且不抢焦点），仅在存在未发送草稿、附件或 IME 组字、或其他审批/弹窗占据注意力时折叠为提示条。
- `web-ui`: 补充 Web 待办列表条目状态胶囊的紧凑视觉与首行对齐要求，确保胶囊高度不超过正文单行并与首行文字垂直居中对齐。

## Impact

- Affected code:
  - `packages/web/src/client/components/todo-panel.tsx`
  - `packages/web/src/client/components/composer.tsx`
  - `packages/web/src/client/components/question-card.tsx`（核对交互与不抢焦点语义）
- Affected tests:
  - `packages/web/test/todo-panel.test.tsx`
  - `packages/web/test/question-card.test.tsx`
- No gateway protocol, core runtime, TUI, or mobile changes.
