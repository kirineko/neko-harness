# 发布维护

对外只发布 `neko-harness`，内部 workspace 均保持 private。发布产物运行在 Node.js（≥ 22.19）上，用户用 npm 全局安装；构建与测试使用 pnpm 与 Node（vitest、rolldown），不依赖 Bun。安装冒烟（`pnpm test:package`）用 `pnpm pack` 打出 tarball，用 npm 装进临时前缀，再用 Node 启动；npm 同时负责向 registry 上传产物及 OIDC 认证。

## 一次性配置

1. **npm Trusted Publisher**：在 npm 包设置 → Trusted publishing 添加 GitHub Actions：owner `kirineko`，repository `neko-harness`，workflow `release.yml`，environment `npm`，允许 publish。配置完成后流水线不需要长期 npm token。
2. **桌面更新签名密钥（必需）**：运行 `node scripts/desktop-updater-keygen.ts` 生成 Ed25519 密钥对：
   - 将私钥存入仓库 Secret `NEKO_UPDATER_PRIVATE_KEY`（请另行安全备份；若私钥丢失，旧版桌面端无法验证新包，需通过发布新安装包引导用户重新安装以轮换公钥）。
   - 将公钥写入 `apps/desktop/src/updater-key.ts` 的 `DEFAULT_UPDATER_PUBLIC_KEY` 并提交。正式 tag 构建缺少 `NEKO_UPDATER_PRIVATE_KEY` 会直接失败，且强制校验产物内置公钥与源码常量一致。
3. **阿里云 OSS 主分发渠道（可选）**：如需启用 OSS 主渠道（失败自动回退 GitHub Releases），在仓库 Secrets 配置 `ALIYUN_ACCESS_KEY_ID`、`ALIYUN_ACCESS_KEY_SECRET`、`OSS_BUCKET`、`OSS_REGION`（以及可选自定义域名 `NEKO_OSS_BASE_URL`）。未配置时 `latest.json` 与桌面端自动走 GitHub Releases 通道。

## 发布步骤

`release.yml` 是唯一的发版 workflow，推送 `vX.Y.Z` tag 即发版；仓库没有 push / PR 检查，日常以本机 `pnpm check`、`pnpm test` 为准。

1. 更新根 `package.json` 的版本（稳定版 `X.Y.Z`），并同步 `packages/gateway/test/fixtures/mobile-api-v1/hello-result.json` 的 `gatewayVersion`。
2. 编写 `docs/releases/vX.Y.Z.md`（Release 正文，写法见 [docs/releases](../releases/README.md)）。
3. 提交到 `main`，然后 `git tag vX.Y.Z && git push origin main vX.Y.Z`。
4. 流水线自动执行：
   - `preflight`：tag 等于 `v<package.json 版本>`、版本是稳定版、tag 提交在 `origin/main` 上、发布说明文件存在且非空。任何一条不满足，后续 job 都不运行。
   - `verify`（Linux / macOS / Windows）：`pnpm install --frozen-lockfile`、`pnpm build:release`、`pnpm test`、安装冒烟（npm 安装，Node 24.x 运行；Linux 另用声明的下限 Node 22.19.0 再跑一次）；`pnpm check` 只在 Linux 跑。`android-check` / `android-build` 与 `desktop-check` / `desktop-build`（`darwin-arm64` `.dmg` + `.app.tar.gz` + `.sig`、`win32-x64` NSIS `_x64-setup.exe` + `_x64.win.tar.gz` + 双 `.sig`、`win32-arm64` NSIS `_arm64-setup.exe` + `_arm64.win.tar.gz` + 双 `.sig`，Windows 同时原生编译并校验 GUI 子系统替换器 `neko-updater.exe`）并行运行。
   - `desktop-assemble` 在所有对外发布之前把三个桌面 artifact 分别下载到 `desktop-parts/<platform>/`，由 `scripts/assemble-desktop-release.ts` 合并校验（三平台共 11 个文件）：每个平台目录必须恰好是预期的安装包、更新归档与 `.sig`，缺失、多余（含无架构后缀的合并安装包）或同名冲突都会直接失败，阻止后续 npm 与 Release 上传。
   - 以上全部通过后 `publish` 才上传 Linux 上验证过的同一份 tarball 到 npm `latest`（附 provenance）；版本已在 npm 上则跳过。
   - `github-release` 同样经 `scripts/assemble-desktop-release.ts` 组装 `desktop-release/`，汇总三平台签名生成向后兼容的 `latest.json`（Windows 顶层指向 `*-setup.exe`、`archive` 字段指向 `.win.tar.gz`）；若配置了 OSS Secrets，以 `ossutil cp -rf --job 4 --parallel 4` 并发上传桌面产物至 `oss://<bucket>/releases/vX.Y.Z/`，全部成功后再将 `latest.json` 以 `Cache-Control: no-cache` 上传至 `oss://<bucket>/latest.json`；随后创建或更新 GitHub Release（标题 `neko-harness X.Y.Z`），上传 APK、桌面安装包、更新归档、`.sig` 与 `latest.json`。

