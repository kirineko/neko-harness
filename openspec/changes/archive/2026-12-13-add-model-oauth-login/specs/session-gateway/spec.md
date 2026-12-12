## MODIFIED Requirements

### Requirement: 凭据配置与同步

网关 SHALL 为 TUI/Web 提供服务器级凭据状态订阅、保存和移除能力，按 provider 分别管理且无需 attach 会话。状态 SHALL 以 provider 标识为键，覆盖内置目录内全部模型 provider、已注册的自定义模型 provider 与 Tavily；每个 provider 的状态 SHALL 包含支持的认证方式、当前选择、各方式是否已保存、网关环境变量是否配置、生效来源（含无密钥自定义 provider 的 `keyless`），模型 provider 另含启用状态。任一 provider 变更持久化成功后 SHALL 通知所有已连接前端，断线重连 SHALL 恢复最新状态；响应和广播 MUST NOT 包含密钥。凭据与启用状态的契约变更 SHALL 递增链路协议版本，沿用"协议版本不同即被明确拒绝"的既有约束，不提供回退。

#### Scenario: 双端配置

- **WHEN** Web 保存或移除某内置或自定义 provider 的 Key 且 TUI 已连接
- **THEN** 两端收到相同新状态，后续请求使用同一凭据来源，无需重启或切换会话

#### Scenario: 无会话与重连

- **WHEN** 未 attach 会话的客户端打开设置，或配置期间断线后重连
- **THEN** 可读取并管理各内置与自定义 provider 凭据，重连显示服务端最终状态，不因旧响应覆盖新状态

#### Scenario: 并发和失败

- **WHEN** 两端同时修改凭据，或某次持久化失败
- **THEN** 修改按服务端顺序处理并发布一致状态；失败操作不发布成功状态，错误不回显提交的 Key

#### Scenario: 未知 provider

- **WHEN** 客户端对既不在内置目录也未注册为自定义 provider 的标识保存或移除凭据
- **THEN** 操作被拒绝并返回不含密钥的错误，其他 provider 状态不变

#### Scenario: 协议版本递增

- **WHEN** 仍运行上一协议版本的网关被新版 TUI/Web 连接，或旧版客户端连接新网关
- **THEN** 连接以可识别的协议不兼容原因被拒绝，不进入部分可用状态

#### Scenario: 版本不匹配
- **WHEN** 旧客户端连接新网关或新客户端连接旧网关
- **THEN** 明确拒绝不匹配的应用协议，提示升级并重启，不降级为仅 Key 的状态

## ADDED Requirements

### Requirement: 模型授权交互与同步

网关 SHALL 无需绑定会话即可开始、查询、提交或取消登录，支持退出和切换。每个 provider 同时最多一个登录流程。临时链接、设备码和提示仅可由发起连接获取，回调输入仅可由该连接为当前流程提交。全局通知、错误及日志 MUST NOT 包含临时交互内容、授权码、Key 或令牌。

#### Scenario: 两端同时登录
- **WHEN** Web 正在登录 OpenAI，TUI 尝试启动同一服务的登录或提交该流程的输入
- **THEN** 拒绝冲突操作，不向 TUI 披露临时信息，Web 可继续完成，成功后两端更新来源及模型可用性

#### Scenario: 失效流程
- **WHEN** 登录期间发起端断开、用户退出或切换认证方式，随后旧回调到达
- **THEN** 旧流程不能提交，重连只恢复已提交状态，其他服务不受影响

#### Scenario: 拒绝未开放的方式
- **WHEN** 客户端对 anthropic、自定义 provider、Tavily 或未开放的内置服务请求 OAuth
- **THEN** 拒绝请求且不启动授权、不修改已有凭据
