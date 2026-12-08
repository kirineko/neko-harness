# Proposal

## Why

在 Web 端「添加 / 编辑自定义服务」表单中，切换「API 协议」下拉框目前不会联动调整 `Base URL` 或占位提示，也没有展示协议实际拼接后的请求地址。用户从某个预设或云端地址切换协议时（例如从 `openai-completions` 切到 `openai-responses`、`anthropic-messages` 或 `google-generative-ai`），既感受不到协议切换的即时反馈，也容易因 `/v1`（Anthropic SDK 会额外拼接 `/v1/messages` 导致 `/v1/v1/messages` 404）或缺少 `/v1beta`（Gemini 协议要求）而配置出错。

## What Changes

- 在 `@neko-harness/core/custom-providers` 新增浏览器安全纯函数，统一提供：
  - 各 API 协议对应的 `Base URL` 占位提示示例（`customProviderBaseUrlPlaceholder`）
  - 切换 API 协议时的智能 `Base URL` 适配（`adaptCustomProviderBaseUrlForApi`）：空值保持为空；云端预设默认地址直接替换为目标协议的云端默认地址；本地或自建域名保留 `scheme://host:port` 与自定义子路径，仅在路径属于标准版本后缀（空、`/`、`/v1`、`/v1beta`）时按目标协议约定调整后缀（`openai-*` 用 `/v1`、`anthropic-messages` 去掉 `/v1` 或 `/v1beta`、`google-generative-ai` 用 `/v1beta`）
  - 基于当前协议与 `Base URL` 计算实际发起对话请求的端点预览（`previewCustomProviderEndpoint`）
- 在 Web 自定义服务弹窗（`CustomProviderModal`）中接入上述能力：
  - 切换「API 协议」时智能适配 `baseUrl`（仅在地址合法或匹配云端默认时调整，不破坏用户自定义 host 或自定义子路径），并在协议不再匹配当前选中预设时取消旧预设高亮
  - `Base URL` 输入框的 `placeholder` 随当前选中协议动态切换
  - 在 `Base URL` 输入区下方展示一行实时「请求端点预览」（如 `POST http://127.0.0.1:1234/v1/responses`、`POST http://127.0.0.1:1234/v1/messages`），让用户直观确认最终请求路径并及时发现双 `/v1` 等问题
- 补充中英文 i18n 文案以及 core 纯函数单测与 Web 弹窗交互测试。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `web-ui`: 扩展「Web 自定义模型服务表单与模型拉取」需求，增加切换 API 协议时的 `Base URL` 智能路径/默认地址联动、按协议动态切换占位提示以及实时请求端点预览。

## Impact

- **Core 纯模块**：`packages/core/src/custom-providers.ts` 与 `packages/core/test/custom-providers.test.ts`（无运行时/存储/协议变更，浏览器安全导出）。
- **Web 前端**：`packages/web/src/client/components/custom-providers-panel.tsx`、`packages/web/src/client/lib/i18n/zh.ts`、`packages/web/src/client/lib/i18n/en.ts`、`packages/web/test/custom-providers-ui.test.tsx`。
- **兼容性**：不改变 `~/.neko/providers.json` 格式、不改变网关应用协议版本（保持 v15）、不影响已有已保存配置与 TUI/移动端。
