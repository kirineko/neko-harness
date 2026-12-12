# custom-model-providers Specification

## Purpose

管理用户自定义的模型提供商与本地 HTTP 推理服务接入：以全局配置文件持久定义端点、协议格式与模型清单，复用宿主级安全凭据存储，并提供模型探测与运行时热重载能力。

## Requirements

### Requirement: 自定义 provider 全局配置与热重载

系统 SHALL 以宿主用户级 `~/.neko/providers.json` 作为自定义模型 provider 的唯一结构配置来源，所有工作区与存储路径共用。配置写入 MUST 使用独占锁与原子替换，并监听配置目录变化以防抖热重载（含自写抑制）。自定义 provider ID MUST 符合小写 slug 格式且不得与锁定 Pi 的任一内置 provider ID（包括未开放者）或 `tavily` 冲突；顶层 JSON 损坏或结构非法时 SHALL 保留上一次有效配置并报告配置错误，不得崩溃或清空已有生效配置。

#### Scenario: 新增并热重载自定义 provider

- **WHEN** 用户写入或保存一个新的自定义 provider 到 `~/.neko/providers.json`
- **THEN** 运行时无需重启即注册该 provider 及其模型，并通知已连接前端更新状态与可选模型列表

#### Scenario: 拒绝与内置目录冲突的 ID

- **WHEN** 配置或接口提交 ID 为 `deepseek`、`openai` 或 `tavily` 的自定义 provider
- **THEN** 系统拒绝该条目并返回明确校验错误，内置 provider 的行为与模型目录保持不变

#### Scenario: 顶层配置损坏容错

- **WHEN** 用户手动编辑 `~/.neko/providers.json` 导致 JSON 语法错误
- **THEN** 系统记录并展示配置错误，保持变更前已加载的有效自定义 provider 继续可用

#### Scenario: 保留未开放服务的 ID
- **WHEN** 用户通过表单、接口或原始 JSON 保存 openai-codex、github-copilot、azure、amazon-bedrock 或 google-vertex 等保留 ID
- **THEN** 保存被拒绝并提示更换 ID，已有配置不变，保留 ID 不会因此开放使用

#### Scenario: 手动编辑磁盘配置
- **WHEN** 启动或热重载时文件同时包含 anthropic 和合法的 anthropic-proxy
- **THEN** 跳过并报告冲突项，正常注册 anthropic-proxy，不自动重命名、转移凭据或改写文件

### Requirement: 支持的协议格式与本地 HTTP 端点

系统 SHALL 为自定义 provider 支持四种兼容协议格式：`openai-completions`、`openai-responses`、`anthropic-messages` 与 `google-generative-ai`，允许在 provider 级声明默认协议并在单个模型上覆盖协议。端点 `baseUrl` SHALL 同时允许 `https://` 与本地或内网 `http://` 地址（如 `http://127.0.0.1:11434/v1`、`http://localhost:1234/v1`）。系统 SHALL 支持可选自定义 `headers`（支持 `${NAME}` 运行时环境变量展开，写回磁盘保留原始模板，快照与日志遮罩敏感头值）、`authHeader` 开关以及 `compat`、`samplingParams`、`thinkingLevelMap` 透传。

#### Scenario: 本地 Ollama 服务接入

- **WHEN** 用户配置 `api: "openai-completions"`、`baseUrl: "http://127.0.0.1:11434/v1"` 与本地模型并发送消息
- **THEN** 系统直接向该本地 HTTP 端点发起流式对话请求并正常处理工具调用与文本输出

#### Scenario: Anthropic 兼容端点与 Bearer 认证头

- **WHEN** 用户配置 `api: "anthropic-messages"`、`authHeader: true` 的中转代理并发送消息
- **THEN** 请求使用 Anthropic Messages 协议并将解析后的密钥作为 `Authorization: Bearer` 头发送

#### Scenario: 环境变量模板展开与脱敏

- **WHEN** 自定义 provider 的 `headers` 中配置 `{"X-Gateway-Token": "${GW_TOKEN}"}`
- **THEN** 磁盘文件保留 `${GW_TOKEN}` 模板，请求时展开环境变量值，返回给前端的快照不暴露展开后的敏感值

### Requirement: 鉴权模式与密钥隔离

