# Design

## Context

动机见 proposal.md 的「Why」。当前侧栏（`packages/web/src/client/components/`）的结构是：

- `session-list.tsx`：`sidebar-top` 里有 `.sidebar-heading`（`btn-primary sidebar-new-btn` 加非 macOS 桌面的折叠按钮），其下是 `.search-box`；再往下是「工作区」标题行（漏斗 + 加号图标的「添加工作区」）、筛选提示条和工作区面板列表。
- `workspace-section.tsx`：面板头由展开按钮 `.ws-toggle` 与绝对定位的 `.ws-actions`（`.ws-new` 新建、`.ws-more` 更多）组成，后者在 `@media (hover: hover)` 下只在悬停或聚焦时出现；面板体 `.ws-body` 是会话分组，空工作区时是 `.ws-empty` 文字加 `.ws-empty-new` 按钮。
- 新建都经 `appActions.createSession(path?)`：顶部按钮不传路径（当前工作区），面板头与空态按钮传面板路径。
- 桌面外壳规则（`desktop-app` 规范）：macOS 用 44px 的 `.sidebar-chrome-bar` 放折叠按钮，`.sidebar-top` 上边距压到 4px；Windows 把 `.sidebar-heading` 撑成 44px 的拖拽区，并把其中的 `button, a, input` 设为免拖拽；移动抽屉里不显示折叠按钮。

约束：只用现有 token，不引入新色值（`theme-contrast.test.ts` 按主题守护对比度）；文案只新增折叠按钮的一个键（D7、D9）；纯前端改动，不动 gateway 与应用协议。

## Goals / Non-Goals

**Goals:**

- 让「新建会话」的位置对应它的结果：当前工作区的面板里常驻一行，点击区是整行；其他工作区用面板头快捷入口，不在每个面板里重复同一行。
- 侧栏内不再有与「添加工作区」同形的纯加号入口。
- 去掉侧栏里唯一的渐变按钮，使新建入口的视觉重量与会话行一致。
- 三种宿主（浏览器、Windows 桌面端、macOS 桌面端）与移动抽屉的顶部布局都保持可用，拖拽区与折叠按钮规则不变。

**Non-Goals:**

- 不改工作区筛选、计数、分组标签、展开记忆等其余侧栏行为（探索中讨论过「筛选时显示 1/13」与「单分组隐藏时间标签」，已决定不做）。
- 不新增快捷键：浏览器保留 `Ctrl/Cmd + N`，无法可靠接管。
- 不改主内容区空会话页中间的「新建会话」主按钮：那是主内容区唯一的主操作，保持 `.btn-primary`。
- 不改 `工作区会话导航` 规范里「新建会话目标随之更新」的措辞：输入区与空会话页的新建仍然绑定当前工作区，该描述依然成立。

## Decisions

### D1：新建会话放在当前工作区面板体第一行，作为独立的扁平行

在 `current` 的 `.ws-body` 中会话分组之前渲染一个 `button.chrome-row.ws-new-row`：加号图标（14px）加 `sessions.new` 文字。点击调用与面板头 `+` 相同的 `onNewSession`（`createSession(panel.path)`）。非当前工作区不渲染这一行。

理由：新会话会出现在这一行的下面，位置对应结果；绑定的工作区一目了然；点击区是整行，不是 26px 的图标。只给当前工作区放，是因为侧栏里常有五六个展开的面板，每个都带一行相同的「新建会话」会让列表杂乱（用户评审后的取舍）；「当前工作区」随点击会话、新建或点击面板头（D8）而切换，行会跟着走，所以日常「接着在这个项目里新开一个」只需点这一行。

备选：
- 每个展开面板都放一行：入口最一致，但多个相同的行重复出现，视觉噪音大，已放弃。
- 顶部保留一个扁平的新建行（ChatGPT 式）：解决风格问题，但目标工作区仍不明确，与「新会话属于工作区」的心智冲突，也会形成两处入口。
- 只在搜索框右侧放一个图标按钮：省空间，但仍是仅图标按钮，与这次要解决的问题同类。
- 把面板头的悬停 `+` 改成常驻：占用面板头的计数位置，窄侧栏下挤压工作区名称。

### D2：面板头的悬停快捷入口保留

折叠的面板与非当前工作区的面板没有新建行，面板头 `+` 是它们的入口（触屏常驻，因为 `@media (hover: none)` 下 `.ws-actions` 本来就是常驻的）。当前工作区展开时两个入口并存，且都带 `aria-label` 「在 {name} 中新建会话」：它们是同一个动作，重复的名称是可接受的，辅助技术用户看到的是同一操作的两个入口。每个面板头 `+` 的名称都含目录名，所以多个面板之间仍可区分。

