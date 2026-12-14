# Design

## Context

动因与需求范围见 [proposal.md](./proposal.md) 与 [specs/web-ui/spec.md](./specs/web-ui/spec.md)。

当前 Web 与 Electron 桌面端共用 `packages/web/src/client/`，斜杠命令涉及四个紧密协作的模块：
- `lib/command-suggestions.ts`：定义候选生成与过滤，当前仅对整段文本做区分大小写的 `label.startsWith(query)`。
- `lib/permission-ui.ts`：解析 `/permission` 提交参数与补全查询（`permissionModeQuery`）。
- `components/composer-suggestions.tsx`：同时服务斜杠命令与 `@` 文件补全的浮层组件（`@floating-ui/react` + ARIA `listbox`/`option`）。
- `components/composer.tsx`：管理草稿、键盘事件、IME、技能拉取（`appActions.listSkills`）、工具栏 `...` 按钮与提交拦截。

关键工程约束：
- `packages/web` 零新增外部模糊搜索依赖，且不可引入终端包 `@earendil-works/pi-tui`。
- 样式必须复用全站语义 token，禁止字面量色，需通过 `theme-contrast.test.ts`（覆盖 `light` / `sakura` / `dark`）。
- `@` 文件补全与斜杠命令弹层需保持视觉风格与宽度对齐。
- `skill-invocation` 规格要求技能列表查询直读磁盘最新文件，文件变更须在下次展开时体现。

## Goals / Non-Goals

**Goals:**
- 构建纯 TS、确定性、易单测的斜杠命令模糊匹配与光标 token 解析引擎。
- 在不破坏 `@` 文件补全与既有提交解析契约的前提下，升级弹层高亮、分组、内嵌搜索、键盘跳转、SWR 技能缓存与本地 MRU。
- 保证键入 `/` 流程焦点始终留在输入框（无障碍与 Tab/Shift+Tab 行为不变），同时让 `...` 按钮展开场景具备完整的搜索与安全插值能力。

**Non-Goals:**
- 不改动 `packages/core`、`packages/gateway` 或移动端协议。
- 不抽离跨包共享到 `packages/core`（先收敛在 `packages/web`，避免扩大包导出契约）。
- 不新增新的斜杠命令，不放宽 `/compact`、`/plan`、`/permission` 的提交解析严格性。

## Decisions

### 1. 零依赖多信号模糊匹配与打分引擎（`lib/command-fuzzy.ts` + `lib/command-suggestions.ts`）

- **选择**：自研 ~120 行纯 TS 匹配器，参考同仓 `pi-tui/fuzzy.js` 的核心启发式，并扩展命中下标返回与描述子串匹配。
- **替代方案**：引入 `fuse.js` 或 `ufuzzy`。放弃原因：斜杠候选项通常在 5–100 条量级，自研代码体积更小、零依赖、打分规则与词边界/命名空间偏移完全可控且 100% 确定性。
- **分层打分模型**（先按 `tier` 升序，同 `tier` 按 `score` 升序，其次按 MRU 排名，最后保持声明顺序）：
  - `Tier 0`：裸名精确相等（忽略大小写）。
  - `Tier 1`：裸名前缀匹配（保留连续前缀下标）。
  - `Tier 2`：裸名连续子串或词边界首字母缩写（分隔符为 `[\s\-_./:]`）。
  - `Tier 3`：裸名子序列模糊匹配。同时计算贪心前向对齐与所有连续子串对齐的得分并取最优，避免如 `opus` 散落在前部无关字符上。得分规则：连续命中加分、词边界加分、间隔扣分、靠后位置轻微扣分。
  - `Tier 4`：完整 `label`（去掉前导 `/`）匹配，确保 `/skill`、`/skill:b`、`/s:oe` 仍能命中技能。
  - `Tier 5`：描述文本连续子串匹配（支持按空白切分的多词全部包含）。仅当查询含非 ASCII 字符或纯 ASCII 长度 `>= 2` 时启用，彻底规避单字母误召回。
- **命名空间与子参数**：
  - 查询以 `skill:` 开头（如 `/skill:oe`）时，仅筛选技能并剥离 `skill:` 后对裸名匹配；命中下标按 `"/skill:".length`（7）映射回完整 `label`。
  - `/permission <partial>` 同样走该引擎，对 `yolo` / `auto-edit` / `ask` 及其本地化描述匹配，下标按 `"/permission ".length`（12）映射回 `label`。

### 2. 光标感知 Token 解析与局部替换（`commandQueryAt` / `replaceCommandToken`）

- **选择**：参照 `@` 引用的 `mentionAt` / `replaceMention` 思路，用光标位置 `(text, cursor)` 解析当前命令片段：
  - `kind: "command"`：第一行允许前导空白，后接 `/` 与非空白 token，且 `cursor` 落在 `[tokenStart, tokenEnd]` 内（允许 `tokenEnd` 之后已有空白与参数）。
  - `kind: "permission-mode"`：第一行前导空白后为 `/permission` + 水平空白 + 单个非空白参数（其后无额外词或换行），且 `cursor` 落在参数区间内。
