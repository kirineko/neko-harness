## MODIFIED Requirements

### Requirement: 用户级凭据管理

系统 SHALL 将 UI 保存的凭据按 provider 分别持久保存于宿主用户级独立存储，所有工作区共用，重启后保留，不同 provider 的凭据互不影响。适用范围为内置目录内的模型 provider、已注册的自定义模型 provider 与 Tavily。在 Key 方式下，同一 provider 的保存 Key SHALL 优先于环境变量；移除 Key 后 SHALL 回退环境变量（内置 provider 含上游定义的兼容回退环境变量，自定义 provider 含其配置的 `apiKeyEnv`，环境变量配置状态与请求鉴权保持一致）。保存和移除 MUST 不修改进程环境变量；后续请求使用最新凭据，已发出的请求不被强制中断。

#### Scenario: 保存与回退

- **WHEN** 环境变量已有 Key，用户在 Key 方式保存另一个 Key 后重启，再移除保存值
- **THEN** 重启后先使用保存值，移除后使用环境变量；环境变量配置状态始终为已配置

#### Scenario: 空值与存储失败

- **WHEN** 用户提交空白 Key，或凭据文件写入失败
- **THEN** 拒绝操作并显示不含密钥的错误，保留原生效凭据；空值不视为删除

#### Scenario: 多 provider 互不影响

- **WHEN** 用户保存或移除某一内置 provider（如 OpenRouter）、自定义 provider 或 Tavily 的 Key
- **THEN** 其他 provider（如 DeepSeek）的保存凭据与生效来源保持不变

#### Scenario: 共用环境变量的 provider

- **WHEN** 仅设置 `OPENCODE_API_KEY`
- **THEN** OpenCode Go 与 OpenCode Zen 的环境变量状态均显示已配置，但两者的保存凭据彼此独立

#### Scenario: 兼容回退环境变量

- **WHEN** 某 provider 同时具有专属首选环境变量与上游兼容回退环境变量，且宿主仅设置了兼容回退环境变量
- **THEN** 该 provider 的环境变量状态显示为已配置且可用于模型请求；保存独立凭据后优先使用保存值，移除保存值后继续回退到该兼容环境变量

#### Scenario: 自定义 provider 凭据保存与回退

- **WHEN** 用户为已注册的自定义 provider 保存 API Key 并随后移除
- **THEN** Key 保存在宿主级 `0600` 凭据存储中而非 `providers.json`；保存后优先使用保存值，移除后回退其 `apiKeyEnv`（未配置时变为无凭据）

### Requirement: 凭据保密与状态

系统 MUST 仅向前端发布各 provider 的支持方式、当前选择、分方式保存状态、环境变量是否配置、当前生效来源、非敏感登录进度及启用状态，不返回已有密钥。凭据文件 SHALL 仅宿主用户可读写；密钥 MUST NOT 写入会话、日志、项目配置或浏览器持久存储。"已配置" SHALL 仅表示存在凭据，不声称已通过远端认证。

#### Scenario: 查看与编辑

- **WHEN** 任一前端打开配置界面
- **THEN** 只读取无敏感内容的各 provider 状态，环境变量状态来自网关进程；输入框为空，可输入替换值，保存或取消后清除输入

### Requirement: 内置 provider 目录

系统 SHALL 内置一个封闭的模型 provider 目录，包含 Pi 1.10.0 的原有 33 家及 Anthropic。仅 OpenAI、OpenRouter 和 Kimi For Coding 在 Key 之外支持 OAuth，Anthropic 仅接受保存的 API Key 和 ANTHROPIC_API_KEY；未在内置目录且未通过自定义 provider 配置注册的 provider MUST NOT 可被启用、配置或选用。内置目录成员由 Pi 的内置 provider 决定，不引入外部模型目录；自定义 provider 独立于内置目录管理且不得覆盖内置目录成员。

#### Scenario: 目录成员

- **WHEN** 用户在任一前端查看内置模型服务
- **THEN** 可见 DeepSeek、OpenRouter、OpenCode Go、OpenCode Zen、OpenAI、Google、Groq、Mistral、xAI、Together、Fireworks、Cerebras、NVIDIA、Hugging Face、Vercel AI Gateway、Moonshot AI（含 CN）、MiniMax（含 CN）、ZAI（含 Coding CN）、Qwen Token Plan（四个）、Xiaomi MiMo（四个）、Baseten、Ant Ling、Kimi For Coding、Meta、Anthropic 共 34 个 provider，且每项展示名称、环境变量名与 Key 申请链接

#### Scenario: 目录之外的 provider

- **WHEN** 配置文件或 `--model` 指向既不在内置目录也未在自定义 provider 中注册的 provider（如未配置的 Azure、Bedrock 或 GitHub Copilot）
- **THEN** 该 provider 不出现在模型服务页与模型列表中，其模型被视为未知模型，不能被启用或用于请求

