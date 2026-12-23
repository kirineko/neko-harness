---
title: Pi 运行时与网关约定
type: reference
audience: [A2, A3]
runs: no
verified_on: 2026-12-13
sources:
  - packages/core/src/runtime.ts
  - packages/core/src/conversation-follow.ts
  - packages/core/src/subagents.ts
  - packages/gateway/src/contract.ts
  - packages/gateway/src/client-session.ts
---

# Pi 运行时与网关约定

以锁定的 Pi 发布包类型与行为为准。`reference/` 的上游主分支可能包含未发布改动。升级时同时检查[存储迁移与回退](session-storage.md)。

## Durable 事务与存储

- **打开**：一个存储只允许一个 Harness。`openNodeSqliteStorage(path)` 自动建父目录；测试可用 `MemoryStorage`。`ConversationId` 是带品牌的数字，未知 ID 返回 `undefined`。根 ID 1 不一定是当前默认会话。
- **文档**：`defineDoc` / `defineDocFamily` 必须显式设 `checkpointWhen: () => false`。分叉时区分 `asOf`（锚点状态）与 `initial`（初始状态）。
- **受理**：`conversation.submit(draft, context)` 后用 `submission.wait(context)` 等待；同一 `requestId` 跨重启幂等。已有事务中用 `conversation.admit(tx, draft)`，必须在任何表写入之前调用，文档读写不受此限。
- **信号**：`tx.signal` 算表写。先读完 `tx.task`、`tx.entry`、`tx.submissionByRequest` 等，再用 `Promise.all` 同步发起多次投递，避免 `ReadAfterWrite`。
- **目录与用量**：事务内 `tx.scanConversations`；会话用量读 `harness.snapshot(UsageDoc, conversationId, context)`，整体用量读 `harness.usage(context)`。归档与物理清理不是同一操作。
- **失败**：孤立读取的 `StorageRequestError` 只影响该请求；提交内存储错误会终止 Harness。检查 `closed` 与 watch 的 `kind: "failed"`，不要重试 `StorageRejected`。

## 任务、工具与恢复

| 场景 | 约定 |
| --- | --- |
| 跨阶段定时 | `runtime.sleepUntil(until, checkpoint, ctx)`；阶段内短等待才用不落盘的 `setTimer` 与 `runtime.signal` |
| 外部信号 | 工具返回 `{ kind: "sleep", signals }`，`beforeTool` 则为 `{ sleep: { signals } }`。仅 `kind === "value"` 可读信号值 |
| 子任务 | `{ kind: "wait", on, policy, checkpoint }`。子 agent 轮次等 `SubmissionSettled`，配额等槽位信号，不轮询 |
| 停放 | `sleeping` 与 `waiting` 都不占 invocation，投影为运行中。包装器原样透传 `ToolPark`，勿将停放当成功 |
| 工具结果 | `output` 给模型，`structuredOutput` 给程序，`details` 给 UI；消息仍用 `content`。同名 `registry.install` 不打断正在执行的调用 |
| 崩溃 | 连续中断到 `restartLimit` 后结束，不再停放。正常关闭不计数。模拟崩溃参考 `crash-loop.test.ts`，勿改真实库 |

## 视图与模型上下文

- `Conversation.watch()` 只含最近一段条目。完整历史用 `followConversation` / `NekoSession.follow()` 补齐缺口；模型上下文用 `Conversation.context()`。`contextTokens` 从最近一次 `pi.compaction` / `pi.reset` 起算。
- 监听器先判 `call.kind === "value"`，再读 `value`、`ops`、`retired`。文档退役不结束 watch。`onCommits` 只见落盘数据；实时回答与工具进度看 watch。
- 空闲判 `run === undefined`。`pi.live.runFailure` 到下次运行才清除；`continueRun()` 提交 `{ type: "continue" }`。新增原因同步 `run-failure.ts`、`core-ui-strings.json` 与三端字典。
- `conversation.configure` 从下一次请求生效。压缩设置按 UI 保存值 > 配置文件 > 上游默认解析；`createCompactionPolicy` 按每个模型自己的窗口换算 `reserveTokens`，不按已启用服务筛选。`ContextPruner` 仅替换模型上下文中的旧工具结果，不改原条目、投影或统计。
- 压缩后的恢复块由 `neko-task-context` 的 `beforeRequest` 接在摘要消息原文本段末尾，只存在于当次请求，不落库。按摘要消息的时间戳和正文定位对应的 `pi.compaction`（不能直接取最新条目，请求截止点之后可能又压缩过）；内容只取压缩头之前的用户原话和压缩条目时点的 `PlanDoc` / `TodosDoc`，两次压缩之间逐字不变以保住提示缓存。上限为 16000 字符与模型窗口 10% 的较小值；子 agent 会话不附加。
- `Harness.open` 的 `identity` 与 Pi 保持一致，升级时核对 `request-identity.test.ts`。原生 `read` 遇不支持图片的模型时保留提示文本，附件校验不得放宽。

