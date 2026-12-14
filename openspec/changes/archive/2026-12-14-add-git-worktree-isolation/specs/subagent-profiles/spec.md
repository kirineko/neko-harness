# Spec Delta

## MODIFIED Requirements

### Requirement: 角色配置与权限
系统 SHALL 支持启用状态、委派描述、系统提示词、基础角色、工具白名单、模型、思考等级、轮次上限与工作目录隔离模式（`isolation`，可选 `shared` 或 `worktree`，缺省 `shared`）。模型和思考默认继承父会话；`isolation: "worktree"` 仅允许用于 `base` 为 `coder` 的内置覆盖与自定义角色，用于只读基础角色 MUST 被校验拒绝。工具仅可缩减基础角色及宿主允许的集合，父权限、规划限制、项目角色信任校验与禁止递归规则持续有效。

#### Scenario: 不可用模型或越权配置
- **WHEN** 指定模型不可用、思考等级不受支持、基于 `plan` 请求 `job`，或对 `explore`/`plan` 角色设置 `isolation: "worktree"`
- **THEN** 明确指出错误并拒绝保存或派发，不静默换模型、降级隔离或扩大权限

#### Scenario: 项目角色启用独立副本隔离与信任校验
- **WHEN** 项目 `.agents/agents/refactor.md` 声明 `base: coder` 与 `isolation: worktree`，用户确认信任后派发该角色
- **THEN** 角色解析通过并在创建时固定隔离快照；若后续该文件修改了 `isolation` 字段，项目角色内容哈希变化并需重新信任
