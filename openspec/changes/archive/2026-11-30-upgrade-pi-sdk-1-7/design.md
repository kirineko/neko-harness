# Design

## Context

动机、版本边界与改动范围见 `proposal.md`，行为契约见 `specs/{agent-runtime,model-providers,session-gateway}/spec.md`。当前代码库在 `1.6.0` 下需要对齐 `1.7.0`（含 `1.6.1`）的技术约束如下：

- **Chord 1.7.0 契约与引用模型收敛**：`packages/gateway/src/contract.ts`（15 个远程契约）与 `packages/gateway/src/mobile/admin.ts`（`NekoMobileAdmin`）目前全部通过 `variants: { ready/admin: { ... } }` 声明；`server-services.ts`、`session-host.ts`、`subagent-host.ts`、`mobile/admin.ts` 与 `contract.test.ts` 的 `facetHost.serve` 工厂均返回 `{ variant, members }`；客户端引用类型同时存在 `ClientRef<C>`（`Reference<C>`）与 `ClientHeld<C>`（`Held<C>`）。Chord `1.7.0` 彻底移除了 `variants`、`ref.variant`、`Held<C>` 与 `RefIn`，将 `PROTOCOL_VERSION` 从 `1` 升至 `2`，并在 `HostError` 中新增心跳断链事件 `link_closed`。
- **`pi-durable` 1.6.1+ 判别式 tagged union 与事务提交命名**：
  - `ToolPark` 由嵌套键 `{ sleep: { ... } }` / `{ wait: { ... } }` 改为扁平 tagged 形式 `{ kind: "sleep", ... }` / `{ kind: "wait", ... }`，结果类型声明 `kind?: never`；
  - `ToolHooks.beforeTool` 的睡眠门禁返回值仍是 `{ arguments?, block?, sleep?: GateSleep }`，并未改为 tagged 形式；
  - `Conversation.submit(tx, draft)` 重命名为 `Conversation.admit(tx, draft)`（非事务形态 `submit(draft, context)` 不变）；
  - `SignalState<T>` 由 `{ value }` / `{ expired: true }` 改为 `{ kind: "value", value }` / `{ kind: "expired" }`；
  - `Wrap` 虽改为 tagged union，但仓库全部经 `wrapTool()` / `wrapSection()` 构造，无直接字面量；`beforeCompact`、`onYield` 与自定义 `Storage.commit()` 在仓库中均未使用；SQLite schema version 仍为 `2`，`RunFailureReason` 10 项完全一致。
- **`pi-mcp` 1.6.1+ 原生结果工具**：`packages/core/src/mcp-result.ts` 在 `1.6.0` 时手工实现了与上游对齐的 `createMcpResultSchema` 与 `toMcpModelContent`，`1.6.1` 起 `@earendil-works/pi-mcp` 已正式导出这两个函数。
- **`pi-ai` 1.7.0 目录核对**：43 个内置 provider 与 `credential-providers.ts` 收录的 33 个纯 API-Key provider 及其主/回退环境变量在 `1.6.0` → `1.7.0` 之间无任何变化。

## Goals / Non-Goals

**Goals:**

- 在保持会话业务语义、SQLite 存储原地兼容、移动端 JSON-RPC v1 协议及 Web/TUI 交互行为不变的前提下，将全部 `@earendil-works/*` 依赖精确升级到 `1.7.0`，使 `pnpm build`、`pnpm check`、`pnpm test`、`pnpm build:release` 与 `pnpm test:package` 全量通过。
- 清除 `packages/gateway` 中已废弃的 `Held` 命名残留与 `packages/core/src/mcp-result.ts` 的 1.6.0 兼容垫片，保持薄封装清晰度。

**Non-Goals:**

- 不采纳 `reference/pi` `main` 上位于 `v1.7.0` 标签之后的 `[Unreleased]` 变更（Chord protocol v3/v4、`ticks`、`listOf`/`whileFollowed`、MCP `2026-07-28` 无状态修订等）。
- 不新增基于 `1.7.0` 新特性的业务功能（如 `self.follow` 重构、`grantable`/`flags` 细分权限、TUI OSC 7577 Program Resume、图片生成模型路由等）。
- 不改动 `apps/mobile` Dart 代码或移动 API 协议版本。

## Decisions

### D1. 全部 `@earendil-works/*` 依赖精确锁定 `1.7.0`

根 `package.json` 与 `packages/{core,gateway,tui,web}/package.json` 中声明的所有 `@earendil-works/{chord,pi-ai,pi-codemode,pi-durable,pi-env,pi-mcp,pi-schema,pi-tui}` 统一锁定为 `1.7.0`，刷新 `pnpm-lock.yaml` 并验证依赖树不存在 `1.6.x` 与 `1.7.0` 混装。

