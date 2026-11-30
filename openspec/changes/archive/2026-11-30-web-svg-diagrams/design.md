# Design

## Context

动机与范围见 `proposal.md`，行为契约见 `specs/web-ui/spec.md`。

在刚归档的 `web-mermaid-diagrams` 之后，Web 端已具备成熟的异步图形卡片与 Markdown 分段渲染基础设施：
- `packages/web/src/client/lib/mermaid.ts`：包含基于 `DOMPurify` + `<template>` DOM 遍历的 `sanitizeMermaidSvg`（支持 `<style>` 内外链清洗与 `href`/`xlink:href`/`src` 过滤）。
- `packages/web/src/client/lib/markdown-html.ts`：包含 `isClosedFence`、`parseMarkdownSegments`（顶层分段 + 嵌套块 nonce 槽位 `Portal`）。
- `packages/web/src/client/components/mermaid-block.tsx`：包含内联卡片（标题栏、图表/源码切换、复制源码、`aria-live` 状态、错误提示条）与宽画布缩放平移弹窗（`Modal wide`、25%–400% 按钮/滚轮缩放、指针拖拽平移、复位、下载 SVG）。
- `packages/web/src/client/components/markdown.tsx`：负责顶层段与嵌套 `createPortal` 挂载。

`packages/core/src/prompt/prompt.ts` 是 TUI / Web / Mobile 三端共用的系统提示词，不承载 Web 专属格式指令。

## Goals / Non-Goals

**Goals:**
- 零新增依赖地支持 ` ```svg ` 围栏代码块的内联渲染、严格消毒与放大缩放预览。
- 抽离共享的 SVG 消毒内核与图形卡片/弹窗组件，消除 Mermaid 与 SVG 的 UI 及安全逻辑重复，同时保持既有 Mermaid 行为与测试完全兼容。
- 精准区分「完整 SVG 图表」与「SVG 语法片段」，兼顾缺失 `viewBox` 补全与夜墨主题下的浅白画纸底可读性。

**Non-Goals:**
- 不做 HTML/JS 沙箱 iframe Artifact 渲染。
- 不新增专用绘图工具（`render_diagram`），不修改 `packages/core/src/prompt/prompt.ts` 全局默认 `rules`。
- 不修改会话导出或工作区 `FileViewer`。

## Decisions

### D1. 共享 SVG 消毒模块：`lib/svg-sanitize.ts`
- **决定**：将 `mermaid.ts` 中的 SVG 消毒核心抽离至 `packages/web/src/client/lib/svg-sanitize.ts`，提供两种明确配置：
  1. `sanitizeMermaidSvg(svg)`：保留既有行为（允许 `<foreignObject>` + `HTML_INTEGRATION_POINTS: { foreignobject: true }`，满足 Mermaid 中文标签渲染），供 `mermaid.ts` 复用并原样重新导出以保持测试兼容。
  2. `prepareRawSvg(source)`：面向不可信模型手写 ` ```svg `：
     - 长度保护：`SVG_MAX_CHARS = 100_000`（超长返回 `{ ok: false, reason: "too-large" }`）。
     - 根节点校验：先校验去空白后的源码是否以 `<svg\b`（或可选 `<?xml ...?>` / HTML 注释后的 `<svg\b`）开头，再使用更严格的 `DOMPurify.sanitize`：
       - `USE_PROFILES: { svg: true, svgFilters: true }`（**不开启** `html: true`），`ADD_TAGS: ["style"]`，**不放行** `foreignObject`。
       - `FORBID_TAGS` 额外禁止 `foreignObject`、`script`、`iframe`、`object`、`embed`、`form`、`input`、`textarea`、`audio`、`video`、`meta`、`link`、`base`、`animate`、`animateTransform`、`animateMotion`、`set`、`mpath`、`feImage`。
     - DOM 二次清洗：通过惰性 `<template>` 解析后，检查根元素是否为唯一 `<svg>`；剥离 `<style>` 中的 `@import` 与非 `#` 的 `url(...)`；移除全部 `on*` 属性、`<a>` 链接属性以及非 `#id` 的 `href` / `xlink:href` / `src`（仅保留内部 `#id` 引用）。
     - `viewBox` 自动补全：若根 `<svg>` 缺失 `viewBox`，但存在正数值 `width` 与 `height`（纯数字或 `px` 单位），自动写入 `viewBox="0 0 <w> <h>"`；同时将过窄的固定像素展示交给外层容器约束。
     - 清洗后若不存在有效 `<svg>` 根节点或内容为空，返回 `{ ok: false, reason: "invalid-svg" }`。
