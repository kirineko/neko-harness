# Proposal

## Why

Mermaid 自动布局引擎擅长流程图与架构图，但面对神经网络全连接拓扑、几何/数学插图或需要严格节点顺序与精确坐标的示意图时，连线容易绕成电路板且节点顺序可能被打乱。同时，模型在未被引导时常误选图种、把完整 SVG 标成 ` ```xml ` 或提示用户「保存为 .svg 打开」。将 Web 端 ` ```svg `（含对 ` ```xml `/无语言围栏内完整 `<svg>` 文档的容错）与渐进式披露的内置绘图技能结合，可以用极低上下文开销和零新增依赖提供高质量内联插图体验。

## What Changes

- Web 的 Markdown 渲染支持将含完整 `<svg>` 根节点的 ` ```svg `（忽略大小写）围栏代码块渲染为内联矢量图，并对模型常误标的 ` ```xml ` 与无语言围栏中的完整独立 `<svg ...>...</svg>` 文档做容错渲染；自动覆盖聊天消息（含流式输出）、计划卡片与技能详情预览等所有复用 `<Markdown />` 的位置。不含 `<svg>` 根节点的片段（如单个 `<circle>`）与普通 XML 代码块保持高亮代码块。
- 复用与抽离既有图表基础设施：将 Mermaid 卡片与宽画布缩放平移弹窗抽离为共享的图表展示与预览组件，使 SVG 与 Mermaid 共用「图表 / 源码」切换、复制源码、放大预览（缩放、拖拽平移、复位、下载 SVG）与流式未闭合保护，零新增外部依赖。
- 面向不可信模型手写 SVG 实施更严格的安全消毒：禁用 `<foreignObject>`、`<script>`、SMIL 动画标签、事件属性以及所有外部资源与危险链接协议，仅保留纯 SVG 图形元素与内部 `#id` 引用；自动补全缺失 `viewBox`、隔离 `<style>` 作用域并重写内部 `id` 防冲突；画布默认采用柔和浅白画纸底保证深色主题下可读。
- 新增第 3 个内置技能 `diagram-drawing`（`packages/core/skills/diagram-drawing/SKILL.md`）：遵循 neko 的渐进式披露机制（常驻仅 ~70 token 元数据、不破坏 prefix cache、可被用户级/项目级覆盖），按需加载 Mermaid vs SVG vs ASCII 选型决策、Mermaid 中文标签避坑以及纯矢量 SVG 排版/配色/围栏规范。
- 补齐中英双语 i18n 文案与单元/组件/内置技能发现测试。

不做：沙箱 HTML/JS 交互式 Artifact、专用绘图工具（`render_diagram`）、修改 `core` 全局默认 `rules` 提示词、工作区文件查看器 `.svg` 预览、会话导出内嵌变更、应用协议或 gateway 变更。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `web-ui`: 新增「SVG 矢量图渲染与消毒」「SVG 图表交互与流式降级」要求，明确 Markdown 中 ` ```svg ` 及 ` ```xml `/无语言围栏内完整 `<svg>` 文档的识别条件、严格消毒、`viewBox` 兼容、浅白画纸底呈现、卡片与放大预览交互以及流式与异常降级行为。
- `builtin-skills`: 修改「内置技能清单」，在 `skill-creator`、`skill-finder` 之外新增内置绘图技能 `diagram-drawing`。

## Impact

- 依赖：无新依赖（直接复用现有 `dompurify` 与已构建的弹窗/剪贴板/导出工具）。
- 代码：
  - Web：`packages/web/src/client/lib/svg-sanitize.ts`、`packages/web/src/client/lib/mermaid.ts`、`packages/web/src/client/lib/markdown-html.ts`、`packages/web/src/client/components/diagram-viewer.tsx`、`packages/web/src/client/components/mermaid-block.tsx`、`packages/web/src/client/components/svg-block.tsx`、`packages/web/src/client/components/markdown.tsx`、`packages/web/src/client/styles.css`、`packages/web/src/client/lib/i18n/{zh,en}.ts`。
  - Core：`packages/core/skills/diagram-drawing/SKILL.md`（由现有内置技能扫描与 `scripts/build-release.ts` 自动分发）。
- 测试：`packages/web/test/svg-diagram.test.ts`、`packages/web/test/svg-block.test.tsx`，以及内置技能发现测试验证 `diagram-drawing` 可被正常扫描且可被用户级覆盖。
- 协议与其它端：无 gateway、应用协议、TUI 或移动端代码变更。
