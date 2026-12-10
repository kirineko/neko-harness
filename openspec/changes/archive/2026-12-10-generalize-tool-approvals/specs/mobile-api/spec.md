# Spec Delta

## MODIFIED Requirements

### Requirement: 跨端审批一致性
移动 API SHALL 在不提升 API 主版本、保持向后兼容的前提下，汇总提供所属主会话（含主 agent、Codemode 嵌套与各子 agent）的全部未决工具审批。除原有 `id`、`version`、`command`（非 Bash 工具填充可读摘要兜底）、`cwd`、`timeout` 等字段外，SHALL 提供可选扩展字段 `toolName`、`summary`、`preview`、`risk`、`suggestedRule` 与 `source`；`approvals.decide` SHALL 保持原有 `allow_once`/`deny` 兼容并支持可选 `scope: "once" | "session"` 与 `reason`。决定 MUST 复用电脑的持久审批与级联放行语义，多端竞争仅产生一个有效决定，重连不重新弹出已结算请求，且不提供移动端全局规则修改接口。

#### Scenario: 手机与电脑竞争
- **WHEN** 手机允许本次或旧版客户端提交决定时，Web/TUI 已经拒绝同一审批
- **THEN** 手机收到最终拒绝状态，不重复执行；旧版客户端忽略新增可选字段仍可正常处理单次决定

#### Scenario: 手机审批主会话与 coder 多类型调用
- **WHEN** 主会话或 `coder` 发起 `edit`、`job start` 或非只读 MCP 审批，手机拉取 `approvals.list` 并提交 `scope: "session"` 决定
- **THEN** 手机收到含 `toolName`、`preview`、`risk` 与 `suggestedRule` 的待批条目；允许本会话后，桌面端与手机端同批匹配的其余待批同步结算放行

#### Scenario: 请求结束或授权撤销
- **WHEN** 会话切换为 `yolo`、任务已停止、审批已失效或设备被撤销后手机发送决定
- **THEN** 决定被拒绝或返回实际终态，不执行工具；其他有效前端仍可处理尚未结算的请求
