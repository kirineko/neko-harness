# Spec Delta

## MODIFIED Requirements

### Requirement: 应用层非对称验签与原地安装重启

用户确认执行桌面更新后，宿主 SHALL 流式下载对应平台的更新包并实时上报已下载字节与总字节进度；下载完成后 MUST 使用客户端内置的 Ed25519 公钥对更新包执行完整签名校验，不依赖商业操作系统证书。签名缺失、验签不通过、解压异常或归档损坏时 MUST 立即中止安装、清理临时与暂存文件并向界面返回错误。验签通过后：
- 在 macOS 与 Windows 默认可写目录路径上，平台替换脚本或原生 GUI 替换器会等待当前进程退出，宿主 SHALL 先完成解压与替换进程启动校验，再优雅停止由本实例拉起的自管网关并退出旧进程，使启动失败时网关与当前会话保持可用；
- macOS 上若检测到当前应用运行于只读挂载卷（如未拖入应用程序目录的 `.dmg` 镜像），MUST 在下载或替换前阻止原地更新并提示用户先将应用移入可写目录。

#### Scenario: 验签通过后停止自管网关并原地重启升级
- **WHEN** 用户点击立即更新，更新包下载完成且 Ed25519 签名校验通过
- **THEN** 宿主优雅关闭自管网关（刷盘 SQLite 与停止 MCP 子进程），完成平台应用原子替换或直启进度安装并自动启动新版桌面应用

#### Scenario: 签名校验失败拦截执行
- **WHEN** 下载的更新包字节被篡改或与清单中的 Ed25519 签名不匹配
- **THEN** 宿主拒绝解压或启动安装程序，清除已下载临时文件，关闭更新遮罩并提示验签失败，当前会话继续可用

#### Scenario: macOS 只读镜像内运行拦截
- **WHEN** 用户直接在挂载的 `.dmg` 只读卷中双击运行 `neko harness` 并尝试触发应用内更新
- **THEN** 系统不执行替换脚本，明确提示先将应用拖入「应用程序」等可写目录后再更新

### Requirement: 跨端发布构建与双通道分发门禁

推送稳定版本标签触发发布流水线时，CI SHALL 在现有验证之外构建并校验 `darwin-arm64`（首次安装 `.dmg` 与更新包 `.app.tar.gz`）、`win32-x64`（NSIS `_x64-setup.exe` 与更新归档 `_x64.win.tar.gz`）和 `win32-arm64`（NSIS `_arm64-setup.exe` 与更新归档 `_arm64.win.tar.gz`）三端桌面产物，使用私钥为各平台安装包与更新归档生成 Ed25519 签名与汇总的 `latest.json`；正式发布缺少更新签名私钥 MUST 使流水线失败，且正式产物内置的验签公钥 MUST 与源码中的公开公钥一致，演练构建可使用一次性临时公钥但不得发布。流水线文件名与 npm 发布环境名 MUST 保持不变。

#### Scenario: 标签发版生成签名清单并同步双渠道
- **WHEN** 维护者推送合法的 `vX.Y.Z` 标签且全部检查与构建通过
- **THEN** 阿里云 OSS 与 GitHub Release 均包含该版本的 macOS `.dmg`、`.app.tar.gz`、Windows x64 `_x64-setup.exe` 与 `_x64.win.tar.gz`、Windows ARM64 `_arm64-setup.exe` 与 `_arm64.win.tar.gz`、对应 `.sig` 签名及含 `darwin-arm64` / `win32-x64` / `win32-arm64` 条目（Windows 条目含可选 `archive` 字段）的 `latest.json`

#### Scenario: Windows ARM64 原机打包校验与网关冒烟
- **WHEN** 发布流水线在 Windows ARM64 构建环境中完成桌面端打包
- **THEN** 打包流程编译原生 ARM64 替换器并校验 `win32-arm64` 打包产物内包含匹配的原生运行时依赖，直接运行打包产出的原生 ARM64 应用二进制完成内置网关拉起、握手与优雅关停验证，随后生成 `neko-harness_<version>_arm64-setup.exe`、`neko-harness_<version>_arm64.win.tar.gz` 与绑定 `win32-arm64` 平台键的 Ed25519 签名

