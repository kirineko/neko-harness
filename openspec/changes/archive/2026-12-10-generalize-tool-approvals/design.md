# Design

## Context

`neko-harness` 当前的审批机制集中在 [`packages/core/src/tool-approvals.ts`](../../../packages/core/src/tool-approvals.ts)，硬编码只对 `explore` 子 agent 的 `bash` 生效；网关只在 `NekoSubagent` 暴露 `decideApproval`，前端借助 `ApprovalQueue` 单独拉起子 agent 连接监听待批（详见 `proposal.md` - Why）。

仓库中已经具备四块可直接复用的基础能力：
1. `pi-durable` 的 `ToolTask.beforeTool` 天然同时覆盖主会话直接调用、Codemode 脚本经 `api.executeTool()` 发起的嵌套调用以及子 agent 调用，且 `{ sleep: { signals } }` 支持零进程占用与崩溃恢复。
2. `packages/core/src/plan.ts` 的 `neko-plan` 同样挂在 `ToolTask.beforeTool` 上；但 `neko-plan` 属于 `MAIN_ONLY_EXTENSIONS`，不安装在子 agent 上。
3. `packages/core/src/workspace-files.ts` 的 `isProtectedPath()` 已定义敏感凭据文件判定（`.env`、`*.pem`、`*.key`、SSH 私钥）。
4. `packages/core/src/mcp-tools.ts` 已持有 MCP 工具的 `readOnlyHint`，上游 `@earendil-works/pi-mcp` 亦暴露 `annotations.destructiveHint`。

## Goals / Non-Goals

**Goals:**
- 用统一、确定性的求值引擎覆盖主会话、Codemode 嵌套、以及 `coder`/`explore` 子 agent 的 `bash`、`job start`、`edit`、`write` 与非只读 MCP 工具。
- 默认 `yolo` 保证升级零破坏，同时在 `auto-edit`/`ask` 档位下通过结构化词法分析、只读白名单优化、智能推荐规则与并发级联唤醒把审批弹窗降至最低。
- 消除「审批只挂在子 agent 通道」的架构割裂，把全会话审批收口到 `NekoChat`，并同步提供 Web、TUI 与 Mobile 的一致体验。

**Non-Goals:**
- 不做 OS 级进程/文件系统沙箱（Seatbelt / bwrap / Docker）与工作区 Project Trust（见 `proposal.md` 范围说明）。
- 不改变 Plan 模式既有 `plan-bash.ts` 的外部行为契约（Plan 模式继续独立于通用审批的只读策略集合）。
- 不在移动端新增权限设置页或档位切换 UI，不提升移动 API 主版本。

## Decisions

### D1. 浏览器安全纯模块 `@neko-harness/core/permissions` 与共享 Shell 词法解析器

- **选择**：
  - 新增 `packages/core/src/permissions.ts`（在 `packages/core/package.json` 导出子路径 `@neko-harness/core/permissions`，零 Node 依赖），集中定义：
    - `PERMISSION_MODES = ["ask", "auto-edit", "yolo"] as const`、`DEFAULT_PERMISSION_MODE = "yolo"`；
    - `PERMISSION_LIMITS`（单条规则 ≤ 256 字符、全局 `allow`/`deny` 各 ≤ 200 条、会话临时 `allow` ≤ 100 条、拒绝理由 ≤ 500 字符、预览文本上限等）；
    - 规则语法解析与校验：`bash(<pattern>)`、`job(<pattern>)`、`edit(<scope>)`、`write(<scope>)`、`mcp(<server>:<tool>)`；
    - 推荐规则推导器 `suggestPermissionRule(...)` 与高危标记类型 `ApprovalRisk`（`"outside_workspace" | "protected_path" | "destructive_command" | "mcp_destructive"`）。
  - 新增 `packages/core/src/shell-parse.ts`（纯 TS POSIX Shell 词法拆解器，零原生/WASM 依赖）：
    - 拆解引号外 `&&`、`||`、`;`、`|`、`\n`、`&`，处理单/双引号与反斜杠转义，检测命令替换（`$(...)`、反引号、`<(`、`>(`）、写重定向与 heredoc；
    - 剥离段首环境变量赋值（如 `NODE_ENV=test FOO=1 tsc --noEmit` -> `program: "tsc", args: ["--noEmit"]`）；
    - 提供两套只读策略配置：`"plan"`（保持 `plan-bash.ts` 既有 Plan 模式契约）与 `"approval"`（移出 `curl`/`wget`，纳入 `tsc --noEmit`、`biome check`、`ruff check`、`mypy`、`go vet`、`cargo check` 及 `gh`/`docker`/`kubectl` 只读查询）。
