# Tasks

## 1. 模糊匹配、光标解析与排序引擎

- [x] 1.1 新增 `packages/web/src/client/lib/command-fuzzy.ts`，实现大小写不敏感的多信号模糊匹配器（支持精确、前缀、词边界/缩写、子序列最优对齐、描述受限连续子串与命中下标输出），并编写 `packages/web/test/command-fuzzy.test.ts` 验证各类命中、防散落与单字母描述防噪音用例通过 `pnpm test packages/web/test/command-fuzzy.test.ts`
- [x] 1.2 重构 `packages/web/src/client/lib/command-suggestions.ts`（并视需联动 `lib/permission-ui.ts`），接入分层排序、`/skill:` 剥离裸名优先与命名空间限定、`/permission` 档位模糊匹配、`action: "complete" | "chain" | "execute"` 标记、浏览态分组与搜索态平铺切换，以及 `commandQueryAt` / `replaceCommandToken` 光标局部替换逻辑，同时保持 `isCommandQuery` / `isCommandMenuQuery` 兼容；更新 `packages/web/test/command-suggestions.test.ts` 与 `packages/web/test/permissions-ui.test.tsx` 并运行通过

## 2. 本地最近使用（MRU）存储

- [x] 2.1 新增 `packages/web/src/client/lib/command-history.ts`，实现基于 `localStorage` 键 `neko.commandHistory` 的 MRU 存储（仅存命令/技能 key、上限 20 条、跨标签 `storage` 同步、损坏/禁用存储静默降级），编写 `packages/web/test/command-history.test.ts` 覆盖读写、去重截断、隐私边界与存储异常降级并运行通过
- [x] 2.2 将 MRU 排序加权与浏览态「最近使用」去重分组接入 `command-suggestions.ts`，并在 `docs/dev/clients.md` 的 Web 偏好表格中登记 `neko.commandHistory`；在 `packages/web/test/command-suggestions.test.ts` 中补充空查询置顶与同层加权不越级精确命中的断言并运行通过

## 3. 国际化与统一弹层增强

- [x] 3.1 在 `packages/web/src/client/lib/i18n/zh.ts` 与 `en.ts` 中同步新增分组标题（最近使用 / 命令 / 技能）、工具栏弹层搜索框占位符与提示文案，确保受保护术语与双语键一致，运行 `pnpm test packages/web/test/i18n`（或对应字典/硬编码扫描测试）验证无缺失键与硬编码文案
- [x] 3.2 扩展 `packages/web/src/client/components/composer-suggestions.tsx`，支持可选 `labelMatches` / `descriptionMatches` 语义 token 高亮、`role="presentation"` 分组标题及可选内嵌搜索框（含键盘事件透传与焦点隔离），保持与 `@` 文件补全样式和宽度对齐；补充组件渲染/无障碍测试与主题对比度检查（`theme-contrast.test.ts`）并运行通过

## 4. Composer 集成：SWR 缓存、光标替换、IME 与键盘交互

- [x] 4.1 更新 `packages/web/src/client/components/composer.tsx`，落地会话级 SWR 技能缓存（会话就绪预热 + 每次打开静默刷新 + 按 `key` 稳定保持高亮项 + 首次加载未完成时防止抢按 Enter 误提交）与双模式开关（`"slash"` / `"button"`）
- [x] 4.2 在 `composer.tsx` 中接入 `commandQueryAt` / `replaceCommandToken` 光标局部替换（保留 Undo 栈与后续参数）、工具栏 `...` 按钮内嵌搜索与草稿前置插入/替换、`ArrowUp`/`ArrowDown` 循环、`PageUp`/`PageDown` 与 `Ctrl+N`/`Ctrl+P` 跳转（不劫持 `Home`/`End`）、`Tab` 仅补全 vs `Enter`/点击终态直达（保留 `"button"` 模式下的非命令草稿）、`onCompositionStart` 保持菜单可见，以及命令确认/提交时写入 MRU
- [x] 4.3 新增或扩展 `packages/web/test/composer-slash-commands.test.tsx`，覆盖光标局部替换、工具栏内嵌搜索前置插入、`Enter` 终态直达 vs `Tab` 补全、循环与翻页导航、SWR 静默刷新不闪烁与保选中、中文 IME 组字不关菜单等端到端交互测试并运行通过

## 5. 全量集成验证

- [x] 5.1 运行 `pnpm check` 与 `pnpm test packages/web`，确认 Biome、TypeScript（含客户端与测试配置）、对比度、i18n 与全部 Web 单元测试通过，且 `git diff` 仅包含预期改动无锁文件或无关变更
