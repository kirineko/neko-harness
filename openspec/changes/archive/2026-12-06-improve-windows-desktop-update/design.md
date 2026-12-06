# Design

## Context

当前 Windows 桌面端更新在下载完成后通过 `cmd.exe /d /c <temp>.cmd` 轮询 `tasklist | find` 等待旧进程退出，再执行 `setup.exe /S /D=<installDir>` 静默覆盖安装（见 `proposal.md` - Why）。该路径在 Windows 10/11 上触发空白终端窗口与 `Ctrl+C` 卡死，且因先退出旧应用再经 NSIS 卸载 + 7z 双倍拷贝数千个运行时小文件，导致长达约 2 分钟的无反馈黑洞。

约束与既有基础：
- 无 Windows Authenticode 商业证书，继续使用应用层 Ed25519（`node:crypto`）对下载包体的规范化载荷 `"neko-harness-update-v1\n<version>\n<platform>\n<sha512Hex>"` 验签。
- 已安装的 v0.6.4 及更早 Windows 客户端仅识别 `latest.json` 中 `platforms["win32-*"].url` 指向 `*-setup.exe`，清单演进必须严格向后兼容。
- Windows 默认按 per-user 安装至 `%LOCALAPPDATA%\Programs\neko harness`（`perMachine: false`），但允许用户在首次安装时自定义路径（含可能需要 UAC 的 `C:\Program Files`）。
- 仓库不新增第三方运行时依赖，且所有改动必须保持跨平台单测可在 Linux / macOS / Windows 上运行。

## Goals / Non-Goals

**Goals:**
- Windows 可写安装目录下实现与 macOS 同等体验：在旧应用遮罩内完成下载 + 流式解压（实时进度 %），退出到新版窗口出现控制在约 1–3 秒，100% 无任何 CMD/PowerShell 窗口闪现。
- Windows 不可写安装目录（或旧格式清单）无黑框直启 NSIS，自动跳过向导页直接呈现原生进度条，装完自动关窗重启新版。
- 彻底移除 `.cmd` 批处理脚本、`cmd.exe` 与 `tasklist | find` 轮询。
- `latest.json` 保持对既有 v0.6.4 客户端完全兼容；同步解决 `release.yml` 阿里云 OSS 串行上传超时问题。

**Non-Goals:**
- 不改变 macOS（`darwin-arm64`）现有的 `.dmg` + `.app.tar.gz` 更新实现。
- 不引入商业代码签名、Squirrel.Windows 或 `electron-updater`。
- 本次不改变 `extraResources/runtime/node_modules/` 的依赖展开结构（保留单次解压至同盘旁路目录即可消除双倍拷贝与旧版卸载耗时；若未来需进一步缩减安装包内文件数，可单独变更）。
- 不修改网关应用协议（13）、移动端 API（v1）或 SQLite 存储格式。

## Decisions

### D1：向后兼容的 `latest.json` 与 Windows `.win.tar.gz` 更新归档

- **产物命名**：`win32-x64` 产出 `neko-harness_<version>_x64.win.tar.gz` + `.sig`，`win32-arm64` 产出 `neko-harness_<version>_arm64.win.tar.gz` + `.sig`（均从 `win-unpacked` / `win-arm64-unpacked` 目录内容直接打包，不含多余外层目录）。
- **签名复用**：归档与安装包使用相同的 `signUpdatePayload({ version, platform, sha512Hex })` 生成独立 `.sig`，不改变签名格式。
- **清单兼容性**：`LatestManifestPlatform` 保留顶层 `url`、`fallbackUrl`、`signature`、`size` 指向 `*-setup.exe`（v0.6.4 及旧版客户端继续正常工作），新增可选字段 `archive?: { url, fallbackUrl, signature, size }` 指向 `.win.tar.gz`。
  - 新版客户端在 Windows 可写目录下优先下载 `archive`；在不可写目录或 `archive` 缺省时下载顶层 `url`（`*-setup.exe`）。
- **备选方案**：直接将顶层 `url` 改为 `.win.tar.gz`。会破坏已装 v0.6.4 客户端的在线升级，因此否决。

