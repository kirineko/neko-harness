# Proposal

## Why

`neko-harness` 目前只能通过文件、shell 与通用 MCP 工作，无法操作没有命令行或 API 的本机原生 GUI 应用。把 Cua Driver 直接写进用户的 `mcp.json` 也不可行：实测它一次暴露 63 个工具（声明约 21.2 万字符），`standard` 模式下无需询问即可读取任意窗口与整屏截图，而现有权限档位在 `ask` 下每次点击都要逐条审批、在默认 `yolo` 下完全不拦。我们需要在 macOS 与 Windows 的桌面端和 Web 端提供一套默认关闭、由 neko 受管托管、支持一键安装驱动与权限配置、按应用授权且能力完整的实验性桌面控制（Computer Use）功能。

## What Changes

本变更新增**实验性**的桌面控制（Computer Use），默认关闭，**仅面向 macOS 与 Windows 上的桌面端（`apps/desktop`）与 Web 端（`packages/web`）**；Linux 暂不提供（报告 `unsupported_platform`），裁剪 TUI 与移动端相关功能（移动端不支持该功能，TUI 不新增桌面控制命令或专门界面）。

- **受管内置 MCP 命名空间 `cua` + 按需加载（不写 `mcp.json`）**：底层以持久 Stdio MCP 连接 neko 私有的受限（`bounded`）`cua-driver serve` 守护进程；模型侧通过受管内置扩展注册 `cua` 工具命名空间（`cua__<tool>`），在常规模式下配合 `tool_search` 按需加载精选原生工具（不预灌 21 万字符声明，也不出现在用户 MCP 配置中）。
- **大幅放开 Cua Driver 核心与高阶能力（最多 27 个精选工具）**：
  - **应用与窗口发现**：`cua__list_apps`、`cua__launch_app`（支持打开本地文件/URL 与新实例选项）、`cua__list_windows`（枚举已授权应用的窗口、弹窗与面板）、`cua__get_guide`（按需查阅驱动内置操作指南）。
  - **窗口观察与校验**：`cua__get_window_state`（无障碍树、`since: "latest"` 差异重读、`query` 过滤与窗口截图）、`cua__zoom`（高密度界面局部高清放大与 `from_zoom` 坐标回映射）、`cua__verify_state`（结构化断言校验）。
  - **完整交互与窗口管理**：`cua__click`、`cua__double_click`、`cua__right_click`、`cua__move_cursor`（窗口内悬停）、`cua__drag`、`cua__scroll`、`cua__type_text`（支持 AX 写入与像素聚焦输入）、`cua__set_value`、`cua__press_key`、`cua__hotkey`（组合快捷键）、`cua__invoke_menu`（原生菜单栏路径调用）、`cua__set_window_frame`（窗口位置与尺寸调整）。
  - **批量与脚本化编排**：`cua__run_steps`（支持 `wait_for`、`expect`、按角色/名称寻址与尾部差异观察）与 `cua__run_script`（驱动内置隔离 JS 沙箱，单次调用完成循环、分支与等待，实测每次内部调用同样受驱动能力清单强制约束）。
  - **可配置子能力**：支持**前景激活与前景输入**（`cua__bring_to_front` 与 `delivery_mode: "foreground"` / `foreground_fallback`，默认随桌面控制开启，可在设置中关闭，解决 Electron/Canvas/游戏后台输入无效问题）、**系统剪贴板读写**（`cua__clipboard_read` / `cua__clipboard_write`，默认关闭的子开关）与**会话轨迹及视频录屏**（`cua__start_recording` / `cua__stop_recording` / `cua__get_recording_state`，默认关闭的子开关，输出强制限制在 neko 受管目录）。不开放整屏自由截图（`get_desktop_state`）、进程强杀（`kill_app`）与接管已登录浏览器的 `browser_*` 工具。
- **macOS / Windows 驱动下载更新、权限检测与权限配置 UI**：
  - 支持在未安装或有新版本时，由用户在桌面端 / Web 设置页一键触发驱动下载安装与升级（macOS 调用官方 `install.sh`、Windows 调用官方 `install.ps1`，强制附加 `--no-connect` / `-NoConnect` 避免改动其他 AI 工具配置，自动继承 neko 网络代理配置；升级走 `cua-driver update --apply`），实时展示安装状态与日志摘要。
  - macOS 提供无弹窗只读权限检测（辅助功能与屏幕录制）及一键权限配置动作：运行 `cua-driver permissions grant` 交互向导、直达系统设置「辅助功能」与「屏幕录制」面板、在 Finder 中定位 `/Applications/CuaDriver.app`。
  - Windows 提供驱动健康检测（`doctor`）、交互式桌面会话校验与进程完整性级别（UIPI / 管理员窗口限制）状态提示及目录定位入口。