## Chord 与网关

- **Schema**：统一用 `@earendil-works/pi-schema`。方法入参顶层用封闭 `obj(p)`，返回载荷和状态用 `obj(p, { open: true })`。`opt` 只作对象属性；复用字段先声明属性对象。模型工具字符串枚举用 pi-ai `StringEnum`，其余用 `oneOf`；`oneOf` 只生成不带 `type` 的 `{ enum }`，Kimi 等服务商会拒绝（报 `type is not defined`），所以工具参数里不要用它，`subagent-schema.test.ts` 守护。校验用 `compile(schema).check`。
- **契约**：`remote` 平铺声明，`params` 只含必填原语。避开保留成员 `state`、`release`、`retry`、`granted`；无参方法不传 `null`。服务端统一 `defineFacet` + `host.load`，资源经 `self.open` 管理。
- **调用**：`Context`、`BACKGROUND_CONTEXT`、`withAbortSignal` 从 `@earendil-works/chord/context` 导入。`wrapClientRef` 默认使用本 host 的 root；需取消时用 `host.root(fn, withAbortSignal(signal, BACKGROUND_CONTEXT))`，勿跨 host 传 ctx。
- **连接**：用 `createClientHost(link)` 启动链路。`host.get` 等首个快照；`host.hold` 立即返回引用，等 `live` 后使用。订阅复用 `watch.ts` 的 `subscribeState` / `subscribeNative`。跨包用 `isChordError`，`gone` 的业务码放 `details.reason`。
- **兼容性**：区分 Chord 链路版本、`packages/core/src/application-version.ts` 的 `APPLICATION_PROTOCOL` 和[移动 API](../mobile/api-v1.md)。校验 `serverId`；协议不兼容不重试。Unix 与 WebSocket 都传二进制并双向限制 `MAX_LINK_BYTES`，WebSocket 不接受压缩帧。
- **可选扩展**：`ChatView.queued`、`jobs`、`todos` 等列表缺省表示不支持，空列表表示支持但无内容。前端在 `client-session.ts` 用相应的 `*Client` 探测方法，不仅凭版本推断。破坏性变更需同步客户端、网关与重启提示。

### 子智能体后台轮次

旧委派省略 mode 时保持前台等待，显式 default 跟随设置。后台轮次以派发工具 ID 去重，运行、审批和配额判活使用会话所属的 runnerId。父工具返回后 runner 仍可恢复。跨任务 wait 用持久信号，不能直接 join 其他工具拥有的任务。等待消费与自动回报共享轮次标记，报告输入按轮去重。正常回答结束保留后台工作，显式停止或归档取消全部活动轮，单轮停止核对身份，已发生的修改不回滚。活动 Coder 阻止切入规划模式。

回报投递：同一事务内按结束时间（再按 taskId）排序，先唤醒仍存活的 waiter，再把所有未通知的后台终态轮次合并成一个 followUp 输入（requestId `subagent-report:<首个 taskId>`），其 `InputData.subagentReport` 为 `SubagentReport[]`。`report_progress` 用 `whenBusy: "steer"`，steer 输入要等父工具调用返回才会被读到，所以任何一条汇报（进展或阻塞）都会在同一事务内把该轮的 waiter 记入 `interrupted`，让停放的 `wait` 提前结束；不这样做，汇报会被压到所有被等待轮次结束之后。汇报先于 `wait` 登记到达时没有 waiter 可记，`wait` 登记时改查父会话里 `progress:<id>` 的提交是否仍为 queued，是则同样立即返回。直接交付（`wait`/`result`）已结束轮次时，如果它的 followUp 还排着队，用 `harness.abortSubmission` 撤销，同批未交付的轮次清掉 `notified` 后由协调器以带后缀的 requestId 重新回报。`abort()` 里的 `stopBackground` 先清空各轮 `waiting`/`interrupted`，取消期间停放的 `wait` 不会醒来。`ChatItem` 的 system 项带 `subagentReport`，`text` 仍是纯文本形式。该字段随 `APPLICATION_PROTOCOL` 21 引入，旧输入的 `subagentReport: true` 仍投影为纯文本系统项。`send` 给运行中子智能体的指令是子会话 `pi.inbox` 里带 `subagentRoundId` 的 steer 输入；子智能体视图的 `queued` 会列出它们（`ChatView.queued` 的字段不变，父会话视图永远不含这类输入），读入后转为对话里的用户项。
