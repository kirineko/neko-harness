# Design

## Context

`McpManager.offeredServers()` 已返回状态。当前 `#rebuildToolIndex` 的签名包含工具和 OAuth 能力，缺少状态。若连接前后均无工具，`#notifyChange` 可能只通知界面，未触发 runtime.ts 的 `onToolsChange → syncMcpExtensions`。Pi 1.10.0 已通过 `Extension.namespaces` 支持空服务，剩余工作是让 Durable 获知等待何时开始和结束。

## Goals / Non-Goals

- 脚本启动时已知某个服务在连接，可以直接按名称调用；正常连接成功时同一脚本得到结果。
- 保持现有服务可见性、权限、结果格式和取消语义。不增加配置、前端协议、自建等待队列、轮询或自动重试。不开启 MCP subscriptions，不阻塞网关启动或模型请求。

## Decisions

### 1. 从服务状态派生命名空间

在 mcp-tools.ts 的 `namespaceOf` 统一构造声明。已有工具复用 `ToolRegistration.namespace`，空服务复用 `Extension.namespaces`。按状态判断，工具数量仅决定声明位置。

| 状态 | 命名空间行为 |
| --- | --- |
| connecting | 设置 pending，保留已注册工具。无工具时由上游标示正在连接 |
| connected | 清除 pending，零工具也表示发现完成 |
| auth_required | 清除 pending，保留 Web 和 TUI 登录指引 |
| error、disconnected | 清除 pending，后台退避不占用脚本等待时间。下次实际重连再置位 |
| disabled、移除 | 不声明命名空间 |

OAuth 能力本身不代表需要登录。检查当前 `oauthSupported && tools.length === 0` 分支，避免把正在连接或已完成空列表的服务误报为需要登录。保留真实授权挑战的提示。

### 2. 复用扩展刷新路径

将影响声明的状态纳入工具索引签名，复用现有注册表重装和 generation 检查。只有日志、时间或错误详情变化时不重复注册。空列表切换、配置替换和移除也必须让 Durable 重新求值。避免直接订阅全部快照引入无关唤醒。

### 3. 使用上游脚本执行语义

Pi Durable 在脚本启动时记录 pending 命名空间。发现查询用上游当前目录，不自行等待或虚构签名。只有脚本启动时记录的命名空间允许提前调用；后续新增服务由新脚本取得。已声明工具照常执行，重连期间保留的旧工具沿用现有调用路径。

对未知成员由上游传入嵌套调用的 namespace，按注册表更新重新解析当前 agent.callable。自首次等待起上限 60 秒，脚本期限或取消可更早结束；此上限与 worker 排队超时独立。缺少目标时保留原生 tool_unavailable 诊断，脚本侧沿用 Pi 的异常映射。不得自行拼接工具名、直接调用连接池或重放整段脚本。

### 4. 解析后执行现有约束

检查实际注册名对应的只读和破坏性标注，沿用 Plan、审批和执行端复核。测试别名解析后的审批名称、拒绝时零调用、允许后一次调用，以及上游 structured 标记对应的完整 MCP 结果。子 agent 通过原有扩展过滤继承权限。

## Risks / Trade-offs

- 等待占用脚本执行资源。沿用现有 worker 和脚本限制，用可控 transport 验证停止后不会延迟执行。
- 同名服务器重配时可能收到过期响应。通过既有 generation 校验和可控的乱序响应验证旧工具不会重新注册。
- 测试时序易受负载影响。用事件控制连接和工具列表返回，观察嵌套调用已进入等待再释放。使用可控时钟或上游对应测试核实超时边界，避免固定休眠一分钟。

## Migration Plan

无需数据迁移。升级后由运行时重建声明，旧脚本继续使用上游保存的启动信息。回退此变更只撤销状态映射和刷新改动，保留 Pi 1.10.0。

## Open Questions

无阻塞项。