发布流程使用 GitHub-hosted runner（Linux 为 `ubuntu-26.04`）和 `npm` environment，不保存长期 npm token。需先完成上面的 Trusted Publisher 配置（workflow 文件名 `release.yml`、environment `npm`），提交 workflow 本身不会自动建立信任关系；因此不要重命名 `release.yml` 或 `npm` environment。

### 桌面产物按架构隔离

每个 `desktop-build` 任务只构建并上传自己架构的产物。`apps/desktop/electron-builder.json` 里 Windows 的 `target` 不得写 `arch` 列表：target 内显式声明的 `arch` 优先于命令行 `--x64` / `--arm64`，会让每个 Windows 任务同时构建两种架构并额外生成合并安装包，而内置运行时只含宿主架构的原生二进制（v0.6.3 的 Windows x64 安装包因此带了 arm64 运行时）。`scripts/package-desktop.ts` 的 `verifyInstallerOutputs` 会在打包后拦截这种情况；`upload-artifact` 的路径也按 `installer_arch` 收窄。

### 失败处理

- **`preflight` 或验证失败**：此时没有发布任何东西。修复后删除远端和本地 tag（`git push origin :refs/tags/vX.Y.Z && git tag -d vX.Y.Z`）重新打 tag，或升补丁号发新版。
- **`publish` 成功但 `github-release` 失败**：在 Actions 页面对该运行点 “Re-run failed jobs”。
- **整条流水线重跑**：`publish` 发现 npm 上已有该版本会跳过，不会因重复发布失败。
- npm 上已发布的版本不能覆盖；发现问题只能发新的补丁版本。

### 演练

只在修改 `release.yml` 时需要：`gh workflow run release.yml --ref <分支>`（或在 Actions 页面手动运行）。演练执行完整的验证、Android 构建、三平台桌面打包签名校验以及 `desktop-assemble` 产物汇总门禁（未配置 `NEKO_UPDATER_PRIVATE_KEY` 时生成一次性临时密钥对自检），不要求发布说明，也不会发布 npm、改写 OSS 或创建 Release。

`artifacts/`、`dist/` 不提交。实际 npm 包只包含构建产物、README、LICENSE 和 package.json。

## GitHub Pages 官网

官网 `https://kirineko.github.io/neko-harness/` 由独立的 `pages.yml` 部署，不属于发版链路（仓库 Pages Source 为 GitHub Actions）。`site/` 是零新增依赖的静态源码，`node scripts/build-site.ts` 生成 `site/dist/`（本地构建后直接静态预览即可），构建期烘焙版本号与下载直链：OSS Secrets（`OSS_BUCKET`、`OSS_REGION`、可选 `NEKO_OSS_BASE_URL`）存在时主按钮指向阿里云 OSS，否则自动回落 GitHub Releases；版本按 `--version` / `SITE_RELEASE_VERSION` > 最新 `vX.Y.Z` tag > 根 `package.json` 解析，只改官网不会提前指向未发布版本。

工作流拆成 `build`（构建并上传产物）与 `deploy` 两个 job，产物名带 `run_id` 与 `run_attempt`。`deploy-pages` 要求本次运行里恰好有一个同名产物：重跑同一次运行（attempt 递增）会在运行内留下旧产物，同名时报 “Multiple artifacts named …”；上传后马上查询也曾查到 0 个。官网部署失败时优先在 Actions 页对该运行点 “Re-run all jobs”，或直接手动运行 `pages.yml`（`workflow_dispatch`，版本取最新 `vX.Y.Z` tag）。

触发边界：官网相关路径（`site/**`、`scripts/build-site.ts`、`packages/core/src/whale-art.ts`、`pages.yml`）推送 `main`、`Release` 正式 tag 发版成功的 `workflow_run`（以刚发布的 tag 版本重建，演练不触发）、以及手动 `workflow_dispatch`。
