# Tasks

## 1. Electron 主进程一体化窗口配置与 IPC 桥接

- [x] 1.1 新增纯模块 `apps/desktop/src/window-chrome.ts`，定义 `DESKTOP_TITLEBAR_HEIGHT`（44px）、三套主题色板（`sakura` / `light` / `dark` 与 Web 样式表一致）、`parseDesktopTheme` 白名单校验及跨平台 `buildWindowChromeOptions`（macOS `titleBarStyle: "hidden"` + `trafficLightPosition`、Windows `titleBarStyle: "hidden"` + `titleBarOverlay` + `autoHideMenuBar`、其他平台保留原生框架并隐藏菜单栏），并在 `apps/desktop/test/desktop-host.test.ts` 中新增单元测试验证各平台配置与主题色映射，运行 `pnpm test apps/desktop/test/desktop-host.test.ts` 验证通过
- [x] 1.2 扩展 `apps/desktop/src/ipc-channels.ts`、`apps/desktop/src/preload.ts` 与 `apps/desktop/src/main.ts`：向 `window.nekoDesktop` 暴露同步只读 `platform`、`getWindowState`、`subscribeWindowState` 与 `setWindowTheme`；主进程在创建 `BrowserWindow` 时应用 `buildWindowChromeOptions`、非 macOS 移除默认菜单栏、监听 `enter-full-screen` / `leave-full-screen` 广播全屏状态并处理主题同步（更新 `nativeTheme.themeSource`、窗口底色与 Windows `setTitleBarOverlay`）；运行 `node scripts/build-desktop.ts` 与 `pnpm --filter @neko-harness/desktop run check` 验证编译与类型检查通过

## 2. Web 客户端桌面宿主桥接与全屏/主题同步

- [x] 2.1 更新 `packages/web/src/client/lib/desktop-bridge.ts`（增加可选的 `platform`、`getWindowState`、`subscribeWindowState`、`setWindowTheme` 类型定义以保持既有 mock 兼容）并新增 `packages/web/src/client/lib/desktop-chrome.ts`，在 `packages/web/src/client/main.tsx` 首帧挂载前同步写入 `data-desktop-platform`、订阅全屏状态维护 `data-desktop-fullscreen` 并订阅 `appearanceStore()` 实时同步主题；新增 `packages/web/test/desktop-chrome.test.ts` 验证 macOS / Windows 属性注入、全屏切换、主题联动与浏览器端零副作用，运行 `pnpm test packages/web/test/desktop-chrome.test.ts` 验证通过

## 3. 全路由一体化布局与轻量无底边顶栏样式

- [x] 3.1 在 `packages/web/src/client/styles.css` 中新增仅在 `[data-desktop-platform]` 作用域下生效的一体化 CSS 变量（`--desktop-titlebar-h`、`--desktop-inset-left`、`--desktop-inset-right` 及 macOS 全屏重置）与 `.desktop-drag` / 交互控件自动 `no-drag` 规则，并适配桌面端 `.topbar` 通透无硬底边风格与 `.sidebar-chrome-bar` 样式；运行 `pnpm --filter @neko-harness/web run build` 验证样式编译无报错
- [x] 3.2 更新 `packages/web/src/client/components/session-list.tsx`、`packages/web/src/client/components/top-bar.tsx` 与 `packages/web/src/client/pages/chat-page.tsx`：桌面侧栏展开时隐藏 `TopBar` 中重复的侧栏折叠按钮（仅收起或移动端展示），macOS 侧栏顶部与交通灯同行承载折叠按钮与拖拽条，Windows 侧栏顶行与主顶栏支持拖拽并避让右侧覆盖按钮，窄屏抽屉避让 macOS 交通灯；在 `packages/web/test/desktop-chrome.test.ts` 或 `packages/web/test/chat-page-interactions.test.tsx` 中补齐折叠按钮去重与桌面顶栏属性断言，运行 `pnpm test packages/web/test/chat-page-interactions.test.tsx packages/web/test/desktop-chrome.test.ts` 验证通过
- [x] 3.3 更新 `packages/web/src/client/components/settings-shell.tsx` 与 `packages/web/src/client/pages/skills-page.tsx`：为设置页（左侧导航顶区 + 右侧内容贯通拖拽条）和技能市场（sticky 顶栏 + 详情抽屉顶栏）补齐桌面端拖拽区与 macOS/Windows 窗口控件安全避让，并在 `packages/web/test/desktop-chrome.test.ts` 补齐设置页与技能市场的桌面布局结构断言，运行 `pnpm test packages/web/test/desktop-chrome.test.ts packages/web/test/desktop-update-ui.test.tsx` 验证通过

## 4. 全量验证与桌面构建校验

- [x] 4.1 运行 `pnpm build`、`node scripts/build-desktop.ts` 与 `pnpm check`，确认根项目、Web 客户端与桌面端类型检查与 Biome 校验全部通过
- [x] 4.2 运行相关测试套件（`pnpm test apps/desktop packages/web/test/desktop-chrome.test.ts packages/web/test/desktop-update-ui.test.tsx packages/web/test/chat-page-interactions.test.tsx packages/web/test/appearance.test.ts packages/web/test/appearance-settings.test.tsx packages/web/test/theme-contrast.test.ts`），确认桌面端与 Web 端全部测试通过且浏览器 `neko web` 无回归
