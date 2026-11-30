# Tasks

## 1. 国际化文案

- [x] 1.1 在 `packages/web/src/client/lib/i18n/zh.ts` 与 `en.ts` 中新增 SVG 图表卡片与预览弹窗所需的中英文文案（标签、复制源码、放大预览标题、非法与超长错误提示），运行 `pnpm test packages/web/test/i18n-dictionary.test.ts` 与 `pnpm test packages/web/test/i18n-no-hardcoded.test.ts` 验证通过

## 2. 共享 SVG 消毒核心与原始 SVG 准备逻辑

- [x] 2.1 新建 `packages/web/src/client/lib/svg-sanitize.ts`，抽离 `sanitizeMermaidSvg` 并实现 `prepareRawSvg`（`SVG_MAX_CHARS = 100_000` 长度保护、完整 `<svg>` 根节点校验、严格纯 SVG `DOMPurify` 消毒禁用 `<foreignObject>` 与 SMIL 动画、剥离外部 `href`/`src`/`@import`/`url(...)`、自动补全缺失 `viewBox`、作用域化 `<style>` 选择器与内部 `id` 前缀防冲突），更新 `packages/web/src/client/lib/mermaid.ts` 复用并重新导出 `sanitizeMermaidSvg`，运行 `pnpm test packages/web/test/mermaid.test.ts` 验证既有 Mermaid 测试通过
- [x] 2.2 新建 `packages/web/test/svg-diagram.test.ts`，覆盖合法纯矢量 SVG 保留、禁用 `<script>`/`<foreignObject>`/`<animate>`/事件属性/外链资源、`viewBox` 自动补全、`<style>` 作用域隔离与多图内部 `id` 重写不冲突、超长与非法 SVG 降级返回，运行 `pnpm test packages/web/test/svg-diagram.test.ts` 验证通过

## 3. Markdown 分段扩展与 SVG 片段识别

- [x] 3.1 扩展 `packages/web/src/client/lib/markdown-html.ts`，新增 `isSvgLanguage`、`looksLikeSvgDocument` 与 `svg` 分段/槽位支持（完整 `<svg>` 的顶层 ` ```svg ` 拆为独立 `svg` 段、嵌套在列表/引用内的输出 nonce 槽位、非完整 SVG 片段与 ` ```xml ` 回落为普通高亮代码块、保持既有 `mermaid` 段与 `renderMarkdownHtml` 行为不变），运行 `pnpm test packages/web/test/math.test.ts` 与 `pnpm test packages/web/test/mermaid.test.ts` 验证通过
- [x] 3.2 在 `packages/web/test/svg-diagram.test.ts` 中补充 Markdown 分段单测（忽略大小写 `svg`、流式未闭合与闭合判定、非完整片段 `<circle .../>` 与 ` ```xml ` 回落普通高亮代码、嵌套列表/引用槽位与伪造槽位防注入、与 Mermaid/KaTeX 共存），运行 `pnpm test packages/web/test/svg-diagram.test.ts` 验证通过

## 4. 抽离共享图形卡片/弹窗与接入 SvgBlock

- [x] 4.1 新建 `packages/web/src/client/components/diagram-viewer.tsx` 抽离共享的 `DiagramCard` 与 `DiagramModal`，重构 `packages/web/src/client/components/mermaid-block.tsx` 复用共享组件，并在 `packages/web/src/client/styles.css` 新增浅白画纸底（`.diagram-stage-paper` 与弹窗画纸底）样式，运行 `pnpm test packages/web/test/mermaid-block.test.tsx`、`pnpm test packages/web/test/theme-contrast.test.ts` 与 `pnpm test packages/web/test/message-overflow.test.tsx` 验证回归通过
- [x] 4.2 新建 `packages/web/src/client/components/svg-block.tsx`（同步 `prepareRawSvg`、流式未闭合保护、启用 `paperCanvas` 浅白画纸底、非法与超长降级提示、下载 `diagram.svg`），并更新 `packages/web/src/client/components/markdown.tsx` 渲染顶层 `svg` 段与嵌套 `svg` Portal 槽位，运行 `pnpm --filter @neko-harness/web run check:client` 验证类型检查通过
- [x] 4.3 新建 `packages/web/test/svg-block.test.tsx`，覆盖流式未闭合到闭合过渡与后续续写保活、浅白画纸底类应用、图表/源码切换、复制反馈、放大弹窗缩放/平移/复位/下载/Esc 关闭、非法与超长降级、非完整片段保持普通代码块及嵌套 Portal 渲染，运行 `pnpm test packages/web/test/svg-block.test.tsx` 验证通过

## 5. 集成校验与浏览器实测

- [x] 5.1 运行 `pnpm test packages/web`、`pnpm check`、`pnpm build` 与 `pnpm build:release`，验证全量测试、格式与类型检查、构建与发布产物均通过且无新增依赖
- [x] 5.2 在浏览器中启动 Web UI 实测 `nn.Linear(5, 6)` 神经网络 ` ```svg ` 示意图，在 `sakura` / `light` / `dark` 三套主题（确认夜墨下浅白画纸底清晰可读）及 375px 窄屏下验证渲染、图表/源码切换、复制、放大缩放平移、下载 SVG 与页面无横向溢出

## 6. xml/无语言围栏 SVG 容错与内置绘图技能

- [x] 6.1 扩展 `packages/web/src/client/lib/markdown-html.ts`，对 ` ```xml `（忽略大小写）与无语言围栏中明确以 `<svg` 开头的完整独立 `<svg ...>...</svg>` 文档同样拆分为 `svg` 段/槽位，保持普通 XML 与非完整片段回落为高亮代码；更新 `packages/web/test/svg-diagram.test.ts` 与 `packages/web/test/svg-block.test.tsx` 覆盖 `xml`/无语言围栏正反用例，运行 `pnpm test packages/web/test/svg-diagram.test.ts packages/web/test/svg-block.test.tsx` 验证通过
- [x] 6.2 新增内置技能 `packages/core/skills/diagram-drawing/SKILL.md`（包含 Mermaid vs SVG vs ASCII 选型、Mermaid 中文引号避坑与纯矢量 SVG 排版/安全/围栏规范），并在 `packages/core/test/prompt-skills.test.ts` 补充验证 `diagram-drawing` 被内置目录发现、frontmatter 合法且可被用户级同名技能覆盖，运行 `pnpm test packages/core/test/prompt-skills.test.ts` 验证通过
- [x] 6.3 运行 `pnpm check`、`pnpm test packages/web`、`pnpm test packages/core/test/prompt-skills.test.ts` 与 `pnpm build:release`，验证全量检查、测试通过且 `dist/skills/diagram-drawing/SKILL.md` 随发布产物正确打包
