# Tasks

## 1. 桌面端默认隔离工作目录（`~/neko_workspace`）

- [x] 1.1 在 `apps/desktop/src/workspace-root.ts` 实现 `resolveDesktopWorkspaceRoot`（默认解析至 `join(homeDir, "neko_workspace")` 并递归创建目录，存在 `NEKO_DESKTOP_CWD` 时原样校验使用，同名非目录占位时抛出明确错误不回退主目录），并接入 `apps/desktop/src/main.ts` 替换原 `homedir()` 默认值；在 `apps/desktop/test/desktop-host.test.ts` 补充首次创建、已有目录、环境变量覆盖与普通文件占位报错用例并运行 `pnpm test apps/desktop/test/desktop-host.test.ts` 通过

## 2. 右侧面板桌面窗口按钮安全区与拖拽对齐

- [x] 2.1 为 `packages/web/src/client/components/{workspace-panel,job-panel,subagent-panel}.tsx` 顶部栏添加统一的 `right-panel-header` 类名与 `data-right-panel-header` 属性，并在 `packages/web/src/client/pages/chat-page.tsx` 与 `packages/web/src/client/components/top-bar.tsx` 传递 `rightPanelOpen` / `data-right-panel-open`，保证浏览器端结构不变
- [x] 2.2 在 `packages/web/src/client/styles.css` 桌面规则区为 `.right-panel-header` 配置 44px 拖拽区、Windows 右侧 `--desktop-inset-right`（138px）避让、宽屏展开右侧面板时释放 `.topbar` 右侧冗余留白，以及 `< 1024px` 覆盖态 macOS 左侧 `--desktop-inset-left` 避让；在 `packages/web/test/desktop-chrome.test.tsx` 补充三面板与顶栏安全区/属性断言并运行 `pnpm test packages/web/test/desktop-chrome.test.tsx` 通过

## 3. 桌面端与 Web 默认主题切换为「纸白」（`light`）

- [x] 3.1 更新 `packages/web/src/client/lib/appearance.ts`（`DEFAULT_APPEARANCE.theme = "light"`、`THEMES` 排序）、`packages/web/src/client/styles.css`（`@theme` 与 `:root, [data-theme="light"]` 对齐纸白，`[data-theme="sakura"]` 独立并保留专属阴影）、`packages/web/src/client/components/appearance-panel.tsx`（纸白居首）及 `packages/web/src/client/lib/i18n/{zh,en}.ts`（将「默认 / default」说明从樱花移至纸白），同步更新 `packages/web/test/{appearance,theme-contrast}.test.ts` 与 `packages/web/test/appearance-settings.test.tsx` 并运行通过
- [x] 3.2 更新 `apps/desktop/src/window-chrome.ts`（导出 `DEFAULT_DESKTOP_THEME = "light"` 并用于解析回落与默认窗口配置）及 `apps/desktop/src/main.ts`（冷启动默认主题改为 `DEFAULT_DESKTOP_THEME`），同步更新 `apps/desktop/test/desktop-host.test.ts` 与 `packages/web/test/desktop-chrome.test.tsx` 默认主题断言并运行通过

## 4. 精简桌面端内置 `runtime/node_modules`

- [x] 4.1 在 `scripts/stage-desktop-runtime.ts` 实现 `pruneRuntimeDependencies`（基于根 `package.json` `dependencies` BFS 保留可达生产依赖，剔除 workspace 前端包与 `.d.ts`/`.d.mts`/`.d.cts`/`.map`/文档/未引用 `src/` 目录），并在 `verifyStagedRuntime` 增加防前端冗余包与防 `.d.ts`/`.map` 残留的校验断言
- [x] 4.2 在 `apps/desktop/test/runtime-staging.test.ts` 补充依赖图裁剪、保留 `LICENSE` 与必需运行时文件、以及前端包/`.d.ts`/`.map` 残留拒绝用例，运行 `pnpm test apps/desktop/test/runtime-staging.test.ts` 通过

## 5. 全链路集成验证

- [x] 5.1 运行 `pnpm build`、`pnpm check` 与 `pnpm test apps/desktop packages/web` 全部通过（零类型与格式错误）
- [x] 5.2 运行 `pnpm build:release` 与 `node scripts/package-desktop.ts`，验证精简后的 `apps/desktop/build/runtime/node_modules` 文件数与体积大幅下降（不含 `mermaid` 等前端包与 `.d.ts`/`.map`）且通过最终打包产物的运行时完整性校验与真实内置网关冒烟验证
