# Design

## Context

动机见 `proposal.md`。以下是修订方案所依据的代码现状与本机实测结论（macOS arm64，`cua-driver` 0.73.7，2026-12-16）。

**仓库架构现状**

- `apps/desktop`（Electron，`neko-app://app`）与 `packages/web`（`pnpm neko web`）共用同一套 React 客户端（`packages/web/src/client`）、本机管理接口（`packages/web/src/local-api.ts`）与本地网关（`packages/gateway`）。因此一套 Gateway 服务 + Web UI 同时覆盖 macOS / Windows 的桌面端与 Web 端。
- `packages/core` 已内建 `@earendil-works/pi-mcp`（`McpClient`、`StdioTransport`）与 `@earendil-works/pi-durable/tool-search`（`ToolNamespace` + `deferred: true` 按需加载）：
  - `codemode: "off"` 时通过 `tool_search` 按需将命名空间下的工具加载进模型上下文，零初始声明膨胀；
  - `codemode: "on" | "only"` 时移除 `tool_search`，脚本通过 `describeNamespace("cua")` / `api("cua")` / `tools.cua.<tool>(...)` 发起嵌套调用，每次嵌套调用仍完整经过 `ToolRegistration.execute` 与 `neko-tool-approvals`。
- 子 agent 在 `subagents.ts` 中按扩展名过滤（可对所有角色统一剔除桌面控制扩展）。
- 网络代理配置已集中于 `packages/core/src/network-proxy.ts`，可为驱动安装/更新子进程生成代理环境变量。
- 应用协议版本当前为 `22`。

**接入方式与驱动能力实测（`cua-driver` 0.73.7）**

针对「接入方式是否采用 MCP」对四种底层通信方式及模型侧暴露形态进行了实测对比：

| 通信方式 | 5 次调用耗时 | 连接态能力（快照令牌 / `zoom` / 录屏 / 虚拟光标） | 结论 |
| --- | --- | --- | --- |
| **持久 Stdio MCP（`cua-driver mcp --embedded --socket <endpoint>`）** | **3 ms**（~0.6 ms/次） | 完整绑定连接生命周期 | **采用**：复用现有 `@earendil-works/pi-mcp`，跨 macOS Unix Socket 与 Windows Named Pipe 行为一致，无需分配端口 |
| 本地 Streamable HTTP MCP（`CUA_DRIVER_RS_MCP_HTTP_PORT` + Bearer Token） | ~5 ms | 完整 | 不采用：需动态挑选本机 TCP 端口，Windows 下存在防火墙授权弹窗风险 |
| 单次 CLI 子进程（`cua-driver call --socket <endpoint>`） | 73 ms（Windows 更高） | 无持久连接租约，`start_recording` 等依赖连接态的工具受限 | 不采用：每次工具调用均产生进程创建开销且丢失连接级会话态 |
| 裸连守护进程 Socket / Pipe | ~2 ms | 需自行维护会话协议 | 不采用：实测返回 `{"ok":false,"error":"Unknown method: initialize"}`，属驱动内部非公开 RPC 协议，无跨版本兼容承诺 |

**更多关键实测纠正与发现**

