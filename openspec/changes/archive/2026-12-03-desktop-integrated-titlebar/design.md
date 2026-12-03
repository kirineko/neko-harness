# Design

## Context

详见 `proposal.md` 与 `specs/desktop-app/spec.md`。当前桌面端主进程（[apps/desktop/src/main.ts](file:///Users/kirineko/Github/neko-harness/apps/desktop/src/main.ts)）以默认系统框架创建 `BrowserWindow`，未设置 `titleBarStyle`、`backgroundColor` 或 Windows 菜单隐藏；受限 `preload` 桥接（[apps/desktop/src/preload.ts](file:///Users/kirineko/Github/neko-harness/apps/desktop/src/preload.ts)）目前仅暴露 4 个桌面更新方法。Web 客户端（`packages/web/src/client/`）拥有 3 个顶层布局外壳：聊天页（`ChatPage` = `SessionList` + `TopBar`）、设置页（`SettingsShell`）与技能市场（`SkillsPage` + 详情抽屉），并通过 `appearanceStore()` 维护三套主题（`sakura` / `light` / `dark`）。

## Goals / Non-Goals

**Goals:**
- 在 macOS 与 Windows 上消除独立系统标题白条与 Windows 默认菜单栏，采用统一的 `44px` 顶部一体化拖拽区，让侧栏与主区贯通至窗口顶边。
- 确保窗口控件安全区在全路由（聊天页侧栏展开/收起/窄屏抽屉、设置页、技能市场与详情抽屉）与全屏切换下零遮挡、交互控件零拖拽劫持。
- 三套主题（樱花 / 纸白 / 夜墨）与 Electron 窗口底色、`nativeTheme.themeSource` 及 Windows `titleBarOverlay` 符号色实时同步。
- 浏览器访问 `neko web` 时不注入任何桌面平台属性与一体化样式，保持零回归；`preload` 保持 `contextIsolation: true`、`sandbox: true` 安全边界。

**Non-Goals:**
- 不手绘自定义红黄绿或最小化/最大化/关闭按钮（坚持使用系统原生交通灯与 Windows 原生 WCO，保持系统手势、Aero Snap 悬浮布局菜单与辅助功能完整）。
- 不重排侧栏内容结构或修改欢迎页视觉元素（如品牌标识位置、工作区切换器形态）。
- Linux 下因桌面环境窗口装饰差异较大，仅隐藏默认菜单栏并同步底色，不强行启用无边框标题栏。

## Decisions

### D1：跨平台 Electron 窗口配置集中在纯模块 `apps/desktop/src/window-chrome.ts`

- **选择**：新增无 Electron 副作用的纯模块 `apps/desktop/src/window-chrome.ts`，集中定义：
  - `DESKTOP_TITLEBAR_HEIGHT = 44`
  - `DESKTOP_THEME_PALETTES`（与 `packages/web/src/client/styles.css` 三套主题 token 精确对齐）：
    - `sakura`：`backgroundColor: "#fefcfe"`, `overlayColor: "#00000000"`, `symbolColor: "#322b34"`, `nativeThemeSource: "light"`
    - `light`：`backgroundColor: "#f7f8fa"`, `overlayColor: "#00000000"`, `symbolColor: "#222731"`, `nativeThemeSource: "light"`
    - `dark`：`backgroundColor: "#0e1116"`, `overlayColor: "#00000000"`, `symbolColor: "#e6e9ee"`, `nativeThemeSource: "dark"`
  - `parseDesktopTheme(raw: unknown): DesktopThemeId`（IPC 入口白名单校验，非法值回落 `"sakura"`）
  - `buildWindowChromeOptions(platform, theme)`：
    - `darwin`：`{ backgroundColor, titleBarStyle: "hidden", trafficLightPosition: { x: 16, y: 16 } }`（12px 交通灯在 44px 顶部条中精确垂直居中）
    - `win32`：`{ backgroundColor, titleBarStyle: "hidden", autoHideMenuBar: true, titleBarOverlay: { color: "#00000000", symbolColor, height: 44 } }`
    - 其他平台：`{ backgroundColor, autoHideMenuBar: true }`
- **原因**：纯模块不依赖 Electron 运行时，可在 Vitest 中全平台矩阵覆盖单测；所有色值、高度与校验逻辑单一来源。
- **注意（macOS 菜单保留）**：仅在 `process.platform !== "darwin"` 时执行 `Menu.setApplicationMenu(null)` / `win.removeMenu()`，macOS 必须保留默认应用菜单以维持 `Cmd+C/V/A/Q/W` 等标准快捷键。

### D2：受限 `preload` 桥接扩展与首帧无闪烁同步

- **选择**：在 `DESKTOP_IPC` 与 `preload.ts` 中新增最小化窗口桥接能力：
  - 同步只读属性 `platform: process.platform`（Electron sandboxed preload 原生提供 `process.platform`），供渲染进程在 React 首帧挂载前同步写入 `<html data-desktop-platform="...">`，避免任何首屏布局跳动。
  - `getWindowState(): Promise<DesktopWindowState>` 与 `subscribeWindowState(cb)`（返回 `{ platform, fullScreen }`），主进程在 `BrowserWindow` 上监听 `enter-full-screen` / `leave-full-screen` 实时广播，使 macOS 全屏隐藏交通灯时同步切换 `<html data-desktop-fullscreen="true">`。
  - `setWindowTheme(theme: string): void`（单向 `ipcRenderer.send`），主进程经 `parseDesktopTheme` 校验后同步更新 `nativeTheme.themeSource`、`win.setBackgroundColor(...)`，并在 `win32` 上调用 `win.setTitleBarOverlay(...)`。
- **兼容性**：在 `packages/web/src/client/lib/desktop-bridge.ts` 中将新增字段声明为可选（`platform?` / `getWindowState?` / `subscribeWindowState?` / `setWindowTheme?`），既有只 mock 4 个更新方法的 Web 测试无需大改。

### D3：CSS 平台变量驱动的全路由一体化布局与拖拽安全

- **选择**：新增 `packages/web/src/client/lib/desktop-chrome.ts`，由 `main.tsx` 在 `appearanceStore().start()` 之后、`createRoot().render()` 之前调用：
  - 仅在 `getDesktopBridge()` 存在且 `platform` 为 `"darwin"` / `"win32"` 时于 `<html>` 设置 `data-desktop-platform`，订阅窗口全屏状态同步 `data-desktop-fullscreen`，并订阅 `appearanceStore()` 同步调用 `setWindowTheme(theme)`。
  - 在 `styles.css` 中全部通过 `[data-desktop-platform="darwin"]` 与 `[data-desktop-platform="win32"]` 作用域生效：
    - `--desktop-titlebar-h: 44px`
    - macOS：`--desktop-inset-left: 78px`、`--desktop-inset-right: 0px`；全屏时 `[data-desktop-fullscreen="true"]` 将 `--desktop-inset-left` 重置为 `0px`。
    - Windows：`--desktop-inset-left: 0px`、`--desktop-inset-right: 138px`。
    - 定义 `.desktop-drag`（仅在 `[data-desktop-platform]` 下启用 `-webkit-app-region: drag`），并对内部所有交互元素（`button, a, input, select, textarea, [role="button"], .open-split`）强制 `-webkit-app-region: no-drag`，避免点击或输入被拖拽吞掉。
- **各路由具体适配**：
  1. **聊天页（`SessionList` + `TopBar`）**：
     - 侧栏折叠按钮去重：桌面端侧栏展开时（`!mobile && sidebarOpen`），`TopBar` 不渲染重复的折叠按钮；侧栏收起或窄屏移动端时，`TopBar` 左侧呈现展开按钮。
     - `SessionList`：在 macOS 桌面端侧栏最顶部增加 `44px` 拖拽栏（`.sidebar-chrome-bar`），左侧留白避让交通灯、右侧放折叠按钮 `[||]`，`.workspace-heading` 紧随其下；Windows 无左侧交通灯，侧栏顶行直接包含工作区切换器与右侧折叠按钮并支持空白处拖拽；窄屏抽屉在 macOS 桌面端顶部增加安全内边距。
     - `TopBar`：在桌面端改为 `min-height: 44px`、通透无硬底边（`background: transparent; border-bottom-color: transparent`）、支持拖拽；侧栏收起或移动端时（`data-sidebar-open="false"`）左侧增加 `var(--desktop-inset-left)` 避让交通灯，右侧统一增加 `var(--desktop-inset-right)` 避让 Windows WCO 按钮。
  2. **设置页（`SettingsShell`）**：
     - 桌面端在左侧导航栏顶部预留 `44px` 可拖拽安全区（macOS 交通灯落在 `← 返回对话` 上方空白区，不遮挡链接），在右侧内容列顶部提供 `44px` 贯通拖拽条并避让 Windows 右上角按钮；窄屏横排模式下顶部导航条同时避让左右平台安全区并可拖拽。
  3. **技能市场（`SkillsPage`）**：
     - 顶部 sticky `<header>` 在桌面端启用可拖拽并按平台增加左右安全内边距（左避 macOS 交通灯、右避 Windows 按钮）；右侧技能详情抽屉（`<aside>`）的 `<header>` 在 Windows 桌面端增加右侧安全内边距，避免关闭 `×` 按钮被 `- □ ×` 遮挡。

## Risks / Trade-offs

- **[Risk] Windows `titleBarOverlay` 覆盖层与右侧固定抽屉/弹窗右上角关闭键重叠** → 对 `TopBar`、`SettingsShell`、`SkillsPage` 顶栏及技能详情抽屉顶栏统一增加 `var(--desktop-inset-right)`；常规居中 `Modal` 对话框不会触及窗口最右上角，不受影响。
- **[Risk] 拖拽区域（`-webkit-app-region: drag`）意外吞掉按钮点击、输入框聚焦或文本选择** → 仅将顶部的 `44px` chrome 条标记为 `.desktop-drag`，并统一通过后代选择器为所有交互控件设置 `-webkit-app-region: no-drag`，绝不在内容区或输入框启用 drag。
- **[Risk] Electron 启动首次加载窗口前，默认底色与用户上次保存的 `dark` 主题不一致导致瞬间闪白** → `main.ts` 已使用 `show: false` + `ready-to-show` 才显示窗口，且 `index.html` 首屏脚本与 `startDesktopChrome()` 均在 `ready-to-show` 之前同步执行并通知主进程更新底色与 `titleBarOverlay`，可避免可见闪白。
- **[Risk] 浏览器 `neko web` 或现有单测受桌面端样式与去重按钮影响** → 一体化 CSS 严格限定在 `[data-desktop-platform]` 属性下；`TopBar` 折叠按钮去重在桌面宽度展开侧栏时生效（收起与移动端保留），并经既有测试及新增单测全量回归验证。
