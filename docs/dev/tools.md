---
title: 工具、权限与联网约定
type: reference
audience: [A2, A3]
runs: no
verified_on: 2026-12-13
sources:
  - packages/core/src/agent-change.ts
  - packages/core/src/interactions.ts
  - packages/core/src/jobs.ts
  - packages/core/src/plan.ts
  - packages/core/src/tool-approvals.ts
  - packages/core/src/mcp-tools.ts
  - packages/core/src/network-proxy-plan.ts
  - packages/gateway/src/main.ts
---

# 工具、权限与联网约定

文件名默认相对 `packages/core/src/`。停放与多信号事务见 [Pi 运行时](pi-runtime.md)。

## 工具可见性与 Codemode

- `agent-change.ts` 的 `agentChangeFor({ plan, codemode, role })` 统一生成工具、扩展和指令配置。启动与受理前由 `syncAgent` 按 `agentSyncChange` 幂等修复。Plan 和 Codemode 不得各自覆盖配置。
- `off` 移除 Codemode 扩展；`on` 增加脚本工具；`only` 下主模型只见 `codemode`、`todo`、`ask_user`、`subagent`，规划时另有 `submit_plan`。脚本能调用什么由 `callers` 决定；重建工具列表用 `enabledTools`，不能只读 `agent.tools`。
- 全局模式按保存值 > 配置 > `off` 解析。创建会话时固化到 `app.neko.codemode`；修改只影响新会话，子 agent 继承父会话模式。
- 嵌套 `edit` / `write` 没有独立 toolCall，`nestedChangeWraps` 记录成功调用供 `ChangeTracker` 合并。`CodemodeView` 限制调用数和预览长度，导出保留脚本与调用列表。
- `MAIN_ONLY_TOOLS` 在子 agent 创建和启动修复时生效，执行端仍须校验角色。脚本调用不跳过权限检查。`only` 模式的子 agent 额外保留 `report_progress`，与主 agent 的 `codemode`、`todo` 同样属于不经脚本的工具。
- Pi 1.12.0 中，脚本调用 Bash 默认可读取 1 MiB 结构化输出，超限保留首尾。完整输出不可读时退回保留尾部，`truncated` 表示脚本实际收到的内容有省略。模型直接调用仍受 2,000 行和 50 KB 的限制，进度窗口不扩大。包装器应透传 `caller`，若转换输出须清除 `outputWindow`，避免脚本取回转换前的内容。
- 嵌套调用等待审批时整段脚本停放（`ToolPark`），不占 worker 名额。`WorkerLimiter` 只让新脚本最多排队 `waitMs`（60 秒）；被唤醒的脚本无超时排队、可停止，因为已执行的嵌套调用已经生效，报“未运行”会误导模型。停放期间 `// @options: {"timeout_ms": …}` 期限仍生效，到期后结束脚本并取消关联审批。
- 脚本内的 `Date.now()` 不前进，忙等永远不会结束。`CODEMODE_LIMITS.spinMs`（30 秒，`runtime.ts` 的 `codemodeLimits.spinMs` 可调）是空转看门狗：脚本连续计算这么久既不调用工具也不等待时终止，并提示改用带 `waitSeconds` 的 job `output`。

## 工具状态与结算

| 工具 | 状态与约束 |
| --- | --- |
| `job` | `job-engine.ts` 经 `env.exec` 执行，不用 PTY。`app.neko.jobs` 存状态与 64 KiB 尾部，同时 `job-logs.ts` 在运行时数据目录落盘有界日志（单任务检索最近至多 4 MiB，运行期文件上限 6 MiB，终态上限 4 MiB，随终态裁剪、存储管理彻底删除与 VACUUM 孤儿清理回收，归档期间保留以支持恢复）。`start` 支持可选 `cwd`、`waitSeconds` 与 coder 专用 `handoff`；`output` 支持 `waitSeconds`（至多 60 秒）、`waitFor`、`waitExit`、`pattern`、`tailLines`；结束或崩溃经 `jobReport` 触发新轮（主会话短窗口内多任务合并投递），投影为系统项，不进输入历史 |
| `todo` | 主 agent 整体替换 `app.neko.todos`，文档与工具回执同次提交；`list` 只读。分叉按锚点继承 |
| `ask_user` | 每个工具 task ID 一条问题记录，索引只含未决 ID，分叉不继承。`respondQuestion` 不是聊天输入，首次有效结算为准。停止、归档、重启时按任务归属取消失效问题 |
| `submit_plan` | 仅主 agent 规划时可用，按 task ID 幂等。提交后结束运行，空闲等决定。问题与计划的结算规则不同，不能共用聊天输入代替 |

