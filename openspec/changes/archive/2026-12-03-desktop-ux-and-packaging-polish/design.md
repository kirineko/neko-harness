# Design

## Context

参见 [proposal.md](./proposal.md) 了解背景与动机。本变更同时涉及桌面宿主（`apps/desktop`）、Web 客户端样式与外观状态（`packages/web`）以及桌面运行时组装脚本（`scripts/stage-desktop-runtime.ts`），不改动网关协议、移动端 API 或 SQLite 存储结构。

## Goals / Non-Goals

**Goals:**
- 桌面应用（macOS & Windows）在无 `NEKO_DESKTOP_CWD` 覆盖时自动隔离默认工作目录至 `~/neko_workspace`，避免暴露整个用户主目录。
- 修复聊天页全部三个右侧面板（工作区、后台任务、子智能体）在 Windows 桌面端与原生窗口控制覆盖按钮重合的问题，并兼顾桌面中窄屏（900px–1023px）双端覆盖避让。
- 将 Web 与桌面端默认主题统一切换为「纸白」（`light`），且保持首屏零闪烁与完整 WCAG AA 对比度守护。
- 将桌面端内置 `runtime/node_modules` 从 ~26,000 文件 / 337 MB 精简至仅含根生产依赖可达子图与运行时必需文件（~4,500 文件 / ~60 MB），显著缩短 Windows NSIS 解压与安装耗时，同时维持默认压缩与打包后冒烟门禁。

**Non-Goals:**
- 不改变 CLI（`neko tui` / `neko web` / `neko serve`）默认工作目录（仍使用 `process.cwd()`）。
- 不删除老用户已在 `~/.neko/neko.sqlite` 中登记的 `~` 工作区。
- 不将 NSIS 压缩改为 `store`（会令下载包体积膨胀至 ~260–300 MB），也不引入在线下载安装器（`nsis-web`）。
- 不移除「樱花」主题或更改三套主题既有的色阶取值。

## Decisions

### 1. 桌面默认工作目录解析抽为纯辅助函数 `resolveDesktopWorkspaceRoot`

- **做法**：在 `apps/desktop/src/workspace-root.ts`（或 `apps/desktop/src/window-state.ts` 旁的独立小模块）提供 `resolveDesktopWorkspaceRoot(options)`：
  - 优先使用非空 `env.NEKO_DESKTOP_CWD`（不做隐式创建，直接走 `normalizeWorkspace` 校验，保持显式覆盖语义）；
  - 未指定时使用 `join(homeDir, "neko_workspace")`，先调用 `mkdirSync(target, { recursive: true })`（或异步 `mkdir`），再调用 `normalizeWorkspace(target)` 返回规范化真实路径；
  - 若路径被普通文件占位或无权限创建，`mkdir` / `normalizeWorkspace` 抛出明确错误，绝不静默回落到 `homeDir`。
- **备选方案与取舍**：直接内联在 `apps/desktop/src/main.ts` 难以单测；抽成可注入 `homeDir` / `env` 的辅助函数后可在 `desktop-host.test.ts` 中覆盖首次创建、已有目录、显式覆盖与普通文件占位报错。

### 2. 聊天页右侧面板统一 `.right-panel-header` 避让与 `.topbar` 动态释放

- **做法**：
  - 在 `WorkspacePanel`、`JobPanel`、`SubagentPanel` 的顶部栏统一加上语义类名 `right-panel-header`（以及 `data-right-panel-header` 便于测试断言）。
  - 在 `packages/web/src/client/styles.css` 顶层（`@layer` 之外，紧随 `[data-desktop-platform]` 规则区）增加：
    - `[data-desktop-platform] .right-panel-header`：`min-height: var(--desktop-titlebar-h)`（44px）、`-webkit-app-region: drag`、`user-select: none`；内部 `:is(button, a, input, select)` 设为 `no-drag`。
    - `[data-desktop-platform="win32"] .right-panel-header`：`padding-right: calc(16px + var(--desktop-inset-right))`（避让右上角 138px 窗口按钮）。
    - `@media (max-width: 1023.999px)` 下 `[data-desktop-platform="darwin"] .right-panel-header`：`padding-left: calc(16px + var(--desktop-inset-left))`（900px–1023px 全屏覆盖态避让 macOS 左上角交通灯）。
  - `ChatPage` 计算 `rightPanelOpen = jobsOpen || workspaceOpen || subagentOpen` 并传给 `TopBar`（`data-right-panel-open={rightPanelOpen ? "true" : "false"}`）；在 `@media (min-width: 1024px)` 下 `[data-desktop-platform="win32"] .topbar[data-right-panel-open="true"]` 将 `padding-right` 收回到 `16px`，避免右侧面板展开时主顶栏出现冗余的 138px 空白。
