# Spec Delta

## ADDED Requirements

### Requirement: 服务器级自定义 provider 管理服务

网关 SHALL 提供服务器级 `neko.custom-providers` 契约，支持无需 attach 会话即可订阅并管理全局自定义模型 provider。快照 SHALL 包含 `revision`、配置路径、配置错误、原始 `providers.json` 文本与各自定义 provider 摘要（脱敏后的敏感请求头，MUST NOT 包含任何 API Key）。契约 SHALL 提供增删改、启停、原始 JSON 保存与按需模型探测方法，变更后同步广播自定义 provider 与凭据快照。新增该服务 SHALL 将应用协议版本由 `14` 递增至 `15`，沿用版本不匹配即拒绝连接的约束。

#### Scenario: 订阅与双端实时同步

- **WHEN** Web 新增、修改、启停或删除自定义 provider，或磁盘 `providers.json` 发生外部修改，且 TUI 已连接
- **THEN** 所有已连接前端收到递增 `revision` 的最新快照与凭据状态，重拉模型列表后可立即看到最新自定义模型

#### Scenario: 一键模型探测与安全隔离

- **WHEN** 客户端调用模型探测方法并传入端点、协议与可选临时密钥/请求头
- **THEN** 网关在有界超时内返回候选模型列表或不含密钥的错误原因，不落盘、不广播该临时密钥，也不修改已保存配置

#### Scenario: 原始 JSON 保存与校验拒绝

- **WHEN** 客户端提交合法原始 JSON 或包含非法语法/冲突 ID/明文 `apiKey` 的 JSON
- **THEN** 合法 JSON 原子写盘并广播新状态；非法 JSON 被拒绝并返回明确校验错误，原配置保持不变

#### Scenario: 协议版本不匹配

- **WHEN** 协议版本非 `15` 的客户端连接新网关，或新版客户端连接旧网关
- **THEN** 连接在握手校验阶段被明确拒绝并提示升级不匹配

## MODIFIED Requirements

### Requirement: 凭据配置与同步

网关 SHALL 为 TUI/Web 提供服务器级凭据状态订阅、保存和移除能力，按 provider 分别管理且无需 attach 会话。状态 SHALL 以 provider 标识为键，覆盖内置目录内全部模型 provider、已注册的自定义模型 provider 与 Tavily；每个 provider 的状态 SHALL 包含已保存凭据是否存在、网关环境变量是否配置、生效来源（含无密钥自定义 provider 的 `keyless`），模型 provider 另含启用状态。任一 provider 变更持久化成功后 SHALL 通知所有已连接前端，断线重连 SHALL 恢复最新状态；响应和广播 MUST NOT 包含密钥。凭据与启用状态的契约变更 SHALL 递增链路协议版本，沿用"协议版本不同即被明确拒绝"的既有约束，不提供回退。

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

### Requirement: provider 启用同步

网关 SHALL 为 TUI/Web 提供服务器级 provider 启用状态的订阅与修改能力，无需 attach 会话。启用状态 SHALL 随各内置与自定义 provider 的凭据状态一并发布；修改持久化成功后 SHALL 通知所有已连接前端，断线重连 SHALL 恢复最新状态。网关 MUST 拒绝未知 provider、取消启用 DeepSeek 以及提交非布尔取值的请求，且不发布成功状态。启用变更 SHALL 同步更新模型列表，响应和广播 MUST NOT 包含密钥。

#### Scenario: 双端同步

- **WHEN** Web 启用或禁用 OpenRouter 或某自定义 provider 且 TUI 已连接
- **THEN** 两端收到相同的新启用状态，模型列表同步增减对应模型，无需重启或切换会话

#### Scenario: 无效请求

- **WHEN** 客户端提交未知 provider、取消启用 DeepSeek，或持久化失败
- **THEN** 请求被拒绝并返回不含密钥的错误，原启用状态保持且不向其他前端发布成功状态

#### Scenario: 无会话与重连

- **WHEN** 未 attach 会话的客户端打开模型服务设置，或修改期间断线后重连
- **THEN** 可读取并修改启用状态，重连显示服务端最终状态，不因旧响应覆盖新状态

### Requirement: provider 拒绝错误码

网关 SHALL 将缺少凭据、provider 未启用与 provider 或模型已不存在三类受理失败分别以 `PROVIDER_KEY_REQUIRED`、`PROVIDER_DISABLED` 与 `PROVIDER_NOT_FOUND` 返回给客户端，消息包含 provider 名称（或标识）与可操作指引且不含密钥。该错误码 SHALL 对所有内置与自定义 provider 一致。

#### Scenario: 缺少凭据

- **WHEN** 会话模型所属内置或需密钥自定义 provider 已启用但没有凭据，客户端提交输入
- **THEN** 客户端收到 `PROVIDER_KEY_REQUIRED` 与 provider 名称，输入不被接受

#### Scenario: provider 未启用

- **WHEN** 会话模型所属内置或自定义 provider 未启用，客户端提交输入或手动压缩
- **THEN** 客户端收到 `PROVIDER_DISABLED`，会话状态与历史不变

#### Scenario: provider 或模型已删除

- **WHEN** 会话引用的自定义 provider 已被删除，客户端提交输入或手动压缩
- **THEN** 客户端收到 `PROVIDER_NOT_FOUND`，会话状态与历史不变

### Requirement: 默认模型同步

网关 SHALL 为 TUI/Web 提供服务器级默认模型的状态订阅、设置与清除能力，无需 attach 会话。状态 SHALL 包含生效的默认模型及其来源（命令行、已保存、配置文件、内置默认）。设置 SHALL 先校验再持久化：只接受已启用内置或自定义 provider 的已知模型，不要求已具备凭据；持久化成功后 SHALL 通知所有已连接前端，断线重连 SHALL 恢复最新状态。新增该服务 SHALL 递增链路协议版本，沿用"协议版本不同即被明确拒绝"的既有约束，不提供回退。

#### Scenario: 双端同步

- **WHEN** Web 把某内置或自定义模型设为默认且 TUI 已连接
- **THEN** 两端收到相同的新默认模型与来源"已保存"，之后任一端新建的会话使用该模型，无需重启

#### Scenario: 逐项来源与清除回退

- **WHEN** 保存值存在时清除它，或从未保存时读取状态
- **THEN** 清除后来源回落为命令行、配置文件或内置默认并广播；未保存时来源如实反映命令行、配置文件或内置默认

#### Scenario: 无会话与重连

- **WHEN** 未 attach 会话的客户端读取默认模型，或修改期间断线后重连
- **THEN** 可读取并修改设置，重连显示服务端最终状态，不因旧响应覆盖新状态

#### Scenario: 非法提交与持久化失败

- **WHEN** 提交未知模型、未启用 provider 的模型，或持久化失败
- **THEN** 操作被拒绝并返回可识别错误，不发布成功状态，原默认模型保持不变

#### Scenario: 协议版本递增

- **WHEN** 仍运行上一协议版本的网关被新版 TUI/Web 连接，或旧版客户端连接新网关
- **THEN** 连接以可识别的协议不兼容原因被拒绝，不进入部分可用状态
