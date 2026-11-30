# Proposal

## Why

neko-harness 当前将全部 `@earendil-works/*` 依赖精确锁定在 `1.6.0`，而上游 Pi `1.7.0` 已发布（`reference/pi` 含 `v1.7.0` 标签，整合了 `1.6.1` 与 `1.7.0`）。`1.7.0` 中 `@earendil-works/chord` 移除了远程契约的 `variants`/`Held` 并将链路协议升至版本 2，`@earendil-works/pi-durable` 将 `ToolPark`/`SignalState` 切换为扁平 tagged union 并将事务内提交方法重命名为 `admit(tx, draft)`，`@earendil-works/pi-mcp` 正式导出了 `createMcpResultSchema`/`toMcpModelContent`，同时包含 Windows Git Bash 探测、进程会话级清理、TUI Kitty 图片/Markdown/大文本粘贴线性复杂度等重要修复；及时对齐 `1.7.0` 可避免在后续迭代中累积多代协议与接口迁移成本。

## What Changes

- 将根包与 `packages/{core,gateway,tui,web}` 使用的 `@earendil-works/{chord,pi-ai,pi-codemode,pi-durable,pi-env,pi-mcp,pi-schema,pi-tui}` 精确锁定到 npm 发布的 `1.7.0`，同步刷新 `pnpm-lock.yaml`；`v1.7.0` 之后 `reference/pi` `main` 分支上的未发布提交（如 Chord protocol v3/v4、`ticks`、MCP `2026-07-28` 无状态修订）不纳入本次变更。
- **BREAKING（本地网关协议）** `packages/gateway` 对齐 `@earendil-works/chord@1.7.0`，并将 `APPLICATION_PROTOCOL` 从 `12` 递增到 `13`：
  - 契约去 `variants`：15 个核心远程契约（`packages/gateway/src/contract.ts`）与 `NekoMobileAdmin`（`packages/gateway/src/mobile/admin.ts`，共 16 个）移除外层 `variants` 包装，直接平铺 `state` / `methods`；全部 `facetHost.serve` 工厂函数不再返回 `{ variant, members }`，直接返回成员对象；
  - 移除已删除的 `Held<C>` 概念：`packages/gateway` 统一收口为 `Reference<C>`、`ClientRef<C>` 与 `wrapClientRef`（删除过时的 `ClientHeld` / `wrapClientHeld`，`contract.ts` 中 15 个 `ClientHeld<typeof …>` 导出类型别名改为 `ClientRef<typeof …>`），`ClientWrapped` 保留键由 `"variant"` 调整为 `"granted"`；
  - 链路协议升级至 Chord `PROTOCOL_VERSION = 2`：旧版（Pi 1.6 的 protocol 1 或 Pi ≤ 1.5 文本握手帧）对端在握手期被明确拒绝并映射为 `ApplicationProtocolError`；核对 `HostError` 新增的 `link_closed` 事件在 `toHostError` 中的上报行为；
  - 移动入口兼容不变：手机端继续走独立的 HTTPS/WSS JSON-RPC v1，`apps/mobile` 与已配对设备无需改动。
- `packages/core` 对齐 `@earendil-works/pi-durable@1.7.0` 与 `@earendil-works/pi-mcp@1.7.0`：
  - `ToolPark` 扁平 tagged union：`user-questions.ts` 与 `subagents.ts` 的停放返回值改为 `{ kind: "sleep", ... }` / `{ kind: "wait", ... }`，`nested-changes.ts` 与 `subagent-recovery.test.ts` 的停放判别改为 `result.kind !== undefined`（`tool-approvals.ts` 中 `beforeTool` 仍保持 `{ sleep: { signals } }`）；
  - 事务内提交改名：`runtime.ts` 中 `target.submit(tx, draft)` 改为 `target.admit(tx, draft)`；
  - `SignalState` tagged union：`subagents.ts` 中 `readSignal` 判别由 `"value" in signaled` 改为 `signaled?.kind === "value"`；
  - 清理 MCP 1.6.0 兼容垫片：`packages/core/src/mcp-result.ts` 删除本地复制实现，仅保留薄封装 `formatMcpCallResult`，`mcp-tools.ts` 与测试直接从 `@earendil-works/pi-mcp` 导入 `createMcpResultSchema` 与 `toMcpModelContent`。
- 存储与模型目录边界：SQLite schema 保持 migration v2 不变，`1.4` / `1.5` / `1.6` 存储原地打开且不清理数据；`pi-ai` 的 33 个纯 API-Key 模型 provider 及环境变量全部保持不变，无需修改 `credential-providers.ts`；`model-providers` 主 spec 中「已安装 Pi 1.6.0」的目录基线表述同步为 1.7.0。
- 发布冒烟 `scripts/package-sdk-smoke.mjs` 校验的 `pi-env` 守护进程版本由 `1.6.0` 改为 `1.7.0`（该版本取自 npm 包版本，不更新则 `pnpm test:package` 失败）。
- 更新 `AGENTS.md`（「Pi 1.6 使用要点」升级为「Pi 1.7 使用要点」，同步 `APPLICATION_PROTOCOL = 13`、Chord 无 `variants`/`Held` 与 link protocol v2、`ToolPark`/`SignalState` tagged 形状与 `admit(tx, draft)`）；不发版、不主动 git commit。

## Capabilities

### New Capabilities

无；沿用现有能力边界。

### Modified Capabilities

- `agent-runtime`: 将持久化会话的 SDK 恢复基线更新至 Pi 1.7.0，明确原地打开 1.4/1.5/1.6 存储继续使用。
- `model-providers`: 内置 provider 目录的基线更新为已安装 Pi 1.7.0，目录成员不变。
- `session-gateway`: 本地 Chord 传输升级至链路协议版本 2 并递增应用协议版本，明确拒绝 Pi 1.6（protocol 1）及更早版本的对端，同时保持移动入口协议独立兼容。

## Impact

- 依赖清单：根 `package.json`、`packages/{core,gateway,tui,web}/package.json` 与 `pnpm-lock.yaml`；全部 `@earendil-works/*` 直接与传递依赖统一至 `1.7.0`。
- Core：`application-version.ts`（`APPLICATION_PROTOCOL = 13`）、`user-questions.ts`、`subagents.ts`、`nested-changes.ts`、`runtime.ts`、`mcp-result.ts` 及 `subagent-recovery.test.ts` 等测试。
- Gateway：`contract.ts`、`index.ts`、`server-services.ts`、`session-host.ts`、`subagent-host.ts`、`client-session.ts`、`gateway.ts`、`watch.ts`、`mobile/{admin,listener}.ts` 及 `contract.test.ts`、`protocol-version.test.ts`、`mcp.test.ts`（写死的 `APPLICATION_PROTOCOL` 断言 12 → 13）等测试。
- Web / TUI / Mobile：业务代码无需改写（`web` 与 `tui` 仅同步 `package.json` 锁版本，`apps/mobile` 线上协议与 Dart 代码不受影响）。
- 脚本：`scripts/package-sdk-smoke.mjs` 的守护进程版本断言。
- 文档：更新 `AGENTS.md` 中的 Pi 使用要点。
