# Proposal

## Why

neko-harness 的 Pi 依赖锁在 `1.8.0`，上游已发布全部八个 `1.9.1` 包。跟进正式版本可以采用 Durable 的增量提示词、Codemode 工具发现与 MCP stdio 关停修复，同时处理 Chord 握手和持久化文档的兼容变化。

## What Changes

- 将全部八个 `@earendil-works/*` 直接依赖和锁文件统一对齐到 npm `1.9.1`，以 `v1.9.1` 标签和发布包为基线。
- **BREAKING**：升级到 Chord 链路协议 `5`，将 neko 应用协议升级到 `18`，旧客户端和旧网关收到明确的更新、重启提示。移动 API 继续使用独立的 v1 协议。
- **BREAKING**：使用上游 `pi.live` v4 迁移，保留既有会话和未到期的生成、压缩重试。回退到使用 Pi `1.8.0` 的发布版时，已写入的 v4 文档无法由旧运行时读取，需要升级前的备份。
- 采用上游 Codemode `api()` 和工具级 namespace，使脚本按服务器发现 MCP 工具。保留既有脚本查找入口、未登录提示、权限审批和 Plan 限制。
- 跟进 pi-env 的异步关停与 npm、桌面运行时打包验证，按新版本对账模型与凭据目录。文件补全的模糊索引和上游新增 OAuth 服务留待独立变更。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-runtime`：建立 Pi 1.9.1 的旧会话、持久重试与图片工具兼容基线。
- `session-gateway`：定义 Chord 5、应用协议 18 的兼容与拒连行为，并传递压缩重试的开始时间。
- `codemode`：脚本可用 `api()` 查询当前会话的可调用工具与命名空间。
- `mcp-servers`：通过 `api()` 发现每个服务器的工具和登录提示，验证 stdio 有界关停。
- `model-providers`：以 Pi 1.9.1 的内置模型和纯 API Key 认证目录为准。

## Impact

- 根包、`packages/{core,gateway,tui,web}/package.json`、`pnpm-lock.yaml` 和 npm、Electron 运行时验证。
- Core 的 Durable 投影、MCP 注册与工作区 daemon 生命周期，Gateway 的兼容协商和压缩状态契约。
- 已运行的 TUI/Web 和网关须同步更新并重启。升级前的数据目录备份是回退时的恢复点。
