# Tasks

## 1. 修复桌面端 `extraResources` 运行时依赖打包

- [x] 1.1 在 `apps/desktop/electron-builder.json` 的 `extraResources` 中显式追加 `{ "from": "build/runtime/node_modules", "to": "runtime/node_modules" }`，并确认 JSON 格式符合 Biome 规范
- [x] 1.2 更新 `apps/desktop/test/runtime-staging.test.ts`，增加对 `electron-builder.json` 显式映射 `build/runtime/node_modules` -> `runtime/node_modules` 的防回归断言，运行 `pnpm test apps/desktop/test/runtime-staging.test.ts` 验证通过

## 2. 补齐打包后产物完整性校验与内置网关真实启停冒烟

- [x] 2.1 在 `scripts/package-desktop.ts`（或拆分可复用的辅助模块）实现打包产物路径解析函数（覆盖 `darwin-arm64` 的 `mac-arm64/neko harness.app`、`win32-x64` 的 `win-unpacked` 及 `linux-unpacked`），在 `electron-builder` 完成后、生成 macOS `.app.tar.gz` 之前对打包产物内的 `runtime` 目录重新执行 `verifyStagedRuntime()`，并编写单元测试验证路径解析与缺失 `node_modules` 时的拦截行为，运行 `pnpm test apps/desktop` 验证通过
- [x] 2.2 在 `scripts/package-desktop.ts` 中新增打包二进制真实启停冒烟函数：以打包出的应用可执行文件（`ELECTRON_RUN_AS_NODE=1`）配合隔离短路径临时目录与随机空闲端口调用 `ensureNekoGateway` 拉起内置 `runtime/gateway.js`、验证已真实拉起（`spawned !== null`）并完成握手、再优雅调用 `gateway.close()` 且清理临时目录，接入 `packageDesktop()` 的 `.app.tar.gz` 归档之前作为必过门禁；用 `apps/desktop/test/` 测试覆盖冒烟路径并在失败时抛出清晰错误

## 3. 增强网关子进程提前退出的 stderr 诊断摘要

- [x] 3.1 修改 `packages/web/src/gateway-spawn.ts`：无论是否传入 `onLog` 均收集网关子进程尾部有界 `stderr`（`stderr` 为空时回退 `stdout`）摘要；在检测到子进程提前退出时有界等待 `close` 事件以刷新尾部输出，并在保留 `neko gateway 子进程提前退出（code ...）` 前缀的前提下拼入诊断摘要（无输出时保留原提示），确保不超过合理长度上限
- [x] 3.2 在 `packages/web/test/gateway-startup.test.ts` 中新增用例，验证网关子进程输出 stderr 后以非零退出码提前退出时，`ensureNekoGateway` 抛出的错误包含有界截断后的 stderr 摘要，且无 stderr 输出时保持回退提示；运行 `pnpm test packages/web/test/gateway-startup.test.ts` 与 `pnpm test apps/desktop/test/desktop-host.test.ts` 验证通过

## 4. 端到端打包实测与全量校验

- [x] 4.1 在本机执行 `pnpm build:release` 与 `node scripts/package-desktop.ts`，验证打包产物 `apps/desktop/release/mac-arm64/neko harness.app/Contents/Resources/runtime/node_modules` 存在、打包后 `verifyStagedRuntime()` 与打包二进制真实启停网关冒烟全部通过，且生成的 `.dmg` 与 `.app.tar.gz` 均完整可用
- [x] 4.2 运行 `pnpm check` 及相关测试套件（`pnpm test apps/desktop packages/web/test/gateway-startup.test.ts packages/web/test/local-api.test.ts packages/cli/test/startup.test.ts`），确认类型检查、Biome 格式检查与测试全部通过且无意外残留文件
