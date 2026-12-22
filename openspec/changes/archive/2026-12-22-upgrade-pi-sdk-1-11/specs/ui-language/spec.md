# Spec Delta

## MODIFIED Requirements

### Requirement: core 下发串的前端映射

对 core 经投影下发的英文串，前端 SHALL 在界面显示时映射为当前语言：运行状态（`Thinking...`、`Running <tool>...`、`Retrying (attempt N)...`）、系统行（`[context compacted]`、`[new context]`）、工具卡补充（`Not run: response interrupted.`）、回答末尾说明（`Stopped.`、`Response truncated before completion.`、`Error: <详情>`，详情保持原文），以及带错误码前缀的错误（`PROVIDER_DISABLED:`、`PROVIDER_KEY_REQUIRED:`、`PLAN_BUSY:`），按错误码映射。映射 MUST NOT 改变 core 与 gateway 的输出与应用协议；无法匹配时 MUST 回退显示原文且不报错。映射模板 MUST 有契约测试，以 core 真实投影的输出为输入，core 改变措辞时测试失败。

#### Scenario: 运行状态

- **WHEN** 语言为中文，agent 正在运行 `bash`
- **THEN** 状态行显示中文的「运行 bash…」，其中工具名 `bash` 原样

#### Scenario: 回答末尾说明

- **WHEN** 语言为中文，用户查看一条被停止、被截断或出错的回答
- **THEN** 回答末尾说明显示为中文，错误详情保持原文

#### Scenario: 错误码

- **WHEN** 提交因 provider 未启用而返回 `PROVIDER_DISABLED:` 前缀错误
- **THEN** 界面按错误码显示当前语言的提示，判定逻辑仍依赖错误码而非本地化文案

#### Scenario: 未知串回退

- **WHEN** core 下发了前端未知的状态或系统行文案
- **THEN** 原文显示，无异常
