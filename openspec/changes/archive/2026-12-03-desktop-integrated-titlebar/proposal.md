# Proposal

## Why

当前 `neko harness` 桌面端使用操作系统默认窗口框架与独立标题栏，在 macOS 与 Windows 上均会在应用顶栏之上额外多出一条独立的系统标题白条（Windows 下还带有默认菜单栏），与内置侧栏和主顶栏叠成双层头部，且侧栏展开时在侧栏右上角与主顶栏左上角同时存在两个重复的侧栏折叠按钮，视觉割裂、占用纵向空间。本变更将其重构为原生一体化无白条窗口设计，让侧栏与主画布无缝贯通至窗口顶边，并与三套外观主题（樱花 / 纸白 / 夜墨）保持一致的跨平台原生体验。

## What Changes

- **Electron 主进程一体化窗口与主题同步（`apps/desktop`）**：
  - macOS 采用 `titleBarStyle: "hidden"` 与精确居中对齐的 `trafficLightPosition`，使红黄绿交通灯自然嵌入应用顶部区域；监听 `enter-full-screen` / `leave-full-screen` 并推送窗口状态至渲染进程，全屏隐藏交通灯时自动取消左侧留白。
  - Windows 采用 `titleBarStyle: "hidden"` + 原生 `titleBarOverlay` 并移除/隐藏默认菜单栏（`autoHideMenuBar` + 移除应用菜单），避免顶部出现白条与 `File / Edit` 菜单栏；按三套主题（`sakura` / `light` / `dark`）同步 `titleBarOverlay` 符号色、`backgroundColor` 与 `nativeTheme.themeSource`，消除启动闪白与深色模式下窗口按钮不可辨识问题。
  - 在受限 `preload` 桥接（`window.nekoDesktop`）上扩展只读平台标识与轻量窗口外观/全屏同步方法，不暴露任何 Node / Electron 原始对象，保持 `contextIsolation: true`、`sandbox: true` 安全边界。
- **前端全路由一体化顶栏与轻量融合（`packages/web`）**：
  - 仅在桌面宿主（`<html data-desktop-platform="darwin|win32|linux">`）激活一体化标题栏留白、窗口拖拽区（`-webkit-app-region: drag`）与交互元素免拖拽（`no-drag`），浏览器 `neko web` 布局完全保持不变。
  - **聊天页（`/`）**：侧栏贯通至顶边，桌面端在 macOS 下将交通灯安全区与侧栏折叠按钮置于同一顶行；侧栏展开时隐藏主顶栏中重复的折叠按钮，仅在侧栏收起或窄屏抽屉模式下于主顶栏左侧显示展开按钮（macOS 侧栏收起时自动避让交通灯）；主区顶栏采用与画布通透融合的无硬底边轻量化样式，Windows 右侧预留原生窗口按钮安全区。
  - **设置页（`/settings/*`、`/about`）与技能市场（`/skills` 及详情抽屉）**：补齐顶部贯通拖拽区与平台安全留白，确保 macOS 交通灯不遮挡返回链接、Windows 窗口控制按钮不遮挡右上角操作按钮与抽屉关闭键。
  - 外观主题切换（`appearance.ts`）在桌面宿主下自动同步至主进程更新窗口底色与 Windows `titleBarOverlay` 图标颜色。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `desktop-app`：新增「一体化无白条窗口标题栏与主题联动」需求，明确桌面应用在 macOS 与 Windows 上均取消独立系统标题白条（及 Windows 默认菜单栏），采用与界面融为一体的可拖拽顶部区域、平台窗口控件避让（含 macOS 全屏自适应）、全路由一致适配以及三套主题实时联动，同时保持浏览器 Web 端布局与安全隔离边界不变。

## Impact

- `apps/desktop/src/`：`main.ts`（`BrowserWindow` 一体化参数、全屏事件、Windows 菜单隐藏与 `setTitleBarOverlay` 同步）、`ipc-channels.ts`、`preload.ts`，新增纯模块 `window-chrome.ts`（集中封装平台 `BrowserWindow` 配置、主题色映射与安全校验，便于单测）。
- `packages/web/src/client/`：`lib/desktop-bridge.ts`（扩展可选的窗口平台/全屏/主题同步接口）、`lib/desktop-chrome.ts`（初始化 `data-desktop-platform` / `data-desktop-fullscreen` 与主题联动）、`lib/appearance.ts`（主题变化时通知桌面宿主）、`components/session-list.tsx`、`components/top-bar.tsx`、`components/settings-shell.tsx`、`pages/chat-page.tsx`、`pages/skills-page.tsx`、`styles.css`。
- 测试：`apps/desktop/test/desktop-host.test.ts`（或独立 `window-chrome.test.ts`）覆盖 macOS/Windows 窗口配置、主题到 `titleBarOverlay` 色值映射及 IPC 校验；`packages/web/test/` 覆盖桌面一体化属性切换、侧栏折叠按钮去重、全屏取消留白及浏览器端无副作用。
- 不在范围内：不重做侧栏业务结构与品牌欢迎页排版、不修改网关协议或 CLI/TUI、不改变 macOS 关窗留驻与 Windows 关末窗退出生命周期。
