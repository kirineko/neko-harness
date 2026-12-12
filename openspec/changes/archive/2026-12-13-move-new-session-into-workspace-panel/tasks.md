# Tasks

## 1. 工作区面板内的新建会话行

- [x] 1.1 `primitives.tsx` 的 `Icon` 新增 `folder-plus`（路径 `M3 6h6l2 2h10v11H3zM12 11v6M9 14h6`，同时补进 `name` 联合类型与 `paths`）；验证：`pnpm check` 类型通过，`<Icon name="folder-plus">` 能渲染出单个 `path`。
- [x] 1.2 `workspace-section.tsx` 在当前工作区（`current`）的 `.ws-body` 会话分组之前渲染 `button.chrome-row.ws-new-row`（14px 加号 + `sessions.new` 文字，`aria-label` 与 `title` 为 `sessions.newInWorkspace`，`disabled` 与面板头入口一致，点击调用 `onNewSession`）；非当前工作区与 `searching` 时不渲染；删除空工作区里的 `.ws-empty-new` 按钮，只留 `.ws-empty` 文字；验证：本组 1.4 的测试通过。
- [x] 1.3 `styles.css` 增加 `.chrome .ws-new-row`（`min-height: 30px`、`padding: 4px 8px`、`border-radius: 8px`、`color: var(--color-sakura-700)`、`font-weight: 500`，无渐变、阴影与描边），删除 `.ws-empty-new`；只用现有 token；验证：`pnpm test packages/web/test/theme-contrast.test.ts` 通过，在浏览器里用「纸白 / 樱花 / 夜墨」三种主题看新建行的悬停、禁用与键盘焦点，`hover: none` 模拟下高度不低于 44px。
- [x] 1.4 更新 `workspace-tree.test.tsx`：原「从顶部按钮与面板创建会话」用例改为点当前面板内新建行与另一面板头快捷入口，期望 `calls.create` 为各自面板路径；原「空工作区」用例断言 `.ws-empty` 仍显示 `sessions.empty` 且不再有 `.ws-empty-new`，非当前时没有 `.ws-new-row` 而面板头 `.ws-new` 可用，成为当前工作区后出现新建行；新增用例：整个侧栏只有当前工作区一个 `.ws-new-row`（展开的非当前面板也没有，当前工作区变化时行跟随）、当前面板里 `.ws-new-row` 位于第一个会话分组之前、`aria-label` 含目录名且含可见文字「新建会话」、搜索词非空时不渲染并在清除后恢复、`state.phase !== "ready"` 或 `operating` 时 `disabled`、折叠面板头的 `.ws-new` 仍调用 `createSession(path)`；验证：`pnpm test packages/web/test/workspace-tree.test.tsx` 通过。

## 2. 删除顶部主按钮并重排侧栏顶部

- [x] 2.1 `session-list.tsx` 删除 `.sidebar-new-btn` 按钮，`.sidebar-heading` 改为包含 `.search-box`（输入、清除按钮逻辑不变），再按原条件（`!mobile && !macDesktop`）放折叠按钮；移除 `.sidebar-top` 里单独的搜索框外层结构；验证：本组 2.4 的测试通过，`pnpm check` 通过。
- [x] 2.2 `styles.css` 删除 `.sidebar-new-btn`；增加 `.sidebar-heading .search-box { flex: 1; min-width: 0 }`；把 `[data-desktop-platform="win32"] .sidebar .sidebar-heading :is(button, a, input)` 的免拖拽规则扩展到 `.search-box`；检查 darwin 的 `.sidebar-top` 上边距与抽屉规则没有因删除按钮而错位；验证：在浏览器里给 `<html>` 手动设置 `data-desktop-platform` 为 `darwin` 与 `win32`，确认搜索框可点击输入、折叠按钮只出现一次、顶部没有多余空白，375px 宽度抽屉里搜索框占满一行。
- [x] 2.3 同步 `AGENTS.md`「Web 侧栏」一节里「每个面板头的「+」在该工作区新建会话，顶部主按钮在当前工作区新建」的描述：改为新建入口是面板体首行的 `.ws-new-row`（搜索期间隐藏），面板头悬停 `+` 作为折叠面板的快捷入口，顶部没有新建按钮，「添加工作区」使用 `folder-plus` 图标；验证：改后的文字与 `workspace-section.tsx`、`session-list.tsx` 的实际行为一致，并核对相关路径引用没有失效。
- [x] 2.4 更新 `desktop-chrome.test.tsx` 的第 4、5 项：macOS 下折叠按钮仍只在 `[data-sidebar-chrome-bar]` 内且 `.sidebar-heading` 里没有折叠按钮、有搜索输入；Windows 下 `.sidebar-heading` 含搜索输入与恰好一个折叠按钮；两种宿主下都没有 `.sidebar-new-btn`；同时核对 `workspace-sidebar.test.tsx`、`workspace-remove-ui.test.tsx`、`session-rename-ui.test.tsx` 里依赖顶部按钮或标题行结构的断言并按需调整；验证：`pnpm test packages/web/test/desktop-chrome.test.tsx packages/web/test/workspace-sidebar.test.tsx packages/web/test/workspace-remove-ui.test.tsx packages/web/test/session-rename-ui.test.tsx` 通过。

