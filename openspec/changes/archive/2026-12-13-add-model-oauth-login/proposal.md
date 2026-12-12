# Proposal

## Why

ROADMAP 第 4A 项让已有订阅的用户直接登录模型服务，也让需要按量付费的用户保留 API Key。两种凭据共存时，用户需要清楚知道下一次请求会用哪一种，避免订阅失效后意外产生 API 费用。

## What Changes

- 在原有 openai、openrouter、kimi-coding 上增加 ChatGPT 官方登录、OpenRouter PKCE、Kimi Code 设备码登录。新增 anthropic 直连 API Key。仅 DeepSeek 默认启用。
- 分别保存每家服务的一份 OAuth 凭据和一份 Key，跨工作区手动选择。取消、失败、额度耗尽和退出登录均不自动切换到 Key。
- Web（含桌面）沿用模型服务卡，TUI 沿用 /login。显示登录进度、取消、重新登录、退出和当前来源。移动端沿用已有模型选择，不新增管理入口。
- **BREAKING** 自定义 ID 预留全部锁定版本 Pi 内置服务名，包括尚未开放的服务。不迁移同名旧配置、凭据或会话。
- **BREAKING** 升级凭据契约及应用协议，客户端和网关需一起升级并重启网关。
- 不开放 openai-codex、Claude 订阅、其他新 OAuth 入口或企业云配置，不做多账号管理。

## Capabilities

### New Capabilities

- `model-oauth` 管理授权交互、双凭据的选择、刷新与退出。

### Modified Capabilities

- `model-providers` 扩充内置目录，按当前认证方式判断可用性和受理请求。
- `custom-model-providers` 在所有配置入口校验保留 ID。
- `session-gateway` 同步认证状态，提供独立于会话的登录操作。
- `web-ui` 在模型服务卡管理登录及来源，按当前凭据更新选择器。
- `terminal-ui` 从 /login 完成授权，联动 /model 与默认模型操作。

## Impact

涉及 core、gateway、Web、TUI、双语资源、文档和发布包验证。复用 Pi 1.10.0 及宿主凭据文件，保持模型引用、移动 API 和 MCP 登录方式不变。
