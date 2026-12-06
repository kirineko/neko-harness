# Proposal

## Why

当前 Windows 桌面端（`win32-x64` 与 `win32-arm64`）应用内更新体验存在三处严重缺陷：下载完安装包并退出旧窗口后，系统会弹出一个空白 CMD/终端黑框且卡住，必须由用户按 `Ctrl+C` 才能继续；随后静默执行 NSIS `/S` 安装期间完全没有界面反馈，且因旧版卸载与 7z 解压后二次全量拷贝数千个运行时小文件，用户要在无任何感知的情况下干等约 2 分钟，新版窗口才会出现。需要一次彻底重构 Windows 更新链路，使其达到与 macOS 相当的平滑体验。

## What Changes

- **Windows 应用内预解压 + 同盘原子目录切换（默认主路径）**：
  - 为 `win32-x64` 与 `win32-arm64` 新增经 Ed25519 签名的更新归档（`.win.tar.gz` + `.sig`），并在 `latest.json` 的对应平台条目中以向后兼容的可选字段 `archive` 发布；原有 `url`/`fallbackUrl`/`signature`/`size` 继续指向 `*-setup.exe`，保证已安装的旧版本（如 v0.6.4）平滑升级不受影响。
  - 可写安装目录（默认 per-user `%LOCALAPPDATA%\Programs\neko harness`）下，旧版应用保持打开状态，在应用内以纯 Node 流式解压（`node:zlib` + tar）将新版写入与安装目录同盘的旁路暂存目录，同时向全局进度遮罩实时回报解压进度，并保留原卸载程序。
  - 彻底移除 `.cmd` 批处理脚本、`cmd.exe` 以及 `tasklist | find` 轮询；改由随包编译的轻量原生 Win32 GUI 子系统替换器（`SUBSYSTEM:WINDOWS`，C 编写，x64 与 ARM64 各自原生编译）在 `%TEMP%` 运行：通过内核 `WaitForSingleObject` 等待旧进程退出（主进程停完网关后确定性退出），执行同盘 O(1) 原子目录重命名交换（带短暂锁冲突重试与失败自动回滚重开旧版），随即启动新版应用，停机窗口降至约 1–3 秒且 100% 无黑框。
  - 新版启动后在后台异步清理旧版备份目录与已使用的临时更新文件，并同步更新 HKCU 卸载注册表的 `DisplayVersion`。
- **不可写安装目录的直启 NSIS 兜底路径（零黑框、有原生进度窗）**：
  - 下载前预检安装目录及父目录写权限；若不可写（例如用户手动安装到 `C:\Program Files` 需要 UAC 提权），自动下载 `*-setup.exe` 并直接 `spawn` 该 GUI 安装器（不经过 `cmd.exe`），配合自定义 `installer.nsh` 在 `--updated` 模式下跳过向导与完成页，直接显示原生 Windows 安装进度条，完成后自动关窗并启动新版。
- **全局更新进度遮罩扩展**：
  - `DesktopUpdateSnapshot` 与 `UpdateProgressOverlay` 支持在下载完成后的解压/准备阶段展示实时进度与双语文案，覆盖从下载到即将重启的完整等待期。
- **发布流水线与 OSS 并行上传加固**：
  - `scripts/package-desktop.ts` 编译并随包携带原生 Win32 GUI 替换器、生成 Windows `.win.tar.gz` 更新归档；`scripts/assemble-desktop-release.ts` 将新归档及 `.sig` 纳入三平台产物清单门禁。
  - `.github/workflows/release.yml` 签名并上传新归档，同时将阿里云 OSS 上传改为并发目录上传并适当放宽 `github-release` 超时（解决 v0.6.4 因跨境限速串行上传导致的 15 分钟超时）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `desktop-app`：修改「应用层非对称验签与原地安装重启」「残留更新临时文件异步清理」「跨端发布构建与双通道分发门禁」「每个桌面构建只产出并上传自身架构的安装包」「汇总发布前拒绝同名产物覆盖」，要求 Windows 默认可写目录走应用内预解压与无控制台原生 GUI 替换器的同盘原子切换（含失败回滚与注册表版本同步），不可写目录无控制台直启带进度条的 NSIS 安装器并自动重启，发布清单向后兼容旧版客户端并包含 Windows 更新归档，OSS 上传具备并发与合理超时保障。
- `web-ui`：修改「桌面宿主全局更新进度遮罩与恢复」，要求应用内解压准备阶段在遮罩中呈现实时进度（已知总进度时展示百分比，未知时展示旋转态），避免下载完成至重启前缺少反馈。

## Impact

- 桌面主进程与更新器：`apps/desktop/src/updater.ts`、`apps/desktop/src/updater-apply.ts`、`apps/desktop/src/updater-cleanup.ts`、`apps/desktop/src/updater-crypto.ts`、`apps/desktop/src/main.ts`，新增纯 Node tar.gz 解压模块、原生 Win32 C 替换器源码及自定义 NSIS `installer.nsh`。
- 共享类型与前端遮罩：`packages/core/src/application-updates.ts`（或 `application-version` 相关类型）、`packages/web/src/client/components/update-progress-overlay.tsx` 与中英双语文案。
- 构建、打包与发版流水线：`apps/desktop/electron-builder.json`、`scripts/package-desktop.ts`、`scripts/assemble-desktop-release.ts`、`scripts/generate-desktop-latest.ts`、`.github/workflows/release.yml`、`docs/dev/releasing.md`。
- 不修改网关应用协议（维持 13）、移动端 API（维持 v1）或 `~/.neko/neko.sqlite` 数据格式；不引入新的第三方运行时依赖；`latest.json` 通过新增可选 `archive` 字段完全向后兼容既有 v0.6.4 及更早版本客户端。
