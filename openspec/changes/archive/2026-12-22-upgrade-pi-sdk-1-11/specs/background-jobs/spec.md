# Spec Delta

## ADDED Requirements

### Requirement: 命令辅助进程中断时的任务结算

在 Windows 上，因命令执行辅助进程的连接中断而无法得知运行中 job 的结果时，系统 SHALL 把该 job 结算为 lost 并回报一次，MUST NOT 报告为未能启动，MUST NOT 重新执行命令。

#### Scenario: 辅助进程异常退出

- **WHEN** 有 running job 时辅助进程异常退出
- **THEN** 该 job 状态变为 lost 并保留已捕获的输出，会话收到一次回报，新的 job 仍可启动
