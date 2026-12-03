# project-website Specification

## Purpose

为 `neko harness` 提供简洁美观的官方静态落地页（托管于 GitHub Pages），让用户打开页面即可一键通过阿里云 OSS 高速下载最新版 macOS 与 Windows 桌面安装包，同时快速了解产品核心能力与命令行上手方式。

## Requirements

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

### Requirement: 简洁的产品窗口预览、核心能力与 CLI 上手区

官网 SHALL 保持单页简洁克制的版面结构：首屏下载区下方展示纯前端绘制的 `neko harness` 桌面窗口预览（不依赖高分辨率位图截图），随后以不超过 4 张核心能力卡片概括 Plan 只读规划与审批、MCP / 技能 / Codemode 扩展、子 Agent 委派与后台任务、全端互通与 33 家模型服务，并提供可一键复制的开发者 CLI 安装与源码启动卡片。页面在桌面宽屏与移动端窄屏下 MUST 均无横向溢出。

#### Scenario: 开发者一键复制 CLI 安装命令
- **WHEN** 开发者点击「全局安装 CLI」或「源码运行」卡片中的复制按钮
- **THEN** 对应命令被写入剪贴板，按钮给出短暂「已复制」状态反馈后恢复原状

#### Scenario: 移动端窄屏响应式排布
- **WHEN** 用户在 375px 窄屏设备访问官网
- **THEN** 导航栏、双平台下载按钮、能力卡片与 CLI 卡片自动纵向重排，文字与按钮完整可读且页面无横向滚动条

### Requirement: 同源像素小鲸鱼品牌标识、三套主题与中英双语切换

官网品牌图标与浏览器 favicon SHALL 由项目共享的像素小鲸鱼矩阵按无损矢量生成，不产生缩放模糊。页面默认 SHALL 采用夜墨深色视觉风格，并在顶栏提供「夜墨 / 樱花 / 纸白」三套主题一键切换及「中文（默认）/ EN」无刷新双语切换；主题与语言偏好 SHALL 保存在浏览器本地并在刷新后恢复。

#### Scenario: 切换主题并持久记忆
- **WHEN** 用户在顶栏将主题从默认的夜墨切换为樱花或纸白并刷新页面
- **THEN** 页面色板立即平滑切换且刷新后仍保持所选主题，文字与按钮在三套主题下均保持清晰对比度

#### Scenario: 中英双语切换完整覆盖页面文案
- **WHEN** 用户在顶栏点击语言切换按钮在中文与英文之间切换
- **THEN** 导航栏、首屏标题、下载按钮、窗口预览、能力卡片、CLI 卡片及页脚全部文案即时切换为对应语言，且不丢失当前版本号与下载链接

### Requirement: GitHub Pages 自动部署与发版版本同步

官网 SHALL 通过独立的 GitHub Actions workflow 部署至 GitHub Pages，且 MUST NOT 修改既有发布流水线的文件名或 npm 发布链路。每次正式 `vX.Y.Z` 发版流水线成功完成后，官网部署流水线 SHALL 自动触发并以该已发布版本号重新构建发布；普通修改官网源码触发部署时，构建 SHALL 解析最新已发布的 `vX.Y.Z` 标签版本而非尚未打标的草稿版本号，确保官网下载链接始终指向真实可下载产物。

#### Scenario: 正式发版完成后自动刷新官网版本与下载链
- **WHEN** 维护者推送新的 `vX.Y.Z` 标签且 `Release` 流水线成功完成
- **THEN** GitHub Pages 流水线自动触发，以该新版本重新生成静态站点并部署，页面版本号徽章与阿里云 OSS / GitHub 下载链接同步更新为新版本

#### Scenario: 仅修改官网文案时不提前指向未发布版本
- **WHEN** 维护者在 `main` 分支修改官网样式或文案但尚未发布新版本标签
- **THEN** 官网部署流水线仅在官网相关路径变更时触发，并继续使用最新已发布 `vX.Y.Z` 标签生成下载链接，避免产生 404 下载地址