1. **macOS 直接 `spawn` 即可归属 `CuaDriver.app` 的 TCC 权限（无需 `open -n -g`）**：直接由 Node `spawn("/Applications/CuaDriver.app/Contents/MacOS/cua-driver", ["serve", "--socket", sock, "--no-permissions-gate", "--permission-mode", "bounded", ...])`，驱动内置的 `responsibility_spawnattrs_setdisclaim`（`disclaim_env: true`）自动将负责进程归属到 `com.trycua.driver`（`/Applications/CuaDriver.app`）。实测后台 `get_window_state` 完整返回无障碍树与 ScreenCaptureKit 窗口截图，且 Node 拥有直属子进程句柄、`stderr` 与退出事件，桌面端（Electron）与 Web 端（CLI 网关）共用同一份 `CuaDriver.app` 权限且与 Windows 启动模型完全统一。
2. **Capability Manifest v3 精确结构与高阶能力验证**：
   - 顶层字段为 `version: 3`、`expires_after`、`idle_timeout`、`allow.tools` 与 `resources`（`desktop`、`apps`、`clipboard`、`files` 等均位于 `resources` 下）。
   - 在 `resources.desktop.display: false` 且应用配置 `windows: all` 时，**`list_windows({ pid })` 实测完全可用**（可列出已授权应用的新弹窗、模态框与面板）。
   - **`run_script` 实测逐条受 `bounded` 清单约束**：沙箱 JS 内调用 `await cua.launch("com.apple.calculator")`（清单外应用）立即以 `outside the capability manifest` 拒绝，不会越界。
   - **剪贴板与录屏清单边界**：剪贴板需在清单声明 `resources.clipboard.system_clipboard.content_kind: [types, text, image, file_url]`；单步窗口轨迹录制（`record_video: false`）在 `display: false` + `resources.files.write: [dir, dir/**]` 下即可工作，MP4 屏幕视频录制（`record_video: true`）需 `resources.desktop.display: true`（此时只要 `get_desktop_state` 不在 `allow.tools` 中，整屏截图工具依然被驱动拒绝，屏幕坐标输入由 neko 拦截层禁止）。
3. **官方安装器无侵入参数**：macOS `https://cua.ai/driver/install.sh`（支持 `--no-connect --no-test --no-modify-path` / `CUA_DRIVER_NO_CONNECT=1`）校验 `SHA256SUMS` 并部署 `/Applications/CuaDriver.app` 与 `~/.local/bin/cua-driver`；Windows `https://cua.ai/driver/install.ps1`（支持 `-NoConnect -NoTest -NoAutoStart -NoPathUpdate`）校验 `SHA256SUMS` 与 Cua AI Authenticode 签名并部署至 `%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe`；升级统一支持 `cua-driver check-update --json` 与 `cua-driver update --apply`。

## Goals / Non-Goals

**Goals:**

- 聚焦 **macOS 与 Windows** 上的 **桌面端（`apps/desktop`）与 Web 端（`packages/web`）**，提供默认关闭的实验性桌面控制。
- 提供完整的驱动生命周期管理 UI：未安装时一键下载安装、新版本升级、只读权限/环境检测与一键打开系统权限设置或官方授权向导。
- 底层采用私有 `bounded` 守护进程 + 持久 Stdio MCP，模型侧采用受管内置 `cua` 命名空间 + `tool_search` 按需加载，释放最多 **27 个精选原生工具**（覆盖窗口发现、局部放大、断言、全套鼠键/菜单/窗口几何、批量 `run_steps`、脚本 `run_script`，以及可选的前景控制、剪贴板与录屏）。
- 按应用授权独立于权限档位（`yolo` 下同样询问），由 neko 拦截层与驱动 `bounded` 能力清单双重强制，且同一时间单一主会话持有控制、随时可见可停。

**Non-Goals:**

- **暂不支持 Linux**（直接报告 `unsupported_platform`），不随 neko 安装包捆绑分发驱动二进制。
- **裁剪移动端与 TUI 功能**：移动端不支持桌面控制（`apps/mobile` 零改动，移动 API 过滤应用授权请求并拒绝决定）；TUI 不新增 `/computer` 命令、设置面板、应用授权交互或状态栏指示。
- 不写入用户的 `~/.neko/mcp.json`，也不在 MCP 服务设置页展示驱动。
- 不开放整屏自由截图（`get_desktop_state`）、强杀进程（`kill_app`）、屏幕全局坐标输入与接管浏览器 Profile 的 `browser_*` 工具。
- 不构成 OS 级进程沙箱（`bash`、`job` 与用户自配 MCP 不受桌面控制应用清单限制，在风险确认中明示）。

## Decisions

### D1 受管内置 MCP 命名空间 `cua` + `tool_search` 按需加载

