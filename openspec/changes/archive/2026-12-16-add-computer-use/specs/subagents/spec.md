# Spec Delta

## ADDED Requirements

### Requirement: 子 agent 不具备桌面控制
任何角色的子 agent（含 `explore`、`plan`、`coder` 及基于它们派生的自定义角色）MUST NOT 挂载桌面控制扩展或获得任何 `cua__*` 工具，子 agent 发出的 `cua__*` 调用 MUST 在执行前被拒绝。子 agent MUST NOT 继承父会话的应用授权，也不能持有桌面控制权。

#### Scenario: coder 子 agent 不含 cua 命名空间
- **WHEN** 父会话已开启桌面控制并委派 `coder` 子 agent
- **THEN** 子 agent 的工具集与命名空间中没有 `cua` 或任何 `cua__*` 工具，提示词不含桌面控制说明

#### Scenario: 子 agent 伪造调用被拒绝
- **WHEN** 子 agent 发出名为 `cua__launch_app` 或 `cua__click` 的工具调用
- **THEN** 调用以工具不可用失败，不到达驱动，父会话的桌面控制状态不变
