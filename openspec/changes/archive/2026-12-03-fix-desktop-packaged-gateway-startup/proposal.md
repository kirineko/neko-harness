# Proposal

## Why

独立下载并安装桌面应用 `neko harness` 的用户（macOS 与 Windows 均复现）在未预先运行 CLI 网关时，打开应用后会立刻报错「`neko gateway 子进程提前退出（code 1），详见上方日志。地址可能被其他实例占用。`」，导致应用无法自动拉起内置网关。根因是 `electron-builder` 的 `FileMatcher`（`app-builder-lib/out/util/filter.js`）在复制 `extraResources`（`from: "build/runtime"`）时硬编码跳过相对路径为 `"node_modules"` 的顶层目录，导致最终打包产物内的 `runtime/node_modules` 整目录缺失，内置 `gateway-main.js` 启动瞬间抛出 `ERR_MODULE_NOT_FOUND`；同时，打包流程仅校验了打包前的 `build/runtime` 而未校验打包产物，且 `ensureNekoGateway` 提前退出时未携带子进程 stderr 摘要，导致桌面端 GUI 无法看到真实失败原因。

## What Changes

- 修复桌面端打包配置：在 `apps/desktop/electron-builder.json` 的 `extraResources` 中显式纳入 `build/runtime/node_modules` 到 `runtime/node_modules`，绕开 `electron-builder` 对源目录根下 `node_modules` 的硬编码过滤，确保 macOS（`Contents/Resources/runtime/node_modules`）与 Windows（`resources/runtime/node_modules`）打包产物均完整携带网关生产依赖与原生模块。
- 补齐打包后双重门禁：在 `scripts/package-desktop.ts`（本地与 CI `desktop-build` 跨平台共用）中，于 `electron-builder` 打包完成之后、生成 macOS `.app.tar.gz` 之前增加：
  - 对最终打包产物内的 `runtime` 目录重新执行 `verifyStagedRuntime()` 校验；
  - 使用打包产出的应用可执行文件本身（`ELECTRON_RUN_AS_NODE=1`）配合隔离临时数据目录真实启动并握手验证内置 `runtime/gateway.js`，再优雅关停（同时覆盖完整依赖加载、macOS ad-hoc 签名兼容性、含空格应用路径与 Windows 端口发现流程）。
- 增强网关子进程提前退出的错误诊断：在 `packages/web` 的 `ensureNekoGateway` 启动等待路径中收集网关子进程尾部 stderr/stdout 摘要并在子进程提前退出时以有界形式附带进异常消息，使桌面端等无终端日志窗口的前端能直接呈现真实失败原因（而非只提示「详见上方日志」与端口占用猜测）。
- 补齐配置防回归与错误诊断单元测试。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `desktop-app`：强化「跨端发布构建与双通道分发门禁」要求，明确打包流水线 MUST 对最终打包产物内的内置 `runtime` 执行依赖完整性校验，并以打包后的应用可执行文件真实完成内置网关启停冒烟验证；同时在「共享数据目录与网关生命周期」中明确内置网关子进程提前退出时 MUST 向界面透出有界的错误输出摘要以便诊断，不得仅依赖终端日志。

## Impact

- `apps/desktop/electron-builder.json`：`extraResources` 显式映射 `build/runtime/node_modules` -> `runtime/node_modules`。
- `scripts/package-desktop.ts`（及复用的 `scripts/stage-desktop-runtime.ts`）：新增打包产物目录定位、打包后 `verifyStagedRuntime()` 复检及基于打包二进制的内置网关真实启停冒烟脚本，自动在 CI `.github/workflows/release.yml` 的 `desktop-build`（`darwin-arm64` 与 `win32-x64`）中生效。
- `packages/web/src/gateway-spawn.ts`：提前退出时收集并截断子进程 stderr 摘要拼入报错消息（`neko web` 与桌面端共用，不改变正常启动路径与网关协议）。
- 测试：`apps/desktop/test/runtime-staging.test.ts` 锁住 `electron-builder.json` 的 `runtime/node_modules` 显式映射，`packages/web/test/gateway-startup.test.ts` 覆盖子进程提前退出时携带 stderr 诊断摘要。
- 不在范围内：不修改网关应用协议版本、不改变复用外部兼容 CLI 网关时不主动关闭该网关的生命周期契约、不新增发版或修改 CI workflow 文件名。
