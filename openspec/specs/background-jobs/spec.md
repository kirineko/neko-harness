# background-jobs Specification

## Purpose
为 agent 提供会话级后台命令能力：让开发服务、watcher 与长任务在不阻塞对话轮次的前提下运行，可查看输出、可停止，并在结束时通知所属会话；同时明确进程在重启、归档与关闭时的边界，避免孤儿进程与重复执行。

## Requirements

### Requirement: 非阻塞启动与工具动作
系统 SHALL 向主会话 agent 和获准的 coder 提供 `job` 工具，支持 `start`（`command`，可选 `title`、`timeout` 秒、`cwd`、`waitSeconds`、`handoff`）、`output`、`stop`、`list` 及主会话专用的 `takeover`。`start` MUST 立即返回稳定 `jobId`、状态及启动窗口（默认 2 秒，可通过 `waitSeconds` 在 0 到上限之间覆盖）内已产生的输出，不等待长任务结束；命令在解析后的目标工作目录（默认会话当前工作目录）通过环境 shell 执行，且无 stdin（不支持交互输入）。未设置 `timeout` 的 job SHALL 不因时间自动结束。`output` MAY 带 `waitSeconds`（上限 60 秒）、`waitFor`（匹配文本或正则）、`waitExit`（等待任务进入终态）、`tailLines`（限制返回行数）与 `pattern`（按行过滤）；暂无满足条件的新输出时 SHALL 等到条件满足、job 结束或超时才返回，以免模型轮询。工具参数 schema MUST 为全部动作与参数（含 `roundId`、`jobId`、`handoff` 等）提供清晰描述。

#### Scenario: 启动长期服务
- **WHEN** 模型用 `job start` 执行 `npm run dev`（可选 `waitSeconds: 0` 或指定子目录 `cwd`）
- **THEN** 工具调用按指定启动窗口返回 jobId、实际工作目录与状态 running，当前轮次继续，模型可随后读取或编辑文件

#### Scenario: 启动即失败
- **WHEN** 命令在启动窗口内退出（如端口占用或命令不存在）
- **THEN** 结果直接给出退出状态、退出码与输出，job 状态为 exited 或 failed，且不再产生完成回报

#### Scenario: 无效参数
- **WHEN** `start` 缺少 `command`、`timeout` 非正数、`cwd` 非有效目录、`waitSeconds` 超出合法范围，或其他动作缺少 `jobId`，或 `waitFor`/`pattern` 正则语法非法
- **THEN** 工具返回明确的参数错误，不启动进程

#### Scenario: 等待新输出
- **WHEN** 模型对运行中且暂无新输出的 job 调用 `output` 并带 `waitSeconds`（可选配合 `waitFor` 或 `waitExit: true`）
- **THEN** 未指定语义条件时在出现新输出或 job 结束时立即返回；指定 `waitFor` 时持续等到匹配该模式或 job 结束；指定 `waitExit: true` 时等到 job 结束；均最迟在等待时间（不超过上限）后返回当前状态

#### Scenario: 按行过滤与裁剪读取
- **WHEN** 模型对产生大量日志的 job 调用 `output` 并指定 `pattern` 或 `tailLines`
- **THEN** 返回仅包含匹配行或最后若干行的有界结果（仍不超过单次读取上限），并返回最新偏移

### Requirement: job 身份与状态
每个 job SHALL 有会话内唯一且不复用的 `jobId`，持久记录命令、标题、工作目录、启动时间、状态、结束时间与退出码。状态 SHALL 为 running、exited（退出码 0）、failed（非零退出、启动失败或超时）、stopped（被停止）、lost（运行中遇到重启或进程丢失）。终态 MUST 不再变化。

#### Scenario: 正常与异常退出
- **WHEN** 一个 job 退出码为 0，另一个非零
- **THEN** 前者为 exited，后者为 failed 并记录退出码

#### Scenario: 超时
- **WHEN** 设置了 `timeout` 的 job 到期仍在运行
- **THEN** 系统终止该进程，状态为 failed，原因标注为超时

#### Scenario: 终态不可变
- **WHEN** 已 stopped 的 job 随后其进程才真正退出并产生退出码
- **THEN** 状态保持 stopped，不被改写

#### Scenario: 主进程已退出但输出管道超时

- **WHEN** Job 超时且执行环境提供主进程在期限前退出的退出码和运行时长
- **THEN** Job MUST 保持 failed、原因 timeout、任务退出码为空，主进程退出码为零时也适用
- **AND** 启动窗口内返回的终态描述或窗口后的完成报告包含超时原因、主进程退出码及其运行时长，沿用原有报告次数

#### Scenario: 超时缺少主进程退出信息

- **WHEN** Job 超时且执行环境未提供主进程退出信息
- **THEN** 保留普通超时描述，不推断退出码或运行时长

