# Spec Delta

## ADDED Requirements

### Requirement: 脚本内工具发现

在 `on` 与 `only` 模式下，`codemode` 脚本 SHALL 可用 `api()` 按工具名、命名空间或搜索词查找当前会话可供脚本调用的工具签名。系统提示词 SHALL 指引模型按需查询工具声明。已有脚本可继续使用 `searchTools()`、`describeTool()` 和 `describeNamespace()`。发现工具和通过别名调用 SHALL 沿用会话的可调用范围、权限审批和 Plan 限制。

#### Scenario: 查找工具签名

- **WHEN** `codemode` 脚本按工具名、命名空间或搜索词调用 `api()`
- **THEN** 返回匹配的可调用工具的紧凑 TypeScript 签名或命名空间索引，查询本身不执行任何被查询工具

#### Scenario: 按别名调用仍受工具权限约束

- **WHEN** 脚本用上游支持的命名空间成员或大小写别名调用一个需要权限审批或被 Plan 拦截的工具
- **THEN** 识别为同一注册工具，并按原规则进入审批或拒绝执行

#### Scenario: 仅主 agent 工具不出现在脚本查询结果

- **WHEN** 脚本查询一个仅允许模型直接调用的工具
- **THEN** 查询不返回该工具的可调用签名，脚本也无法借助别名调用它

#### Scenario: 已有脚本继续使用工具发现

- **WHEN** 已保存或正在恢复的脚本调用已有的查找全局
- **THEN** 这些入口仍接受原有参数，并继续依据会话可用工具和既有重放规则运行
