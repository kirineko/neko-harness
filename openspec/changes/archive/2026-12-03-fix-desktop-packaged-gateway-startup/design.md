# Design

## Context

详见 `proposal.md` 的背景说明。当前桌面端打包链路为：

1. `pnpm build:release` 产出 `dist/gateway.js`、`dist/gateway-main.js`、`dist/skills/`、`dist/client/`。
2. `scripts/stage-desktop-runtime.ts` 在 `apps/desktop/build/runtime/` 下组装 `gateway.js`、`gateway-main.js`、`package.json`、`skills/`、`client/` 以及经 pnpm hoisted 生产安装的 `node_modules/`（无符号链接、仅保留目标平台 `pi-env` 与 `@img/sharp-*`），并对 `build/runtime` 执行 `verifyStagedRuntime()`。
3. `scripts/package-desktop.ts` 调用 `electron-builder` 读取 `apps/desktop/electron-builder.json` 的 `extraResources: [{ from: "build/runtime", to: "runtime" }]`。
4. `app-builder-lib/out/util/filter.js` 的 `createFilter(src, patterns)` 存在硬编码逻辑：当 `relative === "node_modules"` 时直接返回 `false`。当 `src` 为 `apps/desktop/build/runtime` 时，其直接子目录 `node_modules` 的相对路径正好为 `"node_modules"`，导致 macOS 与 Windows 打包产物内均丢失 `runtime/node_modules/`。
5. `packages/web/src/gateway-spawn.ts` 的 `ensureNekoGateway` 仅在提供 `onLog` 时转发子进程输出，并在提前退出时抛出固定的「详见上方日志」文案；在无终端窗口的桌面端，真实报错（如 `ERR_MODULE_NOT_FOUND`）不可见。

## Goals / Non-Goals

**Goals:**
- 修复 `electron-builder` 打包配置，确保 macOS 与 Windows 最终产物中的 `runtime/node_modules/` 完整包含全部生产依赖（含顶层包、scoped 包及嵌套 `node_modules`）。
- 在 `scripts/package-desktop.ts` 中建立打包后闭环门禁：校验最终产物中的 `runtime` 目录完整性，并以打包出的应用可执行文件本身真实启动、握手并优雅关闭内置网关，使本地打包与 CI `desktop-build`（`darwin-arm64` + `win32-x64`）均能直接拦截打包缺件或签名破坏。
- 在 `ensureNekoGateway` 子进程提前退出路径中捕获并附带有界 stderr 摘要，保留既有错误前缀以兼容调用方，同时让桌面端 UI 能展示真实启动失败原因。

**Non-Goals:**
- 不调整 `gateway-main.js` 的 rolldown external 策略（原生模块 `sharp`、WASM `photon`、`pi-codemode` worker、`pi-env` 守护进程二进制必须作为真实文件系统依赖保留在 `runtime/node_modules/` 中）。
- 不更改 `APPLICATION_PROTOCOL`、桌面端复用外部兼容 CLI 网关的既有契约，或修改 `.github/workflows/release.yml` 的工作流名与任务拓扑。
- 不对 `pi-tui` 的跨平台预编译文件做额外裁剪（`manifest.dependencies` 校验仍以根 `package.json` 生产依赖为准，避免引入额外范围风险）。

## Decisions

### D1：在 `electron-builder.json` 中显式拆分 `build/runtime/node_modules` 条目

- **选择**：在 `apps/desktop/electron-builder.json` 的 `extraResources` 中保留原有 `{ "from": "build/runtime", "to": "runtime" }`，并紧随其后显式追加 `{ "from": "build/runtime/node_modules", "to": "runtime/node_modules" }`。
- **原因**：
  - `app-builder-lib` 的 `createFilter` 仅在 `relative === "node_modules"` 时返回 `false`；对于以 `build/runtime/node_modules` 为 `from` 的条目，其子项相对路径为包名（如 `ws`、`@earendil-works`），而更深层的嵌套 `foo/node_modules` 会走 `relative.endsWith("/node_modules")` 分支并被 `**/*` 放行。
  - 该条目仍在 `electron-builder` 原生 `copyFiles(extraResourceMatchers)` 阶段执行，早于 macOS 的 `doSignAfterPack`（ad-hoc 签名）以及 DMG / NSIS 封装，不会破坏签名顺序。