`todo` / `ask_user` 仅允许模型直接调用，整轮串行。问题与选项按纯文本显示；推荐不预选，多选按选项顺序规范化，跳过不代表同意。排队输入等问题结算后才放入。

## 命令执行

- `bash`、`job`、子 agent 和 git 都经 `WorkspaceFiles.env(cwd)` 的 `exec` 运行。`win32` 上它是 `DaemonCommandsExecutionEnv`，命令由 pi-env 辅助进程放进各自的 job object，超时、停止、中止、`cleanup` 和关闭会结束整棵进程树（`taskkill /T` 漏掉父进程已退出的后代）；正常结束后仍在运行的后代保留。其他平台仍由 Node 直接启动。
- Bash 和 job 可能在主进程退出后仍等待子进程关闭输出管道。超时时若执行环境提供主进程退出码与耗时，Bash 错误、job 启动窗口内的结果或异步完成报告会附上这些信息。job 仍为 failed，原因 timeout，任务退出码为空。缺少退出信息时只报告超时。
- 已知例外（Windows 实测，pi-env 1.11.0）：经 bash 用 Microsoft Store 版 `pwsh` 的 `Start-Process` 启动的进程，在超时、停止、中止和网关关闭后仍会残留。`powershell.exe` 的 `Start-Process` 和前台 `pwsh` 子进程能正常结束；非 Store 版 `pwsh` 未测。
- 命令与文件搜索各用一个 `Connection`。文件搜索在启动超时或协议不支持时会丢弃自己的连接，共用会连带结束运行中的命令。
- 网关关闭时，命令连接要等 `harness.close` 中止并收完运行中的命令后才关闭；提前关闭会把它们记成结果未知。关闭连接前还会中止其余未返回的命令（如 git）。pi-env 1.11 的普通取消请求在一秒内未收到应答也会返回。关闭期间，对已发出的命令改用 `Connection.kill`，按请求 ID 和会话终止进程树，等待原请求返回或连接丢失，避免在辅助进程创建进程时断开连接而留下挂起进程。网关被强杀或辅助进程异常退出时无法避免这种残留（Windows 实测强杀网关可复现）。
- 辅助进程连接中断时，进行中的命令以 `CommandResultUnknownError`（结果未知）结束且不重跑，job 结算为 `lost`、原因 `connection-lost`；下一条命令会重建连接。辅助进程启动失败仍是 `spawn_error`。

## Plan 模式

- `app.neko.plan` 是状态依据。切换与决定只在空闲时经 `admit` 串行受理，按版本首次结算。`PlanService.decideWith` 将决定、配置和 `conversation.admit(tx, …)` 放在同一提交；禁止拆成先批准再发消息。
- 批准退出规划并提交 `plan-exec:<version>`；要求修改保留规划并提交 `plan-revise:<version>`。决定投影为系统项，不进历史输入或排队预览。启动只补发旧版本未派发的决定。
- 停止、归档或退出模式置 `cancelled`；受理普通输入或提交计划时已有排队用户输入置 `superseded`。重启保留有效待批计划。移动端可决定和退出，不可进入规划。
- 只读限制同时落在工具移除、`beforeTool` 和执行端复核。禁止 `edit`、`write`、`job`、非只读 bash 和启动或继续 coder；explore 继承父会话只读限制。`shell-parse.ts` 的 plan 与 approval 策略分开，文本匹配不是沙箱。

