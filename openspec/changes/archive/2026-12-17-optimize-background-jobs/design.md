# Design

## Context

`neko-harness` 的后台任务由四层协同完成：
- **核心引擎**（`packages/core/src/jobs.ts`、`job-engine.ts`）：`JobsDoc`（`app.neko.jobs`）以会话为作用域持久化任务元数据与 64 KiB 终态尾部；`JobRegistry` 维护运行中进程句柄与内存 `OutputBuffer`；`app.neko.job-runner`（`abandonOnRestart: true`）通过 `env.exec` 执行命令；`app.neko.job-reporter` 以 `requestId: "job-report:<jobId>"` 幂等回投完成回报。
- **子代理与权限**（`packages/core/src/subagents.ts`、`tool-approvals.ts`、`runtime.ts`）：coder 子代理通过 `JobsDoc` 与父会话共享 `maxRunning: 4` 配额；`subagents.ts` 在轮次退出时无条件调用 `cleanup -> jobs.stopRound()`；`tool-approvals.ts` 按 `action === "start"` 评估权限并计算 `canonicalDigest`。
- **网关与协议**（`packages/gateway/src/contract.ts`、`session-host.ts`、`client-session.ts`）：`ChatView.jobs` 广播摘要，`jobOutput` / `jobStop` / `takeOverJob` 提供按需读写与控制，`jobsClient` 通过能力探测兼容旧网关。
- **前端**（`packages/web/src/client/components/{job-panel,subagent-panel}.tsx`、`packages/tui/src/jobs-ui.ts`）：按 1s 轮询 `jobOutput`，本地维护 `JobTail`。

动机与需求范围见 `proposal.md` 与各能力增量规格。

## Goals / Non-Goals

**Goals:**
- 修复 coder 后台服务移交的时序断裂，使正常交付的服务可无竞态交接给父会话，同时保持异常/取消时清理不留孤儿进程。
- 让 `job` 工具具备语义等待（`waitFor` / `waitExit`）、可配置启动窗口与 `cwd`、以及可检索的有界磁盘日志，显著降低模型轮询轮次与上下文开销。
- 消除 `stop()` 超时误报、coder 汇报竞态与多任务完成回报风暴。
- 以完全向后兼容的方式升级网关与双端前端：通过 `jobOutput` 长轮询降低延迟与请求量，修复错误停摆与 `SubagentPanel` 全量拉取，补齐实用观测与重跑交互。

**Non-Goals:**
- 不修改锁版上游 `@earendil-works/pi-durable/tools` 的 `bash` 工具，不做 `bash` 自动转后台。
- 不改变「进程不跨网关重启存活、重启不自动重跑命令」的安全边界（用户点击重跑属于显式手动触发新任务）。
- 不把完整日志塞入 `JobsDoc` 或 transcript；`JobsDoc` 仍仅存 64 KiB 尾部摘要。
- 不为移动端新增独立 `job` 面板或修改移动端协议（移动端当前未消费 `jobs`）。

## Decisions

### 1. Coder `handoff` 显式移交而非结束宽限期
- **选择**：在 `JobRecord` 中增加可选 `handoff?: boolean`（`job start` 参数，仅 coder 生效；主会话忽略或报错）。`subagents.ts` 的 `cleanup(parentId, roundId, reason)` 区分**正常交付**（`"completed"`）与**失败/取消**（`"failed" | "aborted"`）：
  - 正常交付时：`JobManager.finishRound(io, id, round, "completed")` 在同一事务内把 `roundId === round && status === "running" && handoff === true` 的任务删除 `roundId` 与 `handoff`（平滑归属主会话），对其余未标记任务继续调用 `stop(..., "archive", ...)`。
  - 失败或取消时：`finishRound(..., "failed" | "aborted")` 保持清理该轮全部运行中任务（含 `handoff`），避免失败轮次残留失控进程。
  - 保留原有父会话运行中显式 `takeover(jobId, roundId)`，并在工具 schema 补全 `roundId` 与 `jobId` 的参数描述。
- **替代方案**：给 coder 结束设置 N 秒宽限期等父会话读完报告后 `takeover`。该方案需要额外计时器与孤儿恢复状态机，且无法覆盖父会话忙时排队导致的延迟，复杂度远高于显式 `handoff`。

