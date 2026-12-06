# Spec Delta

## MODIFIED Requirements

### Requirement: 内置 provider 目录

系统 SHALL 内置一个封闭的模型 provider 目录，仅包含已安装 Pi 1.8.0 中使用纯 API Key 鉴权且无需额外配置的 provider；不属于目录的 provider MUST NOT 可被启用、配置或选用。目录成员由 Pi 的内置 provider 决定，不引入外部模型目录。

#### Scenario: 目录成员

- **WHEN** 用户在任一前端查看模型服务
- **THEN** 可见 DeepSeek、OpenRouter、OpenCode Go、OpenCode Zen、OpenAI、Google、Groq、Mistral、xAI、Together、Fireworks、Cerebras、NVIDIA、Hugging Face、Vercel AI Gateway、Moonshot AI（含 CN）、MiniMax（含 CN）、ZAI（含 Coding CN）、Qwen Token Plan（四个）、Xiaomi MiMo（四个）、Baseten、Ant Ling、Kimi For Coding、Meta 共 33 个 provider，且每项展示名称、环境变量名与 Key 申请链接

#### Scenario: 目录之外的 provider

- **WHEN** 配置文件或 `--model` 指向 Azure、Anthropic、Bedrock、GitHub Copilot 等目录之外的 provider
- **THEN** 该 provider 不出现在模型服务页与模型列表中，其模型被视为未知模型，不能被启用或用于请求