### D2：纯 Node 流式 `.tar.gz` 打包/解包与实时进度（`apps/desktop/src/tar-archive.ts`）

- 使用纯 Node（`node:zlib` `createGzip` / `createGunzip` + 标准 USTAR/PAX tar 编解码器）实现 Windows 更新归档的打包与流式解包，零外部依赖、零子进程，且天然支持 `node_modules` 中的长路径（PAX `path` 扩展头）。
- **实时解压进度**：统计读取压缩流的累计字节数 / 压缩包总字节数，按 80ms 节流回报 `extractPercent`（0–100）。
- **状态模型与遮罩扩展**：
  - `DesktopUpdatePhase`（`packages/core/src/application-version.ts`）扩展为 `"idle" | "downloading" | "extracting" | "installing" | "error"`，`DesktopUpdateState` 新增可选 `extractPercent?: number | null`。
  - `UpdateProgressOverlay` 在 `extracting` 阶段复用现有进度圆环组件：有 `extractPercent` 时显示百分比与双语「正在准备安装 v{version}… {percent}%」文案，无进度时显示旋转态；草稿有效期刷新仍触发于进入最终 `installing`（即将退出重启）阶段。
- **安全与完整性校验**：
  - 解包时规范化每条路径，拒绝绝对路径、Windows 盘符前缀、包含 `..` 的路径穿越，以及符号链接/硬链接条目（桌面运行时已校验无符号链接）。
  - 解压至安装目录**同盘父目录**的旁路暂存目录（`<dirname(installDir)>\neko harness.neko-staging-<version>-<id>`），确保后续重命名为同卷 O(1) 操作。
  - 解压完毕校验 `<stagingDir>\neko harness.exe` 与 `<stagingDir>\resources\runtime\gateway.js` 存在，并将旧安装目录内既有的 `Uninstall neko harness.exe`（若存在）复制到 `stagingDir` 以保持系统卸载入口有效。
- **备选方案**：调用 Windows 系统 `tar.exe`。不同 Windows 版本下 `bsdtar` 的路径编码与进度输出不一致，且多一次子进程调用；纯 Node 实现可控、可单测、可直接输出精确进度。

### D3：原生 Win32 C GUI 子系统替换器（`apps/desktop/native/windows-updater.c`）

- 彻底删除 `buildWindowsNsisUpdateScript` / `cmd.exe` / `.cmd` 路径。
- 在 `apps/desktop/native/windows-updater.c` 编写约 120–180 行纯 Win32 API C 程序（`wWinMain`，`/SUBSYSTEM:WINDOWS`，仅链接 `kernel32.lib`、`advapi32.lib`）：
  - **100% 无黑框**：PE 子系统为 `IMAGE_SUBSYSTEM_WINDOWS_GUI`（`2`），Windows 内核绝不为其分配控制台或唤起 Windows Terminal。
  - **参数传递**：沿用环境变量（UTF-16，规避非 ASCII 用户名与命令行引号转义问题）：`NEKO_SWAP_PID`、`NEKO_SWAP_INSTALL_DIR`、`NEKO_SWAP_STAGING_DIR`、`NEKO_SWAP_BACKUP_DIR`、`NEKO_SWAP_EXE`、`NEKO_SWAP_VERSION`。
  - **执行步骤**：
    1. `OpenProcess(SYNCHRONIZE, FALSE, oldPid)` + `WaitForSingleObject(hProc, 30000)`：内核级等待旧进程退出，退出瞬间立即唤醒（零轮询开销）；若超时仍未退出则直接退出，不修改安装目录。
    2. 短暂等待 150ms 后，循环重试（25 × 200ms = 5s）执行 `MoveFileExW(installDir, backupDir, 0)`；若因外部锁仍失败，清除 `NEKO_SWAP_*` 变量并 `CreateProcessW` 重启原 `exe`，退出。
    3. 循环重试（10 × 200ms = 2s）执行 `MoveFileExW(stagingDir, installDir, 0)`；若失败，立即回滚 `MoveFileExW(backupDir, installDir, 0)` 并重启原 `exe`，退出。
    4. 更新 HKCU 卸载注册表项（`Software\Microsoft\Windows\CurrentVersion\Uninstall` 下匹配 `InstallLocation` 或应用 Uninstall 键）的 `DisplayVersion` 为 `NEKO_SWAP_VERSION`（非致命，失败不阻断启动）。
    5. 清除 `NEKO_SWAP_*` 环境变量后调用 `CreateProcessW` 拉起新版 `neko harness.exe` 并退出。
