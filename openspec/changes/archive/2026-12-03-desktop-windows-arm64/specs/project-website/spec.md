# Spec Delta

## MODIFIED Requirements

### Requirement: 首屏双平台高速下载与备用通道

官网首屏 SHALL 并排展示 macOS（Apple Silicon `.dmg`）与 Windows（`-setup.exe`，默认 x64 64 位）两个主下载按钮，并标注当前最新稳定版本号。启用阿里云 OSS 分发配置时，macOS、Windows x64 与 Windows ARM64 下载链接 SHALL 直接指向阿里云 OSS 的该版本安装包地址；未配置 OSS 时 SHALL 自动回落至 GitHub Releases 对应安装包地址。首屏 SHALL 根据访问者操作系统高亮推荐对应的下载按钮，同时保持另一平台按钮直接可见；当 Windows 浏览器提供 ARM64 架构提示时，Windows 主按钮 SHALL 自动切换为 Windows ARM64 安装包地址与说明。主按钮下方 SHALL 始终提供另一 Windows 架构直达下载链接（默认显示 Windows ARM64，主按钮切为 ARM64 时切换显示 Windows x64）、GitHub Releases 备用下载、Android APK 入口及可折叠的首次打开未签名放行说明。

#### Scenario: 配置阿里云 OSS 时渲染高速主下载链
- **WHEN** 官网在已配置 OSS 分发的环境下构建并加载于浏览器中
- **THEN** macOS 主按钮指向该版本阿里云 OSS `.dmg` 地址，Windows 主按钮默认指向该版本阿里云 OSS `_x64-setup.exe` 地址，下方次级链接行提供指向该版本阿里云 OSS `_arm64-setup.exe` 的直达链接及 GitHub Releases 备用链接

#### Scenario: 未配置 OSS 时自动回落 GitHub Releases
- **WHEN** 官网在未配置 OSS 凭据的本地或 Fork 环境下构建
- **THEN** macOS、Windows x64 与 Windows ARM64 下载链接均自动指向对应版本的 GitHub Releases 下载地址，不出现空链接或损坏路径

#### Scenario: 按访问者操作系统高亮推荐下载项
- **WHEN** 用户分别在 macOS、Windows x64 与支持架构提示的 Windows ARM64 浏览器打开官网
- **THEN** 与当前操作系统匹配的下载按钮呈现「推荐」高亮标识，同时另一平台按钮仍可直接点击；在识别出 Windows ARM64 时，Windows 主按钮自动切换为 ARM64 安装包地址与架构说明，下方次级链接切换为 Windows x64 直达链接，且中英双语切换不丢失该架构状态

#### Scenario: 首次打开未签名放行提示不干扰主视觉
- **WHEN** 用户查看首屏下载区并点击展开首次打开说明
- **THEN** 说明折叠面板展示 macOS「隐私与安全性」放行指引与 Windows SmartScreen 提示，默认收起以保持首屏简洁
