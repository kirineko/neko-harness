# Proposal

## Why

v0.6.3 起 Windows x64 用户安装桌面端后，内置网关启动即退出，界面提示 `Could not load the "sharp" module using the win32-x64 runtime`。原因是 v0.6.3 发布的 `neko-harness_0.6.3_x64-setup.exe` 实际携带的是 `win32-arm64` 运行时（只有 `@img/sharp-win32-arm64` 与 `pi-env-windows-arm64`），没有 x64 原生二进制。

根因在上一轮新增 `win32-arm64` 时把 `electron-builder.json` 的 `win.target` 写成 `arch: ["x64", "arm64"]`。electron-builder 对 target 内显式声明的 `arch` 优先于命令行 `--x64` / `--arm64`（`app-builder-lib/out/targets/targetFactory.js`），于是 `windows-latest` 与 `windows-11-arm` 两个 job 都同时打了两种架构的安装包，并且各自额外产出一个 274 MB 的无架构后缀合并安装包。运行时只按宿主架构组装，所以每个 job 里"另一种架构"的安装包都带着错误的原生二进制。两个 job 上传的 artifact 含同名文件，`github-release` 依次下载到同一目录，后下载的 `win32-arm64` 覆盖了先下载的 `win32-x64`，最终线上的 x64 安装包来自 arm64 job（大小 140,338,134 与 x64 job 签名日志中的 141,045,484 不一致，可证实）。

CI 冒烟和运行时校验只检查宿主架构的 `win-unpacked` / `win-arm64-unpacked`，没有覆盖最终上传的安装包，所以未拦截。

## What Changes

- 去掉 `apps/desktop/electron-builder.json` 中 `win.target` 的 `arch` 声明，让每个 CI job 只按命令行 `--x64` / `--arm64` 构建自己的架构。
- 打包脚本在 electron-builder 完成后增加产物门禁：`release/` 内只允许存在目标架构的 `neko-harness_<version>_<arch>-setup.exe`，不得出现其他架构安装包、无架构后缀的合并安装包或其他架构的 `win-*-unpacked` 目录，否则打包失败。
- `release.yml` 的 `desktop-build` 按架构收窄 `upload-artifact` 的文件范围，`github-release` 把三个桌面 artifact 下载到各自独立目录，再合并到 `desktop-release/`；遇到同名文件或缺少预期文件时失败，不再靠后下载覆盖。
- 内置网关提前退出的错误摘要保留首个有效错误行，再接尾部诊断，避免像本次这样真正的错误标题被截掉。
- 发布新的补丁版本 0.6.4，附发布说明。不修改、不替换已发布的 v0.6.3 资产。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `desktop-app`：修改「跨端发布构建与双通道分发门禁」，要求每个平台构建只产出并上传自己架构的安装包，发布前校验安装包集合与架构一致，不得出现跨 job 同名文件互相覆盖或无架构后缀的合并安装包；修改「共享数据目录与网关生命周期」中提前退出摘要的要求，保留首个错误行。

## Impact

- 代码：`apps/desktop/electron-builder.json`、`scripts/package-desktop.ts`、`packages/web/src/gateway-spawn.ts`。
- 流水线与文档：`.github/workflows/release.yml`、`docs/dev/releasing.md`、`docs/releases/v0.6.4.md`、根 `package.json` 版本与 `packages/gateway/test/fixtures/mobile-api-v1/hello-result.json` 的 `gatewayVersion`。
- 测试：`apps/desktop/test/runtime-staging.test.ts`、`packages/web/test/gateway-startup.test.ts`。
- 不改网关应用协议（保持 13）、移动 API 与数据目录格式；不新增依赖；不提供合并（Universal）Windows 安装包。
- 已知遗留：v0.6.3 的 Windows x64 安装包、对应 `.sig` 与 `latest.json` 保持原样不处理。v0.6.3 的 x64 用户需要手动安装 v0.6.4，应用内更新无法保证从 v0.6.3 升级成功。