- **理由**：手写 SVG 与 Mermaid 引擎输出的安全边界不同——手写 SVG 不需要 `<foreignObject>` 与 SMIL 动画，把两者收在同一模块用显式模式区分，既共享 CSS/URL 清洗逻辑，又最小化原始 SVG 攻击面。

### D2. Markdown 分段扩展与片段识别
- **决定**：扩展 `packages/web/src/client/lib/markdown-html.ts`：
  - 新增 `isSvgLanguage(lang)`（忽略大小写匹配 `svg`）与轻量启发式判断 `looksLikeSvgDocument(text)`（去空白并跳过可选 `<?xml ...?>` 与 `<!-- ... -->` 前导注释后以 `<svg` + 空白或 `>` 开头）。
  - 统一图形段与槽位类型：
    - `DiagramKind = "mermaid" | "svg"`
    - `DiagramSlot = { readonly id: string; readonly kind: DiagramKind; readonly code: string; readonly closed: boolean }`
    - `MarkdownSegment` 的图形段扩展为 `{ readonly type: "diagram"; readonly kind: DiagramKind; readonly code: string; readonly closed: boolean }`（或保留 `"mermaid"` 并新增 `"svg"` 段以零破坏既有 `mermaid.test.ts` 断言——**优先保留 `{ type: "mermaid", ... }` 并新增 `{ type: "svg", ... }`**，避免破坏已有单测结构！）。
  - 对 `isSvgLanguage(token.lang)` 的围栏块：
    - 若 `looksLikeSvgDocument(token.text)` 为真（或流式未闭合且 `mayStartSvgDocument(token.text)` 为真）：拆为独立 `svg` 段或输出 `data-svg-slot` 占位槽位；
    - 若不符合完整 `<svg>` 文档（如 `<circle cx="10" cy="10" r="8" />`）：交回 `renderCodeHtml(text, "xml")` 渲染为普通高亮代码块，不弹出错误卡片。
  - 对 `xml`（忽略大小写）或无语言标识（`""`）的围栏块：
    - 仅当内容明确以完整 `<svg` 根标签开头（`looksLikeSvgDocument(token.text)`，且闭合后以 `</svg>` 结尾或含 `xmlns="http://www.w3.org/2000/svg"`；流式未闭合时仅当 `looksLikeSvgDocument(token.text)` 已成立，避免把普通 `<?xml` 配置文件误判为 SVG）时，才按 `svg` 图形块接管；其余普通 XML 与无语言代码块完全保持原样。
  - `renderMarkdownHtml(text)` 签名与行为保持不变。
- **理由**：实测 DeepSeek 等模型在画 SVG 时高频标成 ` ```xml `；仅在明确出现 `<svg` 根节点时对 `xml`/无语言围栏容错，既能零 token 成本消除漏检，又对普通 XML 与代码片段零误伤。

### D5. 内置绘图技能：`packages/core/skills/diagram-drawing/SKILL.md`
- **决定**：新增内置技能 `diagram-drawing`（存放于 `packages/core/skills/diagram-drawing/SKILL.md`，随现有内置技能扫描与 `scripts/build-release.ts` 自动随包分发）：
  - **元数据**：简明高辨识度的英文 `description`（约 300 字符，常驻系统提示词仅 ~70 token，静态稳定不破坏 prefix cache），覆盖流程图、架构图、时序图、神经网络、拓扑、几何/数学示意图等触发意图。
  - **正文（约 60–80 行）**：
    1. 选型决策：流程/时序/状态/ER/甘特/脑图用 ` ```mermaid `；神经网络全连接/精确坐标/严格节点顺序/几何数学图用 ` ```svg `；用户明确要求纯文本或终端极简示意时用 ASCII。
    2. Mermaid 避坑：中文/括号/冒号节点标签一律加双引号；避免超密全连接图。
    3. SVG 规范：固定使用 ` ```svg ` 围栏与完整 `<svg viewBox="0 0 W H" xmlns="http://www.w3.org/2000/svg">`；仅用纯矢量标签，禁止 `<foreignObject>`、`<script>`、`<animate>` 与外链；控制留白、节点顺序与字号间距不重叠、密集连线用低透明度、面向浅白画纸底配色；明确告知模型 Web 直接内联渲染，不必提示用户「保存为 .svg 用浏览器打开」。
