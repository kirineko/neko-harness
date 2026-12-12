# Spec Delta

## MODIFIED Requirements

### Requirement: 全局 mcp.json 配置格式与单一真相

系统 SHALL 以数据目录下的全局 `mcp.json`（默认 `~/.neko/mcp.json`）作为 MCP 配置的唯一持久化真相，采用标准 `{ "mcpServers": { "<name>": { ... } } }` 格式。服务器名 MUST 仅含字母、数字、`_` 与 `-`，且 `-` 替换为 `_` 后不得与其他服务器冲突。每条配置 MUST 为 `stdio`（`command`，可选 `args`/`env`/`cwd`）或 `Streamable HTTP`（`http`/`https` `url`，可选 `headers`/`oauth`）；声明 `type: "sse"` MUST 被拒绝。UI 与 API 的配置写操作 MUST 校验后原子写回该文件并保留既有 `protocol` 配置，失败时不破坏原文件。

#### Scenario: 首次运行无 mcp.json
- **WHEN** 数据目录下不存在 `mcp.json`
- **THEN** 系统视为空配置，不报错、不创建额外工具，也不写入空配置文件，直到用户主动通过 API 或 UI 保存配置

#### Scenario: 单条非法配置不阻断其他服务器
- **WHEN** `mcp.json` 包含一个合法 stdio 服务器与一个声明 `type: "sse"` 的非法条目
- **THEN** 合法服务器正常加载并连接，非法条目被跳过并在配置错误列表中报告原因

#### Scenario: 命名空间冲突被拒绝
- **WHEN** 配置中同时存在 `my-docs` 与 `my_docs`
- **THEN** 后者被拒绝并说明工具命名空间冲突，前者不受影响

#### Scenario: UI 编辑写回同一份 mcp.json
- **WHEN** 用户在 Web 端新增或修改一个 MCP 服务器并保存
- **THEN** 变更原子写入 `~/.neko/mcp.json`，文件格式可被外部 MCP 客户端直接识别；再次手动打开该文件可见完全一致的配置

#### Scenario: 保留并透传 MCP 无状态协议配置
- **WHEN** `mcp.json` 中某服务器配置了 `"protocol": "2026-07-28"`，用户在 Web 端修改该服务器的描述并保存，或网关建立与该服务器的连接
- **THEN** 写回 `mcp.json` 后 `"protocol": "2026-07-28"` 保持不变，且连接该服务器时将 `protocol: "2026-07-28"` 透传给 MCP 客户端；非法 `protocol` 值在解析时被拒绝并记入条目错误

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

#### Scenario: 连接中转为已连接但无工具

- **WHEN** 服务正在连接且没有可用工具，随后成功返回空工具列表
- **THEN** 提示词和脚本发现中的命名空间从连接中变为普通空命名空间，未注册成员不再等待；仅支持 OAuth 不产生待登录提示

#### Scenario: 等待期间要求登录

- **WHEN** 正在连接的服务返回授权挑战，前后工具列表均为空
- **THEN** 服务退出连接等待，发现入口保留命名空间和 Web 设置或 TUI /mcp 登录指引，未授权工具不会执行

#### Scenario: 失败、重连与移除

- **WHEN** 服务进入 error 或 disconnected，随后实际开始重连，最终被禁用或移除
- **THEN** 退避期间不声明 pending，实际重连时恢复 pending，禁用或移除后撤销命名空间，过期的连接结果不得恢复服务

## ADDED Requirements

### Requirement: MCP 服务器条目通用选项与 protocol 配置

两类条目 SHALL 均支持 `enabled`（默认 `true`）、`description`、`timeout`（正数秒）、`exposure`（`"auto"`/`"direct"`，默认 `"auto"`）与可选 `protocol`（`"auto"`/`"2026-07-28"`，默认 `"auto"`，自动兼容既有有状态 MCP 服务器并在 `initialize` 被拒时回退至 MCP `2026-07-28` 无状态协议；无状态服务器暂不订阅 `list_changed` 热推送，工具变化需手动重连刷新）。

#### Scenario: 条目选项取缺省值

- **WHEN** `mcp.json` 中某服务器条目没有声明 `enabled`、`exposure` 与 `protocol`
- **THEN** 该条目按 `enabled: true`、`exposure: "auto"`、`protocol: "auto"` 处理

#### Scenario: 自动协议回退至无状态协议

- **WHEN** 服务器的 `protocol` 为 `"auto"`，且服务器拒绝 `initialize`
- **THEN** 系统回退至 MCP `2026-07-28` 无状态协议建立连接

#### Scenario: 无状态服务器工具变化需手动重连

- **WHEN** 已连接的无状态服务器的工具发生变化
- **THEN** 系统不依赖 `list_changed` 热推送刷新，用户手动重连后才看到变化

### Requirement: Codemode 会话中仅对连接中的 MCP 服务声明 pending

在允许使用 MCP 的 Codemode 会话中，系统 SHALL 仅对正在连接的已启用服务声明 pending。即使工具列表始终为空，状态变化也 MUST 刷新影响发现和等待的声明。

#### Scenario: 仅连接中的服务声明 pending

- **WHEN** 允许使用 MCP 的 Codemode 会话里，一个已启用服务正在连接，另一个已启用服务已连接
- **THEN** 只有正在连接的服务声明 pending

#### Scenario: 工具列表始终为空时状态变化仍刷新声明

- **WHEN** 正在连接的服务的工具列表始终为空，随后连接状态发生变化
- **THEN** 影响发现和等待的声明随状态变化刷新
