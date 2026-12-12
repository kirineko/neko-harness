# model-oauth Specification

## Purpose

让用户通过模型服务提供的浏览器或设备码流程完成授权，保留独立的 API Key 并明确选择后续模型请求的认证来源，防止登录失效导致意外付费。

## Requirements

### Requirement: 模型服务授权

系统 SHALL 仅为 openai 提供 ChatGPT 官方登录、openrouter 提供 PKCE 登录、kimi-coding 提供设备码登录。登录操作独立于会话和服务启停。系统 MUST 在授权成功且保存完成后才替换旧授权并启用 OAuth 方式。

#### Scenario: 浏览器授权
- **WHEN** 用户发起 ChatGPT 或 OpenRouter 登录
- **THEN** 提供授权链接并等待本机回调，支持手动输入的流程也可粘贴返回结果，首个有效结果只结算一次

#### Scenario: 无法启动监听
- **WHEN** ChatGPT 登录无法绑定回调端口
- **THEN** 显示端口占用或监听失败的可操作提示，保留原凭据和选择

#### Scenario: Kimi Code 登录
- **WHEN** 用户选择 Kimi Code 登录
- **THEN** 显示验证地址和设备码并等待用户授权，完成后无需粘贴回调，未启用的服务仍保持未启用

#### Scenario: 终止与重试
- **WHEN** 用户取消、发起连接断开、网关重启、授权被拒、保存失败或等待超过上游期限与十分钟中较早者
- **THEN** 终止等待并释放资源，保留原凭据和选择，可重新发起，迟到结果不能覆盖新状态

### Requirement: 双凭据与显式选择

每个支持登录的 provider SHALL 独立保存一份 OAuth 和一份 API Key，所选方式跨工作区持久生效，初始为 Key。登录并使用 OAuth 或显式选择已有凭据才改变方式。系统 MUST NOT 因授权缺失、失效、额度耗尽、退出或请求失败自动改用其他方式。

#### Scenario: 双向切换
- **WHEN** 已保存 Key 的用户成功登录，之后更新 Key 并重启
- **THEN** 仍使用 OAuth，手动切到 Key 后使用更新值，切回 OAuth 无需再次登录且不改变会话模型

#### Scenario: 退出后仍有环境 Key
- **WHEN** 在 OAuth 模式退出，已保存 Key 或设置环境 Key
- **THEN** 仅删除本机授权，当前方式仍为 OAuth 且不可用，用户显式切到 Key 后才能使用该 Key

#### Scenario: 无凭据的目标
- **WHEN** 用户切换到没有可用凭据的方式
- **THEN** 拒绝切换并提示先配置，原选择不变

#### Scenario: 登录失败不计入 Key
- **WHEN** OAuth 请求遭拒或额度用尽，且另有可用 Key
- **THEN** 报告错误，不向 Key 通道重发，压缩、标题生成及子任务同样遵循当前选择

### Requirement: 授权刷新与隔离

系统 SHALL 对需要刷新的授权自动刷新并持久保存结果，避免并发重复刷新。刷新失败 MUST 保留原授权并提示重试或重新登录。OAuth 凭据仅限宿主用户读写，不得写入会话、浏览器存储、日志或导出。

#### Scenario: 并发刷新
- **WHEN** 两个会话同时需要刷新同一份授权
- **THEN** 只执行一次成功刷新，后续请求和重启使用更新的授权，独立 Key 保持不变

#### Scenario: 刷新与退出交错
- **WHEN** 旧授权刷新期间用户退出或完成新登录
- **THEN** 最终以退出或新授权为准，旧刷新无法恢复或覆盖授权

#### Scenario: 长期授权
- **WHEN** OpenRouter PKCE 返回长期密钥
- **THEN** 按登录方式保存和使用，不覆盖手工输入的 Key，也不要求周期刷新
