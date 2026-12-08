# Proposal

## Why

当前 `neko-harness` 的模型接入仅限封闭的 33 个内置纯 API Key provider 目录，无法接入 Anthropic 官方/中转、自建或第三方 OpenAI/Anthropic/Gemini 兼容网关，也无法直连 Ollama、LM Studio、llama.cpp、vLLM 等本地 HTTP 推理服务。仓库已锁定的 `@earendil-works/pi-ai@1.8.0` 原生提供 `createProvider`、动态 `MutableModels.setProvider/deleteProvider` 与按需懒加载的多协议适配器，现在可以在不破坏内置目录确定性的前提下，为用户提供简洁、安全的自定义与本地模型接入能力。

## What Changes

- 新增用户级自定义 Provider 配置与热重载管理：以 `~/.neko/providers.json` 为全局结构配置真相（与 `~/.neko/mcp.json` 同款架构：目录级 `fs.watch` 热重载、摘要自写抑制、独占锁原子写盘、顶层损坏保留上次有效配置），所有工作区与存储路径共用；自定义 Provider ID 使用 slug 格式，禁止与内置 33 个模型 provider 及 `tavily` 冲突。
- 支持 4 种主流 Pi 协议格式并原生支持本地 HTTP 无密钥服务：
  - `openai-completions`（覆盖 Ollama、LM Studio、llama.cpp、vLLM、SGLang、OneAPI/NewAPI、LiteLLM 等）、`openai-responses`、`anthropic-messages`（同时覆盖 Anthropic 直连与兼容代理）与 `google-generative-ai`（均直接复用 `@earendil-works/pi-ai/api/*.lazy`，支持 provider 级默认协议与单模型协议覆盖）。
  - 放行 `http://` 与 `localhost`/`127.0.0.1` 等本地端点；鉴权支持 `"api-key"` 与 `"none"`（无密钥本地模式，请求时在 `auth.resolve()` 自动回落占位凭据以满足上游适配器校验），并支持可选 `authHeader`（`Authorization: Bearer` 开关）、自定义 `headers`（支持 `${ENV}` 运行时展开与快照脱敏）及 Pi `compat` / `samplingParams` / `thinkingLevelMap` 透传。
- 严格保持密钥与配置隔离：
  - `~/.neko/providers.json` **禁止存放明文 API Key**；需要密钥的自定义 Provider 统一复用 `~/.neko/credentials.json`（`0600` 权限原子锁文件）保存 Key，并支持可选 `apiKeyEnv` 环境变量回退（保存值优先于环境变量）。
  - 删除自定义 Provider 时同步清理其在 `credentials.json` 中保存的 Key，不留孤儿凭据；前端快照与日志永不回传密钥。
- 新增模型自动探测辅助能力（`discoverModels`）：
  - 运行时模型列表以配置中确认保存的 `models[]` 为准（保证离线启动快速、上下文窗口/思考/视觉元数据可控）；同时提供短超时、有界条数的远端/本地模型探测接口（按协议请求 `/models` 或 `/v1/models`，并尽量提取本地服务返回的上下文长度等元信息），辅助用户一键发现并勾选导入模型，兼具连通性校验效果。
- 运行时与容错统一集成：
  - `NekoRuntime` 在启动与热重载时同步更新 `MutableModels` 并刷新模型目录缓存，通知已连接前端更新可选模型与凭据状态；自定义 Provider 的模型统一支持会话切换、默认模型设置、图片能力校验、思考强度裁剪、自动标题总结、子 Agent 与按模型窗口自动压缩。
  - 统一 `guardProvider` 拦截逻辑：自定义 Provider 支持启停与缺 Key 校验（`PROVIDER_DISABLED` / `PROVIDER_KEY_REQUIRED`）；当既有会话或已保存默认模型引用了已被删除的自定义 Provider/模型时，历史浏览与导出不受影响，提交新输入时以明确错误拒绝（保留草稿并引导切换模型）。
- **BREAKING** 网关新增服务器级 `neko.custom-providers` Chord 契约（状态快照订阅、增删改、启停、原始 `providers.json` 保存与一键模型探测），扩展 `neko.credentials` 以支持自定义 Provider 的 Key 存取，并在模型信息中携带 provider 显示名；应用协议版本由 `14` 递增至 `15`，沿用版本不匹配即拒绝连接的约束。
- Web UI 交互性与简洁化设计（集成在现有 `/settings` 模型服务页，不增加冗余侧栏菜单）：
  - **结构清爽、主次分明**：`/settings` 顶部提供轻量分段切换「内置服务 / 自定义服务」（保留 `#credential-<id>` 锚点直达），自定义列表以紧凑卡片展示名称、协议标签、端点摘要、模型数量、启停开关与凭据状态；空状态直接展示常用预设入口（Ollama、LM Studio、llama.cpp、vLLM、OpenAI 兼容、Anthropic 兼容、Gemini 兼容）。
  - **三步即用 + 渐进式展开**：新建/编辑表单聚焦最短路径——（1）选预设自动填充默认 URL、协议、无 Key 开关与本地安全 `compat`；（2）确认端点与鉴权（需 Key 时可在同一表单内直接输入并写入 `credentials.json`（`0600` 权限），免二次跳转）；（3）点击「拉取模型」原地验证连通并带搜索/批量勾选导入，也支持行内快速手动添加模型，模型行默认只呈现 ID、名称、上下文窗口与思考/视觉开关。
  - **高级能力不干扰主流程**：`headers`、`authHeader`、`apiKeyEnv`、`compat` 细调收纳进默认折叠的「高级选项」区域，并提供「原始 JSON」双模式编辑满足极客用户；所有表单校验、拉取加载与错误提示均原地即时反馈，保存后零刷新生效。
  - 聊天区模型选择器无缝按自定义显示名分组展示，支持设为默认，缺 Key/禁用/已移除状态给出直达设置的引导。
