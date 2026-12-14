# Spec Delta

## MODIFIED Requirements

### Requirement: 应用协议版本

新增的子 agent 独立副本查询、相对基线 Diff、补丁预检、合入与丢弃服务方法及子 agent 摘要/回报字段改变了本地契约指纹，网关 SHALL 将应用协议版本由 21 升至 22。协议版本不同的本地客户端与网关 MUST 在应用信息检查处互相拒绝并报告为不兼容，不得在不一致的契约上继续调用。独立认证的移动 API SHALL 保持向后兼容，不因本地 Chord 协议升级而中断既有移动端连接。

#### Scenario: 新旧版本互拒

- **WHEN** 协议版本为 21 的本地客户端连接新网关，或新客户端连接协议版本为 21 的网关
- **THEN** 连接在应用信息检查处以不兼容失败（提示升级并重启网关），不会在不一致的契约上继续调用

#### Scenario: 移动 API 保持兼容

- **WHEN** 已配对移动客户端连接新网关查看包含独立副本子 agent 的会话或处理其审批
- **THEN** 移动 API 握手、会话投影与审批决策照常工作，不暴露宿主机绝对副本路径或敏感凭据

## ADDED Requirements

### Requirement: 所属会话的子 agent 独立副本审阅与操作服务
网关 SHALL 通过所属主会话服务暴露子 agent 独立副本的只读与受控写方法：查询相对基线的改动状态、单文件凭据保护 Diff、补丁级无副作用预检（含主分支一致校验）、显式 `apply` 合入主目录（成功后保留保险分支并回收副本目录、刷新主工作区 Git 修订号）以及带确认的 `discard` 丢弃副本与分支。所有方法 MUST 校验主会话归属、子 agent 身份、规划模式限制与共享仓库锁串行化，不向移动 API 暴露写操作。

#### Scenario: 审阅并手动合入活跃子 agent 独立副本
- **WHEN** 客户端对所属主会话下状态为 `awaiting_review` 或 `conflict` 的子 agent 副本依次请求相对基线状态、单文件 Diff、预检与 `apply`
- **THEN** 网关在校验归属与规划模式后返回凭据安全差异；预检通过时 `apply` 幂等落盘主目录、保留保险分支并回收副本目录，主会话 `ChatView.gitChanges` 修订号同步递增

#### Scenario: 跨会话或无效副本标识被拒绝
- **WHEN** 客户端传入不属于当前主会话的 `agentId` 或已丢弃的副本标识请求 Diff 或合入
- **THEN** 网关明确拒绝请求且不执行任何 Git 读写操作

### Requirement: 子 agent 摘要与回报的独立副本元数据投影
网关投影的 `SubagentSummary`、`Delegation` 与结构化子 agent 回报 SHALL 可选携带独立副本元数据（隔离模式、副本标识、分支名、基线分支、收口状态如 `active`/`auto_merged`/`no_changes_cleaned`/`awaiting_review`/`conflict`/`branch_changed`/`discarded`/`fallback_shared`、降级原因、改动文件数、增删行数与冲突文件列表），并随结算、合入或丢弃实时同步至已连接前端。普通共享目录子 agent 缺省该字段。

#### Scenario: 自动合入与冲突状态同步推送
- **WHEN** 后台独立副本子 agent 结算完成自动合入，或另一子 agent 结算触发补丁冲突
- **THEN** 已连接前端收到更新后的子 agent 摘要与结构化回报，分别反映 `auto_merged` 与 `conflict` 及冲突文件清单
