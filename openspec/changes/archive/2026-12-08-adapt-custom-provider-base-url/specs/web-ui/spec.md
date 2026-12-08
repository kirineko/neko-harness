# Spec Delta

## MODIFIED Requirements

### Requirement: Web 自定义模型服务表单与模型拉取

自定义服务新建与编辑界面 SHALL 采用渐进式简洁布局：主流程聚焦「服务标识/名称 + 端点与协议 + 鉴权与模型清单」，`headers`、`authHeader`、`apiKeyEnv` 与 `compat` 等高级项 MUST 默认折叠收纳，并支持切换至原始 `providers.json` 编辑模式。当用户切换「API 协议」时，表单 SHALL 按目标协议切换 `Base URL` 占位提示并智能适配已填 `Base URL`（保留空值与自定义主机或非标准子路径，仅替换云端默认预设地址或调整标准版本后缀 `/v1`、`/v1beta`），并在地址合法时于输入框下方实时展示最终发起对话请求的端点预览。当鉴权为 `api-key` 时，表单 SHALL 支持原地直接输入并保存/移除密钥至安全凭据存储（不回填已有密钥，关闭或保存后清除输入）。表单 SHALL 提供一键「拉取模型」交互，展示加载态、连通错误或发现数量，并以可搜索多选清单供用户勾选导入模型，同时支持行内快速手动添加模型；每行模型默认仅展示 ID、名称、上下文窗口与思考/图片开关。

#### Scenario: 表单内一体配 Key 并拉取导入模型

- **WHEN** 用户新建一个需要 API Key 的自定义服务，在表单中填写地址与 Key 后点击「拉取模型」，搜索并勾选两个模型再保存
- **THEN** 探测请求携带本次临时 Key 返回候选模型，保存后结构配置写入 `providers.json`、Key 写入安全凭据存储，输入框清空且聊天区模型选择器立即可选这两个模型

#### Scenario: 切换本地服务协议保留主机并联动后缀与端点预览

- **WHEN** 用户选择「LM Studio」预设（`http://127.0.0.1:1234/v1`、`openai-completions`），随后依次将 API 协议切换为 `openai-responses`、`anthropic-messages` 与 `google-generative-ai`
- **THEN** 切至 `openai-responses` 时地址保持 `http://127.0.0.1:1234/v1` 且预览变为 `POST http://127.0.0.1:1234/v1/responses`；切至 `anthropic-messages` 时地址自动去 `/v1` 为 `http://127.0.0.1:1234` 且预览为 `POST http://127.0.0.1:1234/v1/messages`；切至 `google-generative-ai` 时地址自动适配为 `http://127.0.0.1:1234/v1beta` 且预览为 Gemini `streamGenerateContent` 端点

#### Scenario: 切换云端预设协议与自定义子路径保护

- **WHEN** 用户选择「Anthropic」预设（`https://api.anthropic.com`）后直接切为 `google-generative-ai`，或用户输入含自定义子路径的地址（如 `https://gateway.example.com/api/paas/v4`）后切换协议
- **THEN** 前者自动切换为 Gemini 默认地址 `https://generativelanguage.googleapis.com/v1beta`；后者完整保留用户自定义的域名与 `/api/paas/v4` 路径不被改写，且请求预览实时反映新协议的最终路径

#### Scenario: 无密钥本地服务简化表单

- **WHEN** 用户选择「无需密钥」鉴权模式
- **THEN** 密钥输入与环境变量配置隐藏以保持界面简洁，可直接拉取或添加本地模型并保存使用

#### Scenario: 高级选项与原始 JSON 双模式

- **WHEN** 用户展开「高级选项」配置自定义请求头，或切换到「原始 JSON」视图编辑并保存
- **THEN** 表单与原始 JSON 共享同一校验与错误反馈机制；语法或字段非法时原地提示且不覆盖有效配置，敏感请求头在只读展示中脱敏

#### Scenario: 响应式与键盘可访问性

- **WHEN** 在 1440、1024、768 或 375 像素宽度下使用自定义服务列表、表单与模型勾选清单
- **THEN** 无横向溢出或按钮遮挡，所有输入、开关、预设与弹窗具备可访问名称与可见焦点，Escape 可关闭弹层