- **理由**：零外部依赖满足 Node 22 直接类型擦除运行与桌面打包体积要求；前后端共用纯模块保证规则校验与 UI 预览一致；与 `plan-bash.ts` 共用词法解析消除重复实现且不破坏既有 Plan 模式测试。
- **备选方案**：引入 `tree-sitter-bash`（WASM 体积与打包复杂度高，且非必需）；继续在 `plan-bash.ts` 里堆正则（无法准确剥离环境变量前缀和按段匹配规则）。

### D2. 持久化文档、配置解析链与旧数据原地兼容

- **全局配置与文档**：
  - `packages/core/src/config.ts` 的 `NekoConfig` 新增可选 `permissions?: { defaultMode?: PermissionMode; allow?: string[]; deny?: string[] }`。
  - 新增根会话文档 `PermissionSettingsDoc`（`kind: "app.neko.permission-settings"`, `scope: "conversation"`, `checkpointWhen: () => false`）：`{ defaultMode: PermissionMode | null, allow: string[] | null, deny: string[] | null }`。
  - 解析优先级沿用 `context-settings.ts` / `codemode-mode.ts` 约定：**UI 保存值（非 `null`）> `neko.config.json` > 内置默认（`yolo`, `[]`, `[]`）**；`reset` 将三个字段重置为 `null`。
- **会话权限文档**：
  - 新增会话级文档 `SessionPermissionsDoc`（`kind: "app.neko.session-permissions"`, `scope: "conversation"`, `history: "rewindable"`, `fork: "asOf"`, `checkpointWhen: () => false`）：`{ mode: PermissionMode | null, allow: string[] }`。
  - `mode === null` 表示跟随当前全局生效默认档位；调用 `setPermissionMode(mode)` 写入具体值；分叉会话按 `fork: "asOf"` 继承分叉点档位与会话临时规则。
  - 子 agent 不维护独立 `SessionPermissionsDoc`，运行时始终查询 `SubagentDoc.parentId` 对应主会话的权限文档与临时规则。
- **统一 `ApprovalsDoc` 演进**：
  - 保留 `kind: "app.neko.approvals"`（挂在主会话下），将 `ToolApproval` 扩展为通用形状：保留既有 `id`、`version`、`callId`、`cwd`、`status`、`createdAt`、`decidedAt` 以及兼容可选的 `childId`、`delegationTaskId`、`command`、`timeout`，新增 `scope: "main" | "subagent"`、`subagentRole`、`subagentTitle`、`viaCodemode`、`toolName`、`targetSummary`、`preview`（tagged union：`bash` / `job` / `edit` / `write` / `mcp`）、`canonicalDigest`、`risk`、`suggestedRule`、`decisionScope`、`decisionRule`、`reason`。
  - 旧 SQLite 中遗留的 `explore` 审批记录读取时通过缺省归一化函数补全 `scope: "subagent"`、`toolName: "bash"`，无需数据库迁移脚本。

### D3. 求值链、Plan 协同、双层复核与并发级联唤醒

- **Hook 顺序与 Plan + yolo 闭环**：
  - 扩展注册顺序：`neko-plan` 先于 `neko-tool-approvals`。
  - 主会话在 Plan 模式下的非法调用由 `neko-plan` 直接拦截，不进入审批。
  - 由于 `neko-plan` 属 `MAIN_ONLY_EXTENSIONS` 不安装在子 agent 上，`neko-tool-approvals` 在 `beforeTool` 与执行端复核中显式读取父会话的 `PlanDoc`：当 `role === "explore"` 且父会话 `PlanDoc.mode === "plan"` 且命令未通过 Plan 只读检查时，**无视 `yolo` 直接返回 `{ block: ... }`**。
- **规则求值与高危防呆**：
  - 按 `proposal.md` 与 `specs/tool-approvals/spec.md` 的 7 步顺序求值。
  - 对 `bash`/`job start`：逐段求值；任何段命中 `deny` -> 拒绝；命中高危模式（`rm -rf`、`git push --force`/`-f`、`git reset --hard`、`git clean -fd`、`sudo`、`dd`、`mkfs`、`chmod -R 777`、`| sh`/`| bash`、`eval`、`bash -c`、命令替换等）标记 `destructive_command`，拒绝被宽泛通配 `allow` 规则放行，且 `suggestPermissionRule` 返回 `null`。
  - 对 `edit`/`write`：先规范化目标路径（`resolve(cwd, path)` 并结合已存在父目录 `realpath` 判定符号链接逃逸），判断是否 `outside_workspace` 或命中 `isProtectedPath()`（`protected_path`）；命中任一时拒绝被 `edit(workspace)`/`write(workspace)` 放行且不生成宽泛记住规则。
  - 对 `mcp__*`：由 `McpManager` 透传 `readOnly` 与 `destructive`（`annotations?.destructiveHint === true`）元数据；`destructive` 标记 `mcp_destructive` 且不生成推荐规则。