## 3. 添加工作区图标

- [x] 3.1 `session-list.tsx` 标题行的添加工作区按钮改用 `<Icon name="folder-plus">`，`aria-label`、`title`、`disabled` 与点击行为不变；验证：`workspace-tree.test.tsx` 现有的标题行按钮顺序断言（`sessions.filter`、`sessions.addWorkspace`）仍通过。
- [x] 3.2 在 `workspace-tree.test.tsx` 增加断言：添加工作区按钮的图标路径含 `M12 11v6`，且整个侧栏中不存在图标路径等于纯加号（`M12 5v14M5 12h14`）而名称为「添加工作区」的按钮；点击它只打开目录面板、`calls.create` 仍为空；验证：该文件测试通过。

## 4. 回归与整体验证

- [x] 4.1 运行 `pnpm check`（biome 与类型检查）与 `pnpm test packages/web`，确认 Web 包的全部测试通过，其中包含 `i18n-dictionary.test.ts`、`i18n-no-hardcoded.test.ts`、`theme-contrast.test.ts`（本次不新增 i18n 键与色值，不应需要改白名单）。
- [x] 4.2 在浏览器（`pnpm neko web`）里按多工作区场景手动验证并记录：当前工作区的新建行与切换当前工作区后行跟随、非当前与折叠面板的悬停 `+`、搜索期间无新建行、空工作区、同名目录、`disabled` 状态、三种主题、375px 抽屉；Windows 与 macOS 桌面端真机无法在本机验证，只做 `data-desktop-platform` 属性模拟，并在结果里如实说明。
  - 验证记录（agent-browser，隔离的 `neko web`，1280x800）：五个工作区（含两个同名 `app`、三个空工作区）里只有当前工作区有 `.ws-new-row`，点其他工作区的会话或面板头 `+` 新建后行跟着移到新的当前工作区；悬停、键盘 Tab 焦点环（顺序为面板头 `+`、`…`、再到新建行）、搜索命中时无新建行、点击后在对应工作区创建会话均正常；三种主题下对比度 5.69（樱花）至 8.71（夜墨），悬停底色下不低于 5.19；`data-desktop-platform` 用伪造的 `window.nekoDesktop` 模拟：darwin 折叠按钮只在 `.sidebar-chrome-bar`，win32 折叠按钮只在 44px 的 `.sidebar-heading`，搜索框与折叠按钮计算样式为 `no-drag`；390px 抽屉里搜索框占满一行、无折叠按钮。未能验证：`hover: none` 下的 44px（无头浏览器无法模拟，只确认了 CSSOM 里该规则在 `.chrome .ws-new-row` 之后、同层同特异性），以及 Windows 与 macOS 真机的拖拽区。

## 5. 点击面板头切换工作区

- [x] 5.1 `session-list.tsx` 的面板头点击改为 `onHeader`：当前工作区或 `disabled` 时 `toggle`，否则 `appActions.selectWorkspace(path)`（失败走 `reportError`，不关闭移动抽屉）；`workspace-section.tsx` 的 `onToggle` 改名 `onHeader`；验证：本组 5.2 的测试通过，`pnpm check` 通过。
- [x] 5.2 更新 `workspace-tree.test.tsx` 与 `workspace-remove-ui.test.tsx`：mock 的 `selectWorkspace` 记录 `calls.select` 并发布当前工作区；用例「折叠与展开当前面板并记住选择」「点非当前面板头切换为当前工作区、不新建会话、新建行随之移动并在再次点击时折叠」「网关忙时只折叠」；其余需要预先展开非当前面板的用例改用 `sidebarStateStore().toggle`；验证：`pnpm test packages/web` 通过。
- [x] 5.3 同步 `AGENTS.md`「Web 侧栏」一节：点非当前工作区的面板头即 `selectWorkspace`，只有当前工作区的面板头折叠或展开；验证：文字与 `session-list.tsx` 一致。
- [x] 5.4 在浏览器里验证：点非当前工作区的面板头后主区域切到它的最近会话、它成为当前并展开、新建行移过去、没有新建会话；点当前工作区的面板头只折叠；空工作区点击后进入空态；375px 抽屉里切换后抽屉保持打开。
  - 验证记录（隔离的 `neko web`，四个工作区）：点折叠且无会话的 gamma 的面板头，gamma 成为当前并展开、顶栏变为 gamma、主区域是 gamma 空态、会话数仍为 0；点有 1 个会话的 beta 的面板头，打开该会话；点当前的 beta 的面板头折叠，再点展开，会话不变；点 delta 的面板头再点它的新建行，delta 里创建出第 1 个会话；iPhone 14 模拟（390px）下点 gamma 的面板头后抽屉保持打开、新建行出现在 gamma。未验证：真实触屏的 `hover: none`。