- **备选方案与取舍**：
  - 方案 B：把三个右侧面板改成放在 `TopBar` 下方（高度 `calc(100dvh - 44px)`）。这会打破现有全高右侧栏的视觉层次（顶栏与聊天区对齐、右侧栏通顶），且影响 Web 浏览器端既有布局。
  - 选择方案 A：Web 浏览器端完全零改动，桌面端通过平台属性 CSS 精准避让且三面板顶栏与 44px 拖拽条齐平。

### 3. 默认主题统一迁至「纸白」（`light`）且保持零首屏闪烁

- **做法**：
  - `packages/web/src/client/lib/appearance.ts`：`DEFAULT_APPEARANCE.theme` 改为 `"light"`；`THEMES` 顺序调整为 `["light", "sakura", "dark"]`。
  - `packages/web/src/client/styles.css`：
    - 将 `@theme { ... }` 内的颜色与阴影基准令牌更新为「纸白」配色（与 `[data-theme="light"]` 一致）；
    - 将 `:root` 绑定改为 `:root, [data-theme="light"]`，将 `[data-theme="sakura"]` 独立成显式选择器块（并补齐其专属 `--shadow-*` 字面量，确保在「纸白」默认主题下外观页的「樱花」预览卡与切换至「樱花」后阴影与原版完全一致）。
    - `index.html` 首屏脚本无需修改：未保存 `neko.appearance` 时不写 `data-theme`，CSS 直接命中 `:root`（纸白）；已保存 `sakura` 或 `dark` 时立即写 `data-theme="sakura"|"dark"`，零闪烁。
  - `packages/web/src/client/components/appearance-panel.tsx` 与 `i18n/{zh,en}.ts`：`THEME_OPTIONS` 将 `light` 排在第一位，将「默认 / default」说明移至 `appearance.theme.lightBlurb`，移除 `appearance.theme.sakuraBlurb` 中的「默认 / default」。
  - `apps/desktop/src/window-chrome.ts` 与 `apps/desktop/src/main.ts`：导出 `DEFAULT_DESKTOP_THEME = "light"`，替换 `parseDesktopTheme`、`buildWindowChromeOptions` 及 `main.ts` 初始回落的 `"sakura"`。
  - 同步更新受默认主题断言影响的 Web/Desktop 单元测试（`theme-contrast.test.ts`、`appearance.test.ts`、`appearance-settings.test.tsx`、`desktop-chrome.test.tsx`、`desktop-host.test.ts`）。

### 4. 内置 `runtime/node_modules` 依赖图裁剪与非运行时文件清理