- **备选方案**：
  - *备选 1：`from: "build"`, `to: "."`, `filter: ["runtime/**/*"]`* — 虽然也能避免 `relative === "node_modules"`，但 `build/` 同级还包含 `icons/`，写法更隐晦，且测试断言不够直观。
  - *备选 2：编写 `afterPack` hook 绕开 `electron-builder` 复制* — 需要新增额外 JS hook 与打包配置，改动面大，且更容易在 `electron-builder` 升级时与签名/归档钩子产生耦合。
- **配合保障**：因为依赖 `FileMatcher` 行为，必须由 D2 的打包后校验与真实启动冒烟进行端到端锁定。

### D2：在 `scripts/package-desktop.ts` 中加入打包后校验与真实启停冒烟

- **选择**：将打包产物定位与验证逻辑抽成可单测的导出函数（放在 `scripts/package-desktop.ts` 或独立辅助模块 `scripts/verify-packaged-desktop.ts`），在 `packageDesktop()` 中 `electron-builder` 成功之后、macOS 生成 `.app.tar.gz` 之前执行两步校验：
  1. **静态完整性复检**：定位当前平台最终打包产物内的 `runtime` 目录，直接复用 `verifyStagedRuntime(packagedRuntimeDir, { platform, arch })`：
     - `darwin`：`apps/desktop/release/mac-arm64/neko harness.app/Contents/Resources/runtime`
     - `win32`：`apps/desktop/release/win-unpacked/resources/runtime`
     - `linux`：`apps/desktop/release/linux-unpacked/resources/runtime`（若本地在 Linux 打包时也保持一致）
  2. **打包二进制真实启停冒烟**：定位打包产物可执行文件（macOS：`Contents/MacOS/neko harness`；Windows：`win-unpacked/neko harness.exe`），创建隔离的短路径临时目录（POSIX 固定建在 `/tmp` 下以避免 macOS 103 字节 Unix socket 上限）：
     - 使用 `ensureNekoGateway`（传入 `command: (args) => ({ binary: packagedBinary, args: [join(packagedRuntimeDir, "gateway.js"), ...args] })`、`env` 注入 `ELECTRON_RUN_AS_NODE: "1"`、隔离的 `storagePath` / `credentialsPath` / `cwd`、POSIX 分配空闲随机端口、Windows 走默认 `--no-socket --stop-on-stdin` 与端口文件发现）。
     - `ensureNekoGateway` 内部已完成真实连接与 Chord 握手探活（POSIX 验证 Unix socket + WS，Windows 验证端口文件 + WS）；成功后额外确认 `gateway.spawned !== null`，再调用 `await gateway.close()` 完成优雅关停，并在 `finally` 中强制清理子进程与临时目录。
- **原因**：
  - 直接复用 `verifyStagedRuntime` 与 `ensureNekoGateway`，与真实桌面端主进程的启动链路（`ELECTRON_RUN_AS_NODE=1` + `runtime/gateway.js` + 含空格二进制路径 + Chord 握手 + 优雅关停）高度同构，且无需图形显示服务（headless CI runner 可直接运行）。
  - 放在 `.app.tar.gz` 打包之前执行，确保一旦产物有缺陷就不会产出更新归档，同时在 CI `.github/workflows/release.yml` 的 `desktop-build`（`macos-latest` 与 `windows-latest`）自动覆盖双平台。
