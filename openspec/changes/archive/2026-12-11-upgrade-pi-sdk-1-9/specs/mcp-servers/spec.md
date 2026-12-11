# Spec Delta

## MODIFIED Requirements

### Requirement: 连接池生命周期与断线重连

网关进程内每个已启用的全局 MCP 服务器 SHALL 维护单一共享连接，在网关启动或配置启用时后台建立连接，不阻塞网关启动。`stdio` 服务器中相对或 `~/` 开头的 `cwd` SHALL 正确解析，`command` 与 `args` 不经 shell 直接启动；停止或网关关闭时 MUST 按规范依次关闭 stdin、发送终止信号并清理整个进程组，不遗留仍受宿主管理的子进程。stdio 管道被脱离进程保留时，关闭 MUST 在传输期限内结束。`Streamable HTTP` 服务器连接或已连接实例意外断开时，系统 SHALL 采用指数退避自动重连，并支持用户手动触发立即重连；连接期间保留上次发现的摘要信息但工具调用返回明确不可用错误。收到服务器发出的工具列表变更通知时，系统 SHALL 重新拉取工具列表并热更新已注册工具。禁用或删除服务器 MUST 关闭对应连接并移除其工具。

#### Scenario: 退避重连与工具刷新
- **WHEN** 一个已连接的 MCP 服务器进程意外退出，随后重新启动成功并返回更新后的工具列表
- **THEN** 系统自动退避重连，重连成功后工具列表更新为最新版本，前端状态从断开/重连中恢复为已连接

#### Scenario: 工具列表变更通知
- **WHEN** 已连接的 MCP 服务器发送 `notifications/tools/list_changed`
- **THEN** 系统主动重新调用 `tools/list` 并将增删改后的工具实时反映到运行时与前端

#### Scenario: 网关关闭清理子进程
- **WHEN** 网关收到关闭指令时存在运行中的 stdio MCP 服务器
- **THEN** 网关关闭所有 MCP 连接并终止其子进程组，不阻塞退出或留下常驻孤儿进程

#### Scenario: 启动器退出后管道仍打开

- **WHEN** stdio MCP 启动器已退出，但仍有后代进程持有 stdout 或 stderr
- **THEN** 停用服务器或关闭网关在 stdio 传输期限内完成，仍在可清理进程组或进程树中的后代被终止

### Requirement: MCP 与 codemode 及 tool_search 的联动暴露

无已启用 MCP 服务器时，系统 MUST NOT 注入 `tool_search` 工具、`mcp_servers` 提示词段或任何 MCP 命名空间。存在已启用 MCP 服务器时：
- `codemode: on / only` 会话 SHALL 移除 `tool_search`，按服务器向 `codemode` 注入稳定的 `mcp__<server>` 命名空间（含单行摘要与可用的 `instructions`）；`exposure: "auto"` 工具由脚本按需通过 `api()` 发现并调用，已有的查找入口继续可用，`exposure: "direct"` 在 `on` 下额外直接声明给模型。
- `codemode: off` 会话遇到已启用的 `exposure: "auto"` 服务器时 SHALL 自动提供 `tool_search` 工具与 `mcp_servers` 提示词段，延迟工具可按需加载。`exposure: "direct"` 工具直接声明给模型。

#### Scenario: 零 MCP 服务器时零开销
- **WHEN** 用户未配置或已禁用全部 MCP 服务器，在 `codemode: off` 会话中发送消息
- **THEN** 模型工具列表不包含 `tool_search`，系统提示词不包含 `mcp_servers` 段

#### Scenario: codemode 关闭时经 tool_search 发现并调用
- **WHEN** 已启用一个 `exposure: "auto"` 的 MCP 服务器，用户在 `codemode: off` 会话中提问
- **THEN** 系统提示词列出该服务器，模型通过 `tool_search` 加载匹配工具后在下一轮直接调用成功

#### Scenario: codemode 开启时经命名空间脚本调用
- **WHEN** 已启用一个 `exposure: "auto"` 的 MCP 服务器，用户在 `codemode: on` 或 `only` 会话中提问
- **THEN** 模型看不到 `tool_search`，`codemode` 提示词段列出 `mcp__<server>`，脚本可用 `api()` 查询该命名空间并调用其中的工具，既有 `searchTools()`、`describeNamespace()` 和扁平工具名仍可使用

#### Scenario: direct 暴露策略
- **WHEN** 某服务器配置为 `"exposure": "direct"`
- **THEN** 在 `codemode: off` 与 `codemode: on` 会话中，该服务器工具直接出现在模型工具声明中，无需先调用 `tool_search`

#### Scenario: OAuth 服务器暂时没有可调用工具

- **WHEN** 已启用的服务器停留在待登录状态且没有可调用工具，当前会话为 `codemode: on` 或 `only`
- **THEN** 提示词保留该服务器的命名空间与 Web 设置或 TUI `/mcp` 登录提示，脚本发现入口不返回该服务器尚未提供的工具；登录并发现工具后可按原有命名空间查询

#### Scenario: 同一会话发现多个 MCP 服务器

- **WHEN** 两个已启用的服务器提供同名短工具且当前会话运行 Codemode
- **THEN** 各自的命名空间查询仅列出所属服务器的工具，按完整命名空间成员调用时仍经过原工具的权限审批和 Plan 限制
