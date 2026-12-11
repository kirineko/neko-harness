# Design

## Context

动机与范围见 proposal.md。与实现相关的现状：

- `runtime.ts` 的 `forkConversation(id)` 已经调用 `tx.forkConversation(id, at, …)`，只是把 `at` 固定为最新条目；按 `maxEntryId: at` 过滤委派（delegation）引用的逻辑也已写好。`at === undefined` 走“空副本”分支（`createConversation` 加复制 codemode 模式与权限档位）。
- pi-durable 没有就地回滚或截断历史的接口，回溯只能表达为 fork + 切换。`rewindable` 且 `fork: "asOf"` 的文档（`app.neko.todos` / `plan` / `codemode` / `session-permissions` / `nested-changes`）在分叉点自动取当时的值；`fork: "initial"` 的文档（`jobs`、`question(s)`、`approvals`、`delegations`、`session-metadata`、`activity` 等）不继承，由 fork 代码按需手工补（现有的委派引用与会话名称）。用量不随分叉复制。
- `ConversationRecord.parent = { conversationId, at }` 已记录分叉来源，历史上的分叉同样带有。条目 id 是全库递增的，同一会话内不连续。
- 会话目录来自 `listConversations()`（`NekoConversationInfo`）与网关 `list()` 映射（`SessionSummarySchema`）；元数据（标题、命名状态）在 `app.neko.session-metadata` 文档里，自动命名是 `session-metadata.ts` 的 `app.neko.name` 任务，由 `reconcile` 在首轮回答后置 `naming = "pending"` 并创建。
- `ChatItem` 的 user / assistant 项的 `id` 就是条目 id；排队撤回的原文还原已有一套逻辑（`queued.ts` 的 `queuedUserInput`，技能还原为 `/skill:<name> <args>`，默认图片提示不计入文本）。
- Chord 绑定要求契约版本与指纹（整个契约结构：成员、参数与结果 schema）一致；实测给 `NekoSessionManagement` 加方法或给 `SessionSummarySchema` 加可选字段，都会改变相关契约指纹，新客户端连旧网关得到 `contract_mismatch` 或一直等待绑定。所以仓库在 Chord v2 之后的惯例是每次改契约都升 `APPLICATION_PROTOCOL`（9、10、12、15、16、17、18），版本不一致由契约未变的 `NekoApplicationInfo` 先行检查并报告为 `ApplicationProtocolError`。

## Goals / Non-Goals

**Goals:**

- 分叉点解析与校验是一个纯函数，规则只写一处，可脱离存储单测；Web 与 TUI 用同一份谓词决定哪些条目显示入口，服务端仍独立校验。
- 末尾分叉与按锚点分叉共享同一条提交路径，行为差异只有 `at`、回填文本与名称继承条件。
- 重命名与自动命名的竞态在同一个事务里消解，不靠时序。
- 契约变更按既有惯例升 `APPLICATION_PROTOCOL` 到 19，版本不一致走既有的应用信息检查，不引入逐方法的降级探测。

**Non-Goals:**

- 不做文件还原、就地回滚、分叉树视图与折叠、恢复自动命名；不动移动端与 Mobile API。
- 不改 pi-durable 的分叉语义，也不为分叉后的新会话补算用量或后台任务。

## Decisions

### D1：分叉点解析是纯函数 `resolveForkPoint`

新增 `packages/core/src/fork-point.ts`（不依赖存储）：输入锚点（`{ kind: "before" | "after", entryId }`）与源会话截至锚点的条目序列，输出 `{ at: number | undefined, restored?: { text: string; images: number } }`，或抛 `FORK_POINT_INVALID:`。runtime 在提交事务内用 `tx.scanEntries({ conversationId, maxEntryId: entryId }, 100, cursor)` 取这段条目，再交给它判定。

- 锚点存在性：序列首项（最新）的 id 必须等于 `entryId`，否则（不存在、属于别的会话）→ 无效。
- `before`：锚点必须是 `NekoInput` 条目，`model[0].role === "user"`，且 `data` 无 `jobReport` / `planDecision` / `subagentRoundId`。`at` 取序列里锚点的**上一条**条目 id（条目 id 不连续，不能用 `entryId - 1`）；没有上一条，或上一条之前没有任何用户输入条目，则 `at = undefined`，走空副本分支。
- `after`：锚点必须是 `pi.assistant` 条目且 `stopReason === "stop"`；`at = entryId`。被中断（`aborted`）、出错（`error`）、`length` 与 `toolUse` 的回答都不能作锚点。
- 完整性：统计 `at` 及之前所有 `stopReason === "toolUse"` 的助手条目里的 toolCall id，对照同范围的 `pi.tool-result` 条目，存在未配对的 call → 无效。只看 `toolUse`：被中断的回答里的 toolCall 本来就不会执行（投影也标“Not run”），不能让它挡住之后所有消息的分叉。