- **按应用授权与双重边界**：模型首次通过 `cua__launch_app` 打开或附着某应用时暂停询问用户（仅本次运行、本会话允许、始终允许、拒绝），`yolo` 档位下同样生效；已授权应用内的观察与操作免逐次审批。终端、IDE、文件管理器、密码管理器、浏览器与系统设置标记为敏感应用（高风险提示且不可始终允许）；neko 自身与驱动自身不可授权。驱动侧以 `bounded` 能力清单强制隔离，启动后先做越界自检，自检失败则整体不可用。
- **单一控制方、截图上限与模式边界**：同一时间仅一个主会话持有桌面控制，持有期间显示状态条并可一键立即停止（直接终止私有守护进程）；模型上下文中的窗口截图保留上限，会话记录与界面保留全部；Plan 模式与全部子 agent 均禁用 `cua` 命名空间。
- **客户端范围裁剪与 Gateway 契约（BREAKING）**：
  - 仅在桌面端与 Web 端提供 `/settings/computer-use` 设置页（含总开关、子能力开关、驱动安装/升级、权限检测与配置、始终允许应用列表、立即停止）、聊天区应用授权卡片、`cua__*` 专用工具卡与桌面控制状态条。
  - 裁剪 TUI 与移动端：TUI 不提供 `/computer` 命令或应用授权交互；移动端不支持桌面控制，移动 API 不投射应用授权条目且拒绝对其提交决定，`apps/mobile` 无需改动。
  - 新增服务器级 `neko.computer-use` 服务与会话视图字段，`APPLICATION_PROTOCOL` 由 `22` 升至 `23`；移动 API v1 保持向后兼容。

## Capabilities

### New Capabilities

- `computer-use`: 实验性桌面控制的开关与子能力配置、macOS/Windows 驱动安装更新与系统权限检测配置、受管 `cua` 工具命名空间与能力范围、按应用授权与双重边界自检、单一控制方与停止、截图策略与平台边界（macOS/Windows 支持，Linux 暂不支持）。

### Modified Capabilities

- `tool-approvals`: 求值顺序加入先于 `yolo` 的桌面控制应用授权护栏；切至 `yolo` 不自动放行应用授权；新增 `sensitive_app` 风险标记。
- `plan-mode`: 规划模式下不提供也不执行任何 `cua__*` 桌面控制工具。
- `subagents`: 任何角色的子 agent 都不具备 `cua` 桌面控制扩展与工具。
- `codemode`: 脚本调用 `cua` 命名空间工具时同样受应用授权护栏、驱动受限清单与规划模式约束。
- `prompt-context`: 启用桌面控制时注入 `cua` 命名空间与桌面控制操作规则。
- `session-gateway`: 新增服务器级桌面控制管理服务（含驱动安装更新与权限配置动作）、会话视图控制状态与应用授权数据，应用协议版本升至 23。
- `web-ui`: 桌面端与 Web 共用新增实验性桌面控制设置页（含驱动下载更新与权限配置 UI）、应用授权卡片、`cua__*` 工具卡与桌面控制状态条。
- `mobile-api`: 明确移动端不支持桌面控制，应用授权请求不进入移动审批列表且拒绝移动端决定。

## Impact

- **Core (`packages/core`)**: 新增 `src/computer-use/` 模块（驱动发现、官方安装/升级执行器、macOS/Windows 权限探测与系统设置跳转、私有 `bounded` 守护进程与持久 Stdio MCP 客户端、能力清单生成与越界自检、应用分类与目录、精选 `cua__*` 扩展与参数/结果拦截器、互斥控制权与录屏目录托管、上下文截图上限）；修改 `config.ts`、`storage-maintenance.ts`、`tool-approvals.ts`、`permissions.ts`、`agent-change.ts`、`mcp-tools.ts`（`tool_search` 启用条件）、`subagents.ts`、`plan.ts`、`prompt/prompt.ts`、`projection.ts`、`runtime.ts`、`application-version.ts`（协议 23）与 `i18n/protected-terms.json`。
- **Gateway (`packages/gateway`)**: `contract.ts`、`server-services.ts`、`client-session.ts`、`session-host.ts`、`gateway.ts`、`index.ts` 新增 `neko.computer-use` 服务与会话视图字段；`mobile/adapter.ts` 过滤应用授权条目并拒绝移动端决定。
- **Web & Desktop (`packages/web`, `apps/desktop`)**: `packages/web` 新增 `/settings/computer-use` 页面与组件（驱动下载/升级进度、权限状态与一键配置、子能力开关、已授权应用管理、立即停止）、应用授权卡片、`cua__*` 工具卡（截图放大、分步与脚本调用摘要、录屏目录打开）与状态条，同步 `zh`/`en` 文案；`apps/desktop` 复用同一前端与网关服务，并在退出生命周期确保网关托管的私有驱动进程干净终止。
- **TUI & Mobile (`packages/tui`, `apps/mobile`)**: TUI 仅在 `approval-dock.ts` 忽略 `computer_app` 条目以免阻塞输入，不新增命令或界面；`apps/mobile` 零改动。
- **外部依赖**: 不新增 npm 依赖（直接复用 `@earendil-works/pi-mcp` 的 `McpClient` + `StdioTransport`）；运行时在 macOS 与 Windows 上使用用户已安装或通过设置页一键安装的 `cua-driver`（最低 0.73.7）。
- **文档与测试**: 更新 `docs/dev/tools.md`、`docs/dev/clients.md`、`docs/mobile/api-v1.md`、`docs/ROADMAP.md`；以可注入的假驱动进程覆盖安装、权限、边界自检、授权与全套工具单测，并在 macOS 与 Windows 执行真实驱动验证。
