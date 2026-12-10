# Spec Delta

## MODIFIED Requirements

### Requirement: 子 agent 审批服务
网关 SHALL 在主会话视图（`ChatView.approvals`）与子 agent 详情视图中统一暴露所属主会话及子任务的未决与已结算审批记录，并在主会话服务（`NekoChat.decideApproval`）与子 agent 服务（`NekoSubagent.decideApproval`）提供决定接口。决定 SHALL 校验请求身份、操作版本、会话归属与任务可操作状态，支持 `allow_once`、`allow_session`、`allow_always` 与 `deny`（可选附原因）；不得通过审批接口提交新命令或修改操作参数。审批详情 SHALL 有界传输且可完整读取，状态变化同步到所有已连接前端，即使子详情未打开。

#### Scenario: 双端审批同步
- **WHEN** 一端在主视图对某条待批选择 `allow_session` 或 `deny`，另一端停留在同一会话
- **THEN** 两端待审批数、列表及被同类规则级联放行的其余待批同步更新；重复提交返回已决定状态而不重复执行

#### Scenario: 越界、过期和分叉
- **WHEN** 客户端提交其他主会话的请求、改变的操作版本、已取消请求或分叉历史中的审批
- **THEN** 网关拒绝非法或失效决定，不触及其他任务；分叉历史中的旧记录不授予控制原任务的审批能力

#### Scenario: 重连和大命令
- **WHEN** 客户端重连并查看含长命令、多行 diff 或 JSON 参数的待审批请求
- **THEN** 恢复持久状态并按有界传输展示完整操作预览，不把省略摘要作为唯一审批依据

## ADDED Requirements

### Requirement: 服务器级权限设置服务
网关 SHALL 提供服务器级 `neko.permissions` 契约，无需 attach 会话即可订阅全局权限状态（默认档位、生效来源、永久 `allow` 与 `deny` 规则列表），并提供设置默认档位、新增/删除规则与恢复默认方法。写操作 SHALL 先校验再持久化并广播给所有前端，断线重连恢复最新状态。新增该服务与统一会话审批契约 SHALL 将应用协议版本由 `16` 递增至 `17`，不提供旧协议回退。

#### Scenario: 双端同步全局权限设置
- **WHEN** Web 新增一条 `deny` 规则或将默认档位改为 `auto-edit`，TUI 已连接
- **THEN** 两端收到相同的默认档位、来源与规则列表，后续工具调用立即按新规则求值

#### Scenario: 非法规则与协议版本递增
- **WHEN** 客户端提交非法规则语法，或仍运行协议 16 的旧网关/旧客户端互连
- **THEN** 非法规则返回可识别错误且不修改原状态；协议版本不匹配在握手或兼容检查期被明确拒绝

### Requirement: 会话权限状态与动态切换
网关 SHALL 在 `ChatView` 发布当前会话的权限状态（生效档位、来源 `session | saved | config | default`、会话临时 `allow` 规则列表）与全会话未决审批列表，并在 `SessionSummary` 发布 `awaitingApproval` 标记。`NekoChat` SHALL 提供 `setPermissionMode`（支持运行中随时切档，切至 `yolo` 时自动唤醒非 `deny` 的未决审批）与 `clearSessionPermissionRules` 方法。

#### Scenario: 运行中切换会话档位
- **WHEN** 会话正在等待某条待审批命令，客户端调用 `setPermissionMode("yolo")`
- **THEN** 会话档位立即更新为 `yolo`，未命中 `deny` 的待批自动放行，所有已连接前端同步刷新

#### Scenario: 后台会话待审批标记
- **WHEN** 某非当前聚焦会话产生未决审批，用户查看会话列表
- **THEN** `SessionSummary.awaitingApproval` 为 `true`，审批全部结算或取消后恢复为 `false`
