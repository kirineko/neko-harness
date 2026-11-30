# Proposal

## Why

模型在解释架构、数据流、状态机或神经网络拓扑时常输出 `mermaid` 代码块，但 Web 端目前仅将其当作普通纯文本代码块展示，用户无法直观阅读图形，也难以查看节点和连线密集的复杂图表。

## What Changes

- Web 的 Markdown 渲染支持将 ` ```mermaid ` 围栏代码块渲染为内联 SVG 图表，自动覆盖聊天消息（含流式输出）、Plan 卡片与技能详情预览等所有复用 `<Markdown />` 的位置。
- 使用官方 `mermaid` 引擎并按需动态懒加载，离线由本地静态资源托管；无外部 CDN 依赖，不含 Mermaid 图表的页面首屏零额外加载开销。
- 图表渲染严格遵循双层安全消毒（Mermaid `securityLevel: "strict"` + 输出 SVG 经 `DOMPurify` 消毒），不执行模型输出中的脚本、事件属性或危险链接。
- 随 Web 三套主题（`sakura` / `light` / `dark`）自动同步图表配色并在切换主题时重绘，避免与页面割裂，保持文字与节点底色可读性。
- 内联卡片提供「图表 / 源码」切换、复制源码与「放大预览」操作；放大预览以弹窗画布呈现，支持缩放（按钮与滚轮）、拖拽平移、复位与下载 SVG。
- 完善的流式与降级体验：流式输出中未闭合的 `mermaid` 围栏保持代码块形态不报错、不闪烁，围栏闭合后即渲染；语法错误、源码超长或渲染引擎加载失败时降级展示源码并给出清晰原因（加载失败可重试），不影响消息其余部分。
- 补齐中英双语 i18n 文案与单元测试（Markdown 分段与流式闭合判定、SVG 消毒、组件交互、降级与主题重绘）。

不做：工作区文件查看器（`FileViewer`）的 `.mmd`/`.md` 图形预览、HTML/Markdown/JSON 会话导出内嵌 Mermaid SVG（保持既有零脚本导出规范）、普通代码块工具栏改造、TUI 与移动端改动、应用协议或 gateway 变更。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `web-ui`: 新增「Mermaid 图表渲染」「Mermaid 图表交互与放大预览」「Mermaid 流式与异常降级」要求，明确 Markdown 中 `mermaid` 代码块的渲染、消毒、三套主题适配、卡片/弹窗交互以及流式与失败降级行为。

## Impact

- 依赖：`packages/web/package.json` 新增 `mermaid`（由 Vite 构建为懒加载静态 chunk，随 `dist/client` 发布，不增加根包 Node 运行时依赖）。
- 代码：`packages/web/src/client/lib/mermaid.ts`（懒加载、串行队列、LRU 缓存、三套主题变量、SVG 消毒）、`packages/web/src/client/lib/markdown-html.ts`（分段解析与未闭合围栏判定、嵌套占位符支持）、`packages/web/src/client/components/mermaid-block.tsx`（内联卡片与缩放平移弹窗）、`packages/web/src/client/components/markdown.tsx`、`packages/web/src/client/components/message-list.tsx`（向 `<Markdown />` 透传 `streaming`）、`packages/web/src/client/components/primitives.tsx`（宽画布 Modal 支持及图标）、`packages/web/src/client/styles.css`、`packages/web/src/client/lib/i18n/{zh,en}.ts`。
- 测试：新增 Mermaid 解析/消毒/主题映射单测与 `<MermaidBlock />` / `<Markdown />` 组件交互测试；保持既有 `math.test.ts`、`message-overflow.test.tsx`、`i18n-*.test.ts` 与 `theme-contrast.test.ts` 全量通过。
- 协议与其它端：无 gateway、core、应用协议、TUI 或移动端变更。
