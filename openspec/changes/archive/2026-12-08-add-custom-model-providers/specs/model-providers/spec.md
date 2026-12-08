# Spec Delta

## MODIFIED Requirements

### Requirement: 模型目录与切换

系统 SHALL 提供可用模型列表（含上下文窗口、价格、支持的能力、思考强度及所属 provider 显示名称），并允许按会话切换模型与 thinking level。列表 SHALL 仅包含已启用内置 provider 与已启用自定义 provider 的模型，并标明各模型所属 provider 是否已具备可用凭据（含自定义无密钥模式）；切换 MUST 仅允许切到已启用且已注册 provider 的已知模型。内置模型的能力列表及不支持强度的调整 MUST 遵循已安装 Pi 1.8.0 的约定，自定义模型遵循其声明能力与 Pi 换算规则，TUI/Web MUST 使用同一能力数据，不能根据外部目录扩展选项或覆盖上游映射。模型引用 SHALL 以 provider 与模型 id 共同标识，模型 id 可含 `/`（如 OpenRouter 或自定义代理）。切换模型后，系统 MUST 沿用 Pi 的历史转换，不把先前模型的思考内容作为新模型的可见回答文本发送，也不改写持久历史。

#### Scenario: 会话级切换模型

- **WHEN** 用户在某会话中切换模型
- **THEN** 该会话的下一次请求使用新模型，其他会话不受影响

#### Scenario: 已锁定 Pi 的能力

- **WHEN** 使用 Pi 1.8.0 内置 DeepSeek 模型目录
- **THEN** Flash 可选 off/low/high/max，Pro 可选 off/high/max；两端不提供 minimal/medium/xhigh

#### Scenario: 切换到不支持当前强度的模型

- **WHEN** Flash low 切换为 Pro
- **THEN** 遵循 Pi 将强度调整为 high，两端显示相同实际生效值，不将 low 透传为 Pro 的有效选项

#### Scenario: 切换模型后的历史

- **WHEN** 会话中已有他模型产生思考内容的回答，用户切换到另一模型后继续提问
- **THEN** 新请求不把旧思考内容当作回答文本发送，持久历史与两端展示的旧思考内容保持不变

#### Scenario: 列表范围

- **WHEN** 仅启用 DeepSeek、OpenRouter 与已启用的自定义 provider `ollama` 时读取模型列表
- **THEN** 只含这三个 provider 的模型，且每项标明所属 provider 显示名及是否已有可用凭据；其他未启用内置或自定义 provider 的模型不出现

#### Scenario: 切到未启用 provider

- **WHEN** 客户端提交把会话模型切换到未启用内置或自定义 provider 模型的请求
- **THEN** 请求被拒绝并说明需先启用该 provider，会话配置保持不变

#### Scenario: 含斜杠的模型 id

- **WHEN** 用户选择 `openrouter/anthropic/claude-haiku-4.5`
- **THEN** provider 解析为 openrouter、模型 id 为 `anthropic/claude-haiku-4.5`，两端展示一致且不同厂商的同名短名可区分

### Requirement: 用户级凭据管理

系统 SHALL 将 UI 保存的凭据按 provider 分别持久保存于宿主用户级独立存储，所有工作区共用，重启后保留，不同 provider 的凭据互不影响。适用范围为内置目录内的模型 provider、已注册的自定义模型 provider 与 Tavily。同一 provider 的保存凭据 SHALL 优先于环境变量；移除后 SHALL 回退环境变量（内置 provider 含上游定义的兼容回退环境变量，自定义 provider 含其配置的 `apiKeyEnv`，环境变量配置状态与请求鉴权保持一致）。保存和移除 MUST 不修改进程环境变量；后续请求使用最新凭据，已发出的请求不被强制中断。

#### Scenario: 保存与回退

- **WHEN** 环境变量已有 Key，用户保存另一个 Key 后重启，再移除保存值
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

### Requirement: 默认模型与思考强度

系统 SHALL 按「会话级显式指定 > CLI `--model` > 用户保存的默认模型 > 配置文件 `defaultModel` > 内置默认」为新会话解析模型，内置默认为 DeepSeek V4.1 Flash（deepseek-flash），强度按所解析模型以 high 为默认换算。用户保存的默认模型 SHALL 按用户持久保存、所有工作区共用、重启后保留，可清除；清除后 SHALL 回落到配置文件或内置默认。设置默认模型 SHALL 接受任意已启用内置或自定义 provider 的已知模型。已有会话和显式配置 MUST 保留自身设置；自动标题总结 MUST 继续使用独立非思考请求。