### Requirement: 有界输出保留与读取
系统 SHALL 为运行中 job 在内存保留合并后的 stdout/stderr 尾部（至多 64 KiB 且不超过 1000 行），记录累计字节偏移与是否被截断；同时在运行时数据目录为每个 job 维护有界完整日志文件（单任务可检索最近至多 4 MiB，运行期间日志文件允许惰性裁剪至多占用 6 MiB，任务终止后裁剪至 4 MiB 以内），用于支持超出内存尾部范围的检索与读取，并在任务被终态裁剪、会话经存储管理彻底删除（purge）或 VACUUM 孤儿清扫时自动清理（归档期间保留以支持恢复会话）。`output` SHALL 支持读取尾部、从调用方给出的偏移之后读取增量、或结合过滤条件读取，并返回新偏移。终止时 `JobsDoc` SHALL 仅持久保存 64 KiB 上限内的最终尾部。输出 MUST NOT 无界进入 transcript 或文档。

#### Scenario: 增量读取
- **WHEN** 模型先读取输出得到偏移 N，稍后以 N 再次读取
- **THEN** 只返回 N 之后的新内容及新偏移，不重复已读内容

#### Scenario: 过滤期间有新输出
- **WHEN** 读取 `pattern` 或 `tailLines` 时已取得偏移 N，磁盘读取期间又有新输出
- **THEN** 过滤结果只包含截至 N 的内容，返回偏移 N，新增内容可从 N 继续读取

#### Scenario: 重启后恢复丢失任务的输出
- **WHEN** 运行中任务因重启标记为 `lost` 且存在可读的磁盘日志
- **THEN** 从落盘内容恢复有界尾部和累计字节偏移（含裁剪掉的前缀），普通读取与过滤读取使用相同偏移，不重跑命令

#### Scenario: 输出超限
- **WHEN** 进程持续产生远超 64 KiB 内存尾部上限的输出
- **THEN** 内存与文档持久化的尾部保持 64 KiB 有界，结果标明早期输出已被内存截断，job 继续运行；仍在 4 MiB 磁盘日志范围内的早期内容仍可通过 `pattern` 检索

#### Scenario: 终止后读取
- **WHEN** 已终止的 job 被读取输出，或因超过保留上限/彻底删除（purge）而被清理
- **THEN** 未清理前返回其持久保存的最终尾部、状态与退出码（归档恢复后仍支持检索其有界磁盘日志）；被终态裁剪或彻底删除后对应磁盘日志同步删除

### Requirement: 停止语义
`stop` SHALL 终止指定 running job 的整个进程树，并使其状态为 stopped；若进程树在停止等待超时（10 秒）内仍未退出，工具结果 MUST 明确告知进程仍在终止中而非误报普通运行态。对已终止的 job MUST 返回其现有状态而不报错，对不属于本会话或不存在的 `jobId` MUST 报错且不影响其他 job。停止 MUST 只针对该 `jobId` 对应的那次运行。

#### Scenario: 停止开发服务
- **WHEN** 模型或用户停止一个由 `npm run dev` 启动的 job
- **THEN** shell 及其子孙进程均被终止，状态变为 stopped

#### Scenario: 进程树迟迟未退出
- **WHEN** 模型调用 `stop` 终止一个忽略信号、超过 10 秒仍未退出的进程
- **THEN** 工具返回明确提示说明已发送终止信号但进程仍在退出中，而不是仅返回 `running`

#### Scenario: 重复与越界停止
- **WHEN** 对已结束 job 再次停止，或使用其他会话的 jobId
- **THEN** 前者返回已结束状态，后者被拒绝，两者均不终止任何进程

### Requirement: 完成回报
主会话持有的 job 到达终态后，系统 SHALL 向所属会话投递一条带 job 标记的 followUp 输入，包含 jobId、标题、状态、退出码与至多 40 行且不超过 4 KiB 的输出尾部，并提示可用 `output` 读取更多；会话空闲时它开启新一轮，忙时排队到当前回答之后。短时间窗口内同一主会话连续结束的多个 job SHALL 合并为单条回报输入以减少重复唤醒。每个 job 的回报 MUST 至多投递一次（含重启后）。由模型自身 `stop` 的 job 与启动窗口内已结束的 job MUST NOT 产生回报；用户通过面板停止的 job SHALL 回报。

#### Scenario: 服务崩溃通知
- **WHEN** 主会话空闲时后台服务异常退出
- **THEN** 会话收到一条回报并自动开启新一轮，模型据此查看输出或修复

#### Scenario: 忙时排队与不重复
- **WHEN** 主会话正在回答时 job 退出，随后进程重启
- **THEN** 回报排在当前回答之后，且同一 job 不会重复投递

#### Scenario: 多任务连续结束合并回报
- **WHEN** 同一主会话的 3 个后台任务在合并窗口内先后退出
- **THEN** 系统将其合并为一条回报消息投递给主会话，列出各任务的 jobId、状态与输出尾部，且不触发 3 次独立唤醒

#### Scenario: 模型自行停止
- **WHEN** 模型调用 `stop` 终止某 job
- **THEN** 工具结果已告知状态，不再产生额外回报与新一轮

