# Design

## Context

动机与范围见 `proposal.md`，行为契约见 `specs/web-ui/spec.md`。

当前 Web 端 Markdown 渲染完全是同步字符串管线：
- `packages/web/src/client/lib/markdown-html.ts`：`marked`（含 `math.ts` 的 KaTeX 扩展与 `highlight.js/lib/core` 自定义代码块渲染）生成 HTML 后经 `DOMPurify.sanitize` 消毒并回填公式。
- `packages/web/src/client/components/markdown.tsx`：单一 `<div className="md" dangerouslySetInnerHTML={{ __html: html }} />`，由 `message-list.tsx`（已提交消息与 `StreamingRow`）、`plan-card.tsx`、`plan-row.tsx`、`skills-page.tsx`、`appearance-panel.tsx` 共用。
- 主题：`lib/appearance.ts` 维护三套主题（`sakura` / `light` / `dark`），色板集中在 `styles.css`，并由 `test/theme-contrast.test.ts` 守护 WCAG AA 对比度。
- 构建与托管：Web 客户端经 Vite 打包到 `packages/web/dist/client`，发布时由 `scripts/build-release.ts` 复制到 `dist/client` 并由本地 HTTP 服务器静态托管，不依赖外部 CDN。
- 国际化与测试：`test/i18n-no-hardcoded.test.ts` 禁止在 `lib/i18n/` 之外写入中文硬编码字面量；`test/i18n-dictionary.test.ts` 校验中英键一致与英文风格；`vitest` 运行在 `jsdom`（无真实浏览器 SVG `getBBox()` 布局引擎）。

## Goals / Non-Goals

**Goals:**
- 在不破坏现有 Markdown、公式（KaTeX）、代码高亮、安全消毒与防溢出约束的前提下，为 `<Markdown />` 接入异步、带交互状态的 Mermaid 图表渲染。
- 首屏零额外体积开销（动态懒加载 `mermaid`），离线本地托管可用。
- 流式输出期间无报错闪烁，围栏闭合后立即渲染且后续流式输出不重置已渲染图表的组件状态。
- 三套主题配色与站内 design tokens 视觉统一，切换主题即时重绘。
- 复杂图表可通过内联卡片与宽画布弹窗顺畅缩放、平移、查看源码、复制与下载 SVG。

**Non-Goals:**
- 不改造非 Mermaid 代码块的渲染结构与交互。
- 不替换 `marked` + `DOMPurify` 整体架构（避免影响既有 `math.ts` 与 `message-overflow.test.tsx`）。
- 不改动 `packages/core` 的会话导出（保持 HTML 导出零脚本、离线单文件规范）。
- 不为工作区 `FileViewer` 新增 `.mmd` / `.md` 渲染视图。

## Decisions

### D1. 引擎选择与打包：官方 `mermaid` + 动态 `import("mermaid")` 懒加载
- **决定**：在 `packages/web/package.json` 的 `dependencies` 中引入官方 `mermaid`（与 `katex` / `highlight.js` 同级，Vite 打包进 `dist/client`，不进入根 `package.json` 的 Node 运行时依赖），仅在 `lib/mermaid.ts` 内通过 `import("mermaid")` 按需懒加载并缓存模块 Promise。
- **理由**：LLM 输出图种不可控（`flowchart` / `sequence` / `class` / `state` / `er` / `gantt` / `pie` / `mindmap` / `timeline` / `xychart` 等），官方 `mermaid` 图种覆盖最全；Vite 自动代码分割使不含 Mermaid 图表的页面完全不下载/解析该 chunk；静态托管完全离线可用。
- **替代方案**：
  - 轻量替代库（如 `beautiful-mermaid`）：体积更小，但仅覆盖约 5 种图表，遇到甘特图、思维导图等会退化为源码。
  - 外链 CDN 加载：违反本地静态托管与离线可用原则，拒绝。