替代方案：分包升级或放宽为 `^1.7.0`——不可行，仓库约定 Pi 实验性包全部精确锁版本且 `pi-durable` / `pi-env` 直接依赖同版本 `chord`，混用会导致多套 `Context` 与 Chord 运行时不兼容。

### D2. Chord 1.7.0 扁平契约、工厂返回与 `ClientRef` 统一收口

- **契约声明（16 处）**：`packages/gateway/src/contract.ts` 的 15 个 `remote(...)` 契约与 `packages/gateway/src/mobile/admin.ts` 的 `NekoMobileAdmin` 去掉 `variants: { ready/admin: { ... } }`，直接把 `state`、`methods` 提升到顶层配置对象。本次契约仅做纯去 `variants` 迁移且与 `PROTOCOL_VERSION = 2` 同批生效，无旧版本 `accepts` 历史需要保留，各契约 `version` 保持不变即可（Chord 1.7.0 在 `hello` 阶段已按 protocol 2 隔离旧 1.6 对端）。
- **服务端工厂（18 处）**：`server-services.ts`（13 处）、`session-host.ts`（1 处）、`subagent-host.ts`（1 处）、`mobile/admin.ts`（1 处）及 `contract.test.ts`（2 处）中的 `facetHost.serve` 工厂去掉 `{ variant, members }` 外壳，直接返回成员映射对象。
- **统一移除 `Held` 命名**：Chord 1.7.0 删除 `Held<C>` 并让 `host.hold(...)` 与 `host.get(...)` 统一返回 `Reference<C>`。删除 `contract.ts` 与 `index.ts` 中的 `ClientHeld` 和 `wrapClientHeld`，在 `contract.ts`、`client-session.ts`、`mobile/listener.ts`、`watch.ts` 中全部改用 `ClientRef` 与 `wrapClientRef`；`contract.ts` 末尾 15 个导出类型别名 `ClientHeld<typeof X>` 同步改为 `ClientRef<typeof X>`；`ClientWrapped<R>` 保留属性列表从 `"release" | "retry" | "state" | "variant"` 更新为 `"release" | "retry" | "state" | "granted"`。

替代方案：将 `ClientHeld` / `wrapClientHeld` 保留为 `ClientRef` / `wrapClientRef` 的别名——虽可少改几行调用，但会在内部网关 API 中长期残留上游已删除的过时术语；所有调用方均在 `packages/gateway` 内部（无跨包消费），一次性收口更干净。

### D3. 链路协议 v2、`APPLICATION_PROTOCOL = 13` 与 `HostError.link_closed`

```text
  旧 1.6 客户端 (protocol=1)          1.7 网关 (protocol=2, APP=13)
+---------------------------+       +-------------------------------+
| hello { protocol: 1 }     | ====> | Chord 握手层直接拒绝 protocol 1 |
| 触发 protocol_error / 关闭 | <==== | 映射为 ApplicationProtocolError |
+---------------------------+       +-------------------------------+
                                    | 移动端 HTTPS/WSS JSON-RPC v1   |
                                    | (独立端口与协议，完全不受影响)    |
                                    +-------------------------------+
```

- 将 `packages/core/src/application-version.ts` 中的 `APPLICATION_PROTOCOL` 从 `12` 递增至 `13`，与 Chord 底层 `PROTOCOL_VERSION = 2` 同步，并把 `packages/gateway/test/mcp.test.ts` 中写死的 `expect(APPLICATION_PROTOCOL).toBe(12)` 改为 `13`。
- 在 `packages/gateway/test/protocol-version.test.ts` 中显式覆盖 `protocol: 1`（模拟 Pi 1.6 旧对端）与 `protocol: 999`、以及 Pi ≤ 1.5 文本握手帧，验证服务端拒绝异常对端且不影响健康连接，客户端稳定收到 `ApplicationProtocolError`。
- 核对 `packages/gateway/src/gateway.ts` 的 `toHostError(event)`：Chord 1.7.0 新增 `link_closed`（`{ kind: "link_closed", reason: "heartbeat", role }`），该事件属于正常对端断连/心跳超时，与已过滤的客户端拒绝一样不应作为网关未捕获致命异常上报给进程级 `onError`（避免在多端睡眠唤醒或网络波动时，`main.ts` 的 `onError` 刷出误导性的 `gateway error:` 日志）。

### D4. `pi-durable` 1.7.0 Tagged Unions 与 `admit(tx, draft)`

