# Spec Delta

## MODIFIED Requirements

### Requirement: 帮助输出覆盖环境变量与凭据配置

涉及环境变量或凭据的命令帮助 SHALL 在尾部补充段说明：`neko tui --help` SHALL 说明 `NEKO_THEME`；配置凭据的入口（TUI `/login`、Web 设置页「模型服务」与「联网搜索」、各 provider 的环境变量如 `DEEPSEEK_API_KEY`、`OPENROUTER_API_KEY`、`OPENCODE_API_KEY`、`TAVILY_API_KEY`）SHALL 在相应帮助中说明，并说明除 DeepSeek 外的 provider 需先在 `/login` 或 Web 设置页启用；选择联网搜索 provider 的入口（TUI `/search`、Web 设置页「联网搜索」、配置文件 `webSearch.provider`）SHALL 在涉及凭据配置的帮助中一并说明。

#### Scenario: tui 帮助说明主题环境变量

- **WHEN** 用户运行 `neko tui --help`
- **THEN** 输出说明 `--theme` 覆盖 `NEKO_THEME`，并提示可用 `/login` 或 `DEEPSEEK_API_KEY` 配置凭据

#### Scenario: 帮助说明搜索 provider

- **WHEN** 用户运行 `neko --help` 或 `neko tui --help`
- **THEN** 输出提示可用 `/search`（TUI）或 Web 设置页「联网搜索」选择联网搜索 provider（默认 tavily），并说明凭据变量

#### Scenario: 帮助说明多 provider

- **WHEN** 用户运行 `neko --help`、`neko tui --help` 或 `neko web --help`
- **THEN** 输出说明可通过 `/login` 或 Web 设置页启用其他 provider（如 OpenRouter、OpenCode Go）并配置对应环境变量，且 `--model` 采用 `provider/modelId` 格式

#### Scenario: 帮助说明默认模型设置

- **WHEN** 用户运行 `neko --help`、`neko tui --help` 或 `neko web --help`
- **THEN** 输出说明可在 TUI `/model` 或 Web 模型选择器把可选模型「设为默认」，且其优先级低于 `--model`、高于配置文件 `defaultModel`

## ADDED Requirements

### Requirement: `--model` 帮助说明取值格式与默认模型设置

`--model` 帮助 SHALL 说明格式为 `provider/modelId`（模型 id 可含 `/`），并说明默认模型还可在 TUI `/model` 或 Web 模型选择器中「设为默认」，其优先级低于 `--model`、高于配置文件 `defaultModel`。

#### Scenario: 帮助说明 --model 的取值格式

- **WHEN** 用户运行 `neko --help`、`neko tui --help` 或 `neko web --help`
- **THEN** 输出说明 `--model` 的格式为 `provider/modelId`，且模型 id 可含 `/`