自定义 provider SHALL 支持 `api-key` 与 `none` 两种鉴权模式。`~/.neko/providers.json` MUST NOT 存放明文 API Key；当配置包含明文 `apiKey` 字段时 SHALL 拒绝并提示改用凭据存储或 `apiKeyEnv`。在 `api-key` 模式下，密钥 SHALL 复用用户级 `0600` 凭据存储（优先于可选 `apiKeyEnv` 环境变量回退）；在 `none` 模式下，系统 SHALL 将 provider 视为已就绪并在发请求时自动提供占位凭据以兼容上游适配器。删除自定义 provider 时 SHALL 同步移除其在凭据存储中保存的密钥。

#### Scenario: 无密钥本地服务直接可用

- **WHEN** 用户创建 `auth: "none"` 的本地 provider 且未配置任何 API Key
- **THEN** 该 provider 状态显示为无密钥可用，其模型可直接选用并发起对话请求

#### Scenario: API Key 模式优先保存值并回退环境变量

- **WHEN** `auth: "api-key"` 的自定义 provider 配置了 `apiKeyEnv: "MY_PROXY_KEY"`，宿主环境已设置该变量，随后用户在 UI 保存独立 Key 并再次移除
- **THEN** 保存后优先使用保存值，移除后回退到 `MY_PROXY_KEY`，且 `providers.json` 始终不含密钥明文

#### Scenario: 删除自定义 provider 清理凭据

- **WHEN** 用户删除一个曾保存过 API Key 的自定义 provider
- **THEN** 该 provider 从配置与运行时移除，且其在凭据存储中的对应 Key 同步被删除

#### Scenario: 拒绝配置文件中的明文密钥

- **WHEN** `~/.neko/providers.json` 的某条自定义 provider 包含 `apiKey` 字段
- **THEN** 校验拒绝该配置并提示使用安全凭据保存或 `apiKeyEnv`

### Requirement: 模型声明与自动探测辅助

运行时注册的自定义模型列表 SHALL 以配置文件中确认保存的 `models` 声明为准，默认启用保守上下文与能力默认值，不在启动时阻塞等待远端探测。系统 SHALL 提供按需触发的模型探测能力：按协议请求目标端点的模型列表接口（有界超时与结果条数上限），返回候选模型 ID、显示名及可提取的上下文窗口等辅助信息，供用户确认后写入配置；探测可临时携带本次表单输入的未保存密钥与请求头，MUST NOT 将临时密钥落盘或写入日志。

#### Scenario: 探测本地 OpenAI 兼容端点

- **WHEN** 用户对运行中的本地 Ollama 或 llama.cpp 端点触发模型探测
- **THEN** 系统在超时上限内返回候选模型列表（含可识别的上下文窗口），且不自动修改尚未保存的配置文件

#### Scenario: 探测不可达或鉴权失败

- **WHEN** 用户对不可达端口或无效密钥的端点触发模型探测
- **THEN** 探测在有界超时内失败并返回不含密钥的可读错误原因，不影响已生效的其他 provider

### Requirement: 动态生命周期与已删除 provider 容错

自定义 provider 的新增、修改、启停与删除 SHALL 即时反映到运行时模型目录、可选模型列表、模型能力查询与上下文窗口计算中，并自动适配自动标题总结、子 Agent 与自动压缩。既有会话或默认模型引用的自定义 provider 被删除后，历史消息的浏览与导出 MUST 保持可用，但在提交新输入或手动压缩时 MUST 以 `PROVIDER_NOT_FOUND` 拒绝并引导切换模型，不静默回落到其他模型。

#### Scenario: 编辑自定义模型参数即时生效

- **WHEN** 用户修改已配置自定义模型的 `contextWindow` 或 `reasoning` 开关并保存
- **THEN** 后续查询模型列表、思考强度裁剪与自动压缩阈值立即使用新参数，无需重启网关

#### Scenario: 已删除自定义 provider 的既有会话

- **WHEN** 某会话正在使用自定义 provider `ollama` 的模型，随后用户删除 `ollama` 并尝试在该会话发送新消息
- **THEN** 会话历史仍可浏览与导出，新输入被以 `PROVIDER_NOT_FOUND` 拒绝且不写入消息，不静默切换模型