## 权限与审批

- **范围**：主会话、嵌套调用和子 agent。全局默认按 UI 保存值 > 全局配置 > `yolo` 解析。忽略项目级 `permissions`，不插值。会话覆盖与临时规则按锚点分叉。启用独立副本隔离的子 agent 审批边界取子会话自身 `effectiveCwd`（非父工作区），副本内写入遵循父档位，指向父工作区的越界写入触发 `outside_workspace` 高危拦截。
- **顺序**：Plan 限制 → 桌面控制应用授权护栏（仅 `cua__launch_app`，全档位含 `yolo` 生效）→ 全局显式 deny → yolo → 内置只读白名单 → 全局或会话 allow → auto-edit 工作区内非保护文件 → 停放审批。deny 在所有档位生效，bash 拒绝规则也覆盖 job。
- **复核**：`tool-approvals.ts` 停放后仍须在执行端复核参数与规范化 cwd。`read` / `write` / `edit` 的目标按 `tool-paths.ts` 解析（与 Pi 实际读写的文件一致），审批、复核、基线哈希和文件锁共用结果；升级 Pi 时对照上游 `tools/path-utils`。保留受保护路径、符号链接越界和高危命令检查。MCP 透传 destructive 标注。
- **决定**：`allow_once`、`allow_session`、`allow_always`、`deny`。记忆规则时在同一提交内按完整命令重评同会话待批，先读再批量投信号。越界、保护路径、破坏性命令或标记为破坏性的 MCP 调用不得建议或记忆规则；带 `sensitive_app` 标记的桌面应用授权禁止 `allow_always`。移动端不支持桌面控制，不投射应用授权条目且拒绝移动端决定。

## 实验性桌面控制（Computer Use）