备选：展开时隐藏面板头 `+`。放弃原因：要同步改「Web 工作区面板移除入口」规范里关于「新建与更多按钮」的两条场景，而且悬停的位置会随展开状态变化，增加认知负担。

### D3：新建行的样式与可用状态

- 样式：`.chrome-row` 基础（`width: 100%`，`gap: 8px`）加 `min-height: 30px`、`padding: 4px 8px`、`border-radius: 8px`（与 `.session-row` 对齐；规则写成 `.chrome .ws-new-row`，否则会被 `.chrome button` 的圆角压过）、`color: var(--color-sakura-700)`、`font-weight: 500`。悬停沿用 `.chrome :is(.chrome-row, .icon-btn):hover:not(:disabled)` 的 `sakura-50`。没有渐变、阴影、描边。`hover: none` 下沿用现有的 44px 最小高度规则。
- 可访问名称：`aria-label` 与 `title` 用 `sessions.newInWorkspace`（「在 {name} 中新建会话」/ `New session in {name}`）。它包含可见文字「新建会话」/ `New session`，满足可见标签包含在名称内的要求，并与面板头快捷入口保持同一名称。
- 可用状态：`disabled` 与面板头入口一致（`state.phase !== "ready" || state.operating`），沿用 `.chrome button:disabled` 的置灰。
- 搜索期间（`searching`）不渲染：此时面板只是搜索结果的容器，新建行会混在命中项里。清除搜索后恢复。

### D4：空工作区只留空态文字

空工作区面板体：`.ws-empty` 文字（`sessions.empty`），当它是当前工作区时文字上方多一行新建行。删除 `.ws-empty-new` 按钮及其样式，因为新建行与面板头 `+` 已经承担它的职责。保留文字是为了不改变「没有会话的工作区展开后显示空态」的既有契约。

### D5：「添加工作区」换成文件夹加号图标

`primitives.tsx` 的 `Icon` 新增 `folder-plus`，路径 `M3 6h6l2 2h10v11H3zM12 11v6M9 14h6`（现有 `folder` 轮廓加居中的加号），单条 `<path>`，与其他图标同属 24x24 视窗、1.6 线宽。`session-list.tsx` 标题行的添加按钮改用它，`aria-label`、`title`、禁用条件与点击行为不变。这样侧栏里纯加号图标只剩新建会话的入口。

备选：用带文字的小按钮或把入口移到列表末尾。放弃原因：标题行是现有位置，与漏斗相邻、行为与规范一致，换图标改动最小。

### D6：顶部重排

删除 `.sidebar-new-btn`。`.sidebar-heading` 保留为所有宿主下的第一行容器：里面是 `.search-box`（`flex: 1; min-width: 0`），非移动且非 macOS 桌面时再跟折叠按钮。

| 宿主 | 顶部 |
|---|---|
| 浏览器桌面宽度 | `sidebar-heading`：搜索框 + 折叠按钮 |
| Windows 桌面端 | 同上，`sidebar-heading` 仍是 44px 拖拽区，搜索框垂直居中 |
| macOS 桌面端 | `sidebar-chrome-bar`（交通灯 + 折叠按钮），其下 `sidebar-heading` 只有搜索框 |
| 移动抽屉 | `sidebar-heading` 只有搜索框，macOS 桌面窄屏时抽屉上边距规则不变 |

Windows 的免拖拽规则目前列出 `button, a, input`，而 `.search-box` 是带边框的 `div`，框内图标与内边距会被当作拖拽区。把 `.search-box` 加入该规则。`.sidebar-heading` 的 44px 最小高度与拖拽属性保持不变（`desktop-app` 规范里的一体化标题栏要求依旧成立）。

### D7：i18n 键

新建行文字用 `sessions.new`，名称用 `sessions.newInWorkspace`，添加工作区用 `sessions.addWorkspace`，三者中英文都已存在。折叠按钮（D9）需要一个新的可访问名称，新增 `sessions.toggleWorkspace`（「展开或折叠 {name}」/ `Expand or collapse {name}`），中英文同时补；CJK 扫描不需要新增白名单。

### D8：点击非当前工作区的面板头名称即切换为当前工作区

`session-list.tsx` 的面板头名称区域（`.ws-toggle`）点击由原先的 `toggle(path, current)` 改为：

- 面板是当前工作区，或 `disabled`（网关未就绪或正在操作）：仍是 `toggle`，只折叠或展开。
- 其余（非当前工作区）：调用已有的 `appActions.selectWorkspace(path)`（`GatewayConnection.selectWorkspace` → `#select(path)`），打开该工作区最近访问的会话，没有会话则进入空态；`onWorkspace` 事件使它成为当前工作区，`useSidebarState().follow` 随之把它展开并固定离开的那个。不新建会话，也不新增网关操作。失败走 `reportError`，当前工作区不变。