- **做法**：在 `scripts/stage-desktop-runtime.ts` 的 `runPnpmHoistedProdInstall` 与 `pruneRuntimePlatformBinaries` 之后（`verifyStagedRuntime` 之前）增加确定性的精简步骤 `pruneRuntimeDependencies(nodeModulesDir, expectedDependencies)`：
  1. **可达根依赖图保留**：从根 `package.json` 的 `dependencies` 出发，沿每个包 `package.json` 的 `dependencies` + `optionalDependencies`（及已实际存在的 `peerDependencies` 中被顶层引用的包，注意排查 `@earendil-works/*` 是否需要任何可选 peer）执行 BFS，得到可达包集合 `keepPackages`。删除 `node_modules` 下不在 `keepPackages` 中的全部顶层包与作用域包（直接剔除 `mermaid`、`es-toolkit`、`@mermaid-js/*`、`highlight.js`、`cytoscape*`、`elkjs`、`katex`、`react`、`react-dom`、`lodash-es`、`@types/*` 等 workspace 前端/类型包）。
  2. **非运行时文件裁剪**：在保留的包目录内安全删除：
     - 类型声明文件：`*.d.ts`、`*.d.mts`、`*.d.cts`
     - Source map：`*.map`（含 `.js.map`、`.mjs.map`、`.cjs.map`、`.d.ts.map`）
     - 文档：`README*`、`CHANGELOG*`、`HISTORY*`（保留 `LICENSE*` / `NOTICE*` 满足开源合规）
     - 已知纯 TS 源码备份目录：当包同时存在编译产物目录（`dist/` / `lib/` / 顶层 `.mjs`/`.js`）且 `package.json` 的 `main`/`exports` 不引用 `src/` 时，删除包内 `src/` 目录（例如 `openai/src`、`@anthropic-ai/sdk/src`）。
  3. **校验守护**：在 `verifyStagedRuntime` 中增加断言，确认精简后的 `node_modules` 不含已知前端冗余包（如 `mermaid`、`react-dom`、`highlight.js`、`katex`）且不含 `.d.ts` / `.map` 文件，同时继续严格校验全部根生产依赖版本、关键 worker/wasm/原生二进制与无符号链接。
- **备选方案与取舍**：
  - 方案 B：不在 `stageDir` 中拷贝 `pnpm-workspace.yaml` 与子包 `package.json`，单独生成单包锁文件安装。但 `pnpm-lock.yaml` 包含 workspace importers 结构，剥离 `pnpm-workspace.yaml` 会破坏 `--frozen-lockfile --offline`。
  - 方案 C：关闭 NSIS 压缩（`compression: "store"`）。下载包会从 ~130 MB 涨到 ~280 MB，网络慢的用户下载反倒更慢。
  - 选择方案 A：保留 `--frozen-lockfile --offline` 的零网络可复现组装链路，再按依赖图精确裁剪，下载体积减 ~70 MB、落盘文件数减 ~83%（~25,882 → ~4,500），并由打包后真实网关冒烟测试端到端验证运行时无缺失依赖。

## Risks / Trade-offs

- **[Risk] 依赖图 BFS 漏掉某包的隐式 peerDependency（如 `@earendil-works/pi-ai` 或 `chord` 运行时加载的 peer）** → **Mitigation**：BFS 同时检查 `peerDependencies` 中已在 `node_modules` 存在且非前端白名单排除（如 `react`/`react-dom`、`@types/*`）的包，或者显式排除前端/类型包的同时以 `peerDependenciesMeta[pkg].optional` 区分；更重要的是 CI 与本地均会跑 `verifyPackagedDesktopRuntime` + 打包二进制真实网关 `smokeTestPackagedGateway`，任何 `ERR_MODULE_NOT_FOUND` 会立即拦截。
- **[Risk] 删除某包内 `src/` 目录误删运行时加载的源码** → **Mitigation**：仅当 `package.json` 的 `main` / `module` / `exports` / `bin` 字符串化后不包含 `src/` 路径引用，且包内存在 `dist/` 或编译 `.js`/`.mjs` 时才删 `src/`，否则保留。
- **[Risk] 切换默认主题为「纸白」后，部分旧测试硬编码断言初始主题为 `sakura` 或 CSS `@theme` 为粉色** → **Mitigation**：任务清单显式覆盖全量 Web 与 Desktop 外观/对比度/chrome 单元测试更新，并跑完整 `pnpm check` + `pnpm test`。
- **[Risk] 老用户桌面端 `desktop-window.json` 里残留 `"theme": "sakura"`，升级后首帧可能闪一下樱花底再切到纸白** → **Mitigation**：首次渲染 `startDesktopChrome()` 会把新的默认 `"light"` 立即同步到主进程并覆写 `desktop-window.json`，从第二次启动起首帧即为纸白，影响仅限升级后的单次启动，无需写破坏性迁移。

## Migration Plan

- 无需数据迁移与协议升级。
- 实施完成并通过 `pnpm build`、`pnpm check`、Web/Desktop 测试与本地 `node scripts/package-desktop.ts`（含真实网关冒烟与文件数/体积核验）后，按常规发版流程推送补丁版本。
