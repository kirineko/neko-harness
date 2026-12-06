# Tasks

## 1. 导出菜单复选框与搜索框聚焦样式

- [x] 1.1 更新 `packages/web/src/client/components/export-menu.tsx` 与 `packages/web/src/client/styles.css`：将「包含思考过程」的 `.export-check` 改为 `16px x 16px` 可见圆角方框（未勾选带边框、勾选后高亮填色并渲染 `<Icon name="check" size={12} />`），在选项上方添加分隔线；补充或更新导出菜单测试并验证 `pnpm test packages/web/test/session-export.test.ts` 通过
- [x] 1.2 更新 `packages/web/src/client/styles.css`：为 `.chrome .search-box input:focus-visible` 清除内层 `box-shadow`，改为在 `.search-box:focus-within` 统一呈现干净单层聚焦边框与柔和外光晕；在 `packages/web/test/layout-tokens.test.ts`（或样式测试）断言搜索输入聚焦样式规则存在且通过

## 2. 工作区按最近活跃倒序与默认侧栏宽度

- [x] 2.1 在 `packages/web/src/client/lib/gateway.ts` 新增纯函数 `sortWorkspacesByRecency(workspaces, sessions)`（按 `max(最新未归档会话 messageTime, createdAt)` 降序，同值按 `createdAt` 降序、再按 `path` 升序）并在 `packages/web/src/client/components/session-list.tsx` 接入；新增单元测试覆盖新添加置顶、旧工作区有新消息置顶与无会话回退并运行验证
- [x] 2.2 将 `packages/web/src/client/lib/layout.ts` 的 `SIDEBAR_WIDTH.initial` 更新为 `280`，同步更新 `packages/web/src/client/styles.css` 中的 `var(--sidebar-width, 280px)` 与相关测试（`layout-tokens.test.ts`、`panel-width.test.ts`、`workspace-sidebar.test.tsx`），运行对应测试确认全部通过

## 3. 统一技能市场与设置页顶部栏与返回聊天导航

- [x] 3.1 更新 `packages/web/src/client/components/settings-shell.tsx`、`packages/web/src/client/pages/skills-page.tsx` 与 `packages/web/src/client/styles.css`：为两页建立统一顶栏 `.subpage-header`（分别保留 `settings-header`/`data-settings-drag-bar` 与 `skills-header` 语义标记），将「返回聊天」按钮与 `/` + 页面大区标题统一置于顶栏左上角同一坐标与样式，移除设置页左侧栏中的返回链接及桌面端多余 52px 顶边距；更新 `packages/web/test/desktop-chrome.test.tsx` 验证两页顶栏与返回链接结构一致并通过

## 4. 修复 Windows 更新重启后 `%TEMP%` 工作目录泄漏

- [x] 4.1 更新 `apps/desktop/native/windows-updater.c`：`launch_exe` 接收 `const wchar_t *working_dir` 并在 `CreateProcessW` 第 8 参数传入 `g_install_dir`（替代 `NULL`），并在 `apps/desktop/src/main.ts` 解析 `workspaceRoot` 后立即 `process.chdir(workspaceRoot)`；补充 `apps/desktop/test/updater.test.ts` 源码/行为断言并验证通过
- [x] 4.2 更新 `packages/web/src/gateway-spawn.ts` 在 `spawn()` 中同步传入 `cwd: options.cwd`，更新 `packages/gateway/src/gateway.ts` 使 `loadNekoConfig` 默认回落到 `options.configDir ?? options.cwd`；补充对应单元测试验证网关子进程工作目录与配置查找起点不依赖外部继承的 `process.cwd()` 并运行通过

## 5. 集成验证

- [x] 5.1 运行 `pnpm build`、`pnpm test packages/web packages/gateway apps/desktop` 与 `pnpm check`，确认全量构建、测试与 Biome / TypeScript 检查全部通过
