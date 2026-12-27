## MODIFIED Requirements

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
