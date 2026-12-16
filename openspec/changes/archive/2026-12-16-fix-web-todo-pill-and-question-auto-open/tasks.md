# Tasks

## 1. Web 待办状态胶囊紧凑对齐

- [x] 1.1 更新 `packages/web/src/client/components/todo-panel.tsx` 中每条待办的状态胶囊样式：保留 `li` 的 `items-start` 与全站 `text-xs` 字号阶梯，移除 `mt-0.5`，改为 `mt-px`、`leading-none`、`px-1.5 py-0.5` 与 `size={11}` 图标，使胶囊高度收敛在正文首行内并与首行垂直居中对齐；通过 `pnpm test packages/web/test/todo-panel.test.tsx` 验证现有断言全部通过。
- [x] 1.2 在 `packages/web/test/todo-panel.test.tsx` 补充状态胶囊紧凑与首行对齐布局断言（校验 `leading-none`、`mt-px`、不含 `mt-0.5`、行容器保持 `items-start`），运行 `pnpm test packages/web/test/todo-panel.test.tsx` 确认通过。

## 2. Web 问题卡片自动展开判定修正

- [x] 2.1 更新 `packages/web/src/client/components/composer.tsx`：按会话维护输入法组字状态（`onCompositionStart` 标记，`onCompositionEnd`、`onBlur` 及卸载/切换会话 cleanup 清除），将 `composerEngaged(sessionId)` 改为仅在存在非空文本草稿、待发附件或处于 IME 组字期间返回 `true`，移除单纯因空输入框持有焦点而返回 `true` 的判断；核对 `packages/web/src/client/components/question-card.tsx` 自动展开时不移动焦点；运行 `pnpm test packages/web/test/question-card.test.tsx` 确认通过。
- [x] 2.2 在 `packages/web/test/question-card.test.tsx` 补充回归测试：覆盖（a）焦点停留在空聊天输入框时新问题自动展开且焦点仍留在输入框不被抢走、（b）回答上一题交回焦点到空输入框后下一题自动展开、（c）IME 组字期间新问题保持折叠提示条、（d）有非空草稿或附件时保持折叠提示条；运行 `pnpm test packages/web/test/question-card.test.tsx` 确认全部通过。

## 3. 综合验证

- [x] 3.1 运行 `pnpm check` 与 `pnpm test packages/web/test/todo-panel.test.tsx packages/web/test/question-card.test.tsx packages/web/test/chat-page-interactions.test.tsx`，确认类型检查、Biome 规范检查与相关交互测试全部通过。
