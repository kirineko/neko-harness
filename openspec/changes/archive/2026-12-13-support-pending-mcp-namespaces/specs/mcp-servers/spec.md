# Spec Delta

## MODIFIED Requirements

### Requirement: MCP 与 codemode 及 tool_search 的联动暴露

无已启用 MCP 服务器时，系统 MUST NOT 注入 `tool_search` 工具、`mcp_servers` 提示词段或任何 MCP 命名空间。存在已启用 MCP 服务器时：
- `codemode: on / only` 会话 SHALL 移除 `tool_search`，按服务器向 `codemode` 注入稳定的 `mcp__<server>` 命名空间（含单行摘要与可用的 `instructions`）；`exposure: "auto"` 工具由脚本按需通过 `api()` 发现并调用，已有的查找入口继续可用，`exposure: "direct"` 在 `on` 下额外直接声明给模型。
- `codemode: off` 会话遇到已启用的 `exposure: "auto"` 服务器时 SHALL 自动提供 `tool_search` 工具与 `mcp_servers` 提示词段，延迟工具可按需加载。`exposure: "direct"` 工具直接声明给模型。

在允许使用 MCP 的 Codemode 会话中，系统 SHALL 仅对正在连接的已启用服务声明 pending。即使工具列表始终为空，状态变化也 MUST 刷新影响发现和等待的声明。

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

#### Scenario: 连接中转为已连接但无工具

- **WHEN** 服务正在连接且没有可用工具，随后成功返回空工具列表
- **THEN** 提示词和脚本发现中的命名空间从连接中变为普通空命名空间，未注册成员不再等待；仅支持 OAuth 不产生待登录提示

#### Scenario: 等待期间要求登录

- **WHEN** 正在连接的服务返回授权挑战，前后工具列表均为空
- **THEN** 服务退出连接等待，发现入口保留命名空间和 Web 设置或 TUI /mcp 登录指引，未授权工具不会执行

#### Scenario: 失败、重连与移除

- **WHEN** 服务进入 error 或 disconnected，随后实际开始重连，最终被禁用或移除
- **THEN** 退避期间不声明 pending，实际重连时恢复 pending，禁用或移除后撤销命名空间，过期的连接结果不得恢复服务