### 2. 有界完整日志落盘（`JobLogStore`）与内存 `OutputBuffer` 分工
- **选择**：新增 `packages/core/src/job-logs.ts`（`JobLogStore`），按 `<logDir>/<conversationId>/<jobId>.log` 追加写入有界日志（`JOB_LIMITS.logFileBytes = 4 * 1024 * 1024`，即 4 MiB）：
  - `runtime.ts` 将 `logDir` 指向 `jobLogsDirForStorage(storagePath)`（内存存储测试自动隔离在 `memMcpDir`，不污染用户工作区）；未传入 `logDir` 时优雅退化为纯内存 `OutputBuffer`。
  - 运行中按批追加，下一批会使日志文件超过 6 MiB 时原子替换为最近 4 MiB 以内的尾部。终态执行 `finalize()`，将文件裁剪到 4 MiB 以内。上限按单个日志文件计算，原子替换期间会另有临时文件。
  - 未裁剪文件为 UTF-8 文本。裁剪时将 0xff 标记和 8 字节大端起始偏移与尾部一起原子写入，文件上限包含这 9 字节。过滤读取按内存快照的结束偏移截取日志，重启后按起始偏移加有效载荷字节数恢复累计偏移。
  - 生命周期绑定：在 `settleJob` 裁剪超出 `keepTerminal` 的旧终态任务时删除对应日志文件；归档时保留日志以支持 `restoreConversation` 无损恢复，在存储管理 `purgeClosedStore` 提交成功后删除对应会话（含子对话与根重置）的日志目录，并在 `vacuumClosedStore` 兜底清扫孤儿日志目录。
  - 内存 `OutputBuffer` 保留 64 KiB / 1000 行作为热路径与 `JobsDoc` 持久尾部的来源，同时缓存最新 trim 后的字符串与 UTF-8 字节视图（仅在 `append` 变更时失效），消除无新输出时的重复编码。
- **替代方案**：单纯把内存 `OutputBuffer` 调大到数 MiB。若同时有多个会话与 4 个高输出任务会持续占驻网关堆内存，且仍无法持久化到 `JobsDoc`。

### 3. `job output` 语义等待（`waitFor` / `waitExit`）与过滤（`tailLines` / `pattern`）
- **选择**：
  - `waitFor`：接受字符串，优先按合法正则解析（可选大小写不敏感默认区分，非法正则给出明确参数错误），匹配 `since` 之后（或本次读取范围）的新增输出。当带 `waitSeconds > 0` 且当前输出尚未满足 `waitFor`（或 `waitExit: true` 且任务仍在运行）时，循环等待 `Promise.race([entry.exited, entry.buffer.next(signal), delay(remaining, signal)])`，直到条件满足、任务终态或总等待时间耗尽。
  - `pattern` 与 `tailLines`：对最终返回文本按行过滤（若同时指定，先过滤 `pattern` 再取最后 `tailLines` 行）；当请求无 `since` 且带 `pattern` 或 `tailLines` 时，若存在落盘日志 `JobLogStore`，直接在落盘日志范围内检索以覆盖超过 64 KiB 的早期报错；单次工具返回仍受 `JOB_LIMITS.readBytes`（64 KiB）保护，防止撑爆模型上下文。
  - `job start` 新增可选 `waitSeconds`（`0` 到 `JOB_LIMITS.maxWaitSeconds`，默认沿用 `startWindowMs / 1000` 即 2 秒）：为 `0` 时立即可返回不空等；大于 `0` 时在窗口内等待早退并在窗口结束时关闭早退静默标记。

### 4. `cwd` 参数解析与审批一致性
- **选择**：新增公共辅助函数 `resolveJobCwd(rawCwd: unknown, baseCwd: string): string`（位于 `jobs.ts`）：
  - 未传 `cwd` 时返回 `baseCwd`；
  - 传入非空字符串时，相对路径按 `path.resolve(baseCwd, rawCwd)` 解析，绝对路径按 `path.resolve(rawCwd)` 解析；空串或非字符串报参数错误；
  - `tool-approvals.ts` 评估 `job start` 与 `job-engine.ts` 执行 `job start` 共用同一解析函数，确保审批预览的 `cwd`、`canonicalDigest` 以及越界风险判断与实际子进程启动目录完全一致；执行前校验目录存在且为目录。

### 5. `stop` 超时反馈、配额明细与回报收敛
- **`stop` 超时**：`JobManager.stop()` 返回结构化结果或保留标志，若 `Promise.race([entry.exited, delay(10_000)])` 命中超时且任务未达终态，工具文本明确回报「已发送终止信号但进程树 10 秒内尚未退出，仍在终止中」，避免返回误导性的 `running`。
- **配额超限明细**：`start()` 拒绝超限启动时，把当前运行中任务的 `jobId`、标题（及可选 `roundId`）拼接到错误信息中，让模型无需额外调用 `list` 即可决定停止哪一个。
- **Coder 汇报竞态修复**：`createReporter` 投递给 coder 时，不再因 `LiveDoc.run === undefined` 直接静默丢弃；只要 `DelegationsDoc` 中该 `round` 仍为 `activeRound(current)`，改用 `whenBusy: "steer", whenIdle: "queue"`（或先检查 round 活跃性后以 `steer`/排队投递，并在 round 已结束时拒绝），避免 step 间隙丢报，同时绝不唤醒已结束的空闲子代理身份。
- **主会话回报合并（coalescing）**：在 `JobManager` 侧为主会话待汇报队列引入轻量短窗口合并（例如 `reportCoalesceMs`，默认 300ms，测试可配置为 0）：同一主会话在极短窗口内连续结算的多个终态任务合并为一条 `job-reporter` 投递（保留全部 `jobId` 的幂等键与各自的摘要块，或逐条记录仍满足「每 job 至多汇报一次」且在 Web `JobReportCard` 可按多条渲染）。为保证 `JobReportCard` 与 `NekoInput.jobReport` 向后兼容：单任务时保持原有 `jobReport` 字段不变；多任务合并时在 `jobReport` 中附带可选 `items` 数组，旧客户端回退显示首条与完整文本，新客户端展示合并卡片。

