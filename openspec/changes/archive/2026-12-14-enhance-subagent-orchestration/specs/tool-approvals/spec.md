# Spec Delta

## MODIFIED Requirements

### Requirement: 后台任务不绕过 explore 审批边界
`job` 工具 MUST 拒绝 explore、plan 和未获授权的角色。主会话与允许该工具的 coder 的 `job` 工具中 `list`、`output`、`stop` 属只读或收敛控制操作 SHALL 免批放行；`job start` 启动后台命令 MUST 与主会话 `bash` 适用相同的权限档位、词法白名单、显式 `deny`/`allow` 规则与审批流。

#### Scenario: explore 无法启动后台命令
- **WHEN** explore 子 agent 需要执行长期命令
- **THEN** 其工具集中没有 `job`，仍受其角色工具边界与权限策略约束

#### Scenario: 审批流程不受影响
- **WHEN** 主会话存在运行中 job，同时主会话或子 agent 提交新的待审批调用
- **THEN** 审批的展示、决定与结算行为与没有运行中 job 时相同

#### Scenario: 主会话 job start 受权限档位控制
- **WHEN** 主会话处于 `ask` 或 `auto-edit` 档位且模型调用 `job start` 启动非只读命令
- **THEN** 系统在启动子进程前进入持久审批等待；`job list`/`output`/`stop` 仍直接放行

#### Scenario: Coder 启动后台命令
- **WHEN** Coder 经直接调用或 Codemode 请求未获准的非只读 job
- **THEN** 显式 deny（含匹配的 bash 禁止规则）直接拦截，否则按父会话当前策略判定，需审批时绑定当前轮次、命令、目录和超时，取消后迟到批准不得启动进程
