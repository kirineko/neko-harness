# Design

## Context

桌面端 `neko harness`（Electron 45.5.0）目前只构建和分发 `darwin-arm64` 与 `win32-x64`（详见 [proposal.md](./proposal.md)）。经盘点，原生 Windows on Arm（`win32-arm64`）所需的上游二进制已全部就绪：

- `@earendil-works/pi-env@1.7.0` 已随包携带 `bin/pi-env-windows-arm64`；`scripts/stage-desktop-runtime.ts` 的 `piEnvTargetDirName("win32", "arm64")` 已按平台架构动态拼出该目录名。
- `sharp@0.35.5` 在 `pnpm-lock.yaml` 中已锁定 `@img/sharp-win32-arm64@0.35.5`（自包含 libvips）；`sharpPlatformSuffix("win32", "arm64")` 已直接匹配。
- `@silvia-odwyer/photon` 为架构无关的 WASM；Electron 45.5.0 官方发布原生 `win32-arm64` 二进制（内嵌 ARM64 Node 24.22.3）。
- GitHub Actions 公开仓库免费提供原生 `windows-11-arm` runner，可在原机直接完成依赖安装、Electron 安装、打包与真实 ARM64 打包产物网关冒烟。

本变更不新增第三方依赖，不改动网关应用协议或移动 API 版本，也不改动 `.github/workflows/release.yml` 文件名与 `npm` environment。

## Goals / Non-Goals

**Goals:**
- 让桌面打包流程、运行时校验、应用内更新器（清单解析、Ed25519 验签、下载、原地 NSIS 覆盖安装）及残留清理完整支持 `win32-arm64`。
- 在 `release.yml` 中利用原生 `windows-11-arm` runner 产出并门禁验证 `neko-harness_<version>_arm64-setup.exe` 及 `.sig`，随 `latest.json` 同步分发至阿里云 OSS 与 GitHub Release。
- 在官网首屏保持双主按钮版面的同时，支持 Chromium WoA 自动将 Windows 主按钮切换为 ARM64，并始终在次级链接行提供另一 Windows 架构的直达下载。
- 兼容 Git for Windows 原生 ARM64 安装布局中的 `clangarm64\bin`。

**Non-Goals:**
- 不做 Windows x64 到 arm64 的交叉编译（依赖原机 `windows-11-arm` runner，确保原生依赖和真实二进制冒烟有效）。
- 不在 `verify` 矩阵中新增 `windows-11-arm`（通用 Windows 单测继续由 `windows-latest` 覆盖，避免拖慢发版耗时）。
- 不做 Universal / 双架构合一 Windows 安装包（x64 与 arm64 独立安装包可保持各自约 140 MB 体积，避免体积翻倍）。
- 不新增 Linux 桌面安装包或改变现有 macOS 仅 Apple Silicon 的范围。

## Decisions

### 1. CI 构建策略：原生 `windows-11-arm` 仅加入 `desktop-build`

- **方案**：`verify` 维持 `[ubuntu-26.04, macos-latest, windows-latest]`；仅在 `desktop-build` 矩阵新增 `{ os: windows-11-arm, platform: win32-arm64 }`。
- **理由**：
  1. 原机 `windows-11-arm` 让 `pnpm install --frozen-lockfile`、`install-electron`、`stageDesktopRuntime` 自动解析并校验 `@img/sharp-win32-arm64` 与 `pi-env-windows-arm64`，且 `smokeTestPackagedGateway` 真正启动打包产出的 ARM64 `neko harness.exe` 验证内置网关握手。
  2. 不把 `windows-11-arm` 加进 `verify` 可避免重复跑整套通用单测带来的排队与执行开销；Windows 跨平台单测已在 `windows-latest` 完整执行。
- **备选**：
  - 在 `windows-latest` (x64) 上交叉编译 arm64：无法在 x64 主机上直接运行 arm64 打包二进制做网关冒烟，且 `pnpm install` 需绕过默认平台过滤来拉取 `@img/sharp-win32-arm64`，脆弱且丢失最关键的运行门禁。
  - 同时把 `windows-11-arm` 加进 `verify`：会额外增加一轮完整单测耗时，性价比低。