### D2. Markdown 分段架构：顶层分段 + 嵌套块 Portal 兜底
- **决定**：保留 `renderMarkdownHtml(text)` 现有签名与行为（确保 `test/math.test.ts` 等调用方零破坏），新增分段解析函数（例如 `parseMarkdownSegments(text, { streaming })`）：
  1. 用 `marked.lexer(text)` 遍历顶层 token：将连续非 Mermaid token 合并为 `html` 段（仍交由现有 `marked.parser` + `mathSink` + `DOMPurify` 渲染），将顶层 `code` 且 `lang` 忽略大小写为 `mermaid` 的 token 拆为独立的 `mermaid` React 段（携带 `code`、`closed`、位置键）。
  2. 处理嵌套场景（如列表项或引用块内的 ` ```mermaid `）：在自定义 `renderer.code` 中遇到闭合的嵌套 Mermaid 块时，输出带随机 nonce 的占位节点 `<div data-mermaid-slot="${nonce}:${idx}"></div>` 并收集源码，由 `<Markdown />` 在 DOM 挂载后通过 `createPortal` 将 `<MermaidBlock />` 渲染入槽位。
- **理由**：
  - 99% 的 Mermaid 图表位于顶层；顶层分段让 `<MermaidBlock />` 成为独立 React 子节点，后续流式追加段落时 React 仅更新末尾 `html` 段，已闭合的 `<MermaidBlock />` 不会卸载重建，用户的「源码视图 / 放大弹窗」状态完全保留。
  - 嵌套 Portal 兜底保证列表、引用块里的 Mermaid 同样能正确渲染，不会出现截断 HTML 标签的问题。
- **替代方案**：
  - 全部走 `innerHTML` + `createPortal`：流式更新时整个 `.md` 的 `innerHTML` 每次都会被替换，导致所有已渲染图表的挂载点频繁销毁重建。
  - 换用 `react-markdown`：改动面过大，且需要重写现有的 `math.ts`（含 `\(..\)` / `\[..\]` 与美元货币保护规则）及 `DOMPurify` 消毒管线。

### D3. 流式未闭合围栏判定
- **决定**：`<Markdown />` 新增可选 prop `streaming?: boolean`（默认 `false`），`message-list.tsx` 的 `StreamingRow` 传入 `streaming={true}`。
  - 通过检查 `marked` `code` token 的 `raw` 原文判断围栏是否闭合（`isClosedFence(raw)`：提取开头 0–3 空格 + ≥3 个 `` ` `` 或 `~`，校验末尾是否以换行 + 0–3 空格 + 同字符且长度 ≥ 开头长度的闭合围栏结束）。
  - `streaming === true` 且 `!closed`：渲染为代码块形态，顶部附轻量「正在生成图表…」状态条，不触发 Mermaid 渲染。
  - `closed === true` 或 `streaming === false`：触发 Mermaid 渲染；若流式结束后围栏仍未闭合（模型输出截断），则按最终态尝试渲染，语法不合法时优雅降级为源码 + 错误提示。
- **理由**：流式过程中避免逐 token 调用 `mermaid.render()` 引发大量语法报错与布局抖动，同时支持单条消息中前段图表闭合后立即展示，不必等整轮回答结束。

### D4. 渲染引擎管理：串行队列 + LRU 缓存 + 防泄漏清理
- **决定**：在 `packages/web/src/client/lib/mermaid.ts` 中集中管理 Mermaid 渲染：
  - **长度上限**：定义 `MERMAID_MAX_CHARS = 50_000`，超长源码直接返回 `too-large` 降级结果，防止超大文本阻塞浏览器主线程。
  - **LRU 缓存**：按 `${theme}:${source}` 缓存最多 100 条已消毒的 SVG 字符串，命中时同步/零开销返回（切回会话、重新渲染、打开放大弹窗无需重排）。
  - **串行队列**：使用模块级 Promise 链串行执行 `mermaid.initialize(configForTheme)` + `mermaid.render(uniqueId, source)`，避免并发渲染不同主题或多次调用时全局状态相互污染。
  - **防残留清理**：初始化时开启 `suppressErrorRendering: true`，并在 `finally` / `catch` 中清理 Mermaid 可能创建的临时容器（如 `#d<id>` / `#<id>`），避免 `document.body` 泄漏孤儿错误节点。
  - **错误分类**：区分 `load-error`（动态 chunk 加载失败，UI 提供重试按钮并清空失败的模块 Promise 以便重载）与 `syntax-error`（Mermaid 解析失败，展示精简后的错误摘要与源码）。