- **编译与打包校验**：
  - `scripts/package-desktop.ts` 在 Windows 上通过 `vswhere.exe` / `vcvarsall` 或 PATH 定位 MSVC `cl.exe`（`windows-latest` 为 x64，`windows-11-arm` 为 arm64），编译至 `apps/desktop/build/updater/neko-updater.exe`，经 `electron-builder.json` 的 `extraResources` 随包置于 `resources/updater/neko-updater.exe`。
  - `verifyPackagedDesktopRuntime` 在 Windows 上校验 `resources/updater/neko-updater.exe` 存在，并直接解析 PE 头断言：`Machine` 匹配目标架构（x64=`0x8664`、arm64=`0xAA64`）且 `Subsystem === 2`（GUI）。
- **主进程确定性退出**：
  - 主进程先把 `resources/updater/neko-updater.exe` 复制到 `os.tmpdir()` 下的 `neko-harness-<ver>-updater-<id>.exe`（脱离安装目录，避免锁定自身），完成 `stopOwnedGateway()` 与窗口状态保存后，`spawn(tempHelperPath, [], { cwd: tmpdir(), detached: true, stdio: "ignore", env })` 并调用 `app.exit(0)`（替代可能因残余异步句柄延迟退出的 `app.quit()`）。
- **备选方案**：
  - `wscript.exe`（VBScript）：微软已宣布弃用并将逐步移除，且易触发企业杀软拦截。
  - `powershell.exe -WindowStyle Hidden`：属于 CUI 程序，Windows 11 Terminal 下仍会闪黑框。
  - `makensis` 编 NSIS 替换器：x86 WOW64 且重试回滚逻辑较别扭，不如原生 Win32 C 简洁可控。

### D4：不可写安装目录回退直启带进度条的 NSIS 安装器

- **可写性预检**：下载前通过实际创建并删除探测文件检查 `installDir` 与 `dirname(installDir)` 是否可写（Windows 上 `fs.access(W_OK)` 对 NTFS ACL 不可靠）。
- **直启 GUI 安装器**：不可写（如 `C:\Program Files\neko harness`）或清单无 `archive` 时，下载并验签 `*-setup.exe`；停完网关后直接 `spawn(installerPath, ["--updated", `/D=${installDir}`], { cwd: tmpdir(), detached: true, stdio: "ignore" })` 并 `app.exit(0)`。不经 `cmd.exe`，完全无黑框。
- **自定义 NSIS 行为（`apps/desktop/native/installer.nsh`）**：
  - 在 `electron-builder.json` 的 `nsis` 下配置 `"include": "native/installer.nsh"`（`apps/desktop/build/` 已 gitignore，放 `native/` 受版本管理）。
  - 当传入 `--updated`（`${isUpdated}`）且非 `/S` 时：跳过安装模式选择、目录选择与完成确认页，直接展示 `MUI_PAGE_INSTFILES` 原生安装进度条；启用 `SetAutoClose true`，安装完成后自动调用 `StartApp` 拉起新版。首次手动安装仍保留完整向导。

### D5：残留清理与注册表同步

- 启动后后台异步执行两类清理（均不阻塞窗口打开，错误静默忽略）：
  1. **即时清理已完成更新的 Windows 产物**：清理 `dirname(installDir)` 下由先前更新留下的 `neko harness.neko-backup.*` 与旧 `neko harness.neko-staging-*` 目录（若仍被占用则跳过待下次启动），以及 `os.tmpdir()` 中不再被占用的旧 `neko-harness-*-updater-*.exe`。
  2. **保留 24 小时孤立临时文件兜底**：`updater-cleanup.ts` 扩展命名匹配，覆盖 `.win.tar.gz`、`neko-harness-*-updater-*.exe` 以及既有 `.cmd` / `*-setup.exe` / 临时目录。