### Requirement: 重启与进程丢失
进程不会跨 gateway 重启存活，系统 MUST NOT 在重启后重新执行任何 job 命令。重启后仍标记 running 的 job SHALL 被结算为 lost（保留最后持久信息）并回报一次。

#### Scenario: gateway 重启
- **WHEN** 存在 running job 时 gateway 被重启
- **THEN** 重启后该 job 状态为 lost，命令不被重新启动，会话收到一次回报

#### Scenario: 重启与停止竞争
- **WHEN** 用户停止请求与重启几乎同时发生
- **THEN** job 最终只有一个终态，且命令不被重新执行

### Requirement: 并发上限与资源清理
每个主会话连同所属 coder 合计 SHALL 最多同时运行 4 个 job，超出时 `start` 返回明确错误，列出当前正在运行的 job（含 `jobId`、标题与所属轮次）并提示先停止某个 job；列表 SHALL 保留最近 20 个已终止 job 的摘要。会话归档时 SHALL 停止其全部 running job（保留磁盘日志以支持归档恢复）；会话被存储管理彻底删除（purge）或执行 VACUUM 孤儿清扫时 SHALL 清理对应的磁盘日志目录；gateway 关闭时 MUST 终止所有仍在运行的 job 进程，不遗留孤儿进程。分叉或导出会话 MUST NOT 复制 running job。

#### Scenario: 达到上限
- **WHEN** 会话已有 4 个 running job，模型再启动第五个
- **THEN** 启动被拒绝并说明上限，错误信息包含当前 4 个运行中任务的列表，已运行 job 不受影响

#### Scenario: 归档与关闭
- **WHEN** 用户归档会话，或停止 gateway
- **THEN** 相关 running job 进程被终止，不遗留后台进程；归档期间保留磁盘日志以支持归档恢复

#### Scenario: 存储管理彻底删除与 VACUUM 清扫
- **WHEN** 用户经存储管理彻底删除（purge）会话，或执行 VACUUM
- **THEN** 被删除会话（含级联子对话与重置的根会话）的磁盘日志目录同步删除；VACUUM 同时清扫已无对应会话的孤儿磁盘日志目录

### Requirement: 工具边界
`job` 工具 SHALL 仅供主会话和允许该工具的 coder 类角色使用，start 受父会话审批控制。父会话可查看和停止全部所属 job，子任务只能操作本轮自己的 job。

#### Scenario: 子 agent 工具集
- **WHEN** 创建 explore、plan 或 coder 子 agent
- **THEN** 仅默认 coder 可见 `job`

#### Scenario: 主 agent 启动
- **WHEN** 主会话 agent 调用 `job start`
- **THEN** 按当前策略决定是否审批，行为与主 agent 调用 bash 的授权边界一致

### Requirement: 轮次归属与移交
Coder job SHALL 绑定父会话和创建轮次。启动窗口后结束的回报沿用输出限制、去重和停止例外，只要所属轮次仍处于活跃状态 SHALL 投递给该轮次（不得因轮次处于步骤间隙的短暂空闲而静默丢弃），轮次已结束则只保留记录而不唤醒空闲身份。Coder 在 `job start` 标记 `handoff: true` 的运行中 job 在该轮次**正常完成**时 SHALL 自动移交父会话继续运行并由父会话接收后续回报；轮次失败或取消时仍 MUST 清理全部未接管进程树（含 `handoff`）。父会话亦可在轮次运行中显式 `takeover` 接管任意运行中 job。未移交的普通任务在轮次结束时清理且不触发新轮。

#### Scenario: 正常交付服务
- **WHEN** 主模型在运行中接管开发服务，或 Coder 启动服务时标记 `handoff: true` 并正常完成本轮，同时另有未标记的测试进程仍在运行
- **THEN** 未标记的测试进程被停止，被接管或 `handoff` 移交的服务继续运行且占用原配额，退出时仅向父会话回报

#### Scenario: Coder 失败或取消时清理 handoff 任务
- **WHEN** Coder 启动标记 `handoff: true` 的服务后该轮次失败或被取消
- **THEN** 该服务进程树被一并停止，不残留后台进程

#### Scenario: 重启或迟到
- **WHEN** Coder job 在轮次活跃的步骤间隙退出，或在 gateway 重启时丢失，或退出事件迟于原轮次结束
- **THEN** 轮次仍活跃时回报成功送达该轮次；丢失进程记为 lost 且不重跑命令；迟到通知不唤醒空闲身份或后续轮次

### Requirement: 命令辅助进程中断时的任务结算

在 Windows 上，因命令执行辅助进程的连接中断而无法得知运行中 job 的结果时，系统 SHALL 把该 job 结算为 lost 并回报一次，MUST NOT 报告为未能启动，MUST NOT 重新执行命令。

#### Scenario: 辅助进程异常退出

- **WHEN** 有 running job 时辅助进程异常退出
- **THEN** 该 job 状态变为 lost 并保留已捕获的输出，会话收到一次回报，新的 job 仍可启动