**为什么拒绝而不是后退到最近的完整边界：** 后退会让用户看到的内容与自己点击的位置不一致，回填文本也就对不上；入口本来就只在合法条目上显示，服务端拒绝只是兜底（旧缓存、并发变化）。

**备选：** 在 core 之外由客户端算 `at`。放弃：客户端只看得到投影，看不到工具结果配对，也不可信。

### D2：`forkConversation` 与 `forkConversationAt` 共享提交路径

把 `forkConversation` 的主体抽成内部 `forkAtPoint(id, point)`，`point` 是 `resolveForkPoint` 的结果。`forkConversation(id)` 以“最新条目”为 `at`、不回填；新增公开方法：

```ts
forkConversationAt(id, anchor: { kind: "before" | "after"; entryId: number }):
  Promise<{ session: NekoSession; restored?: { text: string; images: number } }>
```

- 解析与创建在同一个 `harness.commit` 里完成，所以“校验通过的分叉点”与“被复制的历史”是同一份快照，源会话正在运行也不影响。
- 委派引用继承沿用现有的 `maxEntryId: at` 过滤；`at === undefined` 时不继承。子 agent 在各轮之间共用一个会话，所以引用要冻结在“分叉点仍调用过的最后一轮”的末尾：源会话里该子 agent 若有后续轮次（其调用不在保留历史内），`historyThrough` 取该后续轮次 `inputEntryId` 之前的最后一条条目，`historyUsage` 取该轮的 `usageStart`；没有后续轮次时取子 agent 当前最新条目与用量；排队中被取消、输入从未写入的轮次（没有 `inputEntryId`）既不产生条目也不标记起点，查找后续轮次时跳过它们。源会话本身已是分叉、引用带有 `historyThrough` 时只会被收紧（取较小值），不会放宽。
- 现有的“按 at 取 asOf 文档”不需要代码：todos、plan（含待批准状态，`plan.test.ts` 已钉住）、codemode、权限、nested-changes 由 pi-durable 在分叉点取值。`at === undefined` 分支沿用现有“复制源当前的 codemode 与权限”的写法。
- `registerWorkspace(…, false)`、`metadata.initialize`、`touchConversation` 保持不变。`child.configure`：锚点分叉且 `at` 有值时只设 `cwd`，模型与思考强度已随 `forkConversation` 按分叉点取值，不能再用源会话当前的值覆盖（源会话在分叉点之后可能切换过模型）；末尾分叉与空副本没有可继承的分叉点，沿用 `{ model, thinkingLevel, cwd }` 取源会话当前值。

### D3：回填文本复用排队撤回的还原逻辑

把 `queued.ts` 里“由 content + `InputData` 还原文本、图片数、技能”的部分抽成 `userInputDraft(content, data)`，`queuedUserInput` 与 `resolveForkPoint` 共用。技能还原为 `/skill:<name> <args>`，默认图片提示不计入，图片只计数（`images`）不恢复。这样“撤回”与“回溯”对同一条消息给出同一份文本。

### D4：名称继承以“保留历史里有用户输入”为条件

现有代码只要 `at !== undefined` 就继承名称并置 `naming = "ready"`。按锚点后 `at` 可能落在第一条用户消息之前，所以条件改为：`resolveForkPoint` 返回的 `at` 之前至少有一条用户输入（D1 已把没有的情况归并成 `at = undefined`）。名称取源会话的 `title || firstPromptPreview`（含手动标题）；`titleLocked` 一并复制。空副本沿用现状：占位名，首轮问答后自动命名。

### D5：手动标题用 `titleLocked`，由同一事务里的读后写保证让位

`SessionMetadata` 新增可选 `titleLocked?: boolean`（缺省 = 未锁，旧文档无需迁移）。

