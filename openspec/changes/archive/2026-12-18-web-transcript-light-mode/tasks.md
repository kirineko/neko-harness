# Tasks

## 1. 外观偏好与国际化基础

- [x] 1.1 扩展 `packages/web/src/client/lib/appearance.ts`（新增 `TRANSCRIPT_MODES = ["light", "raw"]`、`transcriptMode` 默认 `"light"` 与 `data-transcript-mode` 属性映射）并同步更新 `packages/web/index.html` 首屏脚本；在 `packages/web/test/appearance.test.ts` 中补充默认值、非法值回落、跨标签页同步与首屏脚本对拍测试，运行 `pnpm test packages/web/test/appearance.test.ts` 通过。
- [x] 1.2 在 `packages/web/src/client/lib/i18n/zh.ts` 与 `packages/web/src/client/lib/i18n/en.ts` 中同步新增精简/完整视图模式（中文「精简」/「完整」、英文 `Light`/`Raw`）、顶栏切换、过程胶囊摘要、活动状态、耗时与长步骤省略相关的全部双语文案；运行 `pnpm test packages/web/test/i18n-dictionary.test.ts packages/web/test/i18n-no-hardcoded.test.ts` 验证双语键齐全且无硬编码文案。

## 2. 精简模式纯函数投影与长步骤滑动窗口算法

- [x] 2.1 新增 `packages/web/src/client/lib/transcript-view.ts`，实现 `buildLightTranscript`（外露关键条目判定、按关键节点分段折叠、最终回答 `thinking` 归位、过渡话术归组、非 CUA 工具图片外露、TTFT 即时占位、流式最终回答与过渡话术回流、稳定轮次分段 Key 与等待交互态判定）以及 `sliceStepTimeline`（20–30+ 步尾部滑动窗口省略并汇总被省略步骤的失败计数）。
- [x] 2.2 新增 `packages/web/test/transcript-view.test.ts` 覆盖上述所有分组与边界场景（纯问答、多步检索与重试、穿插 `ask_user`/`submit_plan`/压缩卡/子智能体与后台任务回报、非 CUA 图片外露 vs CUA 截图内收、TTFT 到流式再到收敛的 Key 稳定性、等待审批态、以及 5/12/26/35 步含早期失败的滑动窗口省略），运行 `pnpm test packages/web/test/transcript-view.test.ts` 通过。

## 3. 进行中防假死活动卡片与三套主题动效样式

- [x] 3.1 在 `packages/web/src/client/styles.css` 中新增进行中活动卡片、顶边极光流光、雷达脉冲主点、微光状态标题、最近步骤动态轨道、思考尾行边缘渐隐与迷你步骤时间线的样式（全部复用 `--color-sakura-*`/`--color-tianyi-*`/`--color-ink-*`/`--color-surface` tokens 适配纸白/樱花/夜墨三套主题），并在 `@media (prefers-reduced-motion: reduce)` 中逐项降级停用持续动画；运行 `pnpm test packages/web/test/theme-contrast.test.ts` 验证三套主题对比度达标。
- [x] 3.2 新增 `packages/web/src/client/components/process-group-card.tsx`，实现折叠安静态摘要胶囊、进行中活力活动卡片（隔离在独立叶子组件内的 250ms `tabular-nums` `<ElapsedTimer />`、语义状态切换、最多 3 行最近步骤动态轨道、思考尾部单行预览、基于容器宽度的响应式迷你步骤时间线单行不折行）以及展开态原始条目承载容器；在 `packages/web/test/process-group-card.test.tsx` 中验证展开/收起、实时耗时、等待态、26+ 步省略与错误标记及无障碍属性，运行该测试文件通过。

## 4. 消息列表集成、顶栏/外观设置切换与子智能体同步

- [x] 4.1 改造 `packages/web/src/client/components/message-list.tsx` 接入 `useAppearance().transcriptMode`：`raw` 模式保持既有平铺渲染不变，`light` 模式渲染 `buildLightTranscript` 输出（外露非 CUA 图片 `ImageGallery`、最终回答去除嵌套 `ThinkingBlock` 并保留复制与分叉锚点、按 `sessionId` 维护 `expandedGroups` 且运行/收敛期间不强行收起用户手动展开的胶囊）；验证 `SubagentPanel` 复用 `MessageList` 后自动跟随全局模式且轮次定位与历史补齐正常。
- [x] 4.2 在 `packages/web/src/client/components/top-bar.tsx` 中新增精简/完整快捷切换控件（桌面端双段切换，375px 窄屏收束为紧凑单按钮无重叠溢出）并在 `packages/web/src/client/components/appearance-panel.tsx` 中新增「聊天视图」设置组与重置联动；同步更新 `docs/dev/clients.md` 中的 Web 外观与聊天视图模式约定。
- [x] 4.3 新增与更新组件测试：新增 `packages/web/test/message-list-light-mode.test.tsx` 覆盖默认 `light` 渲染、原地展开与运行中不自动收起、TTFT 到流式回答衔接、非 CUA 图片外露与顶栏切换；同步更新 `packages/web/test/appearance-settings.test.tsx`、`packages/web/test/subagent-panel.test.tsx`、`packages/web/test/desktop-chrome.test.tsx` 及其他受默认模式影响的既有测试，运行相关测试文件全部通过。

## 5. 全包构建、检查与端到端界面验证

- [x] 5.1 运行 `pnpm check` 与 `pnpm test packages/web`，确认 Biome 格式、TypeScript strict 类型检查与 `packages/web` 全部单元测试通过且无遗留回归。
- [x] 5.2 构建并启动 Web 端（并在可用时验证桌面端），在纸白/樱花/夜墨三套主题及 375px/1280px 视口与子智能体侧栏中实测默认「精简」模式、顶栏与设置页切换「精简/完整」、多步运行防假死动效、20–30+ 步时间线省略、`prefers-reduced-motion` 降级与非 CUA 图片外露效果，确认无横向溢出或视觉回归。