- 仅支持 macOS 与 Windows（Linux 报告 `unsupported_platform`），默认关闭，首次开启须确认风险（存于 `app.neko.computer-use`；会话级授权存于 `app.neko.computer-use-session`，分叉不继承）。全局 `neko.config.json` 可选 `computerUse.driverPath`，项目级配置忽略。
- 底层由 `computer-use/driver-runtime.ts` 直接 `spawn` 私有 `bounded` 模式的 `cua-driver serve` 守护进程，复用 `@earendil-works/pi-mcp` 经 `cua-driver mcp --embedded --socket <endpoint>` 持久连接；每次控制运行时启动后强制越界自检（`get_desktop_state` 与未授权应用 `launch_app` 必须被驱动拒绝），自检失败即置 `boundary_check_failed`，错误信息附带驱动对探针的原始回复（截断），以便区分“驱动放行”与“驱动契约变化”。
- 工具参数和桌面控制提示按驱动所在平台生成。macOS 的 `cua__launch_app` 必须传入大小写与目录一致的 `bundle_id`，只有 macOS 的交互工具提供 `post_action_wait`。Windows 桌面程序使用绝对 `executable`，由 `driverLaunchAppTarget()` 转为驱动的 `path`，自检探针也走这条路径。商店应用使用 `aumid`（与 `executable` 二选一）。`fake-cua-driver` 用 `FAKE_CUA_PLATFORM=win32` 模拟 Windows 契约。
- `cua__*` 的 `structuredOutput` 必须配套声明 `structuredOutputSchema`，否则 Pi 会把 Codemode 中成功的调用判为错误。脚本从 `cua__list_apps` 的 `.apps` 读取 `displayId`，其他工具沿用 MCP 结果格式，例如从启动结果的 `.structuredContent.windows` 取 `window_id`。
- macOS 启动结果的 `launch_state` 明确表示进程已运行但窗口尚未就绪时，只复查该 PID，最多三次。调整部分位置或尺寸时从同一 PID、窗口 ID 的 `bounds` 补齐桌面坐标，保留多屏负坐标。查不到当前边界就停止。
- 两端在单步和 `run_steps` 中共用 `action-args.ts`。鼠标点击、右键及拖拽将 `modifiers` 转为 `modifier`，键盘保留复数。滚动指定方向，次数 1–50。输入延迟 0–200 毫秒，精确输入可用 `literal`，替换文本用 `set_value`（转为字符串）。macOS 仅在立即检查状态时考虑 `post_action_wait: "none"`，导航、弹窗和提交保留默认等待。`verify_state` 支持等待 0–10000 毫秒、连续成功 1–5 次及可选截图，纯文本模型禁用截图。
- `pnpm test packages/core/test/computer-use-contract.test.ts` 比对 macOS 0.73.7 的 27 个工具顶层参数。macOS 上 PATH 中有驱动时还会只读运行 `cua-driver describe`。更新基线前先核对版本，在 Mac 上执行 `node --conditions=neko-source packages/core/test/fixtures/cua-macos-contract.ts` 输出精简契约，审查差异后保存到对应版本的 JSON 夹具。
- Windows 桌面程序默认复用已授权窗口。应用目录缓存 30 秒，启动前查找运行进程最多复用 1.5 秒内的结果。`launch-handoff.ts` 按可执行路径查找候选 PID，再用受限驱动的 `list_windows` 核实窗口。多个授权路径同名时不按文件名猜测。空窗口或超时分别等待 100、300 毫秒再查，拒绝访问时不重试该 PID，也不因查询失败而重复启动。
- Windows 驱动会另用默认浏览器打开 `urls`。对 `apps.ts` 中 `WINDOWS_WEB_BROWSERS` 列出的桌面浏览器，首次启动就传入 HTTP(S) 网址，Harness 将其转为命令行参数。网页与文件分开请求。浏览器将请求交给已有实例后，复查已授权窗口并验证目标页面。带显式启动参数或请求新实例时不回退到旧窗口。Windows 驱动忽略新实例标志，Edge、Chrome 可用 `--new-window`。
- Windows 的 `invoke_menu` 会激活目标窗口，仅在允许前台控制时可用。`move_cursor` 仅移动屏幕坐标系中的覆盖层，无法按窗口截图坐标悬停，Windows 下不提供。点击和拖拽使用窗口截图坐标。收到 `background_unavailable` 后，只有前台控制已启用且获授权时才重试该动作，效果不明时先读回状态。
- 计算器等商店应用用 `list_apps` 返回的 `包族名!应用 ID`，按敏感应用审批。`windows-package.ts` 只用固定的 PowerShell 查询读取本机 Store 包注册信息，校验唯一的应用程序路径。清单按 AUMID 授权启动，按包内可执行文件授权窗口，不授权 `ApplicationFrameHost.exe`。多个应用可能共用宿主 PID，因此只登记启动返回的窗口，直接用 `window_id` 读取和操作，不能按宿主 PID 枚举。无法验证包身份或驱动拒绝时应停止并说明限制，不用脚本模拟键鼠或截屏绕过。
- 模型侧经受管扩展 `neko-computer-use` 注册延迟 `cua` 命名空间（`cua__*`，最多 27 个精选工具），不写 `mcp.json`；`codemode: "off"` 时自动启用 `tool_search` 按需加载。Plan 模式移除该扩展并在退出时恢复已加载的 `cua__*` 工具，所有子 agent 均剔除。三项子开关：`allowForeground`（默认开）、`allowClipboard`（默认关）、`allowRecording`（默认关，录屏目录固定在 `<nekoDir>/computer-use/recordings/`）；为严格保障前景与桌面坐标边界，`cua__run_script` 仅在 `allowForeground` 开启且 `allowRecording` 关闭时开放。
- 单一主会话互斥持有桌面控制权；停止运行或立即停止直接终止私有守护进程。发给模型的 `cua__*` 截图按 `max=6 / keepRecent=3` 批裁剪，不改持久会话记录。

