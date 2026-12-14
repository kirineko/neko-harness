# Spec Delta

## ADDED Requirements

### Requirement: 隔离子会话的工作区审批边界
当子 agent 运行在独立副本中（其执行目录与父会话工作区不同）时，统一权限审批系统 MUST 以该子会话自身的独立副本执行目录（`effectiveCwd`）而非父会话工作目录作为工作区边界来判定 `edit`/`write`/`bash`/`job` 的相对路径与越界风险。子 agent 写入其独立副本内部非敏感文件 SHALL 视为工作区内编辑并正常遵循父会话的权限档位与规则；子 agent 尝试通过绝对路径或 `..` 写入父会话主工作区（`parentWorkspaceRoot`）或其他副本外路径 MUST 被标记为 `outside_workspace` 高危风险，在 `ask` 与 `auto-edit` 档位下强制审批且不得被宽泛工作区规则静默放行。

Worktree 隔离属于协作边界而非 OS 级强制安全沙箱：在 `yolo` 档位下 `outside_workspace` 按既有策略不拦截，依赖隔离子 agent 系统提示词约束（强制只读写自身副本目录、禁止修改父主目录绝对路径）；OS 级强制沙箱归入路线图独立演进项。

#### Scenario: 隔离子 agent 写入副本内文件遵循工作区内规则
- **WHEN** 父会话处于 `auto-edit` 档位，独立副本中的 `coder` 子 agent 编辑其副本内的相对路径 `src/app.ts`
- **THEN** 审批系统以副本执行目录为边界判定该写入位于工作区内且非敏感，按 `auto-edit` 规则直接放行，不误判为 `outside_workspace`

#### Scenario: 隔离子 agent 尝试写入父主目录被判为越界拦截
- **WHEN** 父会话处于 `auto-edit` 或 `ask` 档位，主 agent 任务文本携带了主目录绝对路径，独立副本中的 `coder` 子 agent 尝试 `edit` 或 `write` 父主目录中的文件
- **THEN** 审批系统因目标不在子会话副本目录内而标注 `outside_workspace` 高危风险，暂停等待人工审批且不生成宽泛放行规则，防止击穿隔离边界
