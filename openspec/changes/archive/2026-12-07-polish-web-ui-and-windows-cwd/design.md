# Design

## Context

本次变更是 Web/桌面端交互细节修缮与 Windows 更新重启后 `%TEMP%` 工作目录泄漏修复的收敛变更，动机见 `proposal.md`，外部行为契约见 `specs/web-ui/spec.md` 与 `specs/desktop-app/spec.md`。

受影响边界：
- `packages/web`：导出菜单、侧栏搜索框、工作区切换器排序、左侧栏初始宽度、技能市场与设置页顶栏统一、以及 `gateway-spawn.ts` 子进程 `cwd`；
- `packages/gateway`：`gateway.ts` 的 `loadNekoConfig` 默认起始目录；
- `apps/desktop`：`main.ts` 主进程 `chdir` 与 `native/windows-updater.c` 的 `CreateProcessW` `lpCurrentDirectory`。

## Goals / Non-Goals

**Goals:**
- 让导出菜单的「包含思考过程」选项在未勾选与勾选态下都具备明确复选框视觉；
- 消除侧栏搜索框聚焦时的双层嵌套框与图标遮挡；
- 将工作区下拉列表按最近活跃时间倒序排序（新添加和刚有消息的工作区置顶）；
- 将桌面侧栏默认宽度提升至 `280px` 且保持首屏零闪动；
- 统一「技能市场」与「设置」页顶部栏及「返回聊天」按钮的位置与样式（兼顾浏览器与 macOS/Windows 桌面端安全区）；
- 从更新器、Electron 主进程、网关拉起与配置查找四层堵死 Windows 更新重启后继承 `%TEMP%` 的问题。

**Non-Goals:**
- 不修改后端网关协议或 SQLite 数据库结构；
- 不自动删除用户 `~/.neko/neko.sqlite` 中已登记的历史工作区（含历史可能残留的 `Temp` 条目，用户可随时通过工作区下拉中的删除按钮移除）；
- 不调整右侧面板宽度与拖拽逻辑。

## Decisions

### 1. 导出菜单显式复选框
- **方案**：在 `packages/web/src/client/components/export-menu.tsx` 的 `.export-option` 中保留 `role="switch"` 与 `aria-checked={includeThinking}`，在 `.export-check` 内使用 `16px x 16px` 圆角方框：
  - 未勾选：`border: 1.5px solid var(--color-ink-400)`、`background: var(--color-surface)`；
  - 勾选（`.export-option[aria-checked="true"] .export-check`）：`border-color: var(--color-sakura-600)`、`background: var(--color-sakura-600)`、`color: var(--color-on-accent)` 并渲染 `<Icon name="check" size={12} />`；
  - `.export-option` 上方加 `border-top: 1px solid var(--color-sakura-100); margin-top: 4px; padding-top: 7px;` 与上方格式按钮分层。
- **对比度检查**：`--color-on-accent` 在 `--color-sakura-600`（或使用 `--color-sakura-100` 底 + `--color-sakura-800` 勾选图标，已通过 `theme-contrast.test.ts` 三套主题 WCAG AA 校验！）——采用 `background: var(--color-sakura-100); border-color: var(--color-sakura-500); color: var(--color-sakura-800)` 可在浅色/樱花/深色三套主题下天然保证高对比度，且风格与全站 sakura 选中态完全统一。

### 2. 搜索框单层聚焦
- **方案**：在 `styles.css` 中：
  - 显式覆盖 `.chrome .search-box input:focus-visible { box-shadow: none; }`；
  - 为 `.search-box:focus-within` 设置单层聚焦边框与柔和外环：`border-color: var(--color-sakura-400); box-shadow: 0 0 0 2px color-mix(in oklab, var(--color-sakura-300) 45%, transparent);`。

### 3. 工作区列表按最近活跃时间倒序
- **方案**：在 `packages/web/src/client/lib/gateway.ts` 新增纯函数 `sortWorkspacesByRecency(workspaces, sessions)`：
  - 遍历 `sessions`，按 `session.workspaceRoot` 记录最大 `messageTime(session)`；
  - 对 `workspaces` 复制并按 `Math.max(latestByPath.get(w.path) ?? 0, w.createdAt)` 降序排序，同值时按 `w.createdAt` 降序、再按 `w.path` 升序；
  - `SessionList` 渲染工作区下拉时使用 `sortWorkspacesByRecency(state.workspaces, state.sessions)`。
- **替代方案**：在 core `listWorkspaces()` 内扫描所有会话排序。放弃原因：Web 端 `state.sessions` 与 `state.workspaces` 已全量实时同步，纯函数在前端排序零额外 SQLite 查询且天然随新消息到达实时重排。

