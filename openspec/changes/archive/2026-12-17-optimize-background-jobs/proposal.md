# Proposal

## Why

当前后台任务（`job`）的基础生命周期虽然稳健，但在真实多轮开发和子代理协作中暴露出五类明显短板：coder 子代理在轮次结束时会立即终止未接管任务，与提示词中「在最终报告里列出需要保留的 job」存在结构性时序矛盾；`output` 仅支持按字节唤醒且缺少等待条件、日志过滤与落盘，导致长构建早期报错丢失、模型被迫高频轮询；`start` 缺少 `cwd` 与启动等待窗口控制，`stop` 超时与多任务完成汇报存在竞态或噪声；Web/TUI 均采用 1 秒盲轮询且在出错后永久停摆，`SubagentPanel` 甚至未传 `since` 每秒全量拉取。本次变更系统性地补齐上述工具、运行时、网关与前端缺口。

## What Changes

- **Coder 任务交接闭环**：`job start` 新增可选 `handoff: boolean`（仅 coder 生效），被标记的任务在 coder 轮次**正常完成**时不被 `stopRound` 终止，而是自动移交至父会话继续运行并由父会话接收后续回报（轮次失败、被取消或异常中止时依然清理）；保留父会话运行中显式 `takeover`，并补齐参数 schema 描述。
- **语义等待与输出过滤**：
  - `job output` 新增可选 `waitFor`（等待匹配正则/文本）、`waitExit`（等待任务进入终态）、`tailLines`（限制返回尾部行数）与 `pattern`（按行过滤正则/文本），避免模型因启动 banner 过早唤醒或将大块噪声日志塞入上下文。
  - `job start` 新增可选 `cwd`（支持相对会话目录或绝对路径，同步纳入权限审批预览与 digest 校验）和可选 `waitSeconds`（覆盖默认 2 秒启动窗口，允许 0 秒立即返回或延长等待就绪）。
- **有界完整日志落盘与缓存优化**：保留 `JobsDoc` 中 64 KiB 尾部摘要不膨胀文档，同时为每个任务在运行时数据目录落盘有界完整日志文件（单任务运行期文件上限 6 MiB，终态上限 4 MiB，归档保留，随 `keepTerminal` 裁剪与会话彻底删除自动清理）；`output` 在支持 `pattern` / 历史尾部读取时可检索落盘日志；优化 `OutputBuffer` 读取路径避免无变更时重复 UTF-8 编码。
- **运行期稳定性与汇报降噪**：
  - `stop()` 等待进程树退出超时（10 秒）时显式返回「仍在终止中」提示而非误报 `running`；
  - 触达 `maxRunning` 上限时，错误信息附带当前运行中的 job 列表以便模型一步决策；
  - 修复 `job-reporter` 投递给 coder 时在 step 间隙因 `whenIdle: "reject"` 静默丢报的竞态；主会话短时间窗口内连续结束的多个任务回报合并投递，避免多轮唤醒风暴。
- **网关长轮询与重跑接口（向后兼容）**：
  - `jobOutput` RPC 新增可选 `waitMs` 长轮询参数（复用 `OutputBuffer.next()`，静默时降低请求频次、有新输出时近实时返回）；
  - 新增可选 `jobRestart` RPC，允许用户对已终止或因网关重启变为 `lost` 的已有任务显式重跑（生成新 `jobId`，遵守并发上限与会话归属校验，不开放任意命令输入）；所有扩展均保持与旧网关/旧客户端的向后兼容。
- **Web 与 TUI 观测与交互增强**：
  - Web `JobPanel`、Web `SubagentPanel` 与 TUI `JobDetail` 改用长轮询 + 指数退避自动重试与手动重试入口，修复瞬时错误导致永久停止刷新的缺陷；
  - Web `SubagentPanel` 里的 `JobRow` 改用 `since` 偏移与 `JobTail` 增量拉取，消除每秒全量 64 KiB 传输；
  - Web `JobPanel` 新增 `roundId` 归属标记、一键 `takeover`、输出复制、本地日志筛选以及对已终止/`lost` 任务的重跑按钮；TUI `JobDetail` 同步支持错误恢复与终态/`lost` 重跑快捷键；同步更新 `zh`/`en` 国际化文案与 `docs/dev/tools.md`。
- **范围外**：不修改锁版上游 `@earendil-works/pi-durable/tools` 的 `bash` 工具，不做 `bash` 自动转后台。

## Capabilities

### New Capabilities
<!-- 本次变更聚焦于增强既有后台任务链路，不引入新的独立能力域。 -->

### Modified Capabilities
- `background-jobs`: 扩展 `job` 工具参数（`cwd`、`waitSeconds`、`handoff`、`waitFor`、`waitExit`、`tailLines`、`pattern`）、有界磁盘日志留存与清理、coder 正常交付自动移交、停止超时反馈、配额超限明细、coder 汇报竞态修复与主会话多任务回报合并。
- `session-gateway`: `jobOutput` 增加可选 `waitMs` 长轮询参数；新增可选 `jobRestart` RPC 供客户端显式重跑已终止或 `lost` 的既有任务，并维持向后兼容。
- `tool-approvals`: `job start` 的可选 `cwd` 规范化后纳入审批预览、摘要与 `canonicalDigest` 校验。
- `prompt-context`: 更新 `TOOL_GUIDELINES.job` 与 coder 规则，使其与新增参数及 `handoff` 移交机制一致。
- `web-ui`: `JobPanel` 与 `SubagentPanel` 改用长轮询与错误自动恢复、增量输出读取，补充 `roundId` 标记、接管、复制、筛选与终态/`lost` 重跑（仍禁止任意新命令启动入口）。
- `terminal-ui`: TUI `JobDetail` 改用长轮询与错误自动恢复，补充终态/`lost` 重跑快捷键（仍禁止任意新命令启动入口）。

## Impact

- **Core** (`packages/core`): `jobs.ts`、`job-engine.ts`、`job-logs.ts`（新增有界日志存储）、`subagents.ts`、`tool-approvals.ts`、`runtime.ts`、`prompt/prompt.ts` 及对应单元测试。
- **Gateway** (`packages/gateway`): `contract.ts`、`session-host.ts`、`client-session.ts` 及网关测试（含向后兼容校验）。
- **Web** (`packages/web`): `job-panel.tsx`、`subagent-panel.tsx`、`gateway.ts`、`bootstrap.ts`、`i18n/{zh,en}.ts` 及组件测试。
- **TUI** (`packages/tui`): `jobs-ui.ts`、`i18n/{zh,en}.ts` 及 TUI 测试。
- **Docs**: `docs/dev/tools.md` 同步更新 `job` 约束与交接机制说明。