- **`ToolPark` 扁平化**：
  - `packages/core/src/user-questions.ts`：`return { kind: "sleep", signals: [QuestionAnsweredSignal.key(created.version)] }`；
  - `packages/core/src/subagents.ts`（两处）：`return { kind: "wait", on: [cp.runnerId as TaskId], policy: "allSettled", checkpoint: cp }`；
  - `packages/core/src/nested-changes.ts` 与 `packages/core/test/subagent-recovery.test.ts`：用 `result.kind !== undefined`（`ToolExecutionResult` 显式声明 `kind?: never`）替代 `"sleep" in result || "wait" in result`。
  - **显式保留不变**：`packages/core/src/tool-approvals.ts` 中 `ToolTask.beforeTool` 的返回值类型在 1.7.0 中仍是 `{ arguments?, block?, sleep?: GateSleep }`，继续返回 `{ sleep: { signals: [ApprovalSignal.key(item.version)] } }`。
- **事务内提交**：`packages/core/src/runtime.ts` 中 `plans.decideWith` 回调内的 `await target.submit(tx, draft)` 改为 `await target.admit(tx, draft)`。
- **`SignalState` 判别**：`packages/core/src/subagents.ts` 中 `RoundTask.settle` 改为 `let settled = signaled?.kind === "value" ? signaled.value : undefined`。

### D5. `mcp-result.ts` 收口为 `@earendil-works/pi-mcp` 原生导出

`packages/core/src/mcp-result.ts` 删除本地实现的 `createMcpResultSchema`、`relocateSchema`、`toMcpModelContent`、`blockToContent` 等辅助函数，不再做无用重导出，仅保留组合 `toMcpModelContent`、`limitMcpContent` 与 `_meta` 剥离的薄封装 `formatMcpCallResult`；调用方（`packages/core/src/mcp-tools.ts` 与 `packages/core/test/mcp-result.test.ts`）直接从 `@earendil-works/pi-mcp` 导入 `createMcpResultSchema` 与 `toMcpModelContent`。现有 `packages/core/test/mcp-result.test.ts` 保持全量运行以验证行为完全一致。上游 `McpModelContentOptions` 比垫片多一个 `readResourceTool`（设置后资源链接占位文本带读取提示）；`toMcpModelContent` 在仓库内唯一调用点是 `formatMcpCallResult`，只传 `saveOutput`，所以输出与垫片一致。

## Risks / Trade-offs

- [npm 上 `1.7.0` 发布产物若存在与 `reference/pi` `v1.7.0` 标签细微的类型差异] → 第一步即锁定并执行 `pnpm install`，后续以 `node_modules/@earendil-works/*` 已安装发布包的类型定义为准，并通过 `pnpm check` 暴露所有类型不匹配。
- [`HostError` 在 1.7.0 新增 `link_closed` 可能在客户端休眠/断网时触发 `toHostError` 默认分支误报] → 在 `toHostError` 中明确忽略 `link_closed`（由客户端重连与 `ref.state` 处理），并在网关单测中覆盖验证。
- [旧版 1.6.0 网关进程与新版 1.7.0 前端并存时无法互通] → 同步递增 `APPLICATION_PROTOCOL = 13` 并依靠 Chord protocol 2 握手拒绝映射为 `ApplicationProtocolError`，沿用既有升级提示引导重启本地服务。

## Migration Plan

1. **依赖更新**：更新根 `package.json` 与 `packages/{core,gateway,tui,web}/package.json` 中全部 `@earendil-works/*` 到 `1.7.0`，运行 `pnpm install` 刷新 `pnpm-lock.yaml`，核对无多版本并存。
2. **`packages/core` 适配**：完成 `application-version.ts`、`user-questions.ts`、`subagents.ts`、`nested-changes.ts`、`runtime.ts`、`mcp-result.ts` 与 `subagent-recovery.test.ts` 修改，跑通 `pnpm test packages/core`。
3. **`packages/gateway` 适配**：完成 `contract.ts`、`index.ts`、`mobile/admin.ts`、`mobile/listener.ts`、`server-services.ts`、`session-host.ts`、`subagent-host.ts`、`client-session.ts`、`watch.ts`、`gateway.ts` 及网关单测更新，跑通 `pnpm test packages/gateway`。
4. **全量验证与文档同步**：更新 `scripts/package-sdk-smoke.mjs` 的守护进程版本断言（`1.6.0` → `1.7.0`，该值取自 `pi-env` 包版本）与 `AGENTS.md`（「Pi 1.7 使用要点」），依次验证 `pnpm build`、`pnpm check`、`pnpm test`、`pnpm build:release` 与 `pnpm test:package`（以及 `1.6.0` SQLite 存储副本原地打开回归）。
5. **回滚策略**：合入前可直接还原 `package.json`、`pnpm-lock.yaml` 与源码改动；SQLite schema 在 `1.6.0` 与 `1.7.0` 之间未变（同为 v2），但按既有约束仍建议演练时使用旧库备份副本。
