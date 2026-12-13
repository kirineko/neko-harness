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
- `MAIN_ONLY_TOOLS` 在子 agent 创建和启动修复时生效，执行端仍须校验角色。脚本调用不跳过权限检查。

## 工具状态与结算

| 工具 | 状态与约束 |
| --- | --- |
| `job` | `job-engine.ts` 经 `env.exec` 执行，不用 PTY。`app.neko.jobs` 存状态，运行中输出只在内存。结束或崩溃经 `jobReport` 触发新轮，投影为系统项，不进输入历史 |
| `todo` | 主 agent 整体替换 `app.neko.todos`，文档与工具回执同次提交；`list` 只读。分叉按锚点继承 |
| `ask_user` | 每个工具 task ID 一条问题记录，索引只含未决 ID，分叉不继承。`respondQuestion` 不是聊天输入，首次有效结算为准。停止、归档、重启时按任务归属取消失效问题 |
| `submit_plan` | 仅主 agent 规划时可用，按 task ID 幂等。提交后结束运行，空闲等决定。问题与计划的结算规则不同，不能共用聊天输入代替 |

`todo` / `ask_user` 仅允许模型直接调用，整轮串行。问题与选项按纯文本显示；推荐不预选，多选按选项顺序规范化，跳过不代表同意。排队输入等问题结算后才放入。

## Plan 模式

- `app.neko.plan` 是状态依据。切换与决定只在空闲时经 `admit` 串行受理，按版本首次结算。`PlanService.decideWith` 将决定、配置和 `conversation.admit(tx, …)` 放在同一提交；禁止拆成先批准再发消息。
- 批准退出规划并提交 `plan-exec:<version>`；要求修改保留规划并提交 `plan-revise:<version>`。决定投影为系统项，不进历史输入或排队预览。启动只补发旧版本未派发的决定。
- 停止、归档或退出模式置 `cancelled`；受理普通输入或提交计划时已有排队用户输入置 `superseded`。重启保留有效待批计划。移动端可决定和退出，不可进入规划。
- 只读限制同时落在工具移除、`beforeTool` 和执行端复核。禁止 `edit`、`write`、`job`、非只读 bash 和启动或继续 coder；explore 继承父会话只读限制。`shell-parse.ts` 的 plan 与 approval 策略分开，文本匹配不是沙箱。

## 权限与审批

- **范围**：主会话、嵌套调用和子 agent。全局默认按 UI 保存值 > 全局配置 > `yolo` 解析。忽略项目级 `permissions`，不插值。会话覆盖与临时规则按锚点分叉。
- **顺序**：Plan 限制 → 全局显式 deny → yolo → 内置只读白名单 → 全局或会话 allow → auto-edit 工作区内非保护文件 → 停放审批。deny 在所有档位生效，bash 拒绝规则也覆盖 job。
- **复核**：`tool-approvals.ts` 停放后仍须在执行端复核参数与规范化 cwd。保留受保护路径、符号链接越界和高危命令检查。MCP 透传 destructive 标注。
- **决定**：`allow_once`、`allow_session`、`allow_always`、`deny`。记忆规则时在同一提交内按完整命令重评同会话待批，先读再批量投信号。越界、保护路径、破坏性命令或标记为破坏性的 MCP 调用不得建议或记忆规则。移动端不接受永久允许。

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
