# Spec Delta

## MODIFIED Requirements

### Requirement: 跨端发布构建与双通道分发门禁

推送稳定版本标签触发发布流水线时，CI SHALL 在现有验证之外构建并校验 `darwin-arm64`（首次安装 `.dmg` 与更新包 `.app.tar.gz`）、`win32-x64`（NSIS `_x64-setup.exe`）和 `win32-arm64`（NSIS `_arm64-setup.exe`）三端桌面产物，使用私钥为各平台更新包生成 Ed25519 签名与汇总的 `latest.json`；正式发布缺少更新签名私钥 MUST 使流水线失败，且正式产物内置的验签公钥 MUST 与源码中的公开公钥一致，演练构建可使用一次性临时公钥但不得发布。桌面端打包流程 MUST 对最终打包产物内的内置 `runtime` 目录（含完整生产 `node_modules` 与目标平台架构原生二进制）执行完整性校验，并使用打包产出的应用可执行文件以隔离临时数据目录真实完成内置网关的拉起、握手与优雅关停冒烟验证；任一校验失败 MUST 阻止生成更新归档与发布步骤执行。正式发版时 CI SHALL 将安装包、更新包、签名与 `latest.json`（配置 `no-cache`）同步上传至阿里云 OSS 与 GitHub Release；手动演练触发时 SHALL 执行完整桌面构建与签名校验但不上传发布。流水线文件名与 npm 发布环境名 MUST 保持不变。

#### Scenario: 标签发版生成签名清单并同步双渠道
- **WHEN** 维护者推送合法的 `vX.Y.Z` 标签且全部检查与构建通过
- **THEN** 阿里云 OSS 与 GitHub Release 均包含该版本的 macOS `.dmg`、`.app.tar.gz`、Windows x64 `_x64-setup.exe`、Windows ARM64 `_arm64-setup.exe`、对应 `.sig` 签名及含 `darwin-arm64` / `win32-x64` / `win32-arm64` 条目的 `latest.json`

#### Scenario: Windows ARM64 原机打包校验与网关冒烟
- **WHEN** 发布流水线在 Windows ARM64 构建环境中完成桌面端打包
- **THEN** 打包流程校验 `win32-arm64` 打包产物内包含匹配的原生运行时依赖并直接运行打包产出的原生 ARM64 应用二进制完成内置网关拉起、握手与优雅关停验证，随后生成 `neko-harness_<version>_arm64-setup.exe` 与绑定 `win32-arm64` 平台键的 Ed25519 签名

#### Scenario: 手动演练不产生外部发布副作用
- **WHEN** 维护者通过手动触发运行发布流水线演练
- **THEN** 流水线完成桌面端检查与三平台打包验证，但不发布 npm 包、不改写 OSS `latest.json`、不创建 GitHub Release

#### Scenario: 打包产物缺少内置运行时依赖时门禁拦截
- **WHEN** 桌面端在 macOS、Windows x64 或 Windows ARM64 完成应用打包后，最终产物内的内置 `runtime` 目录缺少 `node_modules`、缺少目标平台架构原生依赖，或打包二进制无法独立拉起并握手内置网关
- **THEN** 打包流程立即失败并阻止生成更新归档与后续发布步骤
