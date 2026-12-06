# Proposal

## Why

neko-harness 当前将全部 `@earendil-works/*` 依赖精确锁定在 `1.7.0`，而上游 Pi `1.8.0` 已全线发布（`reference/pi` 含 `v1.8.0` 标签）。`1.8.0` 包含多项对 neko-harness 直接有益的修复与升级：DeepSeek 提示词缓存修复（`deepseek-flash` 中途更新保留前缀缓存）、Windows Git Bash >8 KB 长命令截断修复、`cross-spawn` 7.1.2 安全补丁、Codemode `const tools` 阴影修复、`observeConversation` 首帧内存泄漏修复、TUI 输入与按键修复，以及性能提升 7 倍/内存降低 12 倍的 `@earendil-works/pi-images` 图片处理器和 MCP `2026-07-28` 无状态协议支持；同时 Chord 链路协议从 v2 升至 v4、SQLite 存储自动迁移至 schema v3，需要同步升级应用协议与验证基线。

## What Changes

- **依赖统一锁定 `1.8.0`**：将根包与 `packages/{core,gateway,tui,web}` 使用的 `@earendil-works/{chord,pi-ai,pi-codemode,pi-durable,pi-env,pi-mcp,pi-schema,pi-tui}` 精确锁定到 npm 发布的 `1.8.0`，刷新 `pnpm-lock.yaml`；`v1.8.0` 之后 `reference/pi` `main` 分支上的 `[Unreleased]` 提交（Chord protocol v5、`Brand` 类型化 ID 等）不纳入本次变更。
- **BREAKING（本地网关协议）** `packages/gateway` 与 `packages/core` 对齐 `@earendil-works/chord@1.8.0` 的 `PROTOCOL_VERSION = 4`：
  - 将 `packages/core/src/application-version.ts` 中的 `APPLICATION_PROTOCOL` 从 `13` 递增至 `14`，同步更新 `packages/gateway/test/mcp.test.ts` 的断言；
  - 在 `packages/gateway/test/protocol-version.test.ts` 中新增对 Pi 1.7（`protocol: 2`）及非匹配协议版本的握手拒绝与 `ApplicationProtocolError` 映射回归；
  - 移动入口继续走独立的 HTTPS/WSS JSON-RPC v1，`apps/mobile` 与已配对设备不受影响。
- **SQLite 存储基线升级至 schema v3（自动原地迁移）**：
  - `@earendil-works/pi-durable@1.8.0` 将索引字符串列（`tasks.kind`、`submissions.request_id`、`documents.kind`/`key_value`）从 JSON 字面量改为纯文本并在首次打开时自动迁移 `1.4` / `1.5` / `1.6` / `1.7` 既有数据库；迁移后不再支持回退到 Pi 1.7 及更早版本打开；
  - 核对仓库无自定义 `FileSystem` 实现（`flushDir` 由上游 `LocalExecutionEnv` / `NodeExecutionEnv` 原生提供），并验证 1.7 SQLite 数据库副本原地升级回归。
- **图片处理器切换至 `@earendil-works/pi-images`（低成本性能加分项）**：
  - `packages/core/src/runtime.ts` 将内置 `read` 工具的图片处理器从 `createNodePhotonImages()` 切换为 `pi-durable 1.8.0` 新增的 `createNodePiImages()`（`@earendil-works/pi-durable/images/pi-images/node`，复用 `pi-durable` 直接依赖的 `@earendil-works/pi-images` WASM，12MP JPEG 耗时由 ~1.4 s 降至 ~0.2 s、峰值内存由 ~229 MiB 降至 ~18 MiB）；
  - 同步更新 `scripts/stage-desktop-runtime.ts`、`apps/desktop/test/runtime-staging.test.ts` 与 `scripts/package-sdk-smoke.mjs` 的内置运行时与生产包冒烟校验（验证 `pi-images.wasm`、`images/pi-images/node-worker.js` 及 `pi-env` 守护进程版本 `1.8.0` + `fsyncdir`）。