#### Scenario: 需要应用专用 OAuth 客户端的上游服务

- **WHEN** 上游 Pi 提供需要应用专用 OAuth 客户端的 Google AI Ultra
- **THEN** 它不进入内置 API Key 目录，也不出现在内置模型列表中

#### Scenario: Anthropic 直连
- **WHEN** 用户启用 anthropic 并保存 API Key
- **THEN** 可选择其内置模型，移除后仅回退 ANTHROPIC_API_KEY，不提供 Claude 订阅登录

### Requirement: provider 启用设置

系统 SHALL 提供用户级 provider 启用设置：默认仅启用 DeepSeek，且 DeepSeek 始终启用、不可取消；其余 provider 由用户勾选启用。启用 SHALL 持久保存、所有工作区与会话共用，重启后保留。启用只决定 provider 的模型是否可见可选，不要求已有凭据，也 MUST NOT 创建、修改或删除凭据；取消启用 MUST NOT 删除已保存的 Key 或 OAuth 授权。

#### Scenario: 默认状态

- **WHEN** 新用户首次打开模型服务设置
- **THEN** 仅 DeepSeek 为已启用且不可取消，其余 provider 均未启用；模型列表只含 DeepSeek 模型

#### Scenario: 启用与取消

- **WHEN** 用户启用 OpenRouter 后重启，再取消启用
- **THEN** 重启后 OpenRouter 仍为已启用；取消后其模型从列表中消失，已保存的 OpenRouter Key 保持不变

#### Scenario: 锁定 DeepSeek

- **WHEN** 任一前端或客户端提交取消 DeepSeek 启用的请求
- **THEN** 请求被拒绝并返回说明，DeepSeek 保持启用

#### Scenario: 启用与 Key 互相独立

- **WHEN** 用户启用某 provider 但当前方式无凭据，或保存了 Key 但未启用
- **THEN** 前者的模型在选择器中可见但标明当前方式未配置且不可选；后者的模型不出现在列表中

### Requirement: 通用缺 Key 与禁用拦截

对任一内置或自定义模型 provider，系统 SHALL 在受理新输入与手动压缩前校验该会话当前模型的 provider 与模型状态：所属 provider 或模型不存在（如自定义 provider 已被删除）时 MUST 以 `PROVIDER_NOT_FOUND` 拒绝并指引切换模型；provider 未启用时 MUST 以 `PROVIDER_DISABLED` 拒绝并指引启用或切换模型；需要凭据且当前方式缺少凭据时 MUST 以 `PROVIDER_KEY_REQUIRED` 拒绝并指引到配置入口（`auth: "none"` 的无密钥自定义 provider 视为具备可用凭据）。被拒绝的输入 MUST NOT 被接受为新消息、不更新时间且不发起模型请求。校验同样适用于子 agent 的请求，自动标题总结在 provider 不可用时 SHALL 回退而不发起请求。已有会话的历史 MUST 仍可浏览与导出。

#### Scenario: 缺 Key

- **WHEN** 会话使用已启用但当前方式没有凭据的 OpenRouter 或需要 Key 的自定义 provider 模型，用户提交输入
- **THEN** 以 `PROVIDER_KEY_REQUIRED` 拒绝，前端引导到该 provider 的配置入口，草稿保留

#### Scenario: provider 被取消启用

- **WHEN** 会话使用 OpenRouter 或自定义 provider 模型，随后用户取消启用该 provider，再次提交输入
- **THEN** 以 `PROVIDER_DISABLED` 拒绝并提示重新启用或切换模型；会话历史与已有内容保持可见

#### Scenario: 自定义 provider 已被删除

- **WHEN** 会话使用自定义 provider 的模型，随后该自定义 provider 被移除，用户再次提交输入或手动压缩
- **THEN** 以 `PROVIDER_NOT_FOUND` 拒绝并引导切换模型；会话历史与已有内容保持可见且可导出

#### Scenario: 指定未启用 provider 启动

- **WHEN** `--model` 或配置文件 `defaultModel` 指向未启用的内置或自定义 provider
- **THEN** 网关与前端正常启动并可浏览会话；提交新输入时按 `PROVIDER_DISABLED` 拒绝，不静默改用其他模型

#### Scenario: DeepSeek 行为保持

- **WHEN** 未配置 DeepSeek Key 时提交 DeepSeek 会话输入
- **THEN** 行为与既有一致，被拒绝并指引到配置入口，不阻止网关与前端启动

#### Scenario: OAuth 可用但无 Key
- **WHEN** 已启用的 OpenAI 仅有当前选中的 OAuth 授权
- **THEN** 其可选模型显示可用，正常受理对话、手动压缩与子任务，不提示配置 Key