### D5. 双层安全消毒与中文标签兼容
- **决定**：
  1. Mermaid 侧配置 `startOnLoad: false`、`securityLevel: "strict"`、`htmlLabels: true`、`flowchart: { htmlLabels: true }`。`strict` 模式会禁用 `click` 脚本回调并对标签中的危险 HTML 转义。
  2. 输出 SVG 经独立纯函数 `sanitizeMermaidSvg(svg)` 使用 `DOMPurify.sanitize` 二次消毒：
     - 启用 `USE_PROFILES: { svg: true, svgFilters: true, html: true }` 并允许 `ADD_TAGS: ["foreignObject", "style"]`（Mermaid v11 节点/连线样式写在 SVG 内部作用域 `<style>` 中，且中文/换行标签依赖 `<foreignObject>`）。
     - 显式禁用危险标签与属性：`FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "input", "textarea", "audio", "video"]`，`FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus", "onblur", "xlink:href"]`（或通过 DOMPurify hook 过滤掉 `href` / `xlink:href` 中非 `#` 内部引用的危险协议如 `javascript:` / `data:`，仅保留 SVG 内部 `url(#...)` 与 `#id` 引用）。
     - 消毒后从 SVG 清理 `<style>` 中可能的 `@import` / `url(http...)` 外部资源引用，确保离线无外链请求。
- **理由**：`htmlLabels: true` 对中文字体宽度测算和折行明显优于 `htmlLabels: false`（纯 SVG `<text>` 容易裁切中文标签）；配合 `strict` + `DOMPurify` + hook 过滤外链与危险协议，兼顾视觉质量与纵深防御。
- **替代方案**：`htmlLabels: false` 去掉 `foreignObject`——更简单，但中文和多行标签容易溢出节点边框。

### D6. 三套主题映射（`sakura` / `light` / `dark`）
- **决定**：在 `lib/mermaid.ts` 中维护三套 `themeVariables` 映射表（`theme: "base"`），色值直接对齐 `styles.css` 中的三套主题 token（`--color-surface`、`--color-base`、`--color-ink-*`、`--color-sakura-*`、`--color-tianyi-*`），并在单元测试中检查核心节点文字与背景色的对比度 ≥ 4.5（WCAG AA）。`<MermaidBlock />` 订阅 `useAppearance().theme`，主题变化时按新主题重渲染（命中缓存则瞬时切换）。
- **理由**：Mermaid 内置 `default`/`dark` 主题与站内樱花/纸白/夜墨视觉割裂；使用 `base` + 显式 hex `themeVariables` 可确保在 SVG 导出（下载 SVG 独立打开）时颜色依然自包含，不依赖页面 CSS 变量。

