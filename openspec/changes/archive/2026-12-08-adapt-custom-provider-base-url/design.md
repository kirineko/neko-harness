# Design

## Context

当前 `CustomProviderModal`（[custom-providers-panel.tsx](file:///Users/kirineko/Github/neko-harness/packages/web/src/client/components/custom-providers-panel.tsx)）在切换「API 协议」`<select>` 时仅调用 `invalidateDiscovery()` 与 `setApi(next)`，未联动 `baseUrl` 或 `placeholder`，也没有提示运行时实际请求的完整路径（动机见 `proposal.md`）。

另一方面，`@earendil-works/pi-ai` 1.8.0 的四个懒加载适配器对 `baseUrl` 的拼接约定各不相同：
- `openai-completions`：基于 `baseUrl` 发送 `POST {baseUrl}/chat/completions`（标准 `baseUrl` 含 `/v1`）
- `openai-responses`：基于 `baseUrl` 发送 `POST {baseUrl}/responses`（标准 `baseUrl` 同含 `/v1`）
- `anthropic-messages`：透传给 Anthropic SDK，SDK 固定拼接 `/v1/messages`（标准 `baseUrl` **不含** `/v1`，若带 `/v1` 会发出 `/v1/v1/messages`）
- `google-generative-ai`：Pi 显式传 `apiVersion: ""`，直接基于 `baseUrl` 拼 `/models/{model}:streamGenerateContent`（标准 `baseUrl` 需含 `/v1beta`）

## Goals / Non-Goals

**Goals:**
- 在 `@neko-harness/core/custom-providers` 沉淀可单测、浏览器安全的纯函数，统一定义 4 种协议的默认占位提示、切换协议时的 `baseUrl` 适配规则与实际请求端点预览。
- Web 表单切换 API 协议时立即呈现清晰反馈：保留本地主机与自定义子路径、规避 Anthropic 双 `/v1` 与 Gemini 缺 `/v1beta` 错误，并通过单行端点预览直观展示协议切换效果。
- 保持 375px–1440px 响应式布局不溢出、不破坏键盘焦点与无障碍语义。

**Non-Goals:**
- 不修改运行时对 `baseUrl` 的请求拼接逻辑或 `providers.json` 校验规则（用户显式保存的地址仍原样生效）。
- 不修改「拉取模型」探测 URL 构造规则（`buildDiscoveryUrl` 保持现有行为）。
- 不新增网关 RPC 方法，不提升应用协议版本。

## Decisions

### 1. 纯函数放在 `packages/core/src/custom-providers.ts`
- **选择**：在 `@neko-harness/core/custom-providers` 新增三个导出函数：
  1. `customProviderBaseUrlPlaceholder(api: CustomProviderApi): string`
     - `openai-completions` → `"http://127.0.0.1:11434/v1"`
     - `openai-responses` → `"https://api.openai.com/v1"`
     - `anthropic-messages` → `"https://api.anthropic.com"`
     - `google-generative-ai` → `"https://generativelanguage.googleapis.com/v1beta"`
  2. `adaptCustomProviderBaseUrlForApi(currentUrl: string, nextApi: CustomProviderApi): string`
     - 先 `trim()`；若为空字符串，原样返回 `currentUrl`（只换 placeholder，不往空白框强塞示例地址）。
     - 识别「云端默认地址集合」（去掉尾部 `/` 后比较，与 `CUSTOM_PROVIDER_PRESETS` 共享单一常量源）：
       - 真实云端地址：`https://api.openai.com/v1`、`https://api.anthropic.com`、`https://generativelanguage.googleapis.com/v1beta`；命中时切换为目标协议对应的真实官方地址（`openai-completions` 与 `openai-responses` 均为 `https://api.openai.com/v1`，绝不把真实地址改写为占位域名 `api.example.com`）。
       - OpenAI 兼容预设占位地址 `https://api.example.com/v1`：在 `openai-completions` 与 `openai-responses` 之间切换时原样保留，切至 Anthropic 或 Gemini 时替换为其官方默认地址。
     - 否则用 `new URL(trimmed)` 解析；解析失败、协议非 `http:`/`https:`、含 query/hash 时原样返回 `currentUrl`（不破坏用户输入中的草稿）。
     - 规范化 `pathname`（去掉尾部 `/` 后）：仅当 `pathname` 属于标准版本后缀集合 `""`、`"/v1"`、`"/v1beta"` 时改写后缀：
       - `openai-completions` / `openai-responses` → `${origin}/v1`
       - `anthropic-messages` → `${origin}`
       - `google-generative-ai` → `${origin}/v1beta`
     - 若 `pathname` 为其他自定义子路径（如 `/api/paas/v4`、`/openai/v1`、`/anthropic`），原样返回 `currentUrl`，绝不破坏用户自建路由。
  3. `previewCustomProviderEndpoint(api: CustomProviderApi, baseUrl: string): string | null`
     - `validateCustomProviderBaseUrl(baseUrl)` 不为 `null` 时返回 `null`（输入非法或空白时不渲染错误预览）。
     - 去掉 `baseUrl` 尾部 `/` 后按 Pi SDK 实际路径拼接：
       - `openai-completions` → `POST ${base}/chat/completions`
       - `openai-responses` → `POST ${base}/responses`
       - `anthropic-messages` → `POST ${base}/v1/messages`
       - `google-generative-ai` → `POST ${base}/models/{model}:streamGenerateContent`
- **理由**：与 `CUSTOM_PROVIDER_PRESETS`、`validateCustomProviderBaseUrl` 同处单一纯模块，前端零重复逻辑且可由 `packages/core/test/custom-providers.test.ts` 完整覆盖所有边界。
- **替代方案**：把逻辑写在 React 组件内 → 难以复用与独立单测，且与 `CUSTOM_PROVIDER_PRESETS` 容易漂移。

### 2. 弹窗交互与预设高亮状态
- **选择**：
  - `api` 下拉 `onChange` 依次执行：`invalidateDiscovery()`、`setApi(nextApi)`、`setBaseUrl((prev) => adaptCustomProviderBaseUrlForApi(prev, nextApi))`；若当前 `activePreset` 对应预设的 `api !== nextApi`，清除 `activePreset` 高亮（保留 `name` / `id` / `auth` 与主机地址，避免高亮已偏离的预设标签误导用户）。
  - 请求端点预览放在 2 列主字段网格下方的单行弱化提示条（或 `Base URL` 字段下方，`truncate` + `title` 完整展示），使用 `font-mono text-[11px] text-ink-500`；当 `urlError` 存在时优先展示校验错误，避免两条信息堆叠。
- **理由**：在 `640px` 宽的 2 列网格里，完整端点 URL（如 `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent`）较长，如果强塞在窄单列里会严重截断；放在 `Base URL` 输入框下方用 `break-all` 或占满 2 列 `sm:col-span-2` 的紧凑单行可完整展示，且视觉干净。
  - 具体选择：放在 2 列网格内紧跟其后的 `sm:col-span-2 -mt-2` 紧凑提示行（仅当 `endpointPreview && !urlError` 时渲染），既紧贴 `API 协议` 与 `接口地址` 两个联动字段，又有整行宽度完整展示 URL，且不撑开表单高度。

## Risks / Trade-offs

- **[Risk] 用户使用非标中转（如把 Anthropic 代理直接挂在 `/v1` 下且后端不认 `/v1/messages`）** → 仅在用户主动切换协议下拉框时触发一次适配；用户仍可随时手动改回任意地址，且端点预览会如实展示结果，保存时不做强制改写。
- **[Risk] 编辑已有自定义服务时切协议误改原地址** → 同理仅改写标准后缀（空/`/v1`/`/v1beta`），自定义路径与域名原样保留，且需点击「保存」才会落盘，按取消/Esc 不影响原配置。
