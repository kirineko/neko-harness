# Design

## Context

桌面端 Windows 安装包由 `scripts/package-desktop.ts` 调用 `electron-builder --win --<arch>` 生成，内置运行时（`stage-desktop-runtime.ts`）按 CI 宿主的 `process.arch` 组装，只含该架构的 `@img/sharp-*` 与 `pi-env`。动机与证据链见 `proposal.md`。

关键事实：

- `app-builder-lib/out/targets/targetFactory.js` 在展开 target 时，`target.arch` 显式声明优先于命令行解析出的默认架构（`archs == null ? defaultArchs : asArray(archs)`）。因此 `electron-builder.json` 里写了 `arch: ["x64", "arm64"]`，`--x64` 无法收窄。
- 多架构 NSIS 构建默认会额外生成一个无架构后缀的合并安装包（本次为 274 MB 的 `neko-harness_0.6.3-setup.exe`）。
- `release.yml` 的 `github-release` 把三个桌面 artifact 依次下载到同一个 `desktop-release/`，同名文件后者覆盖前者。
- 现有 `verifyPackagedDesktopRuntime` 与网关冒烟只检查宿主架构的 unpacked 目录，不覆盖最终上传的安装包。

## Goals / Non-Goals

**Goals:**
- 每个 CI 桌面任务只构建自己的架构，构建结果与上传范围可被脚本断言。
- 汇总阶段不再依赖下载顺序，冲突和缺失在任何对外上传之前失败。
- 网关启动失败的诊断保留首个错误行。

**Non-Goals:**
- 不处理已发布的 v0.6.3 资产、`latest.json` 与 OSS 内容。
- 不引入 Universal 安装包，不做跨架构交叉构建。
- 不解析 NSIS 安装包内部载荷来验证架构（单架构构建加文件集合断言已足够，解析成本高）。
- 不改变 `darwin-arm64` 的构建方式。

## Decisions

### D1：在配置里删除 win target 的 `arch`，架构完全由命令行决定

`electron-builder.json` 的 `win.target` 改为 `[{ "target": "nsis" }]`（或字符串 `"nsis"`），保留 `artifactName` 与 `nsis` 配置。`package-desktop.ts` 已经按 `resolveTargetArch` 传入 `--x64` / `--arm64`。mac 的 `arch: ["arm64"]` 与命令行一致，不改。

备选：保留配置并在 CLI 里传 `--config.win.target.arch=...`。会和配置合并规则纠缠，且配置文件仍然写着误导性的两种架构，不如直接删除。

### D2：打包后增加纯函数门禁 `verifyInstallerOutputs`

在 `scripts/package-desktop.ts` 导出纯函数，输入 `releaseDir`、`platform`、`arch`、`version`，在 electron-builder 成功后、`verifyPackagedDesktopRuntime` 之前调用：

- Windows：`release/` 下的 `*-setup.exe` 必须恰好是 `neko-harness_<version>_<arch>-setup.exe`；不得存在其他 `*-setup.exe`（含无架构后缀的合并包）；不得存在非目标架构的 `win-unpacked` / `win-<arch>-unpacked` 目录。
- 其他平台：不检查安装包集合（macOS 已是单一架构），只保留现有校验，避免为无风险路径增加约束。
- 错误信息列出多余文件，便于从 CI 日志直接定位。

放在冒烟之前，是为了让问题在最短时间内暴露，且不依赖运行打包产物。

### D3：`upload-artifact` 按架构收窄，汇总阶段隔离下载并校验集合

`release.yml`：

