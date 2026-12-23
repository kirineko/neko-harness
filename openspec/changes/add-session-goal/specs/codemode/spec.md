# Spec Delta

## MODIFIED Requirements

### Requirement: 模型可见工具与脚本可调用工具

`off` 模式 SHALL 不提供 `codemode` 工具，也不加入 `codemode` 提示词段，工具集与本变更之前一致。`on` 模式 SHALL 在原有工具之外提供 `codemode`。`only` 模式 SHALL 只向模型提供 `codemode` 和只限主 agent 的工具（`todo`、`ask_user`、`subagent`、`update_goal`，plan 模式下再加 `submit_plan`），其余已启用工具只能在脚本中调用。脚本 SHALL 能调用会话已启用、且允许被其他工具调用的工具，MUST NOT 调用 `codemode` 自身、`todo`、`ask_user`、`submit_plan`、`subagent` 与 `update_goal`。

#### Scenario: only 模式直接调用被拒
- **WHEN** `only` 模式下模型直接发出 `bash` 工具调用
- **THEN** 该调用因工具不可用失败，脚本中的 `tools.bash` 照常可用

#### Scenario: 脚本不能派发子 agent 或提问
- **WHEN** 脚本执行 `await tools.subagent({...})` 或 `await tools.ask_user({...})`
- **THEN** 调用以错误拒绝，不创建子 agent，也不产生待回答问题

#### Scenario: 脚本中批量调用
- **WHEN** `on` 模式下模型提交脚本，用 `Promise.all` 并行读取三个文件并只输出各自的行数
- **THEN** 三次 read 各自作为嵌套调用执行，模型上下文只收到脚本输出，不包含文件正文

#### Scenario: 脚本不能结束目标
- **WHEN** 脚本执行 `await tools.update_goal({...})`
- **THEN** 调用以错误拒绝，目标状态不变

### Requirement: 与 plan 模式的组合

会话的实际工具集 SHALL 由 plan 模式与 codemode 模式两条持久记录共同确定，MUST NOT 因其中一方的进入或退出而丢失另一方的效果。启动对账与每次受理输入前 SHALL 按两条记录检查，不一致时重新应用。plan 模式移除的工具在脚本中同样不可调用；脚本里的 `bash` MUST 同样经过只读命令判定。

#### Scenario: only 模式下进出 plan 模式
- **WHEN** `only` 模式的会话进入 plan 模式后又退出
- **THEN** plan 期间模型看到 `codemode`、`todo`、`ask_user`、`update_goal`、`submit_plan`；退出后回到 `codemode`、`todo`、`ask_user`、`update_goal`，仍是 `only` 模式

#### Scenario: plan 模式下脚本写文件
- **WHEN** plan 模式下脚本调用 `tools.edit(...)` 或 `tools.bash({ command: "rm -rf build" })`
- **THEN** 两次调用都在执行前被拒绝，脚本收到错误，文件不变

#### Scenario: 中断后自愈
- **WHEN** 退出 plan 模式的记录已经写入、工具配置尚未应用时进程崩溃
- **THEN** 重启对账按两条记录恢复正确的工具集