## MCP

- 只使用全局配置 `~/.neko/mcp.json`，不加载项目配置。支持 stdio 与 Streamable HTTP；环境变量仅在运行时展开，写盘保留模板。`WatchedJsonConfigFile` 负责独占锁、原子写入与热重载。
- OAuth 凭据独立保存在 `mcp-auth.json`（0600），按命名空间与规范化 URL 分键。串行刷新；配置静态 Authorization 时不自动装配 OAuth。快照与网关返回不含令牌。
- `McpManager` 为每个启用服务共享一个客户端，后台连接、退避重连，运行时关闭时释放连接与子进程。无状态服务的工具变更需重连。
- Codemode 关闭时，auto 走 `tool_search`，direct 直接声明；开启时经命名空间供 `api()` 查询。仅连接中的服务标记 `pending`；等待注册与 worker 排队独立计时，取消或超时后不补发。
- 进出 Plan 保留已加载的延迟工具。只有 `readOnlyHint === true` 的 MCP 工具可在 Plan 执行，门禁和执行端都检查。子 agent 仅 coder 继承 MCP。

## 网络代理

- `network-proxy-plan.ts` 的 `resolveProxyPlan` / `routeFor` 同时服务请求、状态和连通性测试。跟随系统时按环境变量 > 系统代理 > 无代理解析，回环始终直连。PAC / SOCKS 只提示不支持。
- 全局分发器只在网关进程入口打开运行时前安装，`createGateway`、测试与嵌入不安装。不改 bash、job、stdio MCP 的子进程环境。CLI 更新单独跟随系统，Electron 更新不经此分发器。
- `app.neko.network-proxy` 存模式与自定义配置；密码单独存于凭据保留项 `neko:network-proxy`，区分保留、设置、清除。切模式保留配置，重置才清除。
- 广播与错误去掉代理 URL 的用户信息。代理错误不重试、不回退直连。测试目标由网关指定，不带凭据、不跟随重定向；设置变化作废在途结果。

### 共享工作区与子任务进程

同一主会话默认四个并发轮次，超额排队，降额不抢占。给 Coder 明确划分文件范围。共享目录写入通过规范路径串行校验，先 read 再 edit/write，冲突后重读并合并。读到不存在的路径也记为基线（`MISSING_BASELINE`），之后别人创建了该文件，写入同样报冲突。进程内校验不能隔离 Bash、MCP、其他进程或重启前的读取状态。

Coder 可在当前轮使用 job，沿用父级审批，和父会话共享四个运行名额。Coder 可在 `start` 时标记 `handoff: true`，使服务在轮次正常完成时自动移交父会话（失败或取消仍清理）；父模型也可在运行中用 `takeover(jobId, roundId)` 显式接管。未移交进程在轮次结束时清理，后台命令不会跨网关重启重跑。send 只向运行中的轮次追加指令（子会话的 steer 输入，要等当前步骤结束才被读到；读到之前它留在子会话的 `pi.inbox`，`projectQueued` 把它列进该子智能体视图的 `queued`，`queuedUserInput` 仍不含它，所以撤回和引导不会误碰），其回答由单独的提交产生，最终报告取原提交和各条已送达指令里最新的回答；report_progress 用于汇报阻塞和进展，终态由运行时交付。