- **替换策略**：
  - 仅替换 `[replaceStart, replaceEnd]`；若 `text[replaceEnd]` 已有空格则不重复追加尾随空格，光标落在该空格之后，避免产生双空格。
  - 优先经 `textarea.setSelectionRange` + `document.execCommand("insertText", ...)` 写回，保留浏览器原生撤销栈，失败时回退到受控 `edit({ text })`。
- **兼容性**：保留 `isCommandQuery` / `isCommandMenuQuery` 既有导出函数（用于整串检测与已有单测兼容），内部基于统一逻辑实现。

### 3. 双触发模式（`"slash"` vs `"button"`）与弹层内嵌搜索

- **选择**：将 `Composer` 中的 `menu: boolean` 升级为 `menuMode: "closed" | "slash" | "button"`，并维护独立的 `menuFilter: string`。
  - `"slash"` 模式：由输入框键入 `/` 或移动光标进入命令段触发。焦点保持在 `textarea`，过滤词来自 `commandQueryAt(text, cursor)`。
  - `"button"` 模式：点击工具栏 `...` 按钮触发。弹层顶部渲染自动聚焦的轻量搜索 `<input>`，输入任意关键词（无需前导 `/`）实时过滤，键盘上下/翻页/Enter/Tab/Esc 直接在该搜索框上生效。
- **工具栏按钮选中时的草稿合并规则**：
  - 若选中需填框的命令（如 `/skill:pdf`、`/compact`）：若现有草稿以命令 token 开头，则替换该前导命令并保留后续正文；否则将 `${item.label} ` **前置插入**到已有草稿之前（草稿为空则直接填入），随后聚焦 `textarea` 并将光标置入命令与正文衔接处。
  - 若选中 `/permission` 父类：在弹层内或草稿中衔接进入三档子菜单（若草稿非命令正文，切入子菜单或将模式选择直接呈现，避免破坏草稿）。
  - 若选中终态直达命令（`/plan`、`/permission <mode>`）且按 `Enter`/点击：直接执行切换；若原草稿并非斜杠命令本身，**保留用户原有草稿不清空**。

### 4. `Enter` vs `Tab` 确认语义

- **选择**：为 `CommandSuggestion` 增加声明式字段 `action: "complete" | "chain" | "execute"`：
  - `/compact`、`/skill:<name>`：`action = "complete"`（补全并留尾随空格）。
  - `/permission`：`action = "chain"`（补全 `/permission ` 并保持菜单打开进入三档列表）。
  - `/plan`、`/permission ask|auto-edit|yolo`：`action = "execute"`。
- **按键分工**：
  - `Tab`（非 Shift）：一律按补全处理（`"chain"` 仍保持菜单展开，`"execute"` 仅填框不执行）。
  - `Enter` / 点击：`"execute"` 直接调用 `togglePlan("")` 或 `switchPermissionMode(mode, clearDraft)`；其中 `clearDraft` 仅在草稿本身为该斜杠命令时为 `true`，防止在 `"button"` 模式下误清普通草稿。
- **替代方案**：所有项统一填框后再按一次 `Enter`。放弃原因：`/plan` 不接受参数，`/permission auto-edit` 已选定最终档位，二次确认属于纯冗余按键。

### 5. 会话级 SWR 技能缓存与稳定选中

- **选择**：在 `Composer` 层维护按 `sessionId` 索引的会话技能缓存（仅存当前会话内存，切会话或断线重置时隔离）：
  - 会话满足 `phase === "ready" && !operating` 且非 `none:` 时，后台静默预热拉取一次 `listSkills`。
  - 每次打开菜单（`"slash"` 或 `"button"`）仍发起 `listSkills` 静默刷新以感知磁盘新增/修改，但**不清空既有 `skills`**，无缓存时才展示「正在加载技能…」。
  - 刷新完成时，若原高亮项的 `key` 仍在新的 `menuItems` 中，保持高亮落在该项上；仅当查询词变更或原项消失时归零。
  - 首次加载尚未返回（`skillsLoaded === false`）且当前输入处于 `"slash"` 命令态时，按 `Enter` 若列表为空且正在加载，不将其当作普通聊天文本误发，保留菜单并等待结果或提示加载中。

### 6. 中文 IME 组字与键盘导航

