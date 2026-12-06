# Spec Delta

## MODIFIED Requirements

### Requirement: 全局 mcp.json 配置格式与单一真相

系统 SHALL 以数据目录下的全局 `mcp.json`（默认 `~/.neko/mcp.json`）作为 MCP 配置的唯一持久化真相，采用标准 `{ "mcpServers": { "<name>": { ... } } }` 格式。服务器名 MUST 仅含字母、数字、`_` 与 `-`，且 `-` 替换为 `_` 后不得与其他服务器冲突。每条配置 MUST 为 `stdio`（`command`，可选 `args`/`env`/`cwd`）或 `Streamable HTTP`（`http`/`https` `url`，可选 `headers`/`oauth`）；声明 `type: "sse"` MUST 被拒绝。两类条目均支持 `enabled`（默认 `true`）、`description`、`timeout`（正数秒）、`exposure`（`"auto"`/`"direct"`，默认 `"auto"`）与可选 `protocol`（`"auto"`/`"2026-07-28"`，默认 `"auto"`，自动兼容既有有状态 MCP 服务器并在 `initialize` 被拒时回退至 MCP `2026-07-28` 无状态协议；无状态服务器暂不订阅 `list_changed` 热推送，工具变化需手动重连刷新）。UI 与 API 的配置写操作 MUST 校验后原子写回该文件并保留既有 `protocol` 配置，失败时不破坏原文件。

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
