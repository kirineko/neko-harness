# Design

## Context

动机与改动范围见 `proposal.md`，行为契约见 `specs/{agent-runtime,model-providers,session-gateway,mcp-servers}/spec.md`。当前代码库在 Pi `1.7.0` 下的约束与核对结果如下：

- **Chord 1.8.0 协议与兼容面**：`PROTOCOL_VERSION` 从 `2` 升至 `4`（v3 引入 `listOf`/`whileFollowed` 的编号 follow set，v4 引入 `ticks` 授权索引）。仓库内 16 个 `remote(...)` 契约均不使用 `defineState`/`self.state`、`grantable`/`flags`、`self.list`、自定义 `FacetHost` 或 `SyncFileSystem`；`packages/gateway/src/contract.ts` 的 `ClientWrapped` 保留键 `"granted"` 仍与 `Reference<C>.granted` 兼容；`HostError` 无新增需过滤的断链类型，`gateway.ts` 中 `toHostError` 保持过滤 `link_closed` 与面向客户端的 `activation_failed`。
- **`pi-durable` 1.8.0 存储与文件接口**：
  - `SqliteStorage` 新增 migration v3，将 `tasks.kind`、`submissions.request_id`、`documents.kind`/`key_value` 从 JSON 字面量原地改写为纯文本；迁移前执行 `CHECK` 拒绝含孤立代理项或 NUL 的记录。仓库中无直接手写 SQL 查询这些表，但迁移后的库不可再由 1.7 及更早版本回开。
  - `FileSystem` 新增必选 `flushDir(path, context)`，仓库内仅消费上游 `LocalExecutionEnv`（`pi-env`）与 `NodeExecutionEnv`（`pi-durable`），无自定义 `FileSystem` 实现。
  - 新增基于 `@earendil-works/pi-images@0.1.1`（WASM）的低内存图片处理器 `@earendil-works/pi-durable/images/pi-images/node`（`createNodePiImages`），与现有 Photon 共享同一套 `ImageProcessor` 接口与 worker 宿主，12MP JPEG 峰值内存由 ~229 MiB 降至 ~18 MiB、耗时由 ~1.4 s 降至 ~0.2 s。
- **`pi-mcp` 1.8.0 协议与配置**：`McpClient` 默认 `protocol: "auto"`，先发 `initialize`，遇无状态服务器拒绝后自动回退 `server/discover` 走 MCP `2026-07-28`；`validateMcpServerConfig` 已校验可选 `protocol`（`"auto"` / `"2026-07-28"`）。当前 `packages/core/src/mcp-config.ts` 的 `parseEntry` 与 `serializeServerInput`、`packages/gateway/src/contract.ts` 的 `mcpBaseConfigFields` 以及 `packages/web/src/client/components/mcp-settings-panel.tsx` 的 `draftFromServer` / `buildConfigInput` 尚未保留与透传该字段。
- **`pi-ai` / `pi-codemode` / `pi-env` / `pi-schema` / `pi-tui` 1.8.0**：`pi-ai` 33 个纯 API-Key provider 及主/回退环境变量无任何变更（`provider-settings.test.ts` 对账无需修改）；`pi-env` 守护进程版本升至 `1.8.0` 并新增 `fsyncdir` 特性；`pi-codemode`、`pi-schema`、`pi-tui` 无破坏性变更。

## Goals / Non-Goals

**Goals:**

- 将全部 8 个 `@earendil-works/*` 依赖精确升级并锁定到 `1.8.0`，刷新 `pnpm-lock.yaml`，确保依赖树无 `1.7.0` 与 `1.8.0` 混装。
- 递增本地应用协议至 `APPLICATION_PROTOCOL = 14`，对齐 Chord `PROTOCOL_VERSION = 4`，并验证拒绝 Pi 1.7（`protocol: 2`）及更早对端，同时保持移动 API v1 与桌面端协议独立兼容。
- 将 `read` 工具的图片处理器切换至 `createNodePiImages()`，同步加固生产包冒烟与桌面端内置运行时打包校验。
- 打通 MCP `protocol`（`"auto"` / `"2026-07-28"`）在 `mcp.json` → `core` → `gateway` → Web 表单保存链路中的解析、透传与保真写回。

**Non-Goals:**