理由：用户的目标常是「到那个工作区去」，等价于点其中一个会话才切工作区的做法太绕；新建行只放在当前工作区（D1）后，这个点击也正好让它出现在目标工作区里。选择「打开最近会话」而不是「进入空态」，是为了沿用已有的 `selectWorkspace` 语义，不增加网关客户端的新状态。

备选：
- 切换后进入该工作区的空态，不打开任何会话：更接近「只切换」，但要新增一个只清空会话的网关操作；放弃。
- 只改活跃工作区、主区域保持当前会话：顶栏路径、「用 VS Code 打开」与新建目标会和正在聊天的会话不一致；放弃。
- 面板头始终切换并同时折叠或展开：折叠一个面板就会改变活跃工作区，容易误触；放弃。

代价：名称区域在非当前工作区上是切换而不是折叠，所以展开着的非当前面板不能靠点名称折叠；「只看不切」由 D9 的独立折叠按钮解决。移动抽屉里切换后不自动关闭抽屉，以便接着点新建行。

### D9：箭头拆成独立的折叠按钮

`workspace-section.tsx` 的 `.ws-header` 由三部分组成：`button.icon-btn.ws-disclose`（箭头）、`button.chrome-row.ws-toggle`（文件夹标记、名称、状态点与计数）、绝对定位的 `.ws-actions`。

- 箭头：`aria-expanded={open}`、`aria-controls={bodyId}`、`aria-label` 与 `title` 为 `sessions.toggleWorkspace`，点击调用 `toggle(path, current)`，在任何工作区上都只折叠或展开，不调用 `selectWorkspace`，也不看 `disabled`（折叠只改浏览器本地状态，网关忙不影响）。展开状态与旋转样式（`.ws-panel:not(.is-open) .ws-chevron`）不变。
- 名称区域（`.ws-toggle`）：行为沿用 D8，不再带 `aria-expanded` / `aria-controls`，因为它的作用取决于是否当前工作区；`title` 仍是完整路径。当前工作区上它仍折叠或展开，这是沿用已确定的「当前折叠、非当前切换」，也让大面积点击区保持顺手。
- 样式：箭头宽 24px、左边距 6px（给聚焦环留出余量），名称区域左内边距收到 2px；`hover: none` 下沿用 `.icon-btn` 的 44px 触控目标，左边距改为 2px。悬停箭头或名称时整条面板头统一变 `sakura-50`（`.ws-header:has(.ws-disclose:hover, .ws-toggle:hover)`），两个按钮自己的悬停底色置为透明，避免箭头与名称各亮一块、中间出现接缝（评审意见）；`.ws-actions` 的渐变底色随之取同一个色值。悬停 `+` 与 `…` 仍只高亮按钮本身。
- 搜索期间面板强制展开，箭头仍可点击并改写记住的状态，清除搜索后生效；与改动前的主按钮行为一致，不为此禁用。

备选：
- 保留一个主按钮并靠点两下折叠：已被用户否决。
- 名称区域在当前工作区上不做任何事、只有箭头折叠：更严格地分工，但缩小了折叠的点击区，也改变已确定的行为；放弃。
- 箭头按钮 `aria-label` 随状态变为「展开 / 折叠」：`aria-expanded` 已表达状态，再改名称会重复朗读；用固定名称。

## Risks / Trade-offs

- [在非当前工作区新建、或当前工作区被折叠时，只剩悬停的面板头 `+`] → 当前工作区默认展开；点非当前工作区的面板头即可让它成为当前工作区并得到新建行（D8），面板头 `+` 仍是一步到位的入口，触屏上常驻。这是为了去掉重复行而有意接受的取舍，不为此保留顶部入口。
- [长会话列表中新建行随列表滚走] → 面板默认最多列出 6 个会话（`PANEL_PREVIEW`），面板不会很长；面板头在滚动时同样会离开视口，两者一致，不引入 sticky 行为。
- [触屏上箭头占 44px 宽，窄抽屉里名称可用宽度略减] → 只在 `hover: none` 下发生；名称本来就会省略并有完整路径提示，真机宽度留待发版前冒烟。
- [当前工作区展开时有两个同名新建入口] → 同一动作，名称相同；测试用类名区分，不依赖名称唯一。
- [Windows 拖拽区里搜索框的命中] → 把 `.search-box` 列入免拖拽；Windows 与 macOS 真机无法在本机验证，用 `data-desktop-platform` 属性在浏览器里模拟外观，真机行为留给发版前冒烟。
- [删除顶部按钮后「当前工作区」不再有显式的新建目标提示] → 当前工作区面板仍有 `is-current` 的描边与阴影，新建行就在它里面，所以「新建到哪」看新建行所在的面板即可；点其他工作区面板头 `+` 新建后它成为当前工作区，新建行随之移过去。