### 2. `package-desktop.ts` 架构推导与 `electron-builder` 解包目录对齐

- **方案**：
  1. `apps/desktop/electron-builder.json` 的 `win.target` 改为 `arch: ["x64", "arm64"]`，实际构建仍由 `package-desktop.ts` 传入单一 `--x64` / `--arm64` 标志，保证每个 runner 只产出自己的架构。
  2. `scripts/package-desktop.ts` 导出 `resolveTargetArch(platform, arch)`：macOS 保持 `"arm64"`，Windows 根据 `process.arch === "arm64" ? "arm64" : "x64"`（并允许 `options.arch` 覆盖），Linux 为 `"x64"`。
  3. `resolvePackagedDesktopLayout(releaseDir, platform, arch)` 在 Windows 下按 `arch === "x64" ? "win-unpacked" : "win-${arch}-unpacked"` 解析目录。经核对 `app-builder-lib/out/platformPackager.js` 与 `builder-util/out/arch.js`，`electron-builder` 在 Windows 非默认架构（`defaultArch` 为 `x64`）下确实输出 `win-arm64-unpacked`。
- **备选**：始终写死 `win-unpacked` 并在 CI 里重命名目录——侵入打包输出且易与本地开发行为脱节，不如直接对齐 `electron-builder` 实际布局约定。

### 3. 更新器按平台键泛化 Windows 逻辑

- **方案**：
  - `updater-crypto.ts` 的 `DESKTOP_PLATFORM_KEYS` 扩充为 `["darwin-arm64", "win32-x64", "win32-arm64"] as const`（`currentDesktopPlatformKey()` 已经按 `${platform}-${arch}` 拼接，原生识别 `win32-arm64`）。
  - `updater.ts` 中新增 `isWindowsPlatform(platform)` 与 `updateArtifactFilename(platform, version)` 两个纯辅助函数：
    - `parseLatestManifest` 改为遍历 `DESKTOP_PLATFORM_KEYS`；
    - `downloadPath`、平台应用分支与异常临时文件清理统一通过这两个辅助函数分发，不再硬编码 `"win32-x64"` 与 `_x64-setup.exe`。
  - `updater-cleanup.ts` 将 `WINDOWS_SETUP_ARTIFACT` 正则更新为 `/^neko-harness_\d+\.\d+\.\d+_(?:x64|arm64)-setup\.exe$/`。
  - `updater-apply.ts` 无需改动：NSIS `perMachine: false` 安装在 `%LOCALAPPDATA%\Programs\neko harness`，`/S /D=...` 在 WoA 下覆盖原目录并重启新版行为与 x64 一致。
- **备选**：给 Windows ARM64 另写一套独立安装脚本——无必要，增加分支与维护成本。

### 4. 官网首屏：双主按钮 + Chromium 架构探测 + 次级直达链接

- **方案**：
  - `scripts/build-site.ts` 的 `SiteDownloads` 新增 `winArm64Url` 与 `winArm64FallbackUrl`，模板注入 `{{WIN_ARM64_DOWNLOAD_URL}}` 与 `{{WIN_ARM64_FALLBACK_URL}}`。
  - `site/index.html` 保持首屏两个主按钮（`macOS` + `Windows`）：
    - `#download-win` 默认指向 `x64`，附加 `data-x64-url` 与 `data-arm64-url`；
    - 次级链接行新增 `#download-win-alt`（默认指向 `{{WIN_ARM64_DOWNLOAD_URL}}`，文案 `Windows ARM64 (.exe)`），位于 GitHub Releases 与 Android APK 之前。
  - 抽取零副作用纯模块 `site/platform.js`（配 `site/platform.d.ts` 并在 `buildSite` 资产列表中一并复制）：
    - 导出 `detectPlatform(nav)`、`detectWindowsArch(nav)`（异步读取 `navigator.userAgentData?.getHighEntropyValues?.(["architecture"])`，当 `architecture` 规范化后匹配 `arm` / `arm64` 时返回 `"arm64"`，否则安全回落 `"x64"`）与 `applyWindowsArch(doc, arch)`。
    - `applyWindowsArch` 更新 `#download-win` 的 `href` 与子说明元素的 `data-i18n` 键（`download.win.note` vs `download.win.arm64.note`），并同步把 `#download-win-alt` 切换为另一架构的 `href` 与 `data-i18n` 键（`download.win.alt.arm64` vs `download.win.alt.x64`）。
    - `site/app.js` 在检测到 `platform === "win"` 时异步调用 `detectWindowsArch(navigator)`，若为 `"arm64"` 则执行 `applyWindowsArch(doc, "arm64")` 并调用 `applySiteLanguage(doc, lang)` 刷新文案；后续用户切换中英文时，`applySiteLanguage` 依据当前元素上的 `data-i18n` 键自动渲染对应架构文案，不会丢状态。
