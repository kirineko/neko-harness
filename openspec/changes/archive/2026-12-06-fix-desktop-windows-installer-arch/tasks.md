# Tasks

## 1. 单架构构建配置与产物门禁

- [x] 1.1 删除 `apps/desktop/electron-builder.json` 中 `win.target` 的 `arch`（保留 `target: "nsis"`、`artifactName`、`nsis` 配置），更新 `apps/desktop/test/runtime-staging.test.ts` 中对 `builderConfig.win.target` 的断言为不含 `arch`；验证：`pnpm test apps/desktop/test/runtime-staging.test.ts` 通过，并用一次性本机脚本（不提交）调用 `app-builder-lib` 的 `computeArchToTargetNamesMap` 分别以 `--x64`、`--arm64` 解析该配置，确认只得到对应的单一架构
- [x] 1.2 在 `scripts/package-desktop.ts` 导出纯函数 `verifyInstallerOutputs(releaseDir, { platform, arch, version })`，Windows 下断言 `release/` 只含 `neko-harness_<version>_<arch>-setup.exe` 这一个 `*-setup.exe`，且不存在非目标架构的 `win-unpacked` / `win-arm64-unpacked` 目录，错误信息列出多余文件；在 `packageDesktop` 中于 electron-builder 成功后、`verifyPackagedDesktopRuntime` 之前调用；在 `runtime-staging.test.ts` 补充通过、多余 arm64 安装包、无架构后缀合并安装包、多余 unpacked 目录、非 Windows 平台不检查五类用例，运行 `pnpm test apps/desktop/test/runtime-staging.test.ts` 通过

## 2. 发布流水线产物隔离与汇总校验

- [x] 2.1 新增 `scripts/assemble-desktop-release.ts`（纯 Node，导出可测试函数）：把 `desktop-parts/<platform>/` 合并进 `desktop-release/`，同名文件失败，随后按预期清单（`darwin-arm64` 的 `.dmg`、`.app.tar.gz`、`.app.tar.gz.sig`；`win32-x64` 与 `win32-arm64` 各自的 `_<arch>-setup.exe` 与 `.sig`）校验缺失与多余；新增 `scripts/assemble-desktop-release.test.ts` 覆盖同名冲突、缺失文件、多余文件（含无架构后缀合并包）、完全匹配四类场景，运行 `pnpm test scripts/assemble-desktop-release.test.ts` 通过
- [x] 2.2 更新 `.github/workflows/release.yml`：`desktop-build` 矩阵增加 `installer_arch`，`upload-artifact` 路径收窄为各自架构的安装包与 `.sig`；`github-release` 把三个 `download-artifact` 分别下载到 `desktop-parts/<platform>/`，在 `generate-desktop-latest.ts` 之前运行 `node scripts/assemble-desktop-release.ts`；验证：YAML 能被解析（例如 `node -e` 加载工作流或 `gh workflow` 语法检查）、`verify` 矩阵与 `release.yml` 文件名、`npm` environment 保持不变，且 `docs/dev/releasing.md` 的发版步骤描述同步

## 3. 网关启动失败诊断

- [x] 3.1 修改 `packages/web/src/gateway-spawn.ts` 的 `summarizeCapturedLines`：有效输出超出上限时保留首个有效行并与尾部诊断以 ` … ` 连接，总长度仍受 `MAX_EARLY_EXIT_DIAGNOSTIC_CHARS` 约束，短输出行为不变；在 `packages/web/test/gateway-startup.test.ts` 补充多行错误同时保留首行与末尾、短输出无省略标记两类用例，运行 `pnpm test packages/web/test/gateway-startup.test.ts` 与 `pnpm test apps/desktop` 通过

## 4. 版本、文档与整体验证

- [x] 4.1 版本升至 0.6.4：更新根 `package.json` 版本与 `packages/gateway/test/fixtures/mobile-api-v1/hello-result.json` 的 `gatewayVersion`，新增 `docs/releases/v0.6.4.md`（中文，面向用户，说明修复 Windows x64 安装包携带错误运行时导致网关无法启动、新增发布产物门禁，并注明 v0.6.3 的 Windows x64 用户需手动安装 v0.6.4），更新 `docs/dev/releasing.md` 说明桌面产物按架构隔离及汇总校验；验证：`pnpm test` 中版本相关用例通过，`node scripts/release-preflight.ts` 或等价预检对 `v0.6.4` 通过，英文文档不含中文
- [x] 4.2 运行 `pnpm build`、`pnpm check` 与 `pnpm test`（并行时序可疑时用 `pnpm test:serial` 复现），并执行 `openspec validate fix-desktop-windows-installer-arch --strict`；全部通过

## Workflow follow-up

- 合入后对 `release.yml` 做一次手动演练（`gh workflow run release.yml --ref <分支>`），确认两个 Windows 任务日志里只出现各自的 `archs=`，汇总步骤通过且不上传任何产物
- 提交、打 `v0.6.4` tag 并推送属于对外动作，需要维护者明确确认后再执行；已发布的 v0.6.3 资产不处理
- 实现完成并发布后归档变更：`/openspec-archive-change`