### D6：发布流水线与阿里云 OSS 并发上传

- `scripts/assemble-desktop-release.ts` 将 `win32-x64` 与 `win32-arm64` 各自的 `.win.tar.gz` 与 `.win.tar.gz.sig` 加入 `expectedDesktopFiles`（总计 11 个桌面文件），`release.yml` 的 `desktop-build` 签名并按 `installer_arch` 上传。
- `github-release` 将 `timeout-minutes` 提升至 `30`；OSS 上传步骤先把待传版本文件复制到 `/tmp/oss-release-upload`（不含 `latest.json`），通过 `ossutil cp -rf /tmp/oss-release-upload/ "oss://${OSS_BUCKET}/releases/v${VERSION}/" --job 4 --parallel 4` 并发上传，全部成功后再单独上传带 `Cache-Control: no-cache` 的 `latest.json`。

## Risks / Trade-offs

- **[Risk] Windows 杀软对 `%TEMP%` 下未签名小 `.exe` 的启发式误报** → C 代码仅做极简合法的 `WaitForSingleObject` / `MoveFileExW` / `CreateProcessW` 调用，不注入、不提权、无网络行为；且由正在运行的应用本地拷贝生成，无 Mark-of-the-Web 标记；一旦替换器启动失败或切换失败，自动回滚并保留用户手动下载或直启 NSIS 兜底。
- **[Risk] `windows-11-arm` GitHub Runner 上 MSVC ARM64 工具链路径与 x64 略有差异** → 编译脚本通过 `vswhere.exe` 动态发现 VS 安装目录并调用 `vcvarsall.bat arm64` / `amd64`（同时支持 PATH 上已配置的 `cl.exe`），并在 `verifyPackagedDesktopRuntime` 校验 PE `Machine` 确实为 `0xAA64` / `0x8664`，CI 演练即可当场验证。
- **[Risk] 新增两份 Windows `.win.tar.gz` 使 GitHub Release 与 OSS 单次发版增加 ~270 MB** → 通过 D6 的 `ossutil cp -rf --job 4 --parallel 4` 并发上传和 `timeout-minutes: 30` 吸收上传耗时，GitHub Releases 本身上传速度极快（数秒级）。
- **[Risk] 用户在更新切换瞬间外部终端占用安装目录导致 `MoveFileExW` 失败** → 5 秒重试 + 严格回滚 `backupDir -> installDir` + 重开旧版，绝不留下半残安装目录。
- **[Trade-off] 不在本次重构 `runtime/node_modules` 打包结构** → 聚焦更新机制本身以控制风险；因解压已在应用内有实时进度且省去了卸载与双倍拷贝，整体体验已从「黑框卡死 + 2 分钟无感知」跃升至「全程可见进度 + 1–3 秒瞬切」。

## Migration Plan

1. 合并后先用 `gh workflow run release.yml --ref <分支>` 执行完整演练，确认：
   - `win32-x64` 与 `win32-arm64` 各自原生编译出对应 PE 架构与 GUI 子系统的 `neko-updater.exe` 并通过校验；
   - 产出并签出各自架构的 `.win.tar.gz` 与 `*-setup.exe`；
   - `desktop-assemble` 11 文件清单门禁通过。
2. 发版新版本后：
   - 已安装 v0.6.4 的 Windows 用户通过 `latest.json` 顶层 `*-setup.exe` 完成最后一次旧方式升级进入新版；
   - 之后的全部升级即全面生效「应用内预解压 + 1–3 秒无黑框原子切换」。
3. 回滚：如发现新归档路径问题，只需发布补丁版本或在紧急情况下移除 `latest.json` 中的 `archive` 字段，所有客户端自动回退至直启 NSIS 安装器路径。