### D7. 交互卡片与放大预览弹窗
- **决定**：
  - **内联卡片（`<MermaidBlock />`）**：
    - 顶栏左侧显示 `Mermaid` 标识（流式未闭合时附状态提示），右侧提供：分段切换按钮（`图表` / `源码`，`aria-pressed`）、`复制`（复用 `writeClipboard` + `aria-live` 状态反馈）、`放大`（成功渲染图表后可用）。
    - 图形区：`max-w-full overflow-x-auto` 且设置合理内联最大高度与自适应宽度（SVG `max-width: 100%; height: auto` 并在超宽时允许卡片内横向滚动），确保不撑破 `.bubble-assistant` 和消息列。
    - 源码区：复用既有 `pre > code` 风格，保证可读性与横向滚动。
  - **放大预览弹窗**：
    - 扩展 `primitives.tsx` 中的 `<Modal />`，增加可选 `wide?: boolean`（对应 `.dialog.dialog-wide`：`width: min(1120px, calc(100vw - 32px))`、`height: min(84dvh, 860px)`，移动端保持 `calc(100vw - 16px)`），复用其 `showModal()`、背景遮罩、`Esc` 关闭、Tab 焦点循环与焦点恢复机制。
    - 画布工具栏：`-` / 百分比 / `+`（步进 25%，范围 25%–400%）、`复位`、`下载 SVG`（复用 `downloadFile` 或 Blob URL，文件名 `mermaid-diagram.svg`）。
    - 画布交互：滚轮缩放（阻止画布外滚动穿透）、指针拖拽平移（`onPointerDown/Move/Up` + `setPointerCapture`）、双击复位。
  - **Icon**：在 `primitives.tsx` 的 `Icon` 补齐所需轻量图标（如 `expand` / `minus` / `rotate` 等，保持单路径线稿风格）。

### D8. 可测试性设计（jsdom 环境）
- **决定**：`lib/mermaid.ts` 提供测试注入钩子（例如 `setMermaidLoaderForTest` 或导出纯函数 `sanitizeMermaidSvg`、`mermaidThemeConfig`、`isClosedFence`、`parseMarkdownSegments`），使 vitest 在 jsdom 下可以：
  - 真实测试 `DOMPurify` 对含恶意脚本/事件/外链 SVG 的消毒效果；
  - 真实测试 `marked` 顶层分段、嵌套槽位、流式未闭合/闭合、与 KaTeX 公式和普通代码块共存；
  - 真实测试三套主题变量的 WCAG AA 对比度；
  - 通过注入轻量假渲染器完整测试 `<MermaidBlock />` 与 `<Markdown />` 的所有状态机（流式未闭合、加载中、成功、切换源码、复制、放大弹窗缩放/平移/复位/下载/关闭、语法错误降级、超长降级、加载失败重试、主题切换重绘、375px 无溢出样式约束）。

## Risks / Trade-offs

- **[发布包体积增大]** 引入 `mermaid` 会使 `dist/client/assets` 增加数 MB 的懒加载 chunk → 仅作为客户端动态 chunk，不影响首屏加载与 Node 运行时启动速度；构建后检查 Vite 分包确保主入口 chunk 体积基本不变。
- **[Mermaid SVG `<style>` 与外部资源风险]** 保留 `<style>` 维持图表样式时，若恶意源码借助 `classDef`/`style` 注入 CSS `url(https://...)` 或 `@import` 可能触发外联请求 → 在 `sanitizeMermaidSvg` 中剥离 `<style>` 内的 `@import` 与非 `#` 的 `url(...)`，并通过单测覆盖。
- **[部分 Mermaid 图种输出巨大尺寸或无 `viewBox`]** 某些图（如大型 `flowchart` / `gantt`）可能只设固定 `width` 或极大 `height` → 在卡片样式中约束 `svg { max-width: 100%; height: auto; }`（弹窗画布中按 `transform: translate(...) scale(...)` 独立缩放），避免破坏消息列布局。
- **[Vite 8 / Rolldown 对 `mermaid` 子依赖（如 cytoscape / elk / katex）打包兼容性]** `mermaid` 11.x 依赖图较复杂 → 实施阶段必须运行 `pnpm build`、`pnpm check` 与 `pnpm build:release` 实测验证，并确认产物无 `Bun.` 标记且浏览器实跑渲染正常。

## Migration Plan

纯 Web 客户端增量能力，无数据库、gateway、应用协议或本地存储结构变更；发布即生效，回退仅需还原 Web 客户端改动即可。