- **MCP `protocol` 字段透传与 `2026-07-28` 无状态协议支持（低成本能力加分项）**：
  - 在 `packages/core/src/mcp-types.ts`、`mcp-config.ts`、`mcp-manager.ts` 与 `packages/gateway/src/contract.ts` 中增加可选 `protocol?: "auto" | "2026-07-28"`（`server-services.ts` 通过展开自动透传、无需改动；缺省 `"auto"`，自动兼容既有有状态服务器并在 `initialize` 被拒时回退 `2026-07-28` 无状态协议）；
  - 在 `mcp.json` 读取、序列化、`McpClient` 构造、配置哈希与 Web `/settings/mcp` 表单编辑写回中保留并透传 `protocol`，避免在 UI 修改其他字段时丢失用户手工配置的 `"protocol": "2026-07-28"`。
- **模型目录与文档同步**：
  - `pi-ai@1.8.0` 的 33 个纯 API-Key 模型 provider 及环境变量与 `1.7.0` 完全一致，`credential-providers.ts` 无需新增或移除条目，仅将 `model-providers` 规格基线更新为 Pi 1.8.0；
  - 更新 `AGENTS.md`（「Pi 1.7 使用要点」升级为「Pi 1.8 使用要点」，同步 `APPLICATION_PROTOCOL = 14`、Chord link protocol v4、SQLite schema v3、`createNodePiImages()` 与 MCP `protocol`）。

## Capabilities

### New Capabilities

无；沿用现有能力边界。

### Modified Capabilities

- `agent-runtime`: 将持久化会话的 SDK 恢复基线更新至 Pi 1.8.0（原地迁移 1.4/1.5/1.6/1.7 存储至 SQLite schema v3，迁移后不支持回退到 1.7 及更早版本），并将 `read` 工具的图片处理器切换为 `@earendil-works/pi-images`。
- `model-providers`: 内置 provider 目录的基线更新为已安装 Pi 1.8.0，目录成员与环境变量保持不变。
- `session-gateway`: 本地 Chord 传输升级至链路协议版本 4 并递增应用协议版本至 14，明确拒绝 Pi 1.7（protocol 2）及更早版本的对端，同时保持移动入口独立兼容。
- `mcp-servers`: 全局 `mcp.json` 配置、网关契约与连接池支持可选 `protocol`（`"auto"` / `"2026-07-28"`）并默认自动兼容 MCP `2026-07-28` 无状态协议，写回配置时保留该字段。

## Impact

- 依赖清单：根 `package.json`、`packages/{core,gateway,tui,web}/package.json` 与 `pnpm-lock.yaml`；全部 `@earendil-works/*` 直接与传递依赖统一至 `1.8.0`（及 `pi-durable` 传递依赖 `@earendil-works/pi-images@0.1.1`）。
- Core：`application-version.ts`（`APPLICATION_PROTOCOL = 14`）、`runtime.ts`（`createNodePiImages`）、`mcp-types.ts`、`mcp-config.ts`、`mcp-manager.ts` 及对应单元测试。
- Gateway：`contract.ts`（`mcpBaseConfigFields` 增加可选 `protocol`，`server-services.ts` 经对象展开自动透传无需改动）及 `protocol-version.test.ts`、`mcp.test.ts`。
- Web / TUI / Mobile：Web `/settings/mcp` 表单保存时保留 `protocol` 字段（不新增复杂控件或破坏既有布局），`web` / `tui` 同步 `package.json` 锁版本；`apps/mobile` 线上协议与 Dart 代码不受影响。
- 脚本与桌面打包：`scripts/package-sdk-smoke.mjs`、`scripts/stage-desktop-runtime.ts` 与 `apps/desktop/test/runtime-staging.test.ts`。
- 文档：更新 `AGENTS.md`。
