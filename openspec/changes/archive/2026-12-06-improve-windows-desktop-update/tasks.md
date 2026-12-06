# Tasks

## 1. 共享更新状态模型与前端进度遮罩

- [x] 1.1 扩展 `packages/core/src/application-version.ts` 的 `DesktopUpdatePhase`（新增 `"extracting"`）与 `DesktopUpdateState`（新增可选 `extractPercent?: number | null`），扩展 `apps/desktop/src/updater-crypto.ts` 的 `LatestManifestPlatform`（新增可选 `archive?: LatestManifestAsset`）；验证：`pnpm check` 与 `pnpm test packages/core` 通过
- [x] 1.2 更新 `packages/web/src/client/components/update-progress-overlay.tsx` 与中英双语文案（`packages/web/src/client/lib/i18n/zh.ts`、`en.ts`）：在 `phase === "extracting"` 时渲染确定性百分比圆环或旋转态与「正在准备安装 v{version}… {percent}%」文案，并保持草稿有效期刷新仍触发于 `phase === "installing"`；在 Web 客户端测试中补充 `extracting` 有/无百分比两类用例，运行对应 vitest 用例与 `pnpm --filter @neko-harness/web run check:client` 通过

## 2. 纯 Node 流式 `.tar.gz` 打包与安全解压

- [x] 2.1 新增 `apps/desktop/src/tar-archive.ts`：实现零依赖纯 Node 流式 USTAR/PAX `.tar.gz` 打包（供打包脚本产出 `.win.tar.gz`）与流式解压（支持 PAX/GNU 长路径、按压缩流读取字节按 80ms 节流回调 `onProgress`、严格拒绝 `..` 路径穿越/绝对路径/Windows 盘符/符号链接与硬链接）；新增 `apps/desktop/test/tar-archive.test.ts` 覆盖正常打包解包、超长路径、进度回调与各类恶意条目拒绝，运行 `pnpm test apps/desktop/test/tar-archive.test.ts` 通过

## 3. 原生 Win32 GUI 替换器与自定义 NSIS 进度窗

- [x] 3.1 新增 `apps/desktop/native/windows-updater.c`（纯 Win32 API `wWinMain`、`/SUBSYSTEM:WINDOWS`）：通过 UTF-16 环境变量接收 `NEKO_SWAP_*` 参数，使用 `OpenProcess` + `WaitForSingleObject` 等待旧 PID 退出，带重试执行 `MoveFileExW(installDir -> backupDir)` 与 `MoveFileExW(stagingDir -> installDir)`（失败回滚 `backupDir -> installDir` 并重开旧版），更新 HKCU 卸载注册表 `DisplayVersion`，清理环境变量后 `CreateProcessW` 拉起新版；新增 `scripts/build-windows-updater.ts`（封装 MSVC `vswhere`/`cl.exe` 探测、编译与 PE 头解析工具函数 `inspectPeBinary` 校验 `Machine` 与 `Subsystem === 2`），并在 `apps/desktop/test/runtime-staging.test.ts` 为 PE 头校验补充 x64/arm64 GUI 通过与 CUI/错架构拒绝单测，运行 `pnpm test apps/desktop/test/runtime-staging.test.ts` 通过
- [x] 3.2 新增 `apps/desktop/native/installer.nsh` 并在 `apps/desktop/electron-builder.json` 的 `nsis` 中声明 `"include": "native/installer.nsh"`（同时在 `extraResources` 中按平台配置随包携带 `neko-updater.exe`）：实现 `--updated` 模式下跳过安装模式、目录与完成确认页，直接展示 `MUI_PAGE_INSTFILES` 原生进度条并 `SetAutoClose true` 完成后自动拉起新版，首次手动安装保持完整向导；在 `apps/desktop/test/runtime-staging.test.ts` 断言 `electron-builder.json` 的 `nsis.include` 与脚本关键指令存在，运行 `pnpm test apps/desktop/test/runtime-staging.test.ts` 通过

## 4. Windows 双路径更新器、确定性退出与残留清理