- **替代方案**：
  - 专用 `render_diagram` Tool：每次画图固定多 1 轮完整 LLM 往返，且需贯穿 `agent-change` / `projection` / `conversation-export` / 三端 UI，性价比远低于渐进式披露 Skill。
  - 写入全局 `prompt.ts` `GENERIC_RULES`：所有非画图轮次都要常驻规则且难以容纳完整的排版避坑规范，也无法像 Skill 一样由用户级/项目级覆盖。

### D3. 抽离共享图形卡片与弹窗：`components/diagram-viewer.tsx`
- **决定**：将 `mermaid-block.tsx` 中的卡片壳子与 `MermaidModal` 抽离为通用组件 `DiagramCard` 与 `DiagramModal`（放在 `packages/web/src/client/components/diagram-viewer.tsx`）：
  - `DiagramCard` 接收：`label`、`code`、`status`（`"streaming" | "loading" | "ready" | "error"`）、`svg`、`error`（`{ title, detail?, onRetry? }`）、`paperCanvas?: boolean`（SVG 传 `true`，启用浅白画纸底）、`downloadFileName`、`copyAriaLabel`、`modalTitle`、`testId`。
  - `MermaidBlock` 与新建的 `SvgBlock` 各自专注数据准备（Mermaid 异步懒加载 + 订阅 `useAppearance().theme`；SVG 同步 `useMemo(() => prepareRawSvg(code), [code])`），渲染全部委托给 `DiagramCard`。
- **理由**：两类图形共享完全一致的交互（图表/源码切换、复制与 `aria-live` 反馈、宽画布 25%–400% 缩放、指针拖拽平移、双击/按钮复位、下载 `.svg`、`Esc` 关闭与焦点恢复、375px 响应式无溢出），抽离后避免双份维护。

### D4. 浅白画纸底（暗色主题可读性）
- **决定**：在 `styles.css` 中新增 `.diagram-stage-paper`（以及弹窗内 `.diagram-modal-canvas-paper`）：
  - 在三套主题下始终提供柔和浅白画布底色（`#ffffff`）与低对比度圆角内框，让透明底深色线条的 SVG 在 `dark`（夜墨）主题下清晰可见；
  - 若 SVG 自身绘制了深色背景 `<rect>`，该矩形会自然覆盖画纸底，同样正常呈现。
  - Mermaid 继续使用自有主题色板（`paperCanvas={false}`），不受影响。

## Risks / Trade-offs

- **[模型输出畸形/未闭合的 XML 属性导致 SVG 部分丢失]** HTML/SVG 解析器对轻微畸形较宽容，但严重破损时消毒后可能只剩空 `<svg></svg>` → 若消毒后的 `<svg>` 无任何子图形元素（或无有效尺寸内容），视为 `invalid-svg` 降级展示源码与简洁错误提示。
- **[手写 SVG 使用 `<style>` 全局选择器污染宿主页]** 例如模型在 `<style>` 中写了 `text { font-size: 14px; }` 或 `rect { fill: red; }`，若直接注入页面 DOM 会影响页面上其他 SVG（如导航图标或另一张图）！→ **关键防护**：在 `prepareRawSvg` 清洗 `<style>` 时，给根 `<svg>` 分配唯一作用域属性/ID（例如 `id="neko-svg-<n>"`），并将 `<style>` 内的 CSS 规则选择器自动前缀作用域化（如 `#neko-svg-<n> ...`），彻底杜绝样式泄露到页面其他元素！
- **[手写 SVG 内部 `id` 冲突]** 同页出现两张手写 SVG 都定义了 `<marker id="arrow">` 或 `<linearGradient id="grad">` 时，第二张图的 `url(#arrow)` 可能误引用第一张图 → 在 `prepareRawSvg` 中对 `<svg>` 内的 `id` 与对应 `url(#id)` / `href="#id"` 自动加唯一实例前缀，避免多图串色或箭头错乱。

## Migration Plan

纯 Web 客户端增量与局部组件抽离，无新增依赖、无协议或数据迁移；发布即生效。
