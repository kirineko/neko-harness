## MODIFIED Requirements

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