- **底层传输**：neko 使用 `@earendil-works/pi-mcp` 的 `McpClient` + `StdioTransport` 连接 `cua-driver mcp --embedded --socket <endpoint>`，指向 neko 自己拉起的私有 `cua-driver serve` 守护进程（macOS 为 `<tmp>/neko-cua-<hash>.sock`，避免 `nekoDir` 路径过长触发 Unix socket 长度上限；Windows 为 `\\.\pipe\neko-cua-<hash>`）。
- **模型侧暴露**：新增内置 Durable 扩展 `neko-computer-use`（`COMPUTER_USE_EXTENSION_NAME`），声明 `ToolNamespace` `cua`，将白名单筛选并包装后的工具注册为 `cua__<tool>`（全部 `deferred: true`、`replay: "unsafe"`）。
  - `codemode: "off"` 时：`createMcpToolSearchExtension(hasDeferredMcp || hasComputerUse)` 自动启用 `tool_search`，模型仅在需要桌面控制时按需加载对应 `cua__*` 工具的完整原生参数 schema，初始上下文开销仅百余字符命名空间摘要。
  - `codemode: "on" | "only"` 时：遵循既有命名空间机制，脚本经 `tools.cua.<tool>(...)` 嵌套调用，每次嵌套调用同样走完整授权与拦截逻辑；`agentSyncChange` 在进出 Plan 模式时同步保留已通过 `tool_search` 加载的 `cua__*` 工具。
- **理由**：彻底解决「单一 `computer` 工具把参数压扁导致只能开放 9 个残缺动作」与「直出 63 个 MCP 工具吃掉 21.2 万字符」的两难，同时保持不污染 `mcp.json`。

### D2 精选工具白名单（最多 27 个）与三项子能力开关

对驱动 `tools/list` 返回的 63 个工具按白名单精选并经 neko 拦截层包装，分为基础常开（21 个，其中 `run_script` 随边界策略受控）与子能力开关控制（6 个）：

| 分组 | 开放工具（注册为 `cua__<name>`） | 拦截层增强与约束 |
| --- | --- | --- |
| 应用与指南（4） | `list_apps`、`launch_app`、`list_windows`、`get_guide` | `list_apps` 走一次性目录运行时并附加授权分类（最多 200 条）；`launch_app` 触发按应用授权并记录 `pid ↔ appId`、`window_id ↔ appId`；`list_windows` 强制校验 `pid` 已授权 |
| 观察与断言（3） | `get_window_state`、`zoom`、`verify_state` | 校验 `(pid, window_id)` 归属已授权应用；按当前模型图片能力自动注入截图压缩策略或 `include_screenshot: false` |
| 窗口交互与几何（12） | `click`、`double_click`、`right_click`、`move_cursor`、`drag`、`scroll`、`type_text`、`set_value`、`press_key`、`hotkey`、`invoke_menu`、`set_window_frame` | 校验 `(pid, window_id)` 归属已授权应用并自动按已知 `window_id` / 快照补全 `pid`，拒绝 `scope: "desktop"` 或 `target.kind: "desktop"`；前景开关关闭时强制 `delivery_mode: "background"` |
| 批量与脚本（2） | `run_steps`、`run_script` | `run_steps` 预检所有步骤引用的 `app`/`pid`/`window_id` 均已授权且归属一致，前景开关关闭时禁止 `foreground_fallback: true`；`run_script` 由驱动 `bounded` 清单逐次强制拦截未授权应用与清单外工具，并在关闭前景控制或开启录屏（清单启用 `desktop.display`）时禁用，确保脚本无法绕过前景或桌面坐标限制 |
| 子能力：前景控制（默认开，1） | `bring_to_front`（及输入工具的 `delivery_mode: "foreground"` / `foreground_fallback`） | 设置项 `allowForeground`（默认 `true`）；关闭后从工具集与清单移除 `bring_to_front` 与 `run_script` 并拒绝前景参数 |
| 子能力：剪贴板（默认关，2） | `clipboard_read`、`clipboard_write` | 设置项 `allowClipboard`（默认 `false`）；开启后清单加入 `resources.clipboard.system_clipboard` |
| 子能力：会话录屏（默认关，3） | `start_recording`、`stop_recording`、`get_recording_state` | 设置项 `allowRecording`（默认 `false`）；拦截层强制覆写 `output_dir` 为 `<nekoDir>/computer-use/recordings/<sessionId>-<ts>/`，禁止模型指定任意宿主目录，并在开启期间禁用 `run_script` 防桌面输入越界 |