#### Scenario: 手动演练不产生外部发布副作用
- **WHEN** 维护者通过手动触发运行发布流水线演练
- **THEN** 流水线完成桌面端检查与三平台打包验证，但不发布 npm 包、不改写 OSS `latest.json`、不创建 GitHub Release

#### Scenario: 打包产物缺少内置运行时依赖时门禁拦截
- **WHEN** 桌面端在 macOS、Windows x64 或 Windows ARM64 完成应用打包后，最终产物内的内置 `runtime` 目录缺少 `node_modules`、缺少目标平台架构原生依赖，或打包二进制无法独立拉起并握手内置网关
- **THEN** 打包流程立即失败并阻止生成更新归档与后续发布步骤

## ADDED Requirements

### Requirement: Windows 不可写目录回退直启 NSIS 安装器

验签通过后，在 Windows 不可写目录或旧清单回退直启 NSIS 路径上，宿主 SHALL 先优雅停止自管网关，再直接拉起 NSIS 安装器并确定性退出旧进程；若安装器启动失败，宿主 SHALL 自动恢复自管网关以保持当前会话可用。

#### Scenario: 回退直启安装器

- **WHEN** Windows 应用安装目录不可写，或更新清单不含更新归档，且更新包验签通过
- **THEN** 宿主先优雅停止自管网关，再直接拉起 NSIS 安装器并退出旧进程

#### Scenario: 安装器启动失败时恢复网关

- **WHEN** 直接拉起 NSIS 安装器失败
- **THEN** 宿主自动恢复自管网关，当前会话保持可用

### Requirement: Windows 原地覆盖安装且不弹出命令行窗口

验签通过后，Windows 上 MUST 原地覆盖用户当前的安装目录（含用户自定义目录）并在切换或安装完成后自动拉起新版，且全程 MUST NOT 弹出任何 CMD/PowerShell 窗口。

#### Scenario: 自定义安装目录原地升级

- **WHEN** 用户安装在自定义目录并确认应用内更新，且更新包验签通过
- **THEN** 更新在该目录原地完成并自动拉起新版，全程没有 CMD 或 PowerShell 窗口弹出

### Requirement: 桌面端打包产物运行时完整性与网关冒烟门禁

桌面端打包流程 MUST 对最终打包产物内的内置 `runtime` 目录（含完整生产 `node_modules` 与目标平台架构原生二进制）执行完整性校验，并使用打包产出的应用可执行文件以隔离临时数据目录真实完成内置网关的拉起、握手与优雅关停冒烟验证；任一校验失败 MUST 阻止生成更新归档与发布步骤执行。

#### Scenario: 完整性校验覆盖内置运行时目录

- **WHEN** 打包流程完成桌面应用打包
- **THEN** 对最终产物内的 `runtime` 目录校验完整生产 `node_modules` 与目标平台架构原生二进制均存在

#### Scenario: 冒烟验证使用隔离数据目录

- **WHEN** 打包流程对最终产物执行内置网关冒烟验证
- **THEN** 使用打包产出的应用可执行文件，以隔离的临时数据目录完成网关的拉起、握手与优雅关停

### Requirement: 正式发版双通道分发与手动演练

正式发版时 CI SHALL 并发上传版本安装包、更新归档与签名至阿里云 OSS，再以 `no-cache` 覆盖上传 `latest.json`，并同步发布至 GitHub Release；手动演练触发时 SHALL 执行完整桌面构建与签名校验但不上传发布。

#### Scenario: 先上传版本文件再覆盖清单

- **WHEN** 维护者推送合法的 `vX.Y.Z` 标签且全部检查与构建通过
- **THEN** CI 并发上传版本安装包、更新归档与签名至阿里云 OSS，再以 `no-cache` 覆盖上传 `latest.json`，并同步发布至 GitHub Release

#### Scenario: 演练只构建与校验

- **WHEN** 维护者手动触发发布流水线演练
- **THEN** 流水线执行完整桌面构建与签名校验，但不上传发布
