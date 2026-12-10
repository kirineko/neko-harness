# Spec Delta

## MODIFIED Requirements

### Requirement: 内置角色与工具边界
系统 SHALL 提供 `explore`、`plan`、`coder` 三种内置角色。`explore` 与 `plan` SHALL 具有文件发现、内容搜索、读取以及已配置的网络调研能力，不具有直接文件写入或编辑工具；`plan` MUST 无 shell 执行能力；`coder` SHALL 可使用现有编码工具与 MCP。`coder` 的全部受控工具调用 SHALL 动态继承父会话的当前权限档位（`ask`/`auto-edit`/`yolo`）并共享父会话临时允许规则与全局规则。`explore` 的只读安全 Bash 命令 SHALL 在所有档位自动放行；在父会话普通模式下，`explore` 的非只读 Bash 命令 SHALL 遵循父会话权限档位（`ask`/`auto-edit` 进入审批，`yolo` 直接放行）。所有子 agent MUST 无法再次委派；未知角色 MUST 被拒绝。

#### Scenario: 未知路径调查
- **WHEN** 父会话处于 `auto-edit` 或 `ask`，主 agent 向 `explore` 提交调查任务，子 agent 读取文件或运行 `git status`/`rg` 等只读安全命令
- **THEN** 只读工具与只读安全命令直接放行执行，不弹出审批；若 `explore` 尝试运行非只读命令，仍暂停等待审批

#### Scenario: 实现和角色限制
- **WHEN** `coder` 执行实现任务，或 `explore`/`plan` 尝试直接写入、编辑、嵌套委派，或 `plan` 尝试执行 shell
- **THEN** `coder` 遵守父会话最新权限档位（`ask`/`auto-edit`/`yolo`）与已记住规则，需要审批的调用出现在父会话审批区；受限角色调用在执行前被拒绝

#### Scenario: explore 请求命令执行
- **WHEN** 父会话处于普通模式，`explore` 请求执行非只读 Bash 命令
- **THEN** 在 `ask`/`auto-edit` 下发起审批、批准前等待、拒绝后可继续调查；在 `yolo` 下只要未命中显式 `deny` 规则直接放行，与主会话语义一致

### Requirement: 规划模式下的委派限制
主会话处于 plan 模式时系统 SHALL 只允许启动或继续只读角色（`explore` 与 `plan`），并 MUST 拒绝启动或继续 `coder` 角色，拒绝结果说明当前处于只读规划模式。在主会话处于 plan 模式期间，`explore` 子 agent 的非只读 Bash 命令 MUST 在所有权限档位（含 `yolo`）被直接拒绝，不得借子 agent 或 `yolo` 绕过规划模式的只读约束。已有 `coder` 子 agent 的记录与历史保持可查看。

#### Scenario: 启动 coder 被拒绝
- **WHEN** plan 模式下模型请求委派 `coder` 子 agent
- **THEN** 不创建委派与子会话，模型得到说明规划模式只读限制的错误结果

#### Scenario: 继续已有 coder 被拒绝
- **WHEN** plan 模式下模型尝试继续此前创建的 `coder` 子 agent
- **THEN** 不开始新一轮，模型得到同样的错误结果，原记录不变

#### Scenario: 只读角色可用
- **WHEN** plan 模式下模型委派 `explore` 子 agent 执行只读工具或只读安全命令如 `git log -n 5`
- **THEN** 只读工具与只读安全命令直接放行执行并返回输出

#### Scenario: Plan 模式加 yolo 拦截 explore 写命令
- **WHEN** 主会话处于 plan 模式且权限档位为 `yolo`，`explore` 子 agent 尝试执行 `rm -rf tmp` 或写文件重定向
- **THEN** 该调用在执行前被直接拒绝并返回规划模式只读限制说明，既不执行也不因 `yolo` 放行