### 6. 网关长轮询（`waitMs`）与显式重跑（`jobRestart`）
- **`jobOutput` 长轮询**：
  - `contract.ts`：`jobOutput` 入参新增 `waitMs: opt(int({ minimum: 0, maximum: 25000 }))`。
  - `JobManager.readOutput(io, id, jobId, since, wait)`：当 `wait.ms > 0`、任务为 `running`、且当前从 `since` 读取不到新输出（`!output.text && !output.truncated`）时，挂起在 `Promise.race([entry.exited, entry.buffer.next(signal), delay(wait.ms, signal)])` 上，有新输出或状态变化时立即返回（可挂接会话关闭/请求取消的 `AbortSignal`）。
  - 旧网关兼容：`jobsClient` 仅在调用方传入 `waitMs` 时附加该字段；旧网关若因未知字段或不支持而报错（或 `open: true` 忽略），客户端在首次不支持时自动降级回普通轮询。
- **`jobRestart` RPC**：
  - `contract.ts` 新增 `jobRestart: method(obj({ jobId: text }), JobSummarySchema)`。
  - `JobManager.restart(io, conversationId, jobId, context)`：查找当前会话中已处于终态（`exited` / `failed` / `stopped` / `lost`）的既有记录，沿用其 `command`、`title`、`cwd`、`timeoutSeconds`，作为主会话新任务启动（分配新 `jobId`，遵守 `maxRunning` 上限，不经模型审批流——与用户点击 `jobStop` 同属显式用户动作）。
  - 运行中任务或不存在的 `jobId` 直接拒绝。

### 7. 前端轮询恢复、增量拉取与交互补齐
- **长轮询 + 指数退避重试**（Web `JobPanel`、Web `SubagentPanel` `JobRow`、TUI `JobDetail`）：
  - 首次读取不带 `waitMs` 立即拿首屏；运行中后续读取带 `waitMs: 20_000`（使用 `AbortController` 在关闭/切换任务/切换会话时中止在途请求）。
  - 遇到请求失败时显示错误横幅，并按指数退避（1s → 2s → 4s → 最大 10s）自动重连，同时提供显式「重试」按钮/快捷键，成功后自动清除错误并恢复正常流式刷新。
- **Web `SubagentPanel` `JobRow`**：改为持有 `JobTail` 实例并传 `since: tail.offset` 增量读取，彻底消除每秒全量重传 64 KiB。
- **Web `JobPanel` 交互**：
  - 列表与详情头部显示 `roundId` 归属标签；运行中的 coder 任务提供一键「接管（Takeover）」按钮（复用 `appActions.roundAction(sessionId, roundId, { jobId })`）；
  - 详情头部增加「复制输出」按钮（复制当前缓冲区纯文本，给出已复制反馈）与轻量本地过滤输入框（按关键词实时过滤显示行，不改动原始 `JobTail`）；
  - 已终止/`lost` 任务提供「重新运行」按钮（调用 `jobRestart`，创建成功后自动选中新生成的 `jobId`；连接旧网关不支持时隐藏或优雅提示）。
- **TUI `JobDetail`**：保留 `/jobs` 既有键位，新增 `R` 重试（出错时）与终态/`lost` 任务 `R` 重新运行（按 Enter 确认，与 `confirmStop` 风格一致）。

## Risks / Trade-offs

- **[长轮询占用连接并发槽位]** → 单个 `JobPanel` / `JobDetail` 同时仅观察一个选中任务，且 `waitMs` 上限 25s；组件卸载、切换任务或会话关闭时立即中止请求；服务端挂接 `ctx.abortSignal` 防止泄漏等待器。
- **[磁盘日志 I/O 与空间增长]** → 单任务运行期日志文件上限 6 MiB，终态上限 4 MiB，仅保留最近 20 个终态任务，归档保留，彻底删除时清理；写入失败时记录诊断并降级到内存 `OutputBuffer`，绝不阻塞或杀死子进程。
- **[多任务回报合并影响既有单测或卡片解析]** → 合并窗口可配置且默认很短（300ms），单任务场景输出格式与 `NekoInput.jobReport` 结构与现状 100% 保持一致，避免破坏既有测试和历史回放。
- **[旧网关兼容 `waitMs` / `jobRestart`]** → `contract.ts` 新增字段均为 `opt(...)` 且已有 schema 均为 `{ open: true }`；客户端对 `jobRestart` 与 `waitMs` 做能力/错误降级，保证新客户端连旧网关照常运行。
- **[`job start` 新增 `cwd` 的越界风险]** → 在 `tool-approvals.ts` 与 `job-engine.ts` 共用 `resolveJobCwd`，将目标 `cwd` 纳入审批预览与 `canonicalDigest`，确保用户审批看到的目录就是实际执行目录。
