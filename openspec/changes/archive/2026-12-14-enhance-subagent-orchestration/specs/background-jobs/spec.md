# Spec Delta

## MODIFIED Requirements

### Requirement: 非阻塞启动与工具动作
系统 SHALL 向主会话 agent 和获准的 coder 提供 `job` 工具，支持 `start`（`command`，可选 `title`、`timeout` 秒）、`output`、`stop`、`list`。`start` MUST 立即返回稳定 `jobId`、状态及启动后最多 2 秒内已产生的输出，不等待进程结束；命令在会话当前工作目录通过环境 shell 执行，且无 stdin（不支持交互输入）。未设置 `timeout` 的 job SHALL 不因时间自动结束。`output` MAY 带 `waitSeconds`（上限 60 秒）：暂无新输出时 SHALL 等到有输出、job 结束或超时才返回，以免模型轮询。

#### Scenario: 启动长期服务
- **WHEN** 模型用 `job start` 执行 `npm run dev`
- **THEN** 工具调用立即返回 jobId 与状态 running，当前轮次继续，模型可随后读取或编辑文件

#### Scenario: 启动即失败
- **WHEN** 命令在启动后 2 秒内退出（如端口占用或命令不存在）
- **THEN** 结果直接给出退出状态、退出码与输出，job 状态为 exited 或 failed，且不再产生完成回报

#### Scenario: 无效参数
- **WHEN** `start` 缺少 `command`、`timeout` 非正数，或其他动作缺少 `jobId`，或 `waitSeconds` 为负数
- **THEN** 工具返回明确的参数错误，不启动进程

#### Scenario: 等待新输出
- **WHEN** 模型对运行中且暂无新输出的 job 调用 `output` 并带 `waitSeconds`
- **THEN** 调用在出现新输出或 job 结束时立即返回，否则最迟在等待时间（不超过上限）后返回当前状态

### Requirement: 完成回报
主会话持有的 job 到达终态后，系统 SHALL 向所属会话投递一条带 job 标记的 followUp 输入，包含 jobId、标题、状态、退出码与至多 40 行且不超过 4 KiB 的输出尾部，并提示可用 `output` 读取更多；会话空闲时它开启新一轮，忙时排队到当前回答之后。每个 job 的回报 MUST 至多投递一次（含重启后）。由模型自身 `stop` 的 job 与启动窗口内已结束的 job MUST NOT 产生回报；用户通过面板停止的 job SHALL 回报。

#### Scenario: 服务崩溃通知
- **WHEN** 主会话空闲时后台服务异常退出
- **THEN** 会话收到一条回报并自动开启新一轮，模型据此查看输出或修复

#### Scenario: 忙时排队与不重复
- **WHEN** 主会话正在回答时 job 退出，随后进程重启
- **THEN** 回报排在当前回答之后，且同一 job 不会重复投递

#### Scenario: 模型自行停止
- **WHEN** 模型调用 `stop` 终止某 job
- **THEN** 工具结果已告知状态，不再产生额外回报与新一轮

### Requirement: 并发上限与资源清理
每个主会话连同所属 coder 合计 SHALL 最多同时运行 4 个 job，超出时 `start` 返回明确错误并提示先停止某个 job；列表 SHALL 保留最近 20 个已终止 job 的摘要。会话归档时 SHALL 停止其全部 running job；gateway 关闭时 MUST 终止所有仍在运行的 job 进程，不遗留孤儿进程。分叉或导出会话 MUST NOT 复制 running job。

#### Scenario: 达到上限
- **WHEN** 会话已有 4 个 running job，模型再启动第五个
- **THEN** 启动被拒绝并说明上限，已运行 job 不受影响

#### Scenario: 归档与关闭
- **WHEN** 用户归档会话，或停止 gateway
- **THEN** 相关 running job 进程被终止，不遗留后台进程

### Requirement: 工具边界
`job` 工具 SHALL 仅供主会话和允许该工具的 coder 类角色使用，start 受父会话审批控制。父会话可查看和停止全部所属 job，子任务只能操作本轮自己的 job。

#### Scenario: 子 agent 工具集
- **WHEN** 创建 explore、plan 或 coder 子 agent
- **THEN** 仅默认 coder 可见 `job`

#### Scenario: 主 agent 启动
- **WHEN** 主会话 agent 调用 `job start`
- **THEN** 按当前策略决定是否审批，行为与主 agent 调用 bash 的授权边界一致

## ADDED Requirements

### Requirement: 轮次归属与移交
Coder job SHALL 绑定父会话和创建轮次。启动窗口后结束的回报沿用输出限制、去重和停止例外，仅交给仍活跃的所属轮次，过期只保留记录。父会话显式接管运行中 job 后由父会话接收后续回报。轮次交付、失败、取消时清理所有未移交进程树，清理不触发新轮。

#### Scenario: 正常交付服务
- **WHEN** 主模型接管开发服务，Coder 完成时另有测试进程仍在运行
- **THEN** 测试进程被停止，服务继续运行且占用原配额，退出时仅向父会话回报

#### Scenario: 重启或迟到
- **WHEN** Coder job 在 gateway 重启时丢失或退出事件迟于原轮次结束
- **THEN** 丢失进程记为 lost，不重跑命令，迟到通知不唤醒空闲身份或后续轮次
