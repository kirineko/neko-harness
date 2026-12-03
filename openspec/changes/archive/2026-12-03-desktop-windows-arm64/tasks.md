# Tasks

## 1. 桌面端 `win32-arm64` 打包布局与 Windows Shell 探测

- [x] 1.1 更新 `apps/desktop/electron-builder.json` 的 `win.target` 为 `arch: ["x64", "arm64"]`，更新 `scripts/package-desktop.ts` 导出 `resolveTargetArch`（Windows 下按 `arm64` / `x64` 推导并支持 `options.arch`）及调整 `resolvePackagedDesktopLayout` 在 Windows 非 `x64` 架构下解析 `win-<arch>-unpacked`（`win-arm64-unpacked`），在 `apps/desktop/test/runtime-staging.test.ts` 补充 `win32-arm64` 布局、目标架构与 `verifyStagedRuntime`（含 `pi-env-windows-arm64` 与 `@img/sharp-win32-arm64`）测试并通过 `pnpm test apps/desktop/test/runtime-staging.test.ts`
- [x] 1.2 更新 `packages/core/src/windows-shell.ts` 的 `bashBesideGit` 兼容 Git for Windows ARM64 的 `clangarm64\bin` 子目录，在 `packages/core/test/windows-shell.test.ts` 补充 `clangarm64\bin\git.exe` 测试并通过 `pnpm test packages/core/test/windows-shell.test.ts`

## 2. 应用内更新器、签名工具与残留清理支持 `win32-arm64`

- [x] 2.1 在 `apps/desktop/src/updater-crypto.ts` 将 `"win32-arm64"` 加入 `DESKTOP_PLATFORM_KEYS`，更新 `scripts/sign-desktop-artifact.ts` 的 usage 提示，在 `apps/desktop/test/updater-crypto.test.ts` 补充 `win32-arm64` 平台键识别、Ed25519 签验与三平台 `generate-desktop-latest` 清单生成测试并通过 `pnpm test apps/desktop/test/updater-crypto.test.ts`
- [x] 2.2 更新 `apps/desktop/src/updater.ts`（`parseLatestManifest` 遍历 `DESKTOP_PLATFORM_KEYS`，新增 `isWindowsPlatform` / `updateArtifactFilename` 泛化下载路径、NSIS 更新执行与失败清理）与 `apps/desktop/src/updater-cleanup.ts`（`WINDOWS_SETUP_ARTIFACT` 匹配 `_x64-setup.exe` 与 `_arm64-setup.exe`），在 `apps/desktop/test/updater.test.ts` 补充 `win32-arm64` 更新检查、下载验签、NSIS 安装与 24h 清理测试并通过 `pnpm test apps/desktop/test/updater.test.ts`

## 3. CI 发版流水线与发布文档扩展

- [x] 3.1 更新 `.github/workflows/release.yml`：保持 `verify` 三端矩阵与文件名 / `npm` environment 不变，在 `desktop-build` 矩阵新增 `{ os: windows-11-arm, platform: win32-arm64 }`，`Sign desktop update bundle` 增加 `win32-arm64` 分支签名 `neko-harness_${VERSION}_arm64-setup.exe`，`github-release` 下载 `desktop-win32-arm64` 产物并向 `generate-desktop-latest.ts` 传入 `win32-arm64` 参数；核对工作流 YAML 语法与三平台产物文件名一致
- [x] 3.2 同步更新 `docs/dev/releasing.md`（以及 `README.md` / `README.en.md` 中桌面下载平台说明，若列出具体平台架构）反映 `darwin-arm64`、`win32-x64`、`win32-arm64` 三端桌面产物，并确认英文文档不含中文

## 4. 官网首屏 Windows ARM64 直链与架构自动适配

- [x] 4.1 更新 `scripts/build-site.ts` 的 `SiteDownloads` 与模板占位符，输出 `winArm64Url` / `winArm64FallbackUrl` 并同步复制纯前端模块 `site/platform.js`；更新 `site/index.html`、`site/i18n.js`、`site/i18n.d.ts`、`site/platform.js`、`site/platform.d.ts` 与 `site/app.js`，实现首屏双主按钮默认 x64、Chromium WoA 自动切换主按钮至 ARM64、次级链接行始终提供另一 Windows 架构直链，且中英双语切换保留架构状态
- [x] 4.2 在 `scripts/build-site.test.ts` 补充测试覆盖 OSS / GitHub 回落下的 `winArm64Url`、`index.html` 占位符渲染、i18n 键集一致性、`detectPlatform` / `detectWindowsArch` / `applyWindowsArch`（含切换后中英双语切换不丢架构状态），运行 `pnpm test scripts/build-site.test.ts` 与 `node scripts/build-site.ts` 验证全部通过

## 5. 跨模块回归验证

- [x] 5.1 运行 `pnpm build`、`pnpm check` 与 `pnpm test`（若发现并行时序问题用 `pnpm test:serial` 复现），确认全仓库构建、Biome 与类型检查及全部单元测试通过