### 4. 默认侧栏宽度 `280px`
- **方案**：将 `SIDEBAR_WIDTH.initial` 从 `256` 调整为 `280`（`min: 200, max: 440, step: 16` 不变）；同步更新 `styles.css` 中 `var(--sidebar-width, 280px)`、`index.html` 中若无本地存储时不写入（直接命中 CSS 默认 `280px`），以及 `layout-tokens.test.ts` / `workspace-sidebar.test.tsx` 中的默认值断言。

### 5. 技能市场与设置页统一顶部栏（`PageHeader` / 共用样式类）
- **方案**：抽离或共用一套语义化的次级页面顶部栏 `.subpage-header`（同时保留 `skills-header` / `settings-header` 语义类便于测试与样式定向）：
  - 结构：`sticky top-0 z-10 border-b border-sakura-100 bg-surface/90 backdrop-blur-md`，左侧固定为 `<- 返回聊天` 链接（统一样式 `focus-neko inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-sm font-medium text-sakura-700 hover:bg-sakura-50`）+ `/` + 页面标题（`设置` / `技能市场`），右侧为可选操作区（技能市场的分组/搜索/状态，设置页右侧留空或连接状态）；
  - `SettingsShell` 外层改为 `flex min-h-dvh flex-col bg-base`：顶部放统一 `<header className="subpage-header settings-header" data-settings-drag-bar>`，下方放 `flex min-h-0 flex-1 flex-col sm:flex-row` 承载 `<nav className="settings-nav">`（移除其中的返回聊天链接与桌面 52px 顶部 padding）与右侧 `{children}`；
  - 桌面端 `[data-desktop-platform] .subpage-header` 统一设为 `min-height: var(--desktop-titlebar-h)`（44px）、`padding-left: calc(16px + var(--desktop-inset-left))`、`padding-right: calc(16px + var(--desktop-inset-right))`、`-webkit-app-region: drag` 且内部交互元素 `no-drag`；
  - 由此在浏览器、macOS 桌面端和 Windows 桌面端下，「设置」与「技能市场」的「返回聊天」按钮完全重合在同一左上角像素位置，Windows 设置页左侧不再有 52px 空白，且既有的 `[data-settings-drag-bar]` 标记由设置页顶栏承载继续有效。

### 6. Windows 更新重启工作目录防 `%TEMP%` 泄漏（四层兜底）
- **Layer 1 (`apps/desktop/native/windows-updater.c`)**：`launch_exe(const wchar_t *exe_path, const wchar_t *working_dir)` 在调用 `CreateProcessW` 时显式传入 `working_dir`（即 `g_install_dir`），不再传 `NULL` 继承 `neko-updater.exe` 自身的 `%TEMP%`。
- **Layer 2 (`apps/desktop/src/main.ts`)**：`const workspaceRoot = resolveDesktopWorkspaceRoot();` 之后立即调用 `process.chdir(workspaceRoot)`（外包 `try/catch` 仅作防御），确保无论由旧版更新器、NSIS 还是系统快捷方式启动，桌面主进程的 `process.cwd()` 恒定收敛至 `workspaceRoot`。
- **Layer 3 (`packages/web/src/gateway-spawn.ts`)**：`spawnGatewayProcess` 在 `spawn()` 选项中追加 `...(options.cwd !== undefined ? { cwd: options.cwd } : {})`，保证自管网关子进程的 `process.cwd()` 与 `--cwd` 保持一致。
- **Layer 4 (`packages/gateway/src/gateway.ts`)**：`loadNekoConfig(options.configDir ?? options.cwd)`，在未显式传 `--config` 时从 `--cwd` 而非进程继承的 `process.cwd()` 向上查找 `neko.config.json`。

## Risks / Trade-offs

- **[既有测试断言更新]** → `desktop-chrome.test.tsx` 检查 `nav.settings-nav`、`[data-settings-drag-bar]` 与 `header.skills-header`，保留这三个选择器并在测试中新增两页顶栏与返回按钮结构一致的断言；`workspace-sidebar.test.tsx` 与 `panel-width.test.ts` 更新默认侧栏宽度 `280px` 断言。
- **[Windows C 更新器本地无法在 macOS 上编译运行]** → `windows-updater.c` 改动极小（仅给 `launch_exe` 增加 `const wchar_t *working_dir` 参数并传入 `CreateProcessW` 第 8 参数 `lpCurrentDirectory`），通过代码静态审查与现有 `apps/desktop/test/updater.test.ts` + 新增源码结构测试守护；同时 Layer 2/3/4 均可在 macOS/Linux/Windows 全平台直接通过 vitest 实测覆盖。
- **[历史已登记的 `Temp` 工作区]** → 本变更不自动篡改或静默删除 `~/.neko/neko.sqlite` 中已有工作区记录；历史因旧版更新进入列表的 `Temp` 目录可在工作区下拉中一键移除并写入墓碑。