- [x] 4.1 重构 `apps/desktop/src/updater-apply.ts`、`apps/desktop/src/updater.ts` 与 `apps/desktop/src/main.ts`：彻底删除 `.cmd` 脚本与 `cmd.exe` 调用；实现 `checkWindowsInstallWritable(installDir)`（实测写删探测文件）；可写目录且清单含 `archive` 时下载并验签 `.win.tar.gz`，在主窗口内流式解压至同盘旁路暂存目录（校验 `neko harness.exe` 与 `resources/runtime/gateway.js`、复制既有 `Uninstall neko harness.exe`），复制 `resources/updater/neko-updater.exe` 到 `os.tmpdir()` 并 `spawn` 启动后确定性调用 `app.exit(0)`；不可写目录或无 `archive` 时回退下载验签 `*-setup.exe` 并直接 `spawn(installerPath, ["--updated", "/D=<installDir>"])` 零黑框启动；`main.ts` 启动时清除 `NEKO_SWAP_*` 环境变量；在 `apps/desktop/test/updater.test.ts` 覆盖可写目录预解压切换路径、不可写目录回退直启 NSIS 路径、旧格式清单（无 `archive`）兼容路径、解压失败回滚清理路径与 `extracting` 进度上报，运行 `pnpm test apps/desktop/test/updater.test.ts` 通过
- [x] 4.2 更新 `apps/desktop/src/updater-cleanup.ts` 并在 `apps/desktop/src/main.ts` 接入：扩展 `isDesktopUpdaterTempName` 匹配 `.win.tar.gz` 与 `-updater-*.exe`（保留 24h 孤立临时文件清理与旧 `.cmd` 兼容），新增 `cleanupCompletedWindowsUpdate` 在启动后后台异步清理安装目录旁路残留的 `neko harness.neko-backup.*` / `neko harness.neko-staging-*` 目录与不再占用的旧替换器 `.exe`；在 `apps/desktop/test/updater.test.ts` 补充对应单测，运行 `pnpm test apps/desktop/test/updater.test.ts` 通过

## 5. 打包脚本、汇总门禁与发布流水线 OSS 并发优化

- [x] 5.1 更新 `scripts/package-desktop.ts`：Windows 打包前编译目标架构的 `neko-updater.exe`，在 `verifyPackagedDesktopRuntime` 中校验打包产物内 `resources/updater/neko-updater.exe` 的 PE 架构与 GUI 子系统，冒烟通过后将 `win-unpacked` / `win-arm64-unpacked` 打包为 `neko-harness_<version>_<arch>.win.tar.gz`；更新 `scripts/generate-desktop-latest.ts` 支持可选 `--archive <platform>=<archivePath>:<sigPath>` 写入向后兼容的 `archive` 对象；更新 `scripts/assemble-desktop-release.ts` 将 Windows `.win.tar.gz` 与 `.win.tar.gz.sig` 纳入 `expectedDesktopFiles`（三平台共 11 个文件）；同步更新 `scripts/assemble-desktop-release.test.ts` 与 `apps/desktop/test/updater-crypto.test.ts`（或 manifest 生成单测），运行 `pnpm test scripts/assemble-desktop-release.test.ts apps/desktop` 通过
- [x] 5.2 更新 `.github/workflows/release.yml` 与 `docs/dev/releasing.md`：`desktop-build` 对 Windows `.win.tar.gz` 生成 Ed25519 `.sig` 并按 `installer_arch` 上传；`github-release` 传入 `--archive` 生成含 `archive` 字段的 `latest.json`，将 `timeout-minutes` 提升至 `30`，OSS 上传改为将版本文件先汇聚到独立目录后用 `ossutil cp -rf --job 4 --parallel 4` 并发上传至 `releases/v${VERSION}/`，全部成功后再上传带 `no-cache` 的 `latest.json`；同步更新 `docs/dev/releasing.md` 中的产物清单与发布说明；验证：YAML 解析通过且 job 依赖图完整、`verify` 矩阵与 `release.yml` 文件名及 `npm` environment 保持不变

## 6. 整体验证

- [x] 6.1 运行 `pnpm build`、`pnpm check`、`pnpm test`（可疑并行时序用 `pnpm test:serial` 复现）以及 `openspec validate improve-windows-desktop-update --strict`，全部通过

## Workflow follow-up

- 实现完成后先在分支上对 `release.yml` 执行手动演练（`gh workflow run release.yml --ref <分支>`），确认 `win32-x64` 与 `win32-arm64` 均原生编译通过 `neko-updater.exe` 的 PE 架构与 GUI 子系统校验、产出并签出 `.win.tar.gz`、`desktop-assemble` 11 文件门禁通过且无外部发布副作用
- 在真实 Windows x64 与 Windows ARM64 机器上实测两种路径：默认用户目录（验证应用内预解压进度、零黑框、1–3 秒瞬切、控制面板版本号更新与备份清理）与只读/需提权目录（验证零黑框直启 NSIS 进度窗并自动重启）
- 发布新版本并验证通过后归档变更：`/openspec-archive-change`
