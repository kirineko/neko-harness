# Tasks

## 1. 依赖与国际化文案

- [x] 1.1 在 `packages/web/package.json` 的 `dependencies` 中添加 `mermaid` 并更新 `pnpm-lock.yaml`，验证 `pnpm install` 成功且根 `package.json` 运行时依赖无新增
- [x] 1.2 在 `packages/web/src/client/lib/i18n/zh.ts` 与 `en.ts` 中新增 Mermaid 卡片、流式状态、错误降级与放大预览弹窗的全部中英文文案，运行 `pnpm test packages/web/test/i18n-dictionary.test.ts` 与 `pnpm test packages/web/test/i18n-no-hardcoded.test.ts` 验证通过

## 2. Mermaid 引擎封装、主题映射与安全消毒

- [x] 2.1 新建 `packages/web/src/client/lib/mermaid.ts`，实现动态懒加载 `import("mermaid")`、串行渲染队列、`(theme, source)` LRU 缓存、`MERMAID_MAX_CHARS` 长度保护、`suppressErrorRendering` 与临时 DOM 清理、错误分类（`too-large` / `load-error` / `syntax-error`）及测试加载器注入钩子，运行 `pnpm --filter @neko-harness/web run check:client` 验证类型检查通过
- [x] 2.2 在 `packages/web/src/client/lib/mermaid.ts` 中实现三套主题（`sakura` / `light` / `dark`）的 `themeVariables` 映射与 `sanitizeMermaidSvg`（DOMPurify 二次消毒、移除脚本/事件/危险协议及 `<style>` 外部资源引用），并在 `packages/web/test/mermaid.test.ts` 中补齐消毒、三套主题 WCAG AA 对比度、缓存命中、串行渲染、超长拒绝与加载失败重置重试单测，运行 `pnpm test packages/web/test/mermaid.test.ts` 验证通过

## 3. Markdown 分段解析与流式围栏判定

- [x] 3.1 扩展 `packages/web/src/client/lib/markdown-html.ts`，新增 `isClosedFence` 与 `parseMarkdownSegments(text, { streaming })`（拆分顶层 `mermaid` 块为独立段、对列表/引用内嵌套的 `mermaid` 块输出 nonce 占位槽位、保持既有 `renderMarkdownHtml` 签名与行为不变），运行 `pnpm test packages/web/test/math.test.ts` 验证既有公式渲染不受影响
- [x] 3.2 在 `packages/web/test/mermaid.test.ts` 中补充 Markdown 分段与流式闭合判定单测（忽略大小写 `mermaid`、反引号/波浪号闭合与未闭合围栏、嵌套块槽位、伪造槽位防注入、与 KaTeX 公式及普通代码块共存），运行 `pnpm test packages/web/test/mermaid.test.ts` 验证通过

## 4. 内联图表卡片、放大预览弹窗与 Markdown 接入

- [x] 4.1 扩展 `packages/web/src/client/components/primitives.tsx`（为 `Modal` 增加 `wide?: boolean` 宽画布变体并补齐所需线稿 `Icon`）与 `packages/web/src/client/styles.css`（新增 Mermaid 卡片、工具栏、SVG 防溢出容器与宽画布弹窗样式，复用现有 design tokens），运行 `pnpm test packages/web/test/theme-contrast.test.ts` 与 `pnpm test packages/web/test/message-overflow.test.tsx` 验证通过
- [x] 4.2 新建 `packages/web/src/client/components/mermaid-block.tsx`，实现内联图表卡片（图表/源码切换、复制源码与 `aria-live` 反馈、流式未闭合/加载/语法错误/超长/加载失败重试态、订阅 `useAppearance().theme` 自动重绘）与放大预览弹窗（按钮与滚轮 25%–400% 缩放、指针拖拽平移、双击/按钮复位、下载 SVG、`Esc` 关闭与焦点恢复）；更新 `packages/web/src/client/components/markdown.tsx`（顶层段渲染 + 嵌套槽位 `createPortal`）与 `packages/web/src/client/components/message-list.tsx`（`StreamingRow` 透传 `streaming={true}`），运行 `pnpm --filter @neko-harness/web run check:client` 验证通过
- [x] 4.3 新建 `packages/web/test/mermaid-block.test.tsx`，覆盖流式未闭合到闭合过渡（含后续续写不卸载/不丢失视图状态）、图表/源码切换、复制反馈、放大弹窗缩放/平移/复位/下载/关闭、语法错误/超长/加载失败重试降级、嵌套块 Portal 渲染与主题切换重绘，运行 `pnpm test packages/web/test/mermaid-block.test.tsx` 验证通过

## 5. 集成校验与构建验证

- [x] 5.1 运行 `pnpm test packages/web`、`pnpm check`、`pnpm build` 与 `pnpm build:release`，验证全量测试与检查通过、Vite 将 `mermaid` 打入独立懒加载 chunk 且主入口体积未明显膨胀、发布产物无 `Bun.` 标记
- [x] 5.2 在浏览器中启动 Web UI 实测含中文标签与复杂连线的 `mermaid` 图表，在 `sakura` / `light` / `dark` 三套主题及 375px 窄屏下验证渲染、图表/源码切换、复制、放大缩放平移、下载 SVG 及页面无横向溢出