其余 36 个工具（`get_desktop_state`、`get_screen_size`、`get_cursor_position`、`agent_display`、`kill_app`、全部 `browser_*`/`page`、驱动配置/自更新/内部会话管理及废弃工具）一律不暴露且不在能力清单 `allow.tools` 中。文本结果统一复用 `mcp-result.ts` 的有界截断，并改写驱动「不要重试」类通用拒绝文案为明确的 neko 指引（如「需先调用 `cua__launch_app` 授权」「需开启剪贴板子开关」「快照已过期请重新 `cua__get_window_state`」）。

### D3 两种私有 `bounded` 运行时与启动越界自检

| 属性 | 控制运行时（Control Runtime） | 目录运行时（Catalog Runtime） |
| --- | --- | --- |
| 用途 | 已授权应用内的全部观察、交互、批量、脚本及已开启子能力 | 仅执行 `list_apps` 获取本机安装/运行应用目录 |
| `allow.tools` | D2 中当前启用的控制工具（不含 `list_apps`） | 仅 `["list_apps"]` |
| `resources` | `apps`: 已授权应用列表（`launch: true, windows: all`）；`desktop.display`: 仅 `allowRecording` 开启时为 `true`，否则为 `false`；按子开关附带 `clipboard` / `files.write` | `desktop.display: true`（无 `apps`、`clipboard`、`files`） |
| 生命周期 | 首次需要时启动；授权集合或子能力开关变化时先断客户端再停守护进程并重启；空闲 10 分钟、运行停止、总开关关闭或网关退出时停止 | `cua__list_apps` 调用时按需短暂启动、查询后立即停止，结果内存缓存 30 秒 |

- **跨平台统一启动**：macOS 与 Windows 均直接 `spawn` 驱动可执行文件的 `serve` 子命令（`--socket <endpoint> --pid-file <pidPath> --no-permissions-gate --permission-mode bounded --capability-manifest <manifestPath> --approve-capability-manifest`），保留默认虚拟光标叠加层（用户可见 AI 操作位置而不抢真实鼠标）。
- **固定连接与自检顺序**：写清单 → 启动 `serve` → 等待套接字/管道就绪 → 启动 `cua-driver mcp --embedded --socket <endpoint>` 完成 MCP 握手 → **执行越界自检**：
  1. 调用永不在清单中的 `get_desktop_state`，必须返回越界拒绝；
  2. 以不存在的哨兵应用标识调用 `launch_app`，必须以「清单外（outside the capability manifest）」拒绝。
  任一自检未按预期拒绝，立即终止守护进程并将状态置为 `boundary_check_failed`。

### D4 macOS / Windows 驱动下载安装、更新与权限配置架构

所有驱动生命周期操作集中在网关的 `neko.computer-use` 服务（Core 提供可注入执行器的 `installer.ts` 与 `driver.ts`），前端不拼装 shell 命令：

