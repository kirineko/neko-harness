# Proposal

## Why

当前桌面端 `neko harness` 仅发布 `darwin-arm64` 与 `win32-x64` 两个平台架构的原生安装包，Windows on Arm（WoA）用户只能依赖转译或无法获得原生性能与原生更新支持。底层核心原生依赖（Electron 45.5.0、`@earendil-works/pi-env@1.7.0` 内含 `pi-env-windows-arm64`、`@img/sharp-win32-arm64@0.35.5`）与 GitHub Actions 原生 `windows-11-arm` runner 均已就绪，现在可以低风险补齐原生 `win32-arm64` 桌面端的打包、应用内更新、CI 双通道发布与官网下载支持。

## What Changes

- **桌面端原生 `win32-arm64` 打包与运行时校验**：
  - `apps/desktop/electron-builder.json` 的 Windows NSIS 目标补充 `arm64` 架构，沿用 `neko-harness_${version}_${arch}-setup.${ext}` 命名生成 `neko-harness_X.Y.Z_arm64-setup.exe`。
  - `scripts/package-desktop.ts` 按目标架构推导打包参数，并在 `resolvePackagedDesktopLayout` 中支持 Windows ARM64 的 `win-arm64-unpacked` 目录布局，使运行时完整性校验与真实 ARM64 打包二进制网关冒烟在 `windows-11-arm` 上原生运行。
  - `packages/core/src/windows-shell.ts` 的 `bashBesideGit` 补充识别 Git for Windows 原生 ARM64 安装布局中的 `clangarm64\bin` 子目录。
- **应用内更新器与残留清理扩展至 `win32-arm64`**：
  - `apps/desktop/src/updater-crypto.ts` 的 `DESKTOP_PLATFORM_KEYS` 加入 `"win32-arm64"`，使更新清单解析、Ed25519 验签与签名脚本原生支持该平台键。
  - `apps/desktop/src/updater.ts` 消除 `win32-x64` 硬编码，支持按 Windows 架构生成对应 `_x64-setup.exe` / `_arm64-setup.exe` 临时安装包路径、NSIS 静默原地升级与异常清理。
  - `apps/desktop/src/updater-cleanup.ts` 将 Windows 临时安装包清理正则放宽至同时匹配 `_x64-setup.exe` 与 `_arm64-setup.exe`。
- **CI 发版流水线新增 `windows-11-arm` 构建与双通道分发**：
  - `.github/workflows/release.yml` 的 `verify` 矩阵保持三端不变，仅在 `desktop-build` 矩阵新增 `{ os: windows-11-arm, platform: win32-arm64 }`，对 `neko-harness_X.Y.Z_arm64-setup.exe` 生成 Ed25519 `.sig` 签名。
  - `github-release` 汇总三平台产物（`darwin-arm64`、`win32-x64`、`win32-arm64`）生成 `latest.json`，并随现有通配符流程同步上传至阿里云 OSS 与 GitHub Release。
- **官网首屏支持 Windows ARM64 识别与直达下载**：
  - `scripts/build-site.ts` 同步烘焙 `win32-arm64` 的阿里云 OSS 主链与 GitHub Releases 备用链。
  - 官网首屏保持两个主按钮（`macOS` + `Windows`）的简洁排版：Windows 主按钮默认指向 `x64`，当 Chromium 浏览器通过 `navigator.userAgentData.getHighEntropyValues(["architecture"])` 检测到 Windows ARM64 时自动切换主按钮为 ARM64；同时在主按钮下方次级链接行始终提供另一 Windows 架构（默认 `Windows ARM64 (.exe)`，识别为 ARM64 时切换为 `Windows x64 (.exe)`）的直达下载。
- **规格、测试与文档同步**：更新 `desktop-app`、`project-website` 规格与 `docs/dev/releasing.md` / README，补充 `win32-arm64` 相关单元测试。

## Capabilities

### New Capabilities

（无新增独立能力，全部属于对现有桌面端与官网能力的架构扩展。）

### Modified Capabilities

- `desktop-app`: 将桌面端发布构建、Ed25519 签名、`latest.json` 清单与双通道分发门禁从 `darwin-arm64` + `win32-x64` 扩展为同时包含 `win32-arm64`（NSIS `_arm64-setup.exe` 与原机 ARM64 打包产物运行时及网关冒烟门禁）。
- `project-website`: 官网首屏下载区补充 Windows ARM64 架构直达下载与客户端架构自动适配（保持双主按钮简洁排版，Chromium WoA 自动切换主按钮为 ARM64，同时在次级链接行始终提供另一 Windows 架构直达链接）。

## Impact

- **打包与脚本**：`apps/desktop/electron-builder.json`、`scripts/package-desktop.ts`、`scripts/sign-desktop-artifact.ts`、`scripts/build-site.ts`
- **桌面宿主更新器**：`apps/desktop/src/updater-crypto.ts`、`apps/desktop/src/updater.ts`、`apps/desktop/src/updater-cleanup.ts`
- **Windows Shell 探测**：`packages/core/src/windows-shell.ts`
- **CI 流水线**：`.github/workflows/release.yml`（不改 workflow 文件名、不改 `npm` environment、不改 `verify` 矩阵）
- **官网前端**：`site/index.html`、`site/app.js`、`site/i18n.js`
- **测试与文档**：`apps/desktop/test/runtime-staging.test.ts`、`apps/desktop/test/updater-crypto.test.ts`、`apps/desktop/test/updater.test.ts`、`packages/core/test/windows-shell.test.ts`、`scripts/build-site.test.ts`、`docs/dev/releasing.md`、`README.md` / `README.en.md`
- **依赖与协议**：零新增依赖（`@img/sharp-win32-arm64` 与 `pi-env-windows-arm64` 已存在），不改动网关应用协议或移动 API 版本。
