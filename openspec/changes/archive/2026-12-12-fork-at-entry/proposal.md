# Proposal

## Why

会话分叉目前只能从**最新条目**复制：core 的 `forkConversation(id)` 把 `at` 固定为末尾（底层 `tx.forkConversation(id, at)` 早已支持任意条目），网关 `fork` 只接收会话 ID，Web 没有任何分叉入口，TUI 的 `/fork` 也只能做末尾分叉。用户无法从中途某条消息换个方向重来，也不能在回答不满意时“回到这条消息重新编辑”。同时会话名称只能由模型自动生成，不能手动修改，路线图第 2 项（ROADMAP #2）为此单独列了「分叉入口与手动重命名」。

pi-durable 没有就地回滚或截断历史的接口（head marker 只能裁掉前缀），所以“对话回溯”在持久模型里只能表达为「从某个历史点 fork 出新会话并切换过去，原会话完整保留」。本变更把这条路径做成一等能力：可选任意用户消息或助手回答作为分叉点，新会话回填被回退消息的原文，并在会话列表里标出分叉来源。文件级 Checkpoint（还原磁盘文件）是独立的后续变更，不在本次范围。

## What Changes

- **任意历史点分叉**：core 新增按锚点分叉的入口，保留现有末尾分叉行为。锚点有两种：
  - `before`：用户消息 X，新会话停在 X 之前，并返回 X 的原文（技能调用还原为 `/skill:<name> <args>` 形式，图片不恢复）用于回填输入框。
  - `after`：助手最终回答 E，新会话停在 E 之后，输入框为空。
- **分叉点校验**：服务端校验锚点必须是完整的轮次边界（用户输入条目，或不含未决工具调用的助手回答），不能切在 assistant 已发出 toolCall 而结果未写全的中间；非法锚点返回可识别错误（`FORK_POINT_INVALID:`）。第一条消息之前的分叉退化为已有的“空副本”分支（继承设置，自身首轮问答后命名）。
- **来源标记（平铺）**：分叉出的会话仍平铺在同一工作区列表中，按原有排序规则排列；会话目录条目新增字段 `forkedFrom: { sessionId, entryId }`（仅分叉产生的会话带有）（取自 pi-durable 已记录的 `ConversationRecord.parent`，无新存储，历史上做过的分叉也会带上标记），Web 与 TUI 在行内显示分叉标记，悬浮/详情显示“分叉自 <源会话名称>”。
- **手动重命名**：新增会话重命名（core、网关、Web、TUI）。手动标题持久保存并锁定，之后自动命名不得覆盖，已在运行的命名任务落盘前也要让位；重命名不改变最近消息时间与排序。空标题被拒绝，标题清理控制字符并限长。
- **网关**：`neko.session-management` 新增方法 `forkAt`（锚点 + 条目 ID，返回会话摘要与回填草稿）与 `rename`；`SessionSummary` 新增可选 `forkedFrom`。这些改动会改变 Chord 契约指纹（绑定要求版本与整个契约结构一致），新旧客户端与网关无法互相绑定，所以按仓库惯例把应用协议升到 19；版本不一致由应用信息检查（契约未变）报告为既有的“不兼容，请升级并重启网关”，不做逐方法降级。
- **Web / Desktop**：用户气泡与助手最终回答的操作区新增“从这里分叉”；成功后切换到新会话，并把回填原文放入该会话的输入草稿；会话行菜单新增“重命名”；会话行显示分叉标记。
- **TUI**：新增 `/rewind`（列出可分叉的用户消息与助手回答，选择后分叉、切换并回填编辑器）与 `/rename <标题>`；`/fork` 保持末尾分叉；会话列表显示分叉标记。
- **回退界面的承诺边界**：对话回溯**只回退对话，不还原磁盘文件**，界面文案必须明示；文件级 Checkpoint 另行变更。
- 文档：`README`（中英）命令表、`AGENTS.md` 增加会话分叉与重命名约定，`docs/ROADMAP.md` 第 2 项更新勾选与说明；受保护术语加入 `/rewind`、`/rename`。

不在本次范围内：

- **文件级 Checkpoint 与磁盘还原**（影子 git 快照、`bash` 改动覆盖）：独立的第二个变更，需先做性能 spike。
- **就地回滚/截断会话历史**：pi-durable 不支持，且会破坏“原会话保留”的语义。
- **移动端分叉与重命名入口**：移动 API 按设计不提供会话分叉/归档，本次保持不变（重命名后的标题经会话目录自然同步到移动端）。
- **分叉树视图、会话折叠分组、恢复自动命名**：本次只做平铺 + 标记；清空标题以恢复自动命名不支持，空标题直接拒绝。

## Capabilities

### New Capabilities

- `session-fork`: 会话从任意历史点分叉与对话回溯——锚点语义、分叉点校验、回填草稿、分叉点之后状态的继承与隔离、分叉来源标记，以及“只回退对话”的边界。

### Modified Capabilities

- `session-naming`: 新增手动重命名与对自动命名的锁定，保证命名任务不覆盖手动标题、重命名不改变排序。
- `session-gateway`: 会话管理契约新增 `forkAt` 与 `rename`，会话目录条目新增可选 `forkedFrom`，应用协议升至 19。
- `web-ui`: 消息操作区分叉入口、会话重命名、会话行分叉标记与草稿回填。
- `terminal-ui`: `/rewind` 与 `/rename` 命令、会话列表分叉标记。

## Impact

- **core**：`runtime.ts`（`forkConversation` 抽出按锚点分叉的共享实现、新增 `forkConversationAt` 与 `renameConversation`、`NekoConversationInfo.forkedFrom`）、`session-metadata.ts`（`titleLocked`，命名任务与 `reconcile` 让位）、复用 `queued.ts` 的 `queuedUserInput` 还原回填文本；`session-display.ts` 可能新增分叉标记的纯展示助手。
- **gateway**：`contract.ts`（`NekoSessionManagement.forkAt` / `rename`、`SessionSummarySchema.forkedFrom`）、`server-services.ts`（经 `serialize` 串行化）、`application-version.ts`（`APPLICATION_PROTOCOL` 由 18 升到 19）及其测试与文档中的版本号；发版说明提示升级后需重启网关。
- **web**：`message-list.tsx`（用户气泡与回答的分叉操作）、`session-list.tsx`（重命名菜单与分叉标记）、`composer.tsx`（接收新会话回填草稿）、`gateway.ts` / `bootstrap.ts`（`forkAt` / `rename` 动作）、`zh.ts` / `en.ts` 字典与受保护术语测试。
- **tui**：`tui.ts`（`/rewind`、`/rename`）、新增分叉点选择器、`workspace.ts`（分叉标记）、`labels.ts`、`zh`/`en` 字典。
- **测试与文档**：core / gateway / web / tui 测试、`core-ui-strings.json`（新错误前缀）、`README.md` 与 `docs/README.zh-CN.md`、`AGENTS.md`、`docs/ROADMAP.md`。