- **备选方案**：
  - *启动完整 Electron GUI 窗口做 E2E* — 在无头 Linux/Windows/macOS CI 上极易受显示服务、首次弹窗、系统权限影响导致脆弱；本 bug 集中在 `extraResources/runtime` 完整性和 `ELECTRON_RUN_AS_NODE=1` 拉起网关链路，无头二进制冒烟即可 100% 精准覆盖且稳定快速。

### D3：`ensureNekoGateway` 提前退出时收集有界 stderr 摘要

- **选择**：在 `packages/web/src/gateway-spawn.ts` 中，对 `spawnGatewayProcess` 拉起的子进程始终附加 `stdout` / `stderr` 监听（即使未传 `onLog` 也要挂载收集器，避免子进程因未消费管道阻塞或丢输出）：
  - 维护一个有界尾部行缓冲（优先收集 `stderr`，若 `stderr` 为空则回退 `stdout`，单条消息摘要上限约 400 字符、保留尾部若干非空行，剔除无意义空行并做换行折叠）。
  - 在轮询检测到 `child.exitCode !== null || child.signalCode !== null` 时，先有界等待 `child` 的 `close` 事件（例如最多 200ms），让刚刷出的尾部 `stderr` chunk 完整落入缓冲区，再构造错误消息。
  - 错误消息保留既有前缀 `neko gateway 子进程提前退出（code ${child.exitCode}）`（或 signal 信息）：
    - 当捕获到诊断输出时，直接附带该摘要（如 `neko gateway 子进程提前退出（code 1）：<stderr 摘要>`）；
    - 当无任何输出时，保留原有「详见上方日志。地址/端口文件可能被其他实例占用。」提示。
  - 同时，桌面端 [gateway-host.ts](file:///Users/kirineko/Github/neko-harness/apps/desktop/src/gateway-host.ts#L50) 已有 `MAX_ERROR_CHARS = 500` 的外层截断，两端双重有界，避免超长堆栈撑爆 UI 横幅。
- **原因**：
  - Node.js 中 `exit` 事件触发时 `stderr` 流可能尚未完全 `end`，短暂等待 `close` 可防止出现“明明 stderr 有堆栈却偶发抓空”的竞态。
  - 仅在 `ensureNekoGateway` 内部统一增强，CLI `neko web` 与桌面端同时受益，不改变任何接口签名与正常路径。

## Risks / Trade-offs

- **[Risk] macOS ad-hoc 签名对 `runtime/node_modules` 内原生二进制的签名耗时或兼容性** → `@electron/osx-sign` 会递归扫描 `Contents/` 并以 `identity: "-"` 对 Mach-O 二进制签名；实现阶段将在本机 macOS 真实执行 `node scripts/package-desktop.ts`，并通过打包后冒烟启动确认签名后的 `neko harness.app` 可正常加载 `sharp`、`pi-env` 与启动网关。
- **[Risk] 打包后冒烟测试若遗留子进程或占用默认端口 8321，会干扰本机或 CI 环境** → 冒烟测试在 POSIX 上先向 `127.0.0.1:0` 申请临时空闲端口（不碰 8321）、使用 `/tmp` 下独立临时目录作为 `storagePath` / `credentialsPath` / `cwd`；Windows 走随机端口与隔离目录；无论成败均在 `finally` 中关闭网关并清理临时目录。
- **[Risk] 未来 `electron-builder` 升级改变 `extraResources` 过滤规则** → `package-desktop.ts` 内的打包后 `verifyStagedRuntime()` 与真实启动冒烟构成了不依赖 `electron-builder` 内部实现的黑盒验收门禁，任何回归都会在构建期立即失败。
- **[Risk] `ensureNekoGateway` 提前退出文案微调可能影响已有测试断言** → 检查现有测试（`gateway-startup.test.ts`、`startup.test.ts`、`desktop-host.test.ts`），保留 `neko gateway 子进程提前退出（code ...）` 稳定前缀，仅在捕获到输出时附加诊断摘要，并补充覆盖有 stderr / 无 stderr 两种分支的单测。
