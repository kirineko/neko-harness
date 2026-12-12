# Tasks

## 1. CopyButton 对齐属性与样式

- [x] 1.1 在 `packages/web/src/client/components/copy-button.tsx` 为 `CopyButton` 新增 `align?: "start" | "end"`（默认 `"start"`），在 `.copy-row` 上输出 `data-align`，DOM 顺序（复制按钮、`extra`、`<output>`）与 `aria-live` 语义保持不变；运行 `pnpm --filter @neko-harness/web run check:client` 类型检查通过（对齐属性的行为由 2.1 的测试覆盖）
- [x] 1.2 在 `packages/web/src/client/styles.css` 增加 `.copy-row[data-align="end"] .copy-status { order: -1; }`，只作用于靠右对齐的操作行；运行 `pnpm test packages/web/test/theme-contrast.test.ts packages/web/test/layout-tokens.test.ts` 确认样式改动未破坏既有对拍测试

## 2. 用户消息接入

- [x] 2.1 在 `packages/web/src/client/components/message-list.tsx` 的 `UserRow` 两个分支（`/skill:` 调用卡片与普通气泡）给 `CopyButton` 传 `align="end"`，`AssistantRow` 与 `packages/web/src/client/components/mobile-pairing.tsx` 保持不动；在 `packages/web/test/fork-entry-ui.test.tsx` 补充断言：用户消息与 `/skill:` 用户消息的操作行 `data-align="end"`，助手消息的操作行不是 `end`；运行 `pnpm test packages/web/test/fork-entry-ui.test.tsx` 通过

## 3. 真实浏览器验证与整体检查

- [x] 3.1 启动 `pnpm neko web`，在带用户消息的会话中用 agent-browser 或 playwright-cli 测量用户消息操作行：点击复制前、提示出现时、提示消失后，复制按钮与分叉按钮的 `getBoundingClientRect()` 的 `left` / `right` 完全一致；覆盖 zh 与 en、复制成功与失败（让 `navigator.clipboard.writeText` 拒绝并让备用复制返回失败来模拟）、窄屏（提示完整可见且无横向滚动）；确认助手消息操作行的表现与改动前一致；把测量结果记在变更讨论或 PR 描述里（实际用 vite 临时页面渲染真实 `CopyButton`、`ForkButton` 与真实 `styles.css` 在 Chrome 里测量，未启动完整应用，临时页面已删除）
- [x] 3.2 运行 `pnpm test packages/web` 与 `pnpm check`，确认测试与 Biome、类型检查全部通过且无新增告警

## Workflow follow-up

- 实现并验证后，用 `openspec archive` 归档该变更，使 `web-ui` 的「Web 气泡复制」要求合入主 spec。