- **备选**：
  - 首屏并排 3 个主按钮（`macOS` / `Windows x64` / `Windows ARM64`）：首屏按钮排布变宽、窄屏换行成 3 行，破坏现有简洁对称视觉；双按钮 + 自动切换 + 次级直达链接既保视觉整洁，又覆盖 Firefox 等不暴露 UA-CH 架构的浏览器以及跨机下载场景。

### 5. Git for Windows ARM64 探测兼容

- **方案**：`packages/core/src/windows-shell.ts` 的 `bashBesideGit` 将架构子目录判断从仅 `"mingw64"` 放宽为 `"mingw64" || "clangarm64"`。
- **理由**：Git for Windows 原生 ARM64 安装包把原生二进制放在 `<root>\clangarm64\bin\git.exe`。标准安装路径 `<ProgramFiles>\Git\bin\bash.exe` 虽会先命中，但兼容 `clangarm64\bin` 可覆盖便携版或自定义 PATH 场景，改动仅 2 行且零风险。

## Risks / Trade-offs

- **[Risk] 本地为 macOS，无法在合入前本机实跑 `windows-11-arm` 打包，且维护者选择随下次正式发版直接验证** → Mitigation：
  1. 在本机对 `resolveTargetArch`、`resolvePackagedDesktopLayout("win32", "arm64")`、`verifyStagedRuntime`（模拟 `win32-arm64` 布局）、`updater-crypto`、`updater`、`updater-cleanup`、`build-site`、`site/platform` 与 `windows-shell` 补齐全面单元测试；
  2. 核实 `app-builder-lib` 源码与 `pnpm-lock.yaml` 中的 `@img/sharp-win32-arm64`、`pi-env-windows-arm64` 命名精确一致；
  3. `release.yml` 中 `desktop-build` 位于 `publish` 和 `github-release` 之前，若 `windows-11-arm` 构建或冒烟有任何问题，会在任何外部发布动作之前安全阻断，零半成品泄露风险。
- **[Risk] `windows-11-arm` runner 上 `pnpm` / `install-electron` 或 NSIS 打包存在偶发环境差异** → Mitigation：`release.yml` 的 `desktop-build` 复用与 `windows-latest` 相同的 `actions/setup-node`、`pnpm/action-setup` 与 `install-electron` 步骤；Electron 45.5.0 官方镜像与 npm registry 均直接提供 `win32-arm64` 产物，NSIS 工具链通过 WoA 原生兼容运行。
- **[Risk] 部分非 Chromium 浏览器（如 Firefox on WoA）不暴露 `navigator.userAgentData.getHighEntropyValues`** → Mitigation：静默回落为默认 `x64` 主按钮，同时下方次级链接行首项即显式提供 `Windows ARM64 (.exe)` 一键直链。
- **[Risk] WoA 用户此前可能已安装了 `win32-x64` 转译版，安装原生 `win32-arm64` 后行为** → Mitigation：x64 桌面端的 `currentDesktopPlatformKey()` 为 `"win32-x64"`，不会自动跨架构升级为 ARM64；WoA 用户从官网或 Release 手动安装一次 `_arm64-setup.exe` 覆盖同目录 `%LOCALAPPDATA%\Programs\neko harness` 即可切换至原生 ARM64，之后的应用内自动更新持续走 `win32-arm64` 通道。