- 不采纳 `reference/pi` `main` 上位于 `v1.8.0` 之后的 `[Unreleased]` 变更（Chord protocol v5、`Brand` 类型化 ID、`pi-env agent` 后量子 TLS 等）。
- 不替换 `packages/core/src/images.ts` 与 `image-metadata.ts` 中用于用户上传附件与元数据解析的 `sharp`（仅切换 `read` 工具的 `ImageProcessor`）。
- 不为 MCP 新增复杂的 Web 协议下拉控件、不接入 `McpClient.listen(filter)` / `onExtensionResult` / `pi-env agent` / Chord `listOf` / `ticks` 业务功能。
- 不改动 `apps/mobile` Dart 代码或移动 API 协议版本。

## Decisions

### D1. 全部 `@earendil-works/*` 精确锁定 `1.8.0`

将根 `package.json` 与 `packages/{core,gateway,tui,web}/package.json` 中的全部 8 个 `@earendil-works/*` 依赖精确锁定为 `1.8.0`，执行 `pnpm install` 更新 `pnpm-lock.yaml`。

替代方案：分包升级或使用 `^1.8.0`——不可行，仓库要求 Pi 实验性依赖全量精确锁版本且 `pi-durable` / `pi-env` 强绑定同版本 `chord`。

### D2. Chord 链路协议 v4 与 `APPLICATION_PROTOCOL = 14`

```text
  旧 1.7 客户端 (protocol=2)          1.8 网关 (protocol=4, APP=14)
+---------------------------+       +-------------------------------+
| hello { protocol: 2 }     | ====> | Chord 握手层直接拒绝 protocol 2 |
| 触发 protocol_error / 关闭 | <==== | 映射为 ApplicationProtocolError |
+---------------------------+       +-------------------------------+
                                    | 移动端 HTTPS/WSS JSON-RPC v1   |
                                    | (独立端口与协议，完全不受影响)    |
                                    +-------------------------------+
```

- 将 `packages/core/src/application-version.ts` 的 `APPLICATION_PROTOCOL` 从 `13` 递增至 `14`，同步 `packages/gateway/test/mcp.test.ts` 中的断言。
- 在 `packages/gateway/test/protocol-version.test.ts` 中新增 `protocol: 2`（模拟 Pi 1.7 对端）的双向握手拒绝用例，与既有 `protocol: 1`、`protocol: 999` 一起保障旧端不静默悬挂、不影响健康连接。

替代方案：不递增 `APPLICATION_PROTOCOL`、仅依赖 Chord 底层 `PROTOCOL_VERSION = 4` 拒连——不推荐，应用协议号与底层不兼容变更同步递增可保证 `neko-app://app`、`/api/info` 及更新提示的协议版本比对一致。

### D3. `read` 工具图片处理器切换至 `createNodePiImages()`

- `packages/core/src/runtime.ts` 将 `createNodePhotonImages`（`@earendil-works/pi-durable/images/node`）替换为 `createNodePiImages`（`@earendil-works/pi-durable/images/pi-images/node`）。`createNodePiImages()` 默认启用独立 worker 线程（空闲 30 s 自动退出回收 WASM 内存，无法启 worker 时自动回落当前线程），行为与原 Photon worker 一致且内存峰值下降一个数量级。
- `scripts/stage-desktop-runtime.ts` 的 `verifyStagedRuntime` 将必需路径校验从 `@silvia-odwyer/photon/photon_rs_bg.wasm` 更新为同时校验 `@earendil-works/pi-images/pi-images.wasm` 与 `@earendil-works/pi-durable/dist/images/pi-images/node-worker.js`（不再假设仅存在 Photon），并同步更新 `apps/desktop/test/runtime-staging.test.ts`。
- `scripts/package-sdk-smoke.mjs` 同步切换至 `createNodePiImages({ idleMs: 30 })`，验证 `pi-images.wasm`、`images/pi-images/node-worker.js`、真实缩放/BMP 转换诊断，以及 `pi-env` 守护进程版本 `1.8.0` 与 `listFiles`/`fsyncdir` 特性。

替代方案：保留 Photon、等后续单独变更再切 `pi-images`——`pi-images` 已随 `pi-durable@1.8.0` 默认安装进依赖树，切换仅涉及 1 行业务代码加打包冒烟对齐，立即消除大图读取的内存尖峰。

### D4. MCP `protocol` 配置解析、透传与保真写回

- `packages/core/src/mcp-types.ts`：新增 `MCP_PROTOCOLS = ["auto", "2026-07-28"] as const`、`McpProtocolMode` 与 `isMcpProtocolMode`，在 `McpServerConfigBase` 中增加可选 `readonly protocol?: McpProtocolMode`。
- `packages/core/src/mcp-config.ts`：
  - `parseEntry` 从 `validateMcpServerConfig` 结果中读取 `result.config.protocol`（仅在存在时写入 `input.protocol`）；
  - `serializeServerInput` 在 `input.protocol !== undefined && input.protocol !== "auto"` 时写出 `entry.protocol = input.protocol`（缺省 `"auto"` 保持 `mcp.json` 简洁，与 `exposure` 规则一致）；
  - `serverConfigHash` 对 `server.input` 取哈希，自动将 `protocol` 变更纳入重连触发条件。