子智能体的回报是结构化的 `SubagentReport`（`subagent-report.ts`，单条正文不超过 `SUBAGENT_REPORT_LIMIT`）。同一批后台终态轮次合并为一条后续输入，按结束时间排序，报告顺序不受返回先后影响；进展与阻塞用 steer 投递，并让正在 `wait` 的父模型提前返回：结果末尾带提示，轮次仍在运行时可再 wait。`wait`、`result`、`stop` 的结果是可读文本（`Round N · agentId · status`），已消费的轮次标记为已通知，不再自动回报第二次：自动回报已入队但还没被读到时（`Delegation.reportSubmission`），`retractReport` 撤销该输入，同批其余未取走的轮次改用新的 requestId 重新回报。`wait` 登记时如果父会话里已有排队未读的汇报（`hasUnreadReport`），也立即返回，不会停放。取消主会话时 `stopBackground` 先清掉各轮的 `waiting`/`interrupted`，停放的 `wait` 不会因后台轮次被逐个停止而提前醒来。模型看到的委派说明分三处，不要互相重复：`subagent` 的工具和参数描述（`SUBAGENT_TOOL_DESCRIPTION`）写各动作的机制，`prompt/prompt.ts` 的 `TOOL_GUIDELINES.subagent` 写何时委派、如何写任务和如何核实报告，子智能体侧由 `SUBAGENT_DELIVERY`、`report_progress` 的描述和 Coder 的规则（读后再写、job 随轮次结束被停止、需要保留的 job 写进最终报告）说明。可用角色列表在系统提示的规则段末尾按 `[id, description]` 给出，没有可用角色时明确告知自行完成。改动这些文案时同步 `subagent-profiles.test.ts` 里的断言。`subagent` 声明了 `structuredOutputSchema`，每个非错误分支（创建回执、`list`、`send`、`wait`/`result`/`stop`、`resolve`、前台终态）都必须返回匹配的 `structuredOutput`，否则 Pi 会把它作为 `Tool subagent returned no structuredOutput` 上报到网关日志；新增分支时同步扩展 schema。`resolve` 仅允许在非 Plan 模式且允许自动合入的档位（`yolo` / `auto-edit` 非敏感文件）下对处于 `conflict` 态的空闲副本调用，用于在主 Agent 整合冲突后清理副本目录，不得绕过 `awaiting_review` 人工审阅。

## 会话历史检索

`search_history` 和 `read_history` 是只读工具，直接调用和 Codemode 脚本都绑定调用者的会话。Plan 可用，子代理受角色工具列表限制，只能查自身会话。分叉沿每层锚点继承，排除未提交输入、内部指令、思考块和检索工具自己的直接结果。历史引用不能覆盖当前指令。

- `search_history({query: "SQLite"})` 在用户和助手正文中按字面查找，英文忽略大小写。按新到旧默认 5 条，最多 20 条，每条片段最多 300 字符，总输出最多 4000 字符。若 `partial` 为真，保留查询与角色，带上返回的 `beforeEntryId` 续查，即使本页为空也可能有更早的命中。
- `role` 为 `user` 或 `plan` 时可省略 `query`，按新到旧列出条目开头。`user` 除输入框消息外还包含要求修改计划时填写的意见和已回答的 `ask_user` 提问，分别标 `source: "plan_feedback"` 和 `"question_answer"`；默认的 `all` 同样包含它们。`plan` 以批准决定条目为锚点返回标题、版本、步骤和备注，内容取自对应的 `submit_plan` 结果（向前最多找 256 条），不返回批准时交给模型的执行指令；旧记录缺结构化详情时略过。
- `read_history({entryId: 16, before: 1, after: 1})` 按同一角色范围读取相邻原文，前后各最多 5 条。优先返回目标，正文默认 8000、最多 16000 个 Unicode 码点。完整 JSON 最多 48 KiB。剩余配额从近到远按距离分配，同距离前后平分，短侧余量交给另一侧。每条被截断的消息带 `truncated: true` 和 `nextOffset`，用该条的 `entryId` 和返回的偏移作为 `offset` 续读。顶层 `nextOffset` 仅用于目标，`neighborsOmitted` 表示邻居未完整返回。
- 回查报错可用 `search_history({query: "ENOENT", role: "tool"})`，再对命中的编号调用 `read_history({entryId: 42, role: "tool"})`。结果来自已保存的文本，即使上下文已裁剪也无需重跑工具；裁剪占位符带该结果的条目编号，可直接读取（两项历史工具自身的结果除外）。首次保存前截断的日志无法恢复。历史片段会通过工具结果送给当前模型，模型可自行发起调用。