- TUI 与移动端分层：
  - TUI `/model` 自动支持展示（含自定义显示名）、切换与设为默认；`/login` 列出自定义 Provider 以支持启停与 Key 存取；新建与复杂编辑引导使用 Web 或直接编辑 `~/.neko/providers.json`。
  - 移动端自动支持选择与使用自定义模型，不新增配置 UI、不提升移动 API 版本。

## Capabilities

### New Capabilities

- `custom-model-providers`: 用户级 `~/.neko/providers.json` 配置解析、校验、原子写盘与热重载；基于 Pi 4 种主流协议（`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`）的动态 Provider 注册与本地 HTTP 无密钥接入；自定义 Provider 的凭据隔离（复用 `credentials.json` 与 `apiKeyEnv`）与删除清理；有界远端/本地模型探测（`discoverModels`）。

### Modified Capabilities

- `model-providers`: 扩展模型目录、凭据存取、默认模型与发送前拦截以覆盖已注册的自定义 Provider（含无密钥模式与已删除 Provider 的安全拦截），同时保持内置 33 个 Provider 封闭目录与对账语义不变。
- `session-gateway`: 新增服务器级 `neko.custom-providers` 契约以支持自定义 Provider 订阅、CRUD、启停、原始 JSON 保存与模型探测；扩展 `neko.credentials` 与 `neko.models` 覆盖自定义 Provider 及其显示名；应用协议版本递增至 `15`。
- `web-ui`: 在 `/settings` 模型服务页整合简洁、高交互性的自定义服务管理（内置/自定义切换、本地与代理预设、表单内一体配 Key、一键拉取与勾选模型、折叠高级项与原始 JSON 双模式），并更新模型选择器与发送拦截引导以支持自定义 Provider。
- `terminal-ui`: 扩展 `/login` 与 `/model` 以展示自定义 Provider 显示名、支持启停与 Key 管理，并适配自定义 Provider 禁用、缺 Key 或已删除的拦截提示。

## Impact

- 依赖：无新增第三方依赖；直接复用仓库已锁定的 `@earendil-works/pi-ai@1.8.0` 及其 `/api/*.lazy` 子路径。
- Core：`packages/core` 新增浏览器安全纯模块 `custom-providers.ts`（协议枚举、预设模板、ID/配置校验、限额）、共享 JSON 配置文件原语 `json-config-file.ts` 与服务端模块 `custom-provider-config.ts`、`custom-provider-manager.ts`、`custom-provider-discovery.ts`；更新 `runtime.ts`（动态注册/注销 Provider、失效 `modelInfoCache`、扩展 `guardProvider` / `credentialStatus` / `saveCredential` / `removeCredential` / `setDefaultModel`）、`application-version.ts`（`APPLICATION_PROTOCOL` 14 → 15）与受保护术语/文案表。
- Gateway：`packages/gateway` 在 `contract.ts` 新增 `NekoCustomProviders` 并在 `modelInfo` 补充可选 `providerName`；`server-services.ts`、`gateway.ts`、`client-session.ts` 接入快照广播与方法路由。
- Web / TUI：`packages/web` 更新 `/settings` 页、新增自定义服务列表/表单/模型拉取组件、更新 `GatewayConnection` / store / `model-picker.tsx` / `providers.ts` 与双语 i18n；`packages/tui` 更新 `provider-ui.ts`、`/login` 与双语 i18n；移动端不改 API 契约与设置页。
- 文档：`AGENTS.md` 补充自定义模型 Provider 架构约定与协议版本；中英文 README 补充自定义与本地模型接入说明。
- 不在范围内：覆盖内置 33 个 Provider 的 `baseUrl` / `modelOverrides`、在 `providers.json` 中明文存放 API Key、执行 `!command` 外部命令获取密钥、Azure / Bedrock / Vertex / OAuth 订阅型自定义接入、非 Chat 类型（Image / Classifier）模型自定义、项目级 `<workspace>/providers.json`、移动端自定义 Provider 配置 UI。不发版，不主动 git commit。