- `renameConversation(id, title)`：校验（`normalizeManualTitle`：去控制字符、折叠空白，**不截断**，清理后为空或超过 80 个字符 → `RENAME_INVALID:`）；拒绝子 agent 会话；一次提交写 `title` 与 `titleLocked = true`。不碰 `lastMessageAt`、`status`、`ActivityDoc`（不调用 `touchConversation`），所以排序不变；文档变化经已有的 `onCommits` → `#notify()` 推送目录更新，无需新通道。
- `reconcile`：本该写 `naming = "pending"` 时，若 `titleLocked` 则写 `"ready"`（仍记录 `firstRequest` / `prompt` / `firstPromptPreview`，搜索与占位显示不受影响），不创建命名任务。
- 命名任务：`generate` 阶段开始处读到 `titleLocked` 就直接以 `"ready"` 终止，不发请求；请求已发出的，在结果提交的同一个事务里读 `titleLocked`，为真则丢弃标题、仍合并 `namingUsage`、置 `"ready"`。重命名不去中止任务：中止会丢掉飞行中请求的用量，且事务内读后写已经足够。
- 沿用 `SessionMetadataDoc` 的 `fork: "initial"`，分叉时手工复制 `title` 与 `titleLocked`（D4）。

**备选：** 重命名时把 `naming` 直接置 `"ready"`。放弃：`reconcile` 里记录首问摘要的分支以 `naming === "waiting"` 为条件，会丢掉 `firstPromptPreview`。

### D6：分叉来源来自 `ConversationRecord.parent`

`NekoConversationInfo` 新增可选 `forkedFrom?: { sessionId: string; entryId: number }`，`listConversations()` 从记录的 `parent` 读取（`entryId = parent.at`，即最后一条被保留的条目；`before` 分叉时它是被回退消息的上一条）。网关 `list()` 原样映射，`SessionSummarySchema` 加 `opt(obj({ sessionId: text, entryId: integer }, { open: true }))`。源会话名称由客户端在目录里按 `sessionId` 查（`session-display.ts` 新增 `forkSource(session, all)` 纯助手），找不到（已归档）就只显示标记。不新增存储，也不在服务端拼名称。

### D7：网关契约与应用协议

`NekoSessionManagement` 新增两个方法，`fork` 不变：

```ts
forkAt: method(
  obj({ sessionId: text, anchor: oneOf(["before", "after"]), entryId: integer }),
  obj({ session: SessionSummarySchema, draft: opt(text), imagesDropped: integer }, { open: true }),
)
rename: method(obj({ sessionId: text, title: text }), SessionSummarySchema)
```

- 服务端在 `server-services.ts` 里经 `serialize` 串行化；先用 `runtime.getConversation` 把未知或已归档会话映射为 `gone`（与 `attach` 一致），`FORK_POINT_INVALID:` / `RENAME_INVALID:` 作为带前缀的普通错误原样透传（与 `WORKSPACE_BUSY:` 同路径）。`forkAt` 之后用现有 `summary(id)` 取返回摘要。
- 客户端直接调用 `client.management.forkAt` / `rename`，没有逐方法探测：协议版本不同的两端在握手后的应用信息检查处互相拒绝，通过检查就意味着契约一致。
- `APPLICATION_PROTOCOL` 升到 19（`application-version.ts`）：契约指纹变了，旧客户端与旧网关互相绑定不上。发版说明提示升级后重启网关。移动端使用独立的 Mobile API（版本不变），网关进程内的移动适配器与网关同契约，不受影响。

**备选：** 把新方法与 `forkedFrom` 放进一个新增的独立契约以保持 18。放弃：多一个契约与状态流，客户端还要自己合并目录与来源，偏离仓库惯例；用户已选定升协议。

### D7a：共享的锚点谓词

`packages/core/src/fork-anchor.ts`（浏览器安全纯模块，子路径导出 `@neko-harness/core/fork-anchor`）：`forkAnchorOf(item: ChatItem)` 对主会话投影里的项返回 `{ kind, entryId } | undefined`：`user` 项（无 `subagentRoundId`）→ `before`；`assistant` 项且 `stopReason === "stop"` → `after`（与服务端一致，不额外要求有正文）；其余（`tool`、`system`、任务回报、计划决定）→ `undefined`。Web 与 TUI 都用它，服务端不依赖它。

### D8：Web