- **双层执行端复核**：
  - `neko-tool-approvals` 的 `wraps` 同时包裹 `createBashTool()`、`createEditTool()`、`createWriteTool()`；`job` 工具的 `start` 分支与 `mcp-tools.ts` 的 `execute` 调用 `ToolApprovals.assertAuthorized(...)` 做二次校验。
  - 复核验证规范化 `canonicalDigest` 与 `api.env.canonicalPath`（确保审批与执行之间参数与目录未变），通过放行或 `allowed` 审批记录才真正执行。
- **级联唤醒与 `pi-durable` 事务纪律**：
  - 用户提交 `allow_session`、`allow_always` 或将当前会话切换为 `yolo` 时，在**单次 `harness.commit`** 内：
    1. 先完成所有 `tx.doc` / `tx.task` 读取，筛选出新策略下可放行的全部 `pending` 审批项；
    2. 更新规则文档 / 档位文档，并将匹配审批项置为 `allowed`（记录 `decisionScope`/`decisionRule`）；
    3. 通过 `await Promise.all(toWake.map((a) => tx.signal(a.id as TaskId, ApprovalSignal, a.version, { status: "allowed" })))` 同步投递全部信号，确保**所有表读先于 `tx.signal`**（遵循 `pi-durable` `ReadAfterWrite` 约束）。
  - 返回结算结果 `{ status, cascadedCount }`，供前端展示「已自动放行其余 N 条匹配调用」。
- **旧会话补装**：扩展 `prepareApprovalConversations`，启动时确保所有未归档主会话与 `coder`/`explore` 子会话均安装了 `neko-tool-approvals` 扩展。

### D4. 网关契约收口与协议升级（16 → 17）

- **协议版本**：`APPLICATION_PROTOCOL` 在 `packages/core/src/application-version.ts` 从 `16` 升至 `17`（与新增 `neko.codemode-settings`、`neko.mcp`、`neko.network-proxy` 的演进方式一致，不维护旧协议降级）。
- **新增服务器级契约 `NekoPermissions`（`neko.permissions` v1）**：
  - `snapshot`: `{ effective: { defaultMode, allow, deny }, saved, config, source: "saved" | "config" | "default" }`
  - 方法（经 `serialize` 串行）：`setDefaultMode({ mode })`、`addRule({ list: "allow" | "deny", rule })`、`removeRule({ list: "allow" | "deny", rule })`、`reset()`。
- **收口到 `NekoChat`**：
  - `ChatView` 新增 `permissions: { mode, source: "session" | "saved" | "config" | "default", sessionRules: string[] }` 与 `approvals: ToolApproval[]`（包含全部 `pending` 及近期已结算记录，供主视图与工具卡展示）。
  - `SessionSummary` 新增 `awaitingApproval: boolean`（存在至少一条 `pending` 审批时为 `true`）。
  - `NekoChat` 新增方法：`setPermissionMode({ mode })`、`clearSessionPermissionRules()`、`decideApproval({ id, version, decision: "allow_once" | "allow_session" | "allow_always" | "deny", reason? })`。
  - `NekoSubagent` 仍保留过滤后的 `approvals` 与 `decideApproval`（内部直接委托统一审批服务），同时简化前端 `ApprovalQueue`：Web `ApprovalInbox` 与 TUI `ApprovalDock` 直接消费 `ChatView.approvals` 与 `chat.decideApproval`，不再为监听待批而额外拉起每个子 agent 的订阅句柄。

### D5. 三端 UI、`/permission` 命令与 Mobile 向后兼容

- **斜杠命令统一为 `/permission`（无 `/perm` 简写）**：
  - Web 与 TUI 均支持 `/permission`（打开档位/权限界面）及 `/permission ask|auto-edit|yolo`（即时切档）；`/permission` 加入 `packages/core/src/i18n/protected-terms.json`。