1. **驱动发现顺序**：全局 `neko.config.json` 的 `computerUse.driverPath`（忽略项目级配置）→ `PATH` → 平台标准安装位置（macOS：`~/.local/bin/cua-driver` 与 `/Applications/CuaDriver.app/Contents/MacOS/cua-driver`，且必须存在 `/Applications/CuaDriver.app`；Windows：`%LOCALAPPDATA%\Programs\Cua\cua-driver\bin\cua-driver.exe` 与 `%USERPROFILE%\.cua-driver\packages\current\cua-driver.exe`）。
2. **下载安装与升级（`installDriver`）**：
   - 网关级互斥任务，实时在 `neko.computer-use` 状态快照发布 `installState: { status: "idle" | "installing" | "updating" | "failed", logTail, error }`，网络请求与子进程统一注入 `network-proxy` 解析出的代理环境变量。
   - **全新安装**：
     - macOS：经代理感知 `fetch` 拉取官方 `https://cua.ai/driver/install.sh` 校验非空后由 `/bin/bash` 执行，传入 `--no-connect --no-test --no-modify-path` 及环境变量 `CUA_DRIVER_NO_CONNECT=1`、`CUA_DRIVER_NO_TEST=1`、`CUA_DRIVER_NO_MODIFY_PATH=1`。
     - Windows：经代理感知 `fetch` 拉取官方 `https://cua.ai/driver/install.ps1` 写入受管临时目录后由 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ... -NoConnect -NoTest -NoAutoStart -NoPathUpdate` 执行（同时设 `CUA_DRIVER_NO_CONNECT=1`、`CUA_DRIVER_NO_TEST=1`）。
   - **版本检查与升级**：`recheck({ checkUpdates: true })` 调用 `cua-driver check-update --json`；存在更新或版本低于最低要求（`0.73.7`）时，用户点击升级先停止所有私有运行时，再执行 `cua-driver update --apply`（旧二进制不支持该子命令时回退到全新安装流程），结束后自动重新检测。
3. **系统权限检测与一键配置（`configurePermissions`）**：
   - **macOS**：
     - 被动检测：`cua-driver permissions status --json`（只读无弹窗），解析 `accessibility` 与 `screen_recording` 布尔值；任一为 `false` 则状态为 `permissions_missing`。
     - 用户主动配置动作（`PermissionAction`）：
       - `grant_guide`：脱离拉起 `cua-driver permissions grant`（注册 `CuaDriver.app` TCC 条目并引导完成辅助功能、屏幕录制及 macOS 15/26 直接捕获确认）；
       - `open_accessibility`：`open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"`；
       - `open_screen_recording`：`open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"`；
       - `reveal_driver`：`open -R /Applications/CuaDriver.app`（便于用户拖入或 `+` 添加到系统设置列表）。
     - 权限变更后用户点击「重新检测」时，若已有私有守护进程则强制重启以刷新 macOS 进程级 TCC 缓存。
   - **Windows**：
     - 被动检测：执行 `cua-driver doctor --json` 并结合当前进程会话/提权信息检测是否处于交互式用户桌面（Session 0 服务态判为 `permissions_missing` 并给出原因）以及当前完整性级别（`elevated: boolean`，在 UI 中提示普通权限下无法向管理员窗口注入输入的 Windows UIPI 规则）。
     - 辅助动作：`reveal_driver`（`explorer.exe /select,<cua-driver.exe>`）与按需触发 `cua-driver test --json` 自检。

### D5 按应用授权护栏、单一控制方与截图上限

- **应用标识规范化**：macOS 用 `bundle_id`（小写规范化），Windows 用规范化的绝对可执行路径（小写驱动器号与反斜杠归一）。
- **独立护栏求值**：位于 Plan 护栏之后、全局 `deny` 之前；仅拦截 `cua__*` 工具且不参与权限档位或 `mcp(...)` 规则求值。只有 `cua__launch_app` 对未授权应用生成 `computer_app` 持久审批记录（支持 `allow_once`、`allow_session`、`allow_always`、`deny`）；敏感应用（终端、IDE、文件管理器、密码管理器、浏览器、系统设置）带 `sensitive_app` 标记且禁止 `allow_always`；neko 自身（含 Electron `com.kirineko.neko-harness` 及当前宿主进程树可执行文件）与 `CuaDriver.app` / `cua-driver.exe` 直接拒绝不可授权。
- **单一控制方与立即停止**：网关级互斥锁，主会话在单次运行中首次启动控制运行时（如首次获批 `cua__launch_app` 或使用录屏/剪贴板）时取得控制，运行结束、中断或归档时释放；立即停止直接停止持有会话当前运行并终止私有控制守护进程（约 40 ms 内切断一切后续步骤与脚本输入）。
- **截图策略与上下文裁剪**：当前模型支持图片输入时，`cua__get_window_state` 若未显式传 `screenshot_format` / `max_image_dimension`，默认补入 `screenshot_format: "jpeg"`、`max_image_dimension: 1024`、`screenshot_quality: 85`（单张约 120–170 KB）；纯文本模型强制 `include_screenshot: false`。发往模型的上下文中 `cua__*` 工具结果图片超过 6 张时成批将最早的替换为文字占位、保留最近 3 张，不修改持久会话记录。

