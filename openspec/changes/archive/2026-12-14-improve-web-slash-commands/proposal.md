# Proposal

## Why

当前 Web 与桌面端（共用 `packages/web/src/client/`）输入框的斜杠命令菜单仅对整段草稿执行区分大小写的字面 `startsWith` 匹配：调用任何技能都必须从头按顺序敲 `/skill:<name>`，不支持按裸名、缩写、子序列或描述关键词搜索；点击工具栏「命令」按钮打开菜单后无法直接搜索，且选中会覆盖已有草稿；长列表不支持循环/翻页跳转与最近使用优先；每次打开菜单都会清空并重拉技能列表导致闪烁与抢按 Enter 误发送；中文输入法组字期间菜单也会闪烁关闭。

本次变更旨在把 Web / 桌面端输入框斜杠命令的搜索、匹配、呈现、缓存与键盘交互完善为一致、敏捷且可访问的完整体验。

## What Changes

- **多信号模糊匹配与相关性排序**：将斜杠命令与 `/permission` 档位补全升级为零依赖、大小写不敏感的分层打分引擎。对技能优先剥离 `/skill:` 按裸名匹配（支持精确、前缀、词边界/缩写、子序列模糊，并避免字符散落），`/skill:` 开头则限定在技能裸名内匹配；兜底支持完整 `label` 与描述连续子串搜索（防单字母误召回），并返回命中字符下标供前端高亮。
- **光标感知与 `...` 菜单内嵌搜索**：将触发判定从整段文本正则升级为光标感知的 token 解析与局部替换，编辑已有参数前的命令段时不丢失后续参数并保留浏览器撤销栈；通过工具栏按钮手动展开菜单时提供自动聚焦的内嵌搜索框，选中后在已有草稿前安全前置插入或替换前导命令。
- **视觉高亮、分组与本地 MRU**：在复用弹层组件中渲染语义 token 命中高亮（兼容亮色/樱花/暗色主题对比度）；浏览态按「最近使用 / 命令 / 技能」分组，搜索态自动切为平铺相关性排序；使用浏览器本地 `localStorage`（`neko.commandHistory`，仅存命令/技能 key，不存参数）提供最近使用置顶与同层排序加权。
- **键盘导航与 `Enter` / `Tab` 执行语义**：支持 `ArrowUp` / `ArrowDown` 首尾循环与 `PageUp` / `PageDown`（以及 `Ctrl+N` / `Ctrl+P`）快速跳转，保留 `Home` / `End` 给文本光标；`Tab` 始终只做补全填框，`Enter` 或点击对无需后续参数的终态命令（`/plan`、`/permission ask|auto-edit|yolo`）直接执行，对 `/compact`、`/skill:<name>` 填框并留尾随空格，对 `/permission` 填框并继续展开三档子菜单。
- **零闪烁技能缓存与中文 IME 兼容**：按会话对技能列表实施 Stale-While-Revalidate（会话就绪预热、每次打开静默刷新以实时反映磁盘技能变更，刷新返回时按 `key` 稳定保持选中项并避免首次加载中误提交）；中文输入法组字期间保持菜单可见，仅抑制键盘选择与提交，组字确认后即时刷新筛选。
- **明确非目标**：本次不新增 `/new`、`/model`、`/settings` 等新斜杠命令，也不改动提交解析层契约（`/permission` 仍不接受 `/perm` 直接提交，`/skill:<name>` 展开仍由 core 完成）。

## Capabilities

### New Capabilities

<!-- 无新增独立能力，全部归属现有 web-ui 能力演进 -->

### Modified Capabilities

- `web-ui`: 升级输入框斜杠命令菜单的触发、模糊搜索与排序、命中高亮、分组与本地 MRU、工具栏手动搜索入口、光标局部替换、键盘跳转、无参终态命令直达执行、技能静默刷新与输入法组字行为。

## Impact

- **受影响代码**：
  - `packages/web/src/client/lib/command-suggestions.ts`（及新增纯 TS 模糊匹配、光标解析与本地 MRU 工具模块）
  - `packages/web/src/client/components/composer-suggestions.tsx`（可选高亮、分组头与内嵌搜索框支持，保持与 `@` 文件补全样式统一）
  - `packages/web/src/client/components/composer.tsx`（光标感知触发/替换、SWR 技能缓存、IME 保持、`Enter`/`Tab` 语义、键盘循环与翻页）
  - `packages/web/src/client/lib/i18n/{zh,en}.ts`（新增分组标题、搜索框占位符与提示文案，双语同步）
  - `packages/web/test/`（匹配算法、光标替换、MRU、弹层交互、主题对比度与 i18n 测试）
  - `docs/dev/clients.md`（补充 `neko.commandHistory` 本地偏好登记）
- **依赖与协议**：零新增第三方依赖；不改动 `packages/core`、`packages/gateway` 或移动端协议；Electron 桌面端复用 Web 前端，自动生效。
