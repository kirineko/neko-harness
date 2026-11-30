# Tasks

## 1. 依赖锁定与安装

- [x] 1.1 将根 `package.json` 及 `packages/{core,gateway,tui,web}/package.json` 中的全部 `@earendil-works/{chord,pi-ai,pi-codemode,pi-durable,pi-env,pi-mcp,pi-schema,pi-tui}` 精确更新至 `1.7.0`，执行 `pnpm install` 刷新 `pnpm-lock.yaml`，并运行 `pnpm ls --depth 0 -r @earendil-works/*` 验证全部包统一解析为 `1.7.0` 且无 `1.6.x` 多版本残留

## 2. Core 对齐 Pi 1.7.0 与清理 MCP 垫片

- [x] 2.1 更新 `packages/core/src/user-questions.ts`、`packages/core/src/subagents.ts`、`packages/core/src/nested-changes.ts`、`packages/core/src/runtime.ts` 与 `packages/core/test/subagent-recovery.test.ts`：将 `ToolPark` 改为扁平 tagged 形式 `{ kind: "sleep" | "wait", ... }` 与 `result.kind !== undefined` 判别（保持 `tool-approvals.ts` 的 `beforeTool` 不变），将 `target.submit(tx, draft)` 改为 `target.admit(tx, draft)`，将 `SignalState` 判别改为 `signaled?.kind === "value"`，运行 `pnpm test packages/core/test/user-questions.test.ts packages/core/test/subagent-recovery.test.ts packages/core/test/codemode-changes.test.ts packages/core/test/plan.test.ts packages/core/test/tool-approvals.test.ts` 验证通过
- [x] 2.2 更新 `packages/core/src/mcp-result.ts` 删除 1.6.0 兼容垫片实现（仅保留 `formatMcpCallResult`，让 `packages/core/src/mcp-tools.ts` 与 `packages/core/test/mcp-result.test.ts` 直接从 `@earendil-works/pi-mcp` 导入 `createMcpResultSchema` / `toMcpModelContent`），同时将 `packages/core/src/application-version.ts` 中的 `APPLICATION_PROTOCOL` 从 `12` 递增至 `13`（并将 `packages/gateway/test/mcp.test.ts` 中写死的 `expect(APPLICATION_PROTOCOL).toBe(12)` 改为 `13`），运行 `pnpm test packages/core packages/gateway/test/mcp.test.ts`（含 `mcp-result.test.ts`、`mcp-tools.test.ts`、`provider-settings.test.ts`、`request-identity.test.ts`）验证全包测试通过

## 3. Gateway 对齐 Chord 1.7.0

- [x] 3.1 更新 `packages/gateway/src/contract.ts`、`packages/gateway/src/mobile/admin.ts` 与 `packages/gateway/src/index.ts`：移除 16 个远程契约（`contract.ts` 的 15 个加 `NekoMobileAdmin`）的外层 `variants` 包装并直接平铺 `state`/`methods`，移除 `Held` / `ClientHeld` / `wrapClientHeld`（含 `contract.ts` 末尾 15 个 `ClientHeld<typeof …>` 导出类型别名）并统一收口为 `Reference` / `ClientRef` / `wrapClientRef`，将 `ClientWrapped` 保留键由 `"variant"` 改为 `"granted"`；同步更新 `packages/gateway/src/server-services.ts`、`packages/gateway/src/session-host.ts`、`packages/gateway/src/subagent-host.ts`、`packages/gateway/src/client-session.ts`、`packages/gateway/src/mobile/listener.ts`、`packages/gateway/src/watch.ts` 及 `packages/gateway/test/contract.test.ts`，运行 `pnpm test packages/gateway/test/contract.test.ts` 验证通过
- [x] 3.2 更新 `packages/gateway/src/gateway.ts` 的 `toHostError` 忽略 Chord 1.7.0 新增的正常断链事件 `link_closed`，并在 `packages/gateway/test/protocol-version.test.ts` 补充覆盖 Pi 1.6 的 `protocol: 1` 对端在握手期被拒绝且映射为 `ApplicationProtocolError` 的用例，运行 `pnpm test packages/gateway` 验证全包测试通过

## 4. 全量校验、发布冒烟与文档同步

- [x] 4.1 同步更新 `AGENTS.md`（首段版本号与「Pi 1.7 使用要点」，更新 `APPLICATION_PROTOCOL = 13`、Chord 无 `variants`/`Held` 与 link protocol v2、`ToolPark`/`SignalState` tagged 形状、`admit(tx, draft)` 与 `mcp-result.ts` 说明），并确认无残留的 `1.6.0` 过时描述
- [x] 4.2 将 `scripts/package-sdk-smoke.mjs` 中 `info.version!=="1.6.0"` 的守护进程版本断言改为 `1.7.0`（该值取自 `pi-env` 包版本）
- [x] 4.3 依次运行 `pnpm build`、`pnpm check`、`pnpm test`、`pnpm build:release` 与 `pnpm test:package`，验证全量构建、格式与类型检查、全仓测试套件、发布产物与 npm tarball 冒烟全部通过