- `packages/core/src/mcp-manager.ts`：构造 `new McpClient(...)` 时透传 `...(rt.server.input.protocol !== undefined ? { protocol: rt.server.input.protocol } : {})`。
- `packages/gateway/src/contract.ts`：`mcpBaseConfigFields` 增加 `protocol: opt(oneOf(["auto", "2026-07-28"]))`；`server-services.ts` 通过 `{ ...input.config, ... }` 自动透传。
- `packages/web/src/client/components/mcp-settings-panel.tsx`：`ServerFormDraft`、`draftFromServer` 与 `buildConfigInput` 保留并原样回传 `protocol` 字段（不新增多余表单控件，用户可通过原始 `mcp.json` 编辑器配置 `"protocol": "2026-07-28"`，再用表单修改描述/超时等字段时不会被覆盖丢失）。

替代方案：只依赖 `McpClient` 默认 `"auto"`、不透传 `protocol`——会导致在 `mcp.json` 手工声明 `"protocol": "2026-07-28"` 的用户无法跳过 `initialize` 探测，且在 Web 表单编辑保存其他字段时静默抹掉该字段。

## Risks / Trade-offs

- [SQLite schema v3 迁移为单向升级，迁移后的 `~/.neko/neko.sqlite` 无法再由 Pi 1.7 及更早版本回开] → 验证阶段构造 1.7 格式 SQLite 副本执行原地打开回归测试，确认会话、任务、文档与待办完整恢复，并在后续发布说明中明确标注不可降级。
- [旧库若存在异常孤立 UTF-16 代理项或 NUL 字符，SQLite v3 迁移 `CHECK` 约束会拒绝迁移并终止打开] → 这是上游刻意的数据完整性保护；正常文本/UUID/工具名均不含孤立代理项或 NUL，且存储错误会沿既定故障路径上报而非静默损坏数据。
- [`createNodePiImages` 在单文件打包或裁剪后的桌面端 `extraResources/runtime/` 中需要解析 `@earendil-works/pi-images/pi-images.wasm` 与 `node-worker.js`] → 在 `scripts/stage-desktop-runtime.ts` 与 `scripts/package-sdk-smoke.mjs` 中显式校验这两个文件的存在与端到端图片缩放/转换冒烟。
- [`pi-mcp@1.8.0` 升级 `cross-spawn@7.1.2` 后，Windows 上将参数拼在 `command` 字符串里的不规范配置（如 `"command": "npx -y foo"`）会失败] → 这本就不符合 `command` + `args` 分离规范且修复了命令注入漏洞（GHSA-ghv9-86vm-4v8m），与 Linux/macOS 行为统一。

## Migration Plan

1. **升级依赖**：修改根 `package.json` 与 `packages/{core,gateway,tui,web}/package.json` 中全部 `@earendil-works/*` 至 `1.8.0`，运行 `pnpm install` 刷新 `pnpm-lock.yaml`，核对无 `1.7.0` 残留。
2. **Core 适配**：更新 `application-version.ts`（`13 → 14`）、`runtime.ts`（`createNodePiImages`）、`mcp-types.ts`、`mcp-config.ts`、`mcp-manager.ts`，补充 MCP `protocol` 解析/写回/透传测试与 SQLite 1.7 迁移回归验证。
3. **Gateway 与 Web 适配**：更新 `packages/gateway/src/contract.ts`、`packages/web/src/client/components/mcp-settings-panel.tsx`、`packages/gateway/test/mcp.test.ts` 与 `packages/gateway/test/protocol-version.test.ts`。
4. **打包校验与文档**：更新 `scripts/stage-desktop-runtime.ts`、`apps/desktop/test/runtime-staging.test.ts`、`scripts/package-sdk-smoke.mjs` 与 `AGENTS.md`，依次跑通 `pnpm build`、`pnpm check`、`pnpm test`、`pnpm build:release` 与 `pnpm test:package`。
5. **回滚策略**：合入前可直接还原 `package.json`、`pnpm-lock.yaml` 与源码改动；验证 SQLite 原地迁移时始终使用临时目录副本，不污染本机真实 `~/.neko/neko.sqlite`。