### D6 平台与多端裁剪策略

- **Linux 及其他平台**：`process.platform !== "darwin" && process.platform !== "win32"` 时固定返回 `unsupported_platform`，不注册 `neko-computer-use` 工具扩展，拒绝开启、安装与权限动作。
- **Desktop & Web**：完整承载 `/settings/computer-use`、风险确认弹窗、应用授权卡片、`cua__*` 工具卡与输入区上方控制状态条。`apps/desktop` 在退出（`stopResources`）时通过关闭托管网关确保私有 `cua-driver serve` 子进程一并清理。
- **TUI（裁剪）**：不新增 `/computer` 命令、不新增设置面板或状态栏指示；仅在 `packages/tui/src/approval-dock.ts` 过滤掉 `preview?.kind === "computer_app"` 的未决项，防止同一会话同时挂载 Web 与 TUI 时 TUI 误拦截无法处理的桌面应用授权。
- **Mobile（不支持）**：`apps/mobile` 零代码改动；`packages/gateway/src/mobile/adapter.ts` 在投影未决审批时剔除 `computer_app` 条目，并在 `approvals.decide` 中对 `computer_app` 条目直接返回拒绝错误；历史会话中的 `cua__*` 工具记录按既有通用工具项与有界图片机制自然兼容展示，脱敏剔除任何宿主驱动/录屏绝对路径元数据。

## Risks / Trade-offs

- [界面提示注入风险] → 双重应用边界（neko 拦截层 + 驱动 `bounded` 清单）、敏感应用禁永久允许、自身不可授权、剪贴板/录屏默认关闭、首次开启强制风险确认。
- [`bash` 等工具可绕过 `cua` 应用边界] → 在风险确认对话框与文档中明确说明边界仅作用于 `cua__*` 工具；需收紧 shell 的用户可配合 `ask` / `auto-edit` 档位。
- [官方安装脚本依赖外部网络与 GitHub Releases] → 统一注入 neko 网络代理环境变量，保留超时与日志尾部摘要供排障，同时支持用户手动安装后点击「重新检测」或通过全局 `computerUse.driverPath` 指定路径。
- [授权集合或子能力变化重启守护进程使旧快照令牌失效] → 重启耗时约 150–300 ms，`cua__launch_app` 返回最新窗口列表并在旧令牌失效时提示重新 `cua__get_window_state`。
- [Windows 高权限（管理员）目标窗口受 UIPI 限制] → 权限检测明确识别并提示当前完整性级别，避免用户误判为驱动故障。
- [网关异常崩溃遗留守护进程] → 清单内置 `idle_timeout: 10m` 与 `expires_after: 8h` 自动退出兜底，且网关启动时扫描 `<nekoDir>/computer-use/` 下残留 pid 记录执行清理。

## Migration Plan

- 实验性功能默认关闭，升级后既有工作流零变化，无需数据迁移。
- 本地应用协议版本由 `22` 升至 `23`，桌面端 / Web / TUI 按既有版本握手流程提示重启网关；移动 API v1 完全向后兼容，手机端无需升级。
- 回滚：关闭总开关即刻终止全部私有驱动进程并卸载 `cua` 命名空间。

## Open Questions

- 已验证驱动版本上限常量初始设为 `0.73.x`，后续随上游新版本实测按常量维护上调。
