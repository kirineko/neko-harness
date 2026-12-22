# Spec Delta

## MODIFIED Requirements

### Requirement: 模型目录与切换

系统 SHALL 提供可用模型列表（含上下文窗口、价格、支持的能力、思考强度及所属 provider 显示名称），并允许按会话切换模型与 thinking level。列表 SHALL 仅包含已启用内置 provider 与已启用自定义 provider 的模型，并标明各模型所属 provider 是否已具备可用凭据（含自定义无密钥模式）；切换 MUST 仅允许切到已启用且已注册 provider 的已知模型。内置模型的能力列表及不支持强度的调整 MUST 遵循已安装 Pi 1.11.0 的约定，自定义模型遵循其声明能力与 Pi 换算规则，TUI/Web MUST 使用同一能力数据，仅允许通过内置模型目录校验的 Pi 官方聊天模型更新参与能力计算，客户端不得自行扩展强度选项或改写 Pi 换算结果。模型引用 SHALL 以 provider 与模型 id 共同标识，模型 id 可含 `/`（如 OpenRouter 或自定义代理）。切换模型后，系统 MUST 沿用 Pi 的历史转换，不把先前模型的思考内容作为新模型的可见回答文本发送，也不改写持久历史。

#### Scenario: 会话级切换模型

- **WHEN** 用户在某会话中切换模型
- **THEN** 该会话的下一次请求使用新模型，其他会话不受影响

#### Scenario: 已锁定 Pi 的能力

- **WHEN** 使用未叠加更新的 Pi 1.11.0 内置 DeepSeek 模型目录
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

#### Scenario: 内置 OpenAI 模型随目录更新

- **WHEN** 已启用 OpenAI 且无远端覆盖，客户端获取可选模型
- **THEN** 列表包含 openai/gpt-6.3-astra，窗口、价格与能力按 Pi 1.11.0 目录投影，可用状态仍取决于凭据

#### Scenario: Qwen Token Plan 关闭思考

- **WHEN** 用户为支持关闭思考的 Qwen Token Plan qwen3.8-flash 选择 off 并提交请求
- **THEN** 有效强度保持 off，模型请求按 Pi 1.11.0 映射关闭思考，不自动提升到 low

#### Scenario: 新增 Kimi Coding 模型
- **WHEN** Pi 1.11.0 的有效更新提供 `kimi-coding/k3.2-flash`，窗口为 1048576，支持 low、high、max
- **THEN** 两端显示相同窗口和三档强度，可切换并设为默认；后续请求以 `k3.2-flash` 和所选有效强度走既有 Kimi Coding 认证与端点，压缩策略按新窗口计算

### Requirement: 模型图片能力一致性

系统 SHALL 向两端提供有效模型定义的输入类型和图片限制，内置模型仅允许使用 SDK 或经校验的 Pi 官方目录更新。新图片消息 MUST 在受理时验证实际会话模型支持图片；不支持时保留草稿和附件并提示切换模型或移除图片。历史图片及 read 工具图片结果在模型请求中的转换 SHALL 沿用 Pi，不修改持久历史或伪称非视觉模型能看见原图；工具读取不采用附件提交的能力拒绝策略。

#### Scenario: Flash 与 Pro

- **WHEN** 无远端覆盖时用户选择 DeepSeek V4.1 Flash 或 V4 Pro
- **THEN** 两端分别显示 Flash 支持图片、Pro 仅文本，并使用 Flash 声明的图片限制

#### Scenario: 添加后切换模型

- **WHEN** 草稿已有图片时模型切换为 Pro，或另一客户端在提交前更改模型
- **THEN** 不静默移除图片，服务端以受理时能力拒绝无效新输入，前端保留草稿并展示处理选项

#### Scenario: 历史含图但新输入为文字

- **WHEN** 含图片历史的会话切换到 Pro 后发送纯文字
- **THEN** 允许对话，历史原图可查看，模型请求按 Pi 降级图片内容；界面明确当前模型无法查看原图

#### Scenario: 非视觉工具读取

- **WHEN** Pro 通过 read 读取有效的受支持图片
- **THEN** 遵循原生工具保存图片结果并向模型提供占位符和能力诊断，不能把结果展示为模型已看见图片；同一会话的新图片附件提交仍被拒绝

#### Scenario: 刷新后图片能力变化
- **WHEN** 用户添加图片后，受理前有效模型定义变为仅文本
- **THEN** 两端同步新能力，服务端拒绝新的图片输入且保留草稿与附件，历史图片不变

### Requirement: 内置 provider 目录

系统 SHALL 内置一个封闭的模型 provider 目录，包含 Pi 1.11.0 的原有 33 家及 Anthropic。仅 OpenAI、OpenRouter 和 Kimi For Coding 在 Key 之外支持 OAuth，Anthropic 仅接受保存的 API Key 和 ANTHROPIC_API_KEY；未在内置目录且未通过自定义 provider 配置注册的 provider MUST NOT 可被启用、配置或选用。内置目录成员由 Pi 的内置 provider 决定，仅允许经校验的 Pi 官方目录更新已有内置 provider 下的聊天模型，不得新增服务或更改其认证、路由和启用设置；自定义 provider 独立于内置目录管理且不得覆盖内置目录成员。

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