- `desktop-build` 矩阵增加 `installer_arch`（`arm64` / `x64` / `arm64` 对应 mac、win-x64、win-arm64 三项），`upload-artifact` 路径改为：`neko-harness_*.dmg`、`neko-harness_*.app.tar.gz`、`neko-harness_*.app.tar.gz.sig`、`neko-harness_*_${{ matrix.installer_arch }}-setup.exe`、`neko-harness_*_${{ matrix.installer_arch }}-setup.exe.sig`。通配符不再宽到能带走别的架构。
- `github-release`：三个 `download-artifact` 各自落到 `desktop-parts/<platform>/`；新增一个脚本步骤（`scripts/assemble-desktop-release.ts`，纯 Node，便于单测）把三个目录合并到 `desktop-release/`，同名则失败，随后按预期清单（`darwin-arm64` 的 dmg / tar.gz / tar.gz.sig，`win32-x64` 与 `win32-arm64` 各自的 setup.exe 与 sig）校验：缺失或多余都失败。通过后才运行 `generate-desktop-latest.ts` 与上传。

备选：只靠 D1 + D2 不改汇总。单一防线失效时（例如将来有人再加了架构列表）又会静默覆盖，汇总层面是廉价的第二道防线，所以保留。

备选：把汇总校验直接写在 workflow 的 bash 里。不易单测，也不易在本机复现，选择独立脚本。

### D4：网关错误摘要保留首个有效行

`packages/web/src/gateway-spawn.ts` 的 `summarizeCapturedLines` 保持现有"过滤堆栈与噪声行、按尾部填充"的逻辑，额外规则：长度超过上限时，先取首个有效行（截断到固定上限的一部分），再用剩余预算从尾部取行，两段之间用 ` … ` 连接。总长度仍受 `MAX_EARLY_EXIT_DIAGNOSTIC_CHARS`（桌面端外层另有 500 字符截断）约束；有效行总长未超上限时不改变现有输出；只有需要截断时，才额外跳过 Node 未捕获异常在错误标题前打印的 `<文件>:<行号>`、源码行与 `^` 指针行，避免它们抢占首个有效行。前缀 `neko gateway 子进程提前退出（code N）：` 不变，现有测试断言保持成立。

### D5：版本与发布

升到 0.6.4：根 `package.json` 版本、`packages/gateway/test/fixtures/mobile-api-v1/hello-result.json` 的 `gatewayVersion`、`docs/releases/v0.6.4.md`，`docs/dev/releasing.md` 补充"桌面产物按架构隔离"的维护说明。不改应用协议（13）。发布动作（提交、打 tag、推送）需要用户确认，不在实现步骤内自动执行。

## Risks / Trade-offs

- [Risk] 删除 `arch` 后某个 job 仍产出多架构 → D2 门禁在 CI 内失败，且 `win32-x64` 与 `win32-arm64` 的 job 都会执行，失败发生在签名和上传之前。
- [Risk] 本机是 macOS，无法实跑两个 Windows 构建 → 用 `electron-builder` 的配置解析函数对 Windows 配置做离线检查（见 tasks），并依赖发布流水线前的手动演练（`gh workflow run release.yml --ref <分支>`）在两个原生 Windows runner 上验证；演练不上传任何产物。
- [Risk] `upload-artifact` 的 `if-no-files-found: error` 只在全部模式都没匹配时才报错，某一类缺失时不会失败 → D3 汇总阶段的预期清单校验兜底。
- [Risk] 摘要加首行后偶发变长 → 总长度上限不变，外层桌面端另有 500 字符截断。
- [Trade-off] 不解析 NSIS 载荷：不能证明安装包内部确实是对应架构。依靠"单架构构建 + 产物集合 + unpacked 运行时校验 + 真实二进制冒烟"间接保证，成本低；如果后续出现新的混装路径再考虑加解包校验。

## Migration Plan

1. 合入后先在分支上对 `release.yml` 做一次手动演练，确认三个 desktop-build 日志里只出现自己的 `archs=`，且汇总步骤通过。
2. 通过后按 `docs/dev/releasing.md` 发布 v0.6.4。
3. v0.6.3 不处理；v0.6.3 的 Windows x64 用户需要手动安装 v0.6.4。回滚方式是发更新的补丁版本，已发布版本不覆盖。
