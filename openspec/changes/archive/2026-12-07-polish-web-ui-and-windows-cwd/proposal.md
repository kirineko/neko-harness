# Proposal

## Why

实际验收 Web 与桌面端时暴露了 6 项影响日常观感与跨平台稳定性的问题：导出菜单的「包含思考过程」选项在未勾选时完全看不到复选框；侧栏「搜索会话」聚焦时出现内嵌双框并截断放大镜图标；工作区下拉列表按旧到新顺序排列，最近活跃的项目反而在底部；默认侧栏宽度 `256px` 偏窄导致常规会话标题频繁截断；技能市场与设置页的「返回聊天」按钮位置与样式在桌面端明显割裂；Windows 桌面端经应用内更新重启后，因更新器以 `%TEMP%` 启动且未显式重置子进程工作目录，导致新版主进程与网关进程工作目录泄漏到 `C:\Users\...\AppData\Local\Temp`。

## What Changes

- **导出菜单「包含思考过程」显式复选框**：将 `.export-check` 改为可见的 `16px x 16px` 圆角方框（未勾选带边框、勾选后填色并显示勾选图标），并在该选项上方加分隔线，与格式导出动作清晰区分。
- **搜索会话单层聚焦样式**：取消 `.search-box` 内层 `<input>` 的全局焦点 `box-shadow`，改为由外层 `.search-box:focus-within` 统一呈现干净的单层聚焦高亮。
- **工作区列表按最近活跃时间倒序**：工作区切换器渲染时按 `max(该工作区最新会话的 messageTime, workspace.createdAt)` 倒序排序（同时间按 `createdAt` 倒序），新添加与最近活跃的工作区排在顶部。
- **侧栏初始宽度调整为 `280px`**：将桌面左侧会话栏默认宽度从 `256px` 提升至 `280px`（`200px–440px` 拖拽范围不变），同步更新布局常量、CSS 与 `index.html` 首屏恢复脚本。
- **统一技能市场与设置页的顶栏与「返回聊天」导航**：设置页与技能市场共用一致的顶部一体化栏（浏览器与桌面端 44px 拖拽区/平台安全区避让一致），两页的「返回聊天」按钮在完全相同的左上角位置与统一样式下呈现，并消除设置页在 Windows 左侧栏顶部多余的 52px 留白。
- **修复 Windows 更新重启后工作目录泄漏至 `%TEMP%`（四层兜底）**：
  - `apps/desktop/native/windows-updater.c`：`CreateProcessW` 重启应用时显式传入 `g_install_dir` 作为 `lpCurrentDirectory`，不再继承 `neko-updater.exe` 的 `%TEMP%`；
  - `apps/desktop/src/main.ts`：解析出默认隔离工作目录 `workspaceRoot` 后立即 `process.chdir(workspaceRoot)`，彻底隔离宿主进程工作目录；
  - `packages/web/src/gateway-spawn.ts`：拉起网关子进程时在 `spawn()` 中同步设置 `cwd: options.cwd`；
  - `packages/gateway/src/gateway.ts`：`loadNekoConfig(options.configDir ?? options.cwd)` 优先从 `--cwd` 查找配置而非继承的 `process.cwd()`。

## Capabilities

### New Capabilities

（无新增独立能力，全部变更归属既有能力演进。）

### Modified Capabilities

- `web-ui`: 补全导出菜单「包含思考过程」的可见选择框呈现；修正侧栏搜索框聚焦环为外层统一单环；工作区下拉列表按最近活跃时间倒序排列；将左侧会话栏默认宽度调整为 `280px`；统一技能市场与设置页顶部栏与「返回聊天」按钮位置及样式。
- `desktop-app`: 明确设置页与技能市场在桌面端共用统一顶栏与一致的「返回聊天」位置；要求 Windows 更新重启后的主进程与网关子进程不得继承 `%TEMP%` 作为工作目录，始终收敛至已解析的默认隔离工作目录或安装目录。

## Impact

- **受影响代码**：`packages/web`（`export-menu.tsx`、`session-list.tsx`、`settings-shell.tsx`、`skills-page.tsx`、`layout.ts`、`styles.css`、`index.html`、`gateway-spawn.ts` 及相关测试）、`packages/gateway`（`gateway.ts` 及测试）、`apps/desktop`（`main.ts`、`native/windows-updater.c` 及测试）。
- **协议与数据影响**：无网关应用协议变更，无 SQLite schema 变更；不删除既有用户已登记的工作区（历史残留的 `Temp` 工作区可经既有移除入口清除）。