- `message-list.tsx`：在用户气泡与助手最终回答的操作区（现有 `CopyButton` 旁）加分叉按钮，`forkAnchorOf` 决定是否渲染；桌面端悬停或聚焦显示，触屏常驻；`aria-label`/`title` 含对象类型与“只回退对话，不还原磁盘文件”。子 agent 只读历史视图不传回调，不显示。
- `GatewayConnection.forkSessionAt(sessionId, anchor)` 走 `#operate`（与 `createSession` 一样有 epoch 与重复提交防护）：`management.forkAt` → `#assert(epoch)` → 通过事件回调把 `draft` 交给 composer → `#attach(新会话)`。草稿必须在 attach 完成之前写入，避免首帧闪空。因为 `lib` 不依赖 `components`，草稿写入由 `bootstrap.ts` 注入的回调完成；`composer.tsx` 导出 `seedComposerDraft(sessionId, text)`（写模块级 `drafts` 并通知监听者）与一次性聚焦请求。含图片时用 notice 提示“图片未恢复”。
- 重命名：`session-list.tsx` 行菜单加“重命名”，对话框复用现有对话框原语（归档确认所用的那套），预填当前名称，Enter 确认 / Esc 取消、提交中锁定、错误在框内显示、取消后焦点回到触发按钮；`GatewayConnection.renameSession` 同样走 `#operate`，但**不**切换会话。
- 标记：行内小图标（新增到 `app-icons.tsx`）加悬停说明，不改变 `byVisited` 排序，窄屏用现有的截断规则保证不溢出。文案进 `zh.ts` / `en.ts`，`/rewind` 等不适用，但“只回退对话，不还原磁盘文件”两种语言都要有。

### D9：TUI

- `/rewind`：新增 `rewind-ui.ts`（与其他 `*-ui.ts` 同风格），用统一选择面板，条目来自当前已加载并自动补齐的转录，经 `forkAnchorOf` 过滤、最新在前，每行“类型 + 单行预览”，面板标题或脚注固定带“只回退对话，不还原磁盘文件”。较早记录还在补齐时显示 Loading，补齐完成后刷新。确认后调用 `managementClient.forkAt` → `switchSession` → 若有 `draft` 就写入编辑器（`/rewind` 命令执行时编辑器已被清空，回填不会覆盖用户草稿）。重复触发沿用选择面板的“至多一个面板、过期结果不夺焦点”规则，确认期间用现有的 `#sessionOperation` 防重入。
- `/rename <标题>`：命令名之后的整段文字是标题；缺省显示用法与当前标题。
- `workspace.ts` 的 `sessionPickerItems` 给带 `forkedFrom` 的会话加标记字形与详情“分叉自 …”；窄屏沿用“标题、相对时间、当前标记优先”的收缩顺序。
- `labels.ts` 的命令表、`/help`、中英文字典与受保护术语（`/rewind`、`/rename`）同步。

### D10：文案与文档

新增前缀常量进入 `core-ui-strings.json`（`FORK_POINT_INVALID:`、`RENAME_INVALID:`）并在 Web `core-text` 映射；`README`（中英）命令表、`AGENTS.md` 增加“会话分叉与重命名”约定段、`docs/ROADMAP.md` 第 2 项更新说明。

## Risks / Trade-offs

- [`before` 的上一条条目在工具轮中间（并行工具调用、引导消息插入）] → D1 的完整性检查对每个 `toolUse` 回答的 call 配对，不依赖“上一条一定完整”；测试覆盖并行工具、引导插入与中断回答。
- [`before` 之前没有用户输入却有 `pi.reset` 等条目] → 归并成空副本，不继承名称；测试覆盖。
- [asOf 文档与 agent 配置在分叉点不一致] → 已有的 `syncAgent` 在受理输入前对账；增加“在 plan / codemode / 权限变化之前的历史点分叉”的用例。
- [重命名与命名任务竞态] → D5 在同一事务内读写 `titleLocked`，不依赖时序；测试用可控 faux provider 让请求挂起、重命名、再放行。
- [旧网关新客户端、新网关旧客户端] → 应用协议 19 使两者在应用信息检查处互相拒绝（既有行为，现有协议版本测试覆盖）。降级到旧版本后，旧命名任务不认 `titleLocked`，可能覆盖手动标题，属可接受的回退代价（会话数据本身不受损）。
- [Web 草稿在分叉成功后被后到的恢复逻辑覆盖（升级草稿恢复）] → 只在新会话的 `drafts` 条目为空时写入，并有单测。
- [`forkedFrom` 在源会话归档后指向不可见会话] → 客户端查不到就只显示标记，不报错；测试覆盖。

## Migration Plan

- 无数据迁移：`titleLocked` 与 `forkedFrom` 都是可选的、从已有数据派生或缺省为假；既有会话与历史分叉立即得到标记。
- 新旧版本互不兼容：客户端与网关需同时升级，升级后重启网关；不一致时由既有的 `incompatible` 提示引导。
- 回退：删除两个方法与字段即可；已写入的 `titleLocked` 被旧代码忽略。
