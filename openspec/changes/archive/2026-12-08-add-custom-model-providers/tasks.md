# Tasks

## 1. Core 自定义 Provider 纯模块与配置持久化

- [x] 1.1 新增浏览器安全纯模块 `packages/core/src/custom-providers.ts` 并在 `packages/core/package.json` 导出 `./custom-providers` 子路径（定义 4 种协议 `CUSTOM_PROVIDER_APIS`、`CUSTOM_PROVIDER_LIMITS`、本地/代理预设 `CUSTOM_PROVIDER_PRESETS`、ID slug 与内置冲突校验、明文 `apiKey` 拒绝规则及敏感请求头判定与脱敏函数），编写单测覆盖全部校验与预设规则并通过 `pnpm test packages/core`
- [x] 1.2 实现 `packages/core/src/custom-provider-config.ts`（`~/.neko/providers.json` 加载、独占锁与 `renameWithRetry` 原子写盘、`${NAME}` 请求头展开与磁盘模板保留、目录级 `fs.watch` 250ms 防抖热重载与 SHA-256 自写抑制、顶层损坏保留上次有效配置），编写单测验证原子写盘、损坏容错与热重载并通过 `pnpm test packages/core`

## 2. Core 模型探测、Provider 构造与 Runtime 集成

- [x] 2.1 实现 `packages/core/src/custom-provider-discovery.ts`（按协议构造探测端点请求 `openai-completions`/`openai-responses` `/models`、`anthropic-messages` `/v1/models`、`google-generative-ai` `/models`，支持 8s 超时、`4 MiB` 响应上限与 500 条结果截断、提取 llama.cpp `meta.n_ctx`/`context_length` 及 Google token 限制、临时 Key 不落盘不入错），使用本地 mock HTTP server 编写单测验证 4 种协议与超时/鉴权失败分支并通过 `pnpm test packages/core`
- [x] 2.2 实现 `packages/core/src/custom-provider-manager.ts`（将配置组装为 `pi-ai` `createProvider` + 4 种 `.lazy` 协议分发，实现 `auth: "none"` 自动回落 `"local"` 占位凭据与 `auth: "api-key"` 凭据/`apiKeyEnv`/`authHeader` 解析、删除 provider 同步清理 `credentials.json`），编写单测覆盖流式分发、无密钥模式、Bearer 认证头与删除清 Key 并通过 `pnpm test packages/core`
- [x] 2.3 在 `packages/core/src/runtime.ts`、`packages/core/src/index.ts` 与 `packages/core/src/application-version.ts` 集成 `CustomProviderManager`（动态调用 `models.setProvider`/`deleteProvider` 并失效 `modelInfoCache`、`NekoModelInfo` 增加 `providerName`、`guardProvider` 增加 `PROVIDER_NOT_FOUND` 与自定义 provider 启停/缺 Key 校验、扩展 `credentialStatus`/`saveCredential`/`removeCredential`/`setProviderEnabled`/`setDefaultModel` 及 `runtime.close()` 清理，递增 `APPLICATION_PROTOCOL` 14 → 15），补充 runtime 集成测试覆盖热更新、默认模型、子 Agent、自动压缩窗口与删除后历史可读/发送拦截并通过 `pnpm test packages/core`
- [x] 2.4 更新 `packages/core/src/i18n/` 受保护术语/文案表并同步 `AGENTS.md` 中的模型 provider 与协议版本说明，运行 `pnpm test packages/core` 验证无回归

## 3. Gateway 契约与服务接线

- [x] 3.1 在 `packages/gateway/src/contract.ts` 新增服务器级 `NekoCustomProviders` 契约（快照状态及 `upsertProvider` / `removeProvider` / `setEnabled` / `saveRawConfig` / `discoverModels` 方法，写操作 `headers` 用封闭键值对数组）并在 `modelInfo` 补充可选 `providerName`，验证 `packages/gateway` 类型检查通过
- [x] 3.2 在 `packages/gateway/src/server-services.ts`、`packages/gateway/src/gateway.ts` 与 `packages/gateway/src/client-session.ts` 接入 `NekoCustomProviders` 服务与客户端订阅，扩展 `NekoCredentials` 支持自定义 provider 存取与启停，确保自定义 provider 变更同步刷新 `customProvidersHub` 与 `credentialsHub` 且响应/广播零密钥泄露，编写网关测试验证双端广播、原子一体配 Key、模型探测、协议版本 15 校验与 `PROVIDER_NOT_FOUND` 透传并通过 `pnpm test packages/gateway`

## 4. Web UI 交互与简洁化实现

- [x] 4.1 更新 Web 网关连接与状态管理（`packages/web/src/client/lib/gateway.ts`、`store.ts`、`bootstrap.ts`、`providers.ts`），接入 `customProviders` 状态订阅与全部 CRUD/探测动作，确保自定义 provider 变更后自动重拉 `models.list`；更新 `providerName` / `groupModels` / `providerIssue` 支持自定义显示名、无密钥可用状态与已删除 provider 提示，补充 `providers.test.ts` 单测并通过 `pnpm test packages/web`
- [x] 4.2 重构 `packages/web/src/client/pages/settings-page.tsx` 并新增简洁的自定义服务列表与表单组件（在现有 `/settings` 顶部提供「内置服务 / 自定义服务」轻量分段切换、保留 `#credential-<id>` 锚点直达自定义项；实现紧凑卡片列表、空状态 7 项常用预设入口、3 步极简新建/编辑弹窗：自动 slug ID、表单内一体配 Key/移除 Key、原地「拉取模型」连通验证与可搜索批量勾选导入、行内快速手填模型、默认折叠高级选项与「表单 / 原始 JSON」双模式编辑），更新中英文 i18n（`packages/web/src/client/lib/i18n/`），编写组件与交互测试覆盖预设填充、一体配 Key、拉取导入、折叠高级项、JSON 模式与 375px/1440px 可访问性并通过 `pnpm test packages/web`
- [x] 4.3 更新聊天区模型选择器与发送拦截引导（`packages/web/src/client/components/model-picker.tsx`、`composer.tsx`），按自定义显示名分组展示自定义模型、支持设为默认、为缺 Key/禁用提供 `#credential-<id>` 直达链接并为 `PROVIDER_NOT_FOUND` 提供切换模型引导，补充组件测试并通过 `pnpm test packages/web`

## 5. TUI 轻量集成与用户文档

- [x] 5.1 更新 `packages/tui/src/provider-ui.ts`、`packages/tui/src/tui.ts` 与 TUI 中英文 i18n（订阅 `neko.custom-providers`、`/login` 新增「Custom providers」分组支持 Space 启停与 Enter 管理需密钥项/提示无密钥项、`/model` 使用自定义显示名分组并支持设为默认、`isProviderRejection` 识别 `PROVIDER_NOT_FOUND:` 保留草稿并引导 `/model`），编写 TUI 测试覆盖 `/login`、`/model` 与删除拦截并通过 `pnpm test packages/tui`
- [x] 5.2 更新中英文 README（`README.md`、`docs/README.zh-CN.md`）补充自定义模型服务与本地 HTTP 模型（Ollama / LM Studio / llama.cpp / vLLM）的配置说明，检查中英文文档语言边界一致

## 6. 全量验证

- [x] 6.1 运行 `pnpm build`、`pnpm check` 与 `pnpm test`（若遇并行抖动则复测 `pnpm test:serial`），确认全部 workspace 包构建、Biome/类型检查与全量测试通过

## Workflow follow-up

- 实现并评审完成后，执行 `/openspec-archive-change` 归档变更并将 delta spec 同步至主规格。
