# Tasks

## 1. 依赖升级与锁文件刷新

- [x] 1.1 将根 `package.json` 及 `packages/{core,gateway,tui,web}/package.json` 中全部 8 个 `@earendil-works/*` 依赖精确升级并锁定为 `1.8.0`，运行 `pnpm install` 刷新 `pnpm-lock.yaml`，验证依赖树中不存在 `1.7.0` 残留且 `@earendil-works/pi-images` 已随 `pi-durable` 正确安装

## 2. Core 运行时、图片处理器与 MCP `protocol` 透传

- [x] 2.1 更新 `packages/core/src/application-version.ts` 将 `APPLICATION_PROTOCOL` 从 `13` 递增至 `14`，并跑通 `pnpm test packages/core/test/application-version.test.ts packages/core/test/application-updates.test.ts`
- [x] 2.2 将 `packages/core/src/runtime.ts` 中 `read` 工具的图片处理器从 `createNodePhotonImages()` 切换为 `createNodePiImages()`（`@earendil-works/pi-durable/images/pi-images/node`），跑通 `pnpm test packages/core/test/image-runtime.test.ts packages/core/test/image-prompt-runtime.test.ts packages/core/test/provider-settings.test.ts` 验证图片缩放、转换诊断与 33 个 provider 目录对账全部通过
- [x] 2.3 在 `packages/core/src/mcp-types.ts`、`packages/core/src/mcp-config.ts` 与 `packages/core/src/mcp-manager.ts` 中新增并透传可选 `protocol?: "auto" | "2026-07-28"`（解析、校验、序列化省略默认 `"auto"`、配置哈希触发重连与 `McpClient` 构造透传），在 `packages/core/test/mcp-config.test.ts` 与 `packages/core/test/mcp-manager.test.ts` 中补充有效/非法 `protocol` 及透传用例并验证 `pnpm test packages/core` 全部通过

## 3. Gateway 契约、协议门禁与 Web 表单保真

- [x] 3.1 在 `packages/gateway/src/contract.ts` 的 `mcpBaseConfigFields` 增加可选 `protocol: opt(oneOf(["auto", "2026-07-28"]))`，更新 `packages/gateway/test/mcp.test.ts` 的 `APPLICATION_PROTOCOL` 断言（`13 → 14`）并补充经 `neko.mcp.upsertServer` 保留 `protocol` 的回归验证；在 `packages/gateway/test/protocol-version.test.ts` 中新增对 Pi 1.7（`protocol: 2`）双向握手拒绝的用例，跑通 `pnpm test packages/gateway`
- [x] 3.2 在 `packages/web/src/client/components/mcp-settings-panel.tsx` 的 `ServerFormDraft`、`draftFromServer` 与 `buildConfigInput` 中保留并原样回传 `protocol` 字段（避免表单编辑其他字段时丢失 `"protocol": "2026-07-28"`），在 Web MCP 设置测试中补充回归断言并验证 `pnpm test packages/web` 与 `pnpm test packages/tui` 全部通过

## 4. 打包校验、生产冒烟与文档同步

- [x] 4.1 更新 `scripts/stage-desktop-runtime.ts`、`apps/desktop/test/runtime-staging.test.ts` 与 `scripts/package-sdk-smoke.mjs`（校验 `@earendil-works/pi-images/pi-images.wasm`、`images/pi-images/node-worker.js`、`createNodePiImages` 缩放/转换与 `pi-env` 守护进程版本 `1.8.0` 及 `fsyncdir` 特性），跑通 `pnpm test apps/desktop`
- [x] 4.2 更新 `AGENTS.md`（同步 Pi 1.8.0 锁版本、`APPLICATION_PROTOCOL = 14`、Chord link protocol v4、SQLite schema v3、`createNodePiImages()` 与 MCP `protocol` 要点）并核对文档与代码一致

## 5. 全量集成与升级回归验证

- [x] 5.1 使用临时目录中的 Pi 1.7.0 SQLite 存储副本验证 `1.8.0` 原地打开自动迁移至 schema v3（会话、任务、文档与待办完整恢复且可继续提交），并依次跑通 `pnpm build`、`pnpm check`、`pnpm test`、`pnpm build:release` 与 `pnpm test:package`

## Workflow follow-up

- 待审查通过后归档 `upgrade-pi-sdk-1-8` 变更并按需准备发版（发布说明标注 SQLite schema v3 不可降级回 Pi 1.7 及更早版本）。