## 6. 箭头拆成独立折叠按钮

- [x] 6.1 `workspace-section.tsx` 在 `.ws-header` 里新增 `button.icon-btn.ws-disclose`（`aria-expanded`、`aria-controls`、`aria-label` 与 `title` 为 `sessions.toggleWorkspace`，点击调用新属性 `onFold`）；`.ws-toggle` 去掉箭头与 `aria-expanded` / `aria-controls`，保留 `title={path}` 与 `onHeader`；`session-list.tsx` 传 `onFold={() => toggle(panel.path, current)}`；`zh.ts` 与 `en.ts` 新增 `sessions.toggleWorkspace`；`styles.css` 给 `.ws-disclose` 与调整后的 `.ws-toggle` 左内边距、`hover: none` 的边距；验证：`pnpm check` 通过，`i18n-dictionary.test.ts` 与 `i18n-no-hardcoded.test.ts` 通过。
- [x] 6.2 更新 `workspace-tree.test.tsx` 与 `workspace-remove-ui.test.tsx`：`aria-expanded` 与 `aria-controls` 断言改到 `.ws-disclose`，切换与「网关忙时只折叠」用例改为点 `.ws-toggle`；新增用例：箭头在非当前面板上只折叠或展开、不触发 `selectWorkspace`、`createSession` 与 `openSession`，网关忙时仍可点，名称区域没有 `aria-expanded`，点名称仍切换；当前工作区的名称区域仍折叠；验证：`pnpm test packages/web/test/workspace-tree.test.tsx packages/web/test/workspace-remove-ui.test.tsx` 通过。
- [x] 6.3 同步 `AGENTS.md`「Web 侧栏」一节：箭头是独立折叠按钮、名称区域负责切换，并删掉「要另设折叠控件」的说法；验证：文字与 `workspace-section.tsx` 一致。
- [x] 6.4 在浏览器里验证（1280px 与 390px 抽屉）：点非当前面板的箭头只展开、当前工作区与顶栏不变；点名称才切换；键盘 Tab 顺序为箭头、名称、面板头 `+`、`…`；悬停时箭头与名称各自高亮、`.ws-actions` 不与箭头重叠。
  - 验证记录（隔离的 `neko web`，四个工作区，真实指针点击）：点 alpha 名称使其成为当前（顶栏 alpha、新建行移到 alpha）；点 beta 箭头折叠再展开、点 gamma 箭头展开，三次操作后 alpha 仍是当前、顶栏不变、没有会话被创建或打开；点 gamma 名称切换为当前（顶栏 gamma），再点一次折叠。Tab 顺序为收起侧栏、筛选、添加工作区、箭头、名称、面板头 `+`、`…`、会话行。悬停箭头或名称时整条面板头同一底色（两个按钮的计算底色均为透明、面板头为 `sakura-50`，无接缝），悬停 `+` 只高亮该按钮，`.ws-actions` 不压住箭头；聚焦环距面板边缘 2px 余量（箭头左边距由 4px 调为 6px）。iPhone 14 模拟（390px）抽屉里点箭头、点名称后抽屉都保持打开。未验证：真实触屏的 `hover: none`（只用注入同等规则的样式近似，44px 箭头下名称与计数、`+`、`…` 仍放得下）、三种主题下箭头的对比（箭头沿用原 `ink-500`，未改色值）、Windows 与 macOS 真机。

## Workflow follow-up

- 评审通过后归档该变更，使 `openspec/specs/web-ui/spec.md` 的两条修改与一条新增生效。
- 发版说明（`docs/releases/vX.Y.Z.md`）可提一句：侧栏新建会话入口移入工作区面板，不涉及协议或数据变化。