- **Web / Desktop**：
  - Composer 工具栏在 `ModelPicker` 右侧增加权限档位胶囊（`yolo` 默认低饱和呈现，`auto-edit` 用天依色，`ask` 用樱花提示色），浮层支持切档、管理本会话临时规则及直达 `/settings/permissions`。
  - `ApprovalCard` 依据 `item.preview.kind` 渲染：Bash/Job 代码框、Edit 复用既有 `DiffView`、Write 路径与截断正文预览、MCP 格式化 JSON 参数；高危条目顶部显式红色/樱花警示条并隐藏记住按钮；拒绝按钮附带轻量可展开的理由输入框。
  - `SettingsShell` 在 `mcp` 与 `network` 之间新增 `permissions` 菜单项，指向 `/settings/permissions`（默认档位三选卡 + `deny` 规则区含常用高危一键模板 + `allow` 规则区 + 恢复默认）；所有颜色走 `styles.css` 语义 token 并通过 `theme-contrast.test.ts`。
- **TUI**：
  - `StatusFooter` 主行在 `mode !== "yolo"` 时紧随 `Plan` 后展示档位标签；副行在全会话任意审批未决时展示 `待审批 N`。
  - `ApprovalDock` 升级为 2–4 项动态列表，支持 `1`–`4` 快捷键、`↑↓/Enter`、`R` 进入单行拒绝理由输入、`[`/`]` 切换多条待批、`PgUp`/`PgDn` 滚动；保留 `Esc` 不隐式授权。
  - 新增 `permission-ui.ts` 承载 `/permission` 交互面板，并更新 `/help`。
- **Mobile（向后兼容 v1，不升移动 API 主版本）**：
  - `MobileApprovalSchema` 保持既有字段形状：非 Bash 工具用 `targetSummary` 填入 `command`，主会话审批的 `childId` / `delegationTaskId` 填 `0` 避免旧版客户端 schema 报错；同时新增可选字段 `toolName`、`summary`、`preview`、`risk`、`suggestedRule`、`source`。
  - `approvals.decide` 在原有 `decision: "allowed" | "denied"` 基础上新增可选 `scope: "once" | "session"` 与 `reason`（缺省按单次决定处理）；移动端仅允许 `once` / `session`，拒绝移动端提交 `always`。
  - Flutter `ApprovalSheet` 轻量适配新字段，展示来源、工具名、高危警示与可选「本会话允许」按钮，同步更新 `app_zh.arb`、`app_en.arb` 及生成的 `app_localizations*.dart`。

## Risks / Trade-offs

- **[Risk] Shell 词法解析器对极端 Bash 语法（如复杂子壳、进程替换、多行引号）存在漏判风险** → 严格采用「白名单 + 保守降级」原则：凡遇到未识别语法、命令替换、未闭合引号、嵌套脚本解释器（`bash -c` / `sh -c` / `eval`）一律判为非只读且不生成宽泛规则，宁可多弹一次审批也不误放行。
- **[Risk] 宽泛规则（如 `bash(git *)`）误放行高危子命令或串联命令** → 规则匹配在词法拆段后逐段执行，且对内置高危模式与受保护路径设置硬门禁：宽泛通配 `allow` 规则不得覆盖高危段，除非用户手动配置精确规则。
- **[Risk] 应用协议 16 → 17 导致已运行旧网关与新版客户端互拒** → 与前几版全局设置契约（协议 12 / 15 / 16）完全一致，在握手期给出清晰的重启网关/升级提示，并在发布说明中标明需重启网关。
- **[Risk] Codemode 脚本内并发 `Promise.allSettled` 触发多条待批造成用户连续弹窗** → 通过 D3 并发级联唤醒（批准一条同类规则时同事务唤醒其余匹配 pending 项）消除连点。
- **[Risk] `edit`/`write` 经符号链接逃出工作区绕过 `auto-edit` 边界** → 路径判定沿用规范化 `realpath`（不存在的文件解析其最近已存在祖先目录）再与工作区 `realpath` 比对，确保符号链接逃逸被准确标记为 `outside_workspace`。

## Migration Plan

1. SQLite 存储原地兼容：`PermissionSettingsDoc` 与 `SessionPermissionsDoc` 为新文档，缺省按默认 `yolo` 解析；旧 `ApprovalsDoc` 记录读取时自动归一化，老会话打开即用。
2. 现有 `neko.config.json` 无需改动；未设置 `permissions` 时默认保持 `yolo`，老用户升级后零行为破坏。
3. 回滚：因为不涉及 SQLite schema 升级，回退到上一版本时新文档保持静默不影响旧版本读取（需同步回退客户端以匹配协议 16）。
