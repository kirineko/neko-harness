# Design

## Context

`neko-harness` 当前在 [runtime.ts](file:///Users/kirineko/Github/neko-harness/packages/core/src/runtime.ts) 中通过 `@earendil-works/pi-ai@1.8.0` 的 `createModels({ credentials })` 初始化 `MutableModels`，仅注册 [credential-providers.ts](file:///Users/kirineko/Github/neko-harness/packages/core/src/credential-providers.ts) 封闭目录中的 33 个内置纯 API Key provider，并用启动时一次构建的 `modelInfoCache` 提供模型目录。`NekoCredentials`、`guardProvider`、Web `/settings` 与 TUI `/login`、`/model` 也都围绕这一封闭目录构建。

与此同时，仓库已经通过 `~/.neko/mcp.json`（[mcp-config.ts](file:///Users/kirineko/Github/neko-harness/packages/core/src/mcp-config.ts)）与 `~/.neko/credentials.json`（[credentials.ts](file:///Users/kirineko/Github/neko-harness/packages/core/src/credentials.ts)）确立了成熟的宿主用户级配置热重载、独占锁原子写盘、敏感值隔离和 Web 双模式表单/JSON 配置范式。本设计的目标是在这一既有架构上以最小复杂度引入自定义与本地模型 Provider 接入（背景与目标见 `proposal.md`）。

## Goals / Non-Goals

**Goals:**

- 以 `~/.neko/providers.json` 为单一结构配置真相，支持热重载、原子写盘、校验与损坏容错；API Key 严格隔离在 `~/.neko/credentials.json`（`0600`）与可选 `apiKeyEnv` 环境变量中。
- 直接复用 `@earendil-works/pi-ai@1.8.0` 的 `createProvider`、`MutableModels.setProvider`/`deleteProvider` 及 4 个懒加载协议适配器，不裹上游代码、不引入新依赖。
- 解决本地 HTTP 推理服务（Ollama / LM Studio / llama.cpp / vLLM）接入的核心痛点：放行 `http://`、无密钥模式自动占位凭据、本地安全 `compat` 预设、一键模型探测。
- 在 Web `/settings` 提供极简、高交互性的管理体验：零额外侧栏菜单、预设驱动、表单内一体配 Key、原地拉取并勾选导入模型、高级项默认折叠。

**Non-Goals:**

- 不覆盖内置 33 个 provider 的 `baseUrl`、`headers` 或 `modelOverrides`。
- 不在 `providers.json` 支持明文 `apiKey` 或 `!command` 外部命令求值。
- 不接入 Azure、Bedrock、Vertex、Codex OAuth 等非通用 URL 协议，不扩展 Image / Classifier 非 Chat 模型类型。
- 不支持项目级 `<workspace>/providers.json`，不为移动端增加配置 UI 或升级移动 API 版本。

## Decisions

### 1. 纯类型/预设模块与配置 Schema 设计

新建浏览器安全纯模块 `packages/core/src/custom-providers.ts`（导出为 `@neko-harness/core/custom-providers`，供 core / gateway / web / tui 共用），集中定义：

- **支持协议**：`CUSTOM_PROVIDER_APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"] as const`。
- **数值上限（`CUSTOM_PROVIDER_LIMITS`）**：
  - 最多 32 个自定义 provider，每个最多 200 个模型；
  - `id`：`^[a-z0-9][a-z0-9._-]{0,63}$`，且禁止命中 `MODEL_PROVIDERS` 与 `SEARCH_CREDENTIAL_PROVIDERS`（含 `tavily`）；
  - `headers` 最多 20 项，`apiKeyEnv` 符合 `^[A-Za-z_][A-Za-z0-9_]{0,127}$`；
  - `discoverModels` 超时 `8_000 ms`，响应体上限 `4 MiB`，最多返回 `500` 条候选模型。
- **磁盘 JSON 结构（`~/.neko/providers.json`）**：

```json
{
  "providers": {
    "<id>": {
      "name": "Ollama (Local)",
      "api": "openai-completions",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "enabled": true,
      "auth": "none",
      "apiKeyEnv": "OPTIONAL_ENV_VAR",
      "authHeader": false,
      "headers": { "X-Custom": "${TOKEN}" },
      "compat": { "supportsStore": false, "maxTokensField": "max_tokens", "supportsReasoningEffort": false },
      "models": [
        {
          "id": "qwen2.5-coder:32b",
          "name": "Qwen 2.5 Coder 32B",
          "api": "openai-completions",
          "contextWindow": 32768,
          "maxTokens": 8192,
          "reasoning": false,
          "input": ["text"],
          "thinkingLevelMap": {},
          "samplingParams": {},
          "compat": {}
        }
      ]
    }
  }
}
```

- **显式拒绝明文密钥**：若条目包含 `apiKey` 字段，校验器直接报错并指引使用 UI 凭据保存或 `apiKeyEnv`。
- **模型字段缺省值**：`name` 默认等于 `id`、`contextWindow` 默认 `128000`、`maxTokens` 默认 `16384`、`reasoning` 默认 `false`、`input` 默认 `["text"]`、`cost` 默认全 `0`。
- **内置预设模板（纯前端/表单默认值，不绑定后端协议类型）**：
  - `ollama`：`openai-completions`、`http://127.0.0.1:11434/v1`、`auth: "none"`、本地安全 `compat`（`supportsStore: false`、`supportsReasoningEffort: false`、`maxTokensField: "max_tokens"`、`supportsStrictMode: false`）
  - `lmstudio`：`openai-completions`、`http://127.0.0.1:1234/v1`、`auth: "none"`、同上本地安全 `compat`
  - `llama-cpp`：`openai-completions`、`http://127.0.0.1:8080/v1`、`auth: "none"`、同上本地安全 `compat`
  - `vllm`：`openai-completions`、`http://127.0.0.1:8000/v1`、`auth: "none"`、`compat: { supportsStore: false, maxTokensField: "max_tokens" }`
  - `openai-compat`：`openai-completions`、`https://`、`auth: "api-key"`
  - `anthropic-compat`：`anthropic-messages`、`https://api.anthropic.com`、`auth: "api-key"`
  - `google-compat`：`google-generative-ai`、`https://generativelanguage.googleapis.com/v1beta`、`auth: "api-key"`

*备选方案*：将自定义 provider 存进 SQLite 根会话文档。未采纳，因为根文档随 `--storage-path` 变化，且不方便高级用户直接手写 `compat` / `samplingParams` 或与 `mcp.json` 保持一致的全局配置体验。

### 2. Pi Provider 构造、无密钥模式与请求头展开

`packages/core/src/custom-provider-manager.ts` 将每条有效配置转为 `pi-ai` 的 `Provider`：

- **协议分发**：使用 `createProvider({ ..., api: { "openai-completions": openAICompletionsApi(), "openai-responses": openAIResponsesApi(), "anthropic-messages": anthropicMessagesApi(), "google-generative-ai": googleGenerativeAIApi() } })`，从 `@earendil-works/pi-ai/api/*.lazy` 按需懒加载，避免启动开销并支持单模型覆盖 `api`。
- **鉴权解析（`auth.apiKey`）**：
  - `auth === "none"`：
    - `check()` 始终返回 `{ type: "api_key", source: "keyless" }`；
    - `resolve()` 读取用户可选保存的 Key（如有）或回落为占位字符串 `"local"`，再合并展开后的 `headers`，确保 `pi-ai` 四个适配器的非空 `apiKey` 断言全部放行。
  - `auth === "api-key"`：
    - 优先级为 `credentials.json` 保存值 > `apiKeyEnv` 环境变量（均空则返回 `undefined`）；
    - 若 `authHeader === true`，在 `resolve()` 返回的 `auth.headers` 中注入 `Authorization: Bearer <key>`（兼容部分要求 Bearer 的 Anthropic 代理）。
- **请求头 `${NAME}` 展开与脱敏**：
  - 复用 `expandRecordTemplates` 语义，磁盘保存原始模板，请求时按 `process.env` 展开；
  - 向前端返回快照时，与 MCP 保持一致，对敏感头名（`authorization` / `api-key` / `token` / `secret` / `cookie` / `key` 等）或非纯 `${ENV}` 值的敏感头做脱敏展示，同时保留原始 JSON 编辑时的显式替换语义或只读遮罩。

### 3. 配置文件热重载与生命周期管理

`packages/core/src/custom-provider-config.ts` 与 `mcp-config.ts` 共享 `packages/core/src/json-config-file.ts`（`WatchedJsonConfigFile`）提供的全部健壮性原语：

- 独占锁（`providers.json.lock`，30 秒过期回收）+ 临时文件 `fsync` + `renameWithRetry` 原子写盘；
- 监听 `~/.neko` 目录的 `fs.watch` + 250ms 防抖 + SHA-256 摘要自写抑制；
- 顶层 JSON 语法/结构损坏时保留内存中上一次有效列表，并在快照中通过 `configError` 暴露可读错误；单条目校验失败记录到 `entryErrors`，不拖垮其余有效 provider。
- **运行时同步**：`CustomProviderManager` 每次加载/变更后，对比前后 ID 集合：对已移除 ID 调用 `models.deleteProvider(id)`，对新增/变更 ID 调用 `models.setProvider(provider)`，触发 `runtime` 失效 `modelInfoCache` 并通知网关同时刷新 `customProvidersHub` 与 `credentialsHub`。
- **删除清理**：通过 `removeProvider(id)` 删除自定义 provider 时，先写盘更新 `providers.json`，再调用 `credentials.delete(id)` 清理其在 `credentials.json` 中的保存 Key（若存在）。

### 4. 模型探测（`discoverModels`）协议策略

`packages/core/src/custom-provider-discovery.ts` 提供无副作用探测函数：

| 协议 | 请求端点 | 鉴权方式 | 响应解析 |
|---|---|---|---|
| `openai-completions` / `openai-responses` | `GET <baseUrl>/models`（去掉尾部 `/` 后拼 `/models`） | 有 Key 时发 `Authorization: Bearer <key>` | 解析 `data[]`（兼容 `models[]`），提取 `id`、`name`；若存在 llama.cpp 的 `meta.n_ctx` 或 `context_length` 则作为建议 `contextWindow` |
| `anthropic-messages` | `GET <baseUrl>/v1/models`（若 `baseUrl` 已以 `/v1` 结尾则直接拼 `/models`） | `authHeader` 为真时发 `Authorization: Bearer <key>`，否则发 `x-api-key: <key>` + `anthropic-version: 2023-06-01` | 解析 `data[]`，提取 `id`、`display_name` |
| `google-generative-ai` | `GET <baseUrl>/models` | 有 Key 时发 `x-goog-api-key: <key>` | 解析 `models[]`，剥离 `models/` 前缀，提取 `displayName`、`inputTokenLimit`、`outputTokenLimit` |

- 探测支持传入表单尚未保存的 `apiKey`（优先于 `id` 对应的已保存 Key > `apiKeyEnv`），仅用于本次 `fetch`，绝不落盘、不写入错误消息或日志。
- 使用 `AbortSignal.timeout(8000)` + 响应流字节上限（`4 MiB`），最多返回 `500` 条去重排序后的候选模型，错误信息清晰区分网络不可达、超时、HTTP 401/403 鉴权失败、404 端点不支持列表等情况。

### 5. 运行时守卫与错误码扩展

在 [runtime.ts](file:///Users/kirineko/Github/neko-harness/packages/core/src/runtime.ts) 中扩展：

- `NekoModelInfo` 新增可选字段 `providerName?: string`（内置 provider 填目录名，自定义 provider 填配置 `name`），前后端模型选择器无需依赖静态表即可正确展示自定义名称。
- `guardProvider(ref)` 统一处理内置与自定义 provider（测试注入的非托管 faux provider 依然豁免）：
  1. 若 `ref.provider` 既非内置目录成员、也非当前已注册的自定义 provider（或为自定义 provider 但 `models.getModel(ref.provider, ref.modelId)` 不存在），抛 `PROVIDER_NOT_FOUND: <label> is no longer configured. Switch model in /model or Web settings.`；
  2. 若 provider 未启用，抛 `PROVIDER_DISABLED: ...`；
  3. 若需要凭据且 `!(await models.checkAuth(ref.provider))`，抛 `PROVIDER_KEY_REQUIRED: ...`。
- `credentialStatus()`、`saveCredential()`、`removeCredential()`、`setProviderEnabled()`、`setDefaultModel()` 均扩展支持已注册的自定义 provider（`setProviderEnabled` 对自定义 provider 写回 `providers.json` 的 `enabled` 字段；对 `auth: "none"` 的自定义 provider，`credentialStatus` 返回 `source: "keyless"`）。

### 6. 网关契约与协议版本

- `packages/core/src/application-version.ts`：`APPLICATION_PROTOCOL` 由 `14` 递增至 `15`。
- `packages/gateway/src/contract.ts`：
  - `modelInfo` 新增 `providerName: opt(text)`。
  - 新增服务器级契约 `NekoCustomProviders`（`remote("neko.custom-providers", { version: 1, ... })`）：
    - `state: { snapshot: CustomProvidersStateSchema }`（含 `revision`、`configPath`、`configError`、`entryErrors`、`rawJson`、`providers[]`）
    - `methods`：
      - `upsertProvider({ id, config, apiKey?, removeApiKey? }) -> CustomProvidersStateSchema`（支持一次调用原子保存结构配置并可选同时写入/删除 `credentials.json` 中的 Key，支撑 Web 表单「一体配 Key」的丝滑交互！）
      - `removeProvider({ id }) -> CustomProvidersStateSchema`
      - `setEnabled({ id, enabled }) -> CustomProvidersStateSchema`
      - `saveRawConfig({ rawJson }) -> CustomProvidersStateSchema`
      - `discoverModels({ id?, api, baseUrl, auth, apiKey?, apiKeyEnv?, authHeader?, headers? }) -> DiscoverModelsResultSchema`
    - 写操作的 `headers` 采用封闭键值对数组 `arr(obj({ key, value }))`（沿用 `NekoMcp` 解决 Chord 嵌套 record 校验限制的既有方案）。
  - `NekoCredentials` 同步支持已注册自定义 provider 的 `save` / `remove` / `setEnabled`，并在 `server-services.ts` 中由 `CustomProviderManager` 变化回调自动触发 `customProvidersHub` 与 `credentialsHub` 双刷新。

### 7. Web UI 交互性与简洁化架构设计

遵循「主路径三步完成、零侧栏膨胀、高级项渐进式展开」原则，具体界面组织如下：

```text
/settings (模型服务)
+-------------------------------------------------------------------+
| 模型服务                                           [已连接]        |
| [ 内置服务 (1/33) ]  [ 自定义服务 (2) ]                            |
+-------------------------------------------------------------------+
| (自定义服务视图 - 列表模式)                                        |
|  [+ 添加服务]                              [表单视图 | 原始 JSON]  |
|                                                                   |
|  +-------------------------------------------------------------+  |
|  | Ollama (Local)  [OpenAI 兼容]  [无需密钥]         [开关 ON] |  |
|  | http://127.0.0.1:11434/v1 · 3 个模型           [编辑] [删除] |  |
|  +-------------------------------------------------------------+  |
|  | Claude Proxy    [Anthropic]    [已保存 Key]       [开关 ON] |  |
|  | https://proxy.example.com · 2 个模型           [编辑] [删除] |  |
|  +-------------------------------------------------------------+  |
|                                                                   |
|  (若列表为空：直接显示 7 个一行/两行紧凑预设卡片，一点即建)        |
+-------------------------------------------------------------------+

新建 / 编辑弹窗 (Modal，支持 Escape 关闭，375px 响应式无溢出):
+-------------------------------------------------------------------+
| 添加自定义服务                                              [x]   |
| 1. 快速预设 (新建时显示，水平紧凑 pill):                           |
|    [Ollama] [LM Studio] [llama.cpp] [vLLM] [OpenAI] [Anthropic]   |
|                                                                   |
| 2. 连接与鉴权:                                                     |
|    名称 [Ollama (Local)    ]   ID [ollama          ] (自动生成)    |
|    协议 [OpenAI Chat ▾     ]   地址 [http://127.0.0.1:11434/v1  ] |
|    鉴权 (o) 无需密钥   ( ) API Key                                |
|    (选 API Key 时展开: 密码输入 [保存/替换 Key] + 状态徽章/移除)   |
|                                                                   |
| 3. 模型列表                            [拉取模型]  [+ 手动添加]    |
|    (点「拉取模型」后原地展开可搜索勾选区: 搜索框 + 全选 + 确认导入) |
|    - qwen2.5-coder:32b   [32K] [思考] [图片]                [x]   |
|    - deepseek-r1:14b     [64K] [思考] [图片]                [x]   |
|                                                                   |
| ▸ 高级选项 (默认折叠: 环境变量名 / Bearer 开关 / 自定义请求头 /     |
|             本地 compat 开关)                                      |
|                                                                   |
|                                          [取消]   [保存并启用]     |
+-------------------------------------------------------------------+
```

关键交互细节：
- **ID 自动推导**：新建时输入名称自动生成 slug ID（如输入 `My Ollama` → `my-ollama`），用户手动改过 ID 后停止自动覆盖，编辑已有服务时 ID 锁定只读以防误改会话引用。
- **表单内一体保存 Key**：经 `upsertProvider({ id, config, apiKey })` 一次提交，新建需密钥服务时不必「先保存配置 → 再点进卡片配 Key」，保存成功后立刻清空密码框且不回填。
- **模型拉取即连通性验证**：点击「拉取模型」按钮原地切换加载态；失败时直接展示具体原因（如 `无法连接到 http://127.0.0.1:11434/v1，请确认服务已启动` 或 `HTTP 401 鉴权失败`）；成功时原地展开可搜索的多选清单（已添加的模型自动标为已选/已有，勾选后一键合并入下方模型行，并带入探测到的 `contextWindow`）。
- **模型行极简设计**：默认单行/紧凑双行呈现（模型 ID、可选显示名、上下文窗口数值、思考开关 pill、图片开关 pill、删除按钮），把 `maxTokens` 等次要字段给合理默认值并收在按需展开或 JSON 编辑中，避免表单变成密密麻麻的表格。
- **双模式编辑**：列表右上角提供「表单 / 原始 JSON」切换（复用 MCP 设置页成熟模式），JSON 模式直接编辑 `~/.neko/providers.json`（已脱敏展示/校验保存），满足需要编写完整 `compat` / `samplingParams` / `thinkingLevelMap` 的高级用户。
- **模型选择器与发送拦截**：`packages/web/src/client/lib/providers.ts` 改为优先取 `model.providerName` / 自定义 provider 快照名，并将 `providerIssue` 扩展支持自定义 provider 的 `disabled` / `missing-key` / `missing-provider` 状态（直达 `/settings#credential-<id>` 或打开模型选择器）。

### 8. TUI 轻量集成

- `packages/tui/src/provider-ui.ts`：模型列表 `providerName()` 优先使用 `model.providerName`，分组排序把自定义 provider 排在内置目录之后按名称排序；`isProviderRejection()` 新增识别 `PROVIDER_NOT_FOUND:` 前缀，保留草稿并提示执行 `/model`。
- `packages/tui/src/tui.ts`：连接网关后订阅 `neko.custom-providers` 快照；`/login` 列表在「Model providers」与「Web search」之间增加「Custom providers」分组，支持 `Space` 切换启用、`Enter` 对 `api-key` 模式配置/移除 Key（对 `none` 模式提示无需密钥），并在底部提示可通过 Web `/settings` 或 `~/.neko/providers.json` 增删服务。

## Risks / Trade-offs

- **[Risk] 未知本地推理引擎拒绝 OpenAI 扩展参数（如 `store`、`max_completion_tokens`、`reasoning_effort`）** → Mitigation：本地预设（Ollama / LM Studio / llama.cpp / vLLM）默认预填经 Pi 验证的保守 `compat` 字段，并在高级选项与原始 JSON 中开放完整 `compat` 覆盖。
- **[Risk] 表单探测 `discoverModels` 传递未保存 Key 存在泄露风险** → Mitigation：探测接口不落盘、不广播快照、不在错误消息中回显 Key 或敏感请求头，前端关闭或保存表单时立即清空密钥输入状态。
- **[Risk] 某些兼容服务不提供 `/models` 端点或返回非标准结构** → Mitigation：`discoverModels` 只是辅助入口而非强制前置条件，探测失败时返回清晰提示并引导点击「手动添加」直接输入模型 ID。
- **[Risk] 用户在原始 JSON 或外部编辑器中误删正在使用的自定义 provider** → Mitigation：历史会话读取与导出不依赖实时模型注册表；发新消息时由 `guardProvider` 明确返回 `PROVIDER_NOT_FOUND`，前端保留草稿并引导改选模型。
- **[Risk] 应用协议从 14 升至 15 导致旧客户端与新网关不兼容** → Mitigation：沿用仓库既有版本门禁约定，握手期明确拒绝并提示重启/升级，不维护双协议兼容分支。

## Migration Plan

- **零数据迁移**：未创建 `~/.neko/providers.json` 的现有用户启动行为、内置 33 个 provider 目录与 `credentials.json` 完全不受影响。
- **协议升级**：按既有惯例同步升级 `APPLICATION_PROTOCOL`（`14 -> 15`），gateway、web、tui 随同一发布版本更新。
- **回滚**：移除新增的自定义 provider 配置模块与契约并将 `APPLICATION_PROTOCOL` 恢复为 `14` 即可；用户磁盘上的 `~/.neko/providers.json` 会被旧版本忽略，不影响已有会话数据。