#### Scenario: 默认与显式配置

- **WHEN** 用户从任一前端新建无显式模型/强度覆盖、无保存默认模型的会话
- **THEN** 默认值为 Flash high；恢复已有会话不重置其配置，显式指定 off 时保持 off

#### Scenario: 保存值生效与清除

- **WHEN** 用户把某可选内置或自定义模型设为默认后新建会话，随后清除该保存值再新建会话
- **THEN** 前者使用保存的模型并按其能力换算默认强度；后者回落为配置文件 `defaultModel`，无则内置 Flash

#### Scenario: 解析优先级

- **WHEN** CLI `--model`、保存的默认模型与配置文件 `defaultModel` 同时存在
- **THEN** 新会话使用 `--model`；无 `--model` 时使用保存值；两者都无时使用配置文件值

#### Scenario: 保存值的 provider 被取消启用

- **WHEN** 保存的默认模型所属内置或自定义 provider 随后被取消启用，用户新建会话并提交输入
- **THEN** 新会话仍取保存的模型，不静默改用其他模型；提交按 `PROVIDER_DISABLED` 拒绝并提示启用或更换默认

#### Scenario: 保存值的自定义 provider 被删除

- **WHEN** 保存的默认模型所属自定义 provider 随后被删除，用户新建会话并提交输入
- **THEN** 新会话仍取保存的模型，不静默改用其他模型；提交按 `PROVIDER_NOT_FOUND` 拒绝并提示更换默认或切换模型

### Requirement: 内置 provider 目录

系统 SHALL 内置一个封闭的模型 provider 目录，仅包含已安装 Pi 1.8.0 中使用纯 API Key 鉴权且无需额外配置的 provider；未在内置目录且未通过自定义 provider 配置注册的 provider MUST NOT 可被启用、配置或选用。内置目录成员由 Pi 的内置 provider 决定，不引入外部模型目录；自定义 provider 独立于内置目录管理且不得覆盖内置目录成员。

#### Scenario: 目录成员

- **WHEN** 用户在任一前端查看内置模型服务
- **THEN** 可见 DeepSeek、OpenRouter、OpenCode Go、OpenCode Zen、OpenAI、Google、Groq、Mistral、xAI、Together、Fireworks、Cerebras、NVIDIA、Hugging Face、Vercel AI Gateway、Moonshot AI（含 CN）、MiniMax（含 CN）、ZAI（含 Coding CN）、Qwen Token Plan（四个）、Xiaomi MiMo（四个）、Baseten、Ant Ling、Kimi For Coding、Meta 共 33 个 provider，且每项展示名称、环境变量名与 Key 申请链接

#### Scenario: 目录之外的 provider

- **WHEN** 配置文件或 `--model` 指向既不在内置目录也未在自定义 provider 中注册的 provider（如未配置的 Azure、Bedrock 或 GitHub Copilot）
- **THEN** 该 provider 不出现在模型服务页与模型列表中，其模型被视为未知模型，不能被启用或用于请求

### Requirement: 通用缺 Key 与禁用拦截

对任一内置或自定义模型 provider，系统 SHALL 在受理新输入与手动压缩前校验该会话当前模型的 provider 与模型状态：所属 provider 或模型不存在（如自定义 provider 已被删除）时 MUST 以 `PROVIDER_NOT_FOUND` 拒绝并指引切换模型；provider 未启用时 MUST 以 `PROVIDER_DISABLED` 拒绝并指引启用或切换模型；需要凭据且缺少凭据时 MUST 以 `PROVIDER_KEY_REQUIRED` 拒绝并指引到配置入口（`auth: "none"` 的无密钥自定义 provider 视为具备可用凭据）。被拒绝的输入 MUST NOT 被接受为新消息、不更新时间且不发起模型请求。校验同样适用于子 agent 的请求，自动标题总结在 provider 不可用时 SHALL 回退而不发起请求。已有会话的历史 MUST 仍可浏览与导出。

#### Scenario: 缺 Key

- **WHEN** 会话使用已启用但未配置 Key 的 OpenRouter 或需要 Key 的自定义 provider 模型，用户提交输入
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