- **IME 修复**：移除 `onCompositionStart` 中的 `setMenu(false)`。组字期间保持既有菜单与列表，`onKeyDown` 已有 `if (e.nativeEvent.isComposing) return;` 阻止方向键/Enter/Tab 劫持输入法候选；`onCompositionEnd` 后立即基于最新 `value` 与 `selectionStart` 刷新 `commandQueryAt`。
- **键盘跳转**：
  - `ArrowDown` / `ArrowUp`：`(selected + delta + len) % len` 首尾循环。
  - `PageDown` / `PageUp`：按可见页步长（如 `6`）夹逼跳转（不跨边界回绕，符合长列表翻页直觉）。
  - `Ctrl+N` / `Ctrl+P`：在菜单打开时等价于下一项/上一项（调用 `preventDefault()`）。
  - 不拦截 `Home` / `End`，保留给 `textarea` 行首/行尾光标移动。

### 7. 本地 MRU 存储（`lib/command-history.ts`）

- **存储键**：`localStorage` 键 `neko.commandHistory`（登记到 `docs/dev/clients.md`），遵循 `lib/workspace-filter.ts` 的容错与跨标签 `storage` 同步模式。
- **数据结构**：JSON 字符串数组 `string[]`（最近使用在前，最多 20 条，仅保存命令/技能 `key`，如 `"compact"`、`"plan"`、`"permission:auto-edit"`、`"skill:openspec-explore"`）。损坏、非数组或不可写时静默回落为空数组。
- **写入时机**：菜单确认（含直达执行）或用户手敲提交有效 `/compact`、`/plan`、`/permission <mode>`、`/skill:<name>` 时记录。
- **排序规则**：
  - 浏览态（空查询）：从当前可用候选中提取最多 3 个 MRU 项置顶归入「最近使用」分组（为避免同一项在列表中出现两次导致 `aria-activedescendant` 与键重复，已在「最近使用」展示的项不重复出现在下方分组，或用明确规则去重——**采用去重**，保证每个命令在列表中唯一且方向键体验干净）。
  - 搜索态（非空查询）：按平铺相关性展示，MRU 仅在同一匹配层级内作为温和加分（有界 bonus，绝不压过更高 Tier 的精确/前缀命中）。

### 8. 弹层视觉高亮、分组与无障碍（`ComposerSuggestions`）

- **数据结构扩展**：`Suggestion` 增加可选字段 `labelMatches?: readonly number[]`、`descriptionMatches?: readonly number[]`、`group?: string`。
- **高亮渲染**：辅助函数将文本按匹配下标切分为连续片段，命中片段用 `<mark className="rounded-[2px] bg-transparent font-semibold text-sakura-800 underline decoration-sakura-300 decoration-2 underline-offset-2">`（或经 `theme-contrast.test.ts` 验证的高对比 token 组合，背景透明确保在普通行 `bg-base` 与选中行 `bg-sakura-100` 上均满足 WCAG AA >= 4.5:1）。
- **分组渲染**：当候选项携带 `group` 时，在 `group` 变化处插入 `<div role="presentation" className="px-3 pt-2 pb-1 text-xs font-medium text-ink-500">`，所有 `<button role="option" id="${id}-${index}">` 仍保持连续平铺索引，确保 `aria-activedescendant` 和 `scrollIntoView` 逻辑简单可靠。
- **国际化**：在 `lib/i18n/{zh,en}.ts` 同步添加分组名（最近使用 / 命令 / 技能）、内嵌搜索框占位符及更新后的快捷键提示文案。

## Risks / Trade-offs

- **[Risk] 浏览态「最近使用」去重后，老测试或习惯按固定位置找命令的用户发现 `/compact` 移到顶部** → Mitigation：仅当 `neko.commandHistory` 非空时出现「最近使用」分组；无历史时顺序与现有完全一致，默认状态零破坏。
- **[Risk] 描述匹配在技能数量很多时仍可能返回较多低相关结果** → Mitigation：限制描述匹配为连续子串（且 ASCII `>= 2` 字符），放在最低 Tier 5，绝不抢占命令名/技能裸名命中首位。
- **[Risk] 命中高亮颜色在暗色主题或选中行 `bg-sakura-100` 下对比度不足** → Mitigation：使用透明底 + 语义深档文字 token（如 `text-sakura-800` / `font-semibold`），并纳入 `theme-contrast.test.ts` 校验三套主题。
- **[Risk] 工具栏 `"button"` 模式打开内嵌搜索框后，焦点管理与 `onBlur` 关闭竞态** → Mitigation：容器级 `onBlur` 检查 `e.currentTarget.contains(e.relatedTarget)` 或使用点击外部/Escape 关闭逻辑，避免从按钮切到内嵌搜索框或点击候选项时面板瞬间关闭。
- **[Risk] 首次加载技能未完成时拦截 `Enter` 可能阻塞用户有意发送 `/unknown` 文本** → Mitigation：仅在 `skillsLoading && !skillsLoaded`（首帧短暂窗口）期间等待或提示加载中，加载完成后（无论空列表还是失败）立即恢复正常提交；并且会话就绪时已预热缓存，实际命中该窗口的概率极低。
