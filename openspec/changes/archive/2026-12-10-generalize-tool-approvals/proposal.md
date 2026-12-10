# Proposal

## Why

当前 `neko-harness` 的审批机制（`tool-approvals`）只覆盖 `explore` 子 agent 的 `bash` 调用：主 agent 与 `coder` 子 agent 在非 Plan 模式下执行 `bash`、`job start`、`edit`/`write`（含工作区外目录及 `.env`/私钥等敏感文件）和非只读 MCP 工具时没有任何权限控制；而 `explore` 子 agent 连 `git status`、`rg`、`ls` 这类纯只读命令也要每次弹窗审批，既缺少可控的安全边界，又在日常探索中产生不必要的打扰。

本次变更将 `tool-approvals` 泛化为覆盖主会话、Codemode 嵌套调用与子 agent 的统一工具权限与审批体系：默认保持 `yolo`（老用户升级零破坏），同时允许全局或会话内随时切换至 `auto-edit` 或 `ask`，配合结构化命令词法分析、只读白名单优化、智能「记住同类规则」与并发级联放行，让用户在安全与低打扰之间自由平衡。

## What Changes

- **三档权限模型与作用域**：引入 `ask`（严格审批）、`auto-edit`（工作区内普通代码编辑免批，写命令/越界与敏感路径/非只读 MCP 审批）、`yolo`（全自动免批，**设为默认档位**）。支持全局默认档位（`neko.config.json` 与 UI 持久化设置）+ 会话级随时动态切换（从严格档切至 `yolo` 时自动唤醒放行未命中 `deny` 的待批请求）。
- **显式 `deny` / `allow` 规则与求值优先级**：支持人类可读的规则语法（`bash(<pattern>)`、`job(<pattern>)`、`edit(<scope>)`、`write(<scope>)`、`mcp(<server>:<tool>)`）。显式 `deny` 规则在**所有档位（含 `yolo`）**强制生效；`allow` 规则分「本会话临时」与「全局永久」两层。
- **结构化 Shell 词法解析与只读白名单优化**：用纯 TypeScript 词法解析器替代脆弱正则切段，支持剥离前置环境变量（如 `NODE_ENV=test ...`）与 `cd ... && ...` 组合段，逐段匹配只读白名单与规则；通用审批只读白名单**移出 `curl`/`wget`**（防止静默外传），并纳入本地纯只读静态检查（`tsc --noEmit`、`biome check`、`ruff check`、`mypy`、`go vet`、`cargo check`）及只读平台查询 CLI（`gh`/`docker`/`kubectl` 只读子命令）。
- **风险标记与高危防呆**：自动识别工作区外路径（`outside_workspace`）、敏感凭据路径（`protected_path`，复用 `isProtectedPath`）、破坏性命令（`destructive_command`，如 `rm -rf`、`git push --force`、`git reset --hard`、`sudo`、`| sh` 等）与破坏性 MCP 工具（`mcp_destructive`）。高危调用禁止弹窗自动生成宽泛记住规则，且宽泛 `allow` 规则不得吞掉高危命令段。
- **4 项审批动作与并发级联放行**：审批从「允许本次 / 拒绝」扩展为「允许本次 / 本会话允许同类 / 永久允许同类 / 拒绝（可选附原因）」；批准同类规则后，自动唤醒放行当前会话中同批匹配的其余 pending 审批，且主会话与子 agent 共享会话临时规则。
- **Subagent 与 Plan 模式协同重设计**：`plan` 子 agent 仍天然只读；`coder` 子 agent 实时继承父会话档位并共享会话规则；`explore` 子 agent 的只读安全 bash 全档免批，非只读 bash 在 `ask`/`auto-edit` 审批、`yolo` 放行；**当父会话处于 Plan 模式时，`explore` 的非只读 bash 在所有档位（含 `yolo`）直接拒绝**，避免绕过 Plan 只读约束。
- **统一审批收口与网关契约（BREAKING）**：父会话 `ApprovalsDoc` 统一承载主会话与子 agent 待批记录；新增服务器级 `neko.permissions` 契约，扩展 `NekoChat`（`ChatView.permissions`、`ChatView.approvals`、`setPermissionMode`、`clearSessionPermissionRules`、`decideApproval`）与 `SessionSummary.awaitingApproval`；**应用协议版本由 16 递增至 17**，不提供旧协议回退。
- **Web / Desktop UI**：Composer 底部新增会话档位胶囊与 `/permission` 斜杠命令；升级 `ApprovalInbox`/`ApprovalCard` 支持多工具预览（含 `edit` diff、`write` 预览、MCP JSON）、来源与 Codemode 标识、高危警示、4 动作与拒绝附言；会话侧栏增加待批提醒；新增设置页 `/settings/permissions`。
- **TUI**：状态栏显示非 `yolo` 档位标识与全会话待批数；升级 `ApprovalDock` 支持多工具预览、风险警示、`1`–`4` 快捷键与 `R` 键拒绝附言；新增完整斜杠命令 `/permission`（不提供 `/perm` 简写，支持 `/permission ask|auto-edit|yolo` 即时切档与无参打开交互面板）并同步 `/help`。
- **Mobile 兼容与轻量适配**：移动 API v1 保持向后兼容（不升 API 主版本），在 `approvals.list`/`get`/`decide` 纳入主会话与 `coder` 待批并新增可选字段与 `scope: "once" | "session"`；Flutter `ApprovalSheet` 轻量适配多工具预览、高危警示与「本会话允许」，不增加移动端设置页。

不在本次范围内：

- **工作区项目信任边界（Project Trust）**：留待后续接入项目级 `.mcp.json`、用户 Hooks 或项目扩展时再做。
- **网关非 loopback WebSocket 鉴权**：留待独立安全加固变更处理。
- **OS 级执行沙箱（Seatbelt / bwrap / Docker）**：属于独立执行环境隔离变更（ROADMAP #7）。

## Capabilities

### New Capabilities

（无——权限策略与通用审批作为既有 `tool-approvals` 能力的演进，不拆分重复能力名。）

### Modified Capabilities

- `tool-approvals`: 从 explore 专属 Bash 审批扩展为覆盖主会话、Codemode 嵌套与子 agent 的三档权限策略、词法白名单、规则求值、高危防呆、4 动作记忆审批与执行端复核。
- `subagents`: 重设计 `coder` 与 `explore` 的审批边界以对齐 `ask`/`auto-edit`/`yolo` 全局与会话档位，并在父会话 Plan 模式下硬拦截 `explore` 非只读 bash。
- `session-gateway`: 新增 `neko.permissions` 契约，将审批与会话权限收口到 `NekoChat` 与 `SessionSummary`，应用协议版本 16 → 17（BREAKING）。
- `web-ui`: 升级审批卡片/收件箱与侧栏待批提醒，新增 Composer 档位切换器、`/permission` 命令与 `/settings/permissions` 设置页。
- `terminal-ui`: 升级 `ApprovalDock` 与状态栏，新增 `/permission` 命令与权限交互面板。
- `mobile-api`: 向后兼容地扩展 `approvals.*` 覆盖主会话与 `coder` 多种工具及会话级记住授权。
- `mobile-ui`: 轻量升级 `ApprovalSheet` 展示多工具类型、高危警示与「本会话允许」操作。

## Impact

- **core**：新增纯模块 `permissions.ts`（子路径 `@neko-harness/core/permissions`，浏览器安全，含档位/规则语法/校验/推荐规则）与 `shell-parse.ts`（纯 TS POSIX 词法拆解与只读/高危分类，与 `plan-bash.ts` 共用）；扩展 `tool-approvals.ts`、`config.ts`、`runtime.ts`、`subagents.ts`、`mcp-tools.ts`、`application-version.ts`、`i18n/protected-terms.json` 与 `core-ui-strings.json`。
- **gateway**：扩展 `contract.ts`（`NekoPermissions`、`NekoChat`、`SessionSummary`、`APPLICATION_PROTOCOL = 17`）、`server-services.ts`、`session-host.ts`、`subagent-host.ts`、`client-session.ts`、`gateway.ts` 及 `mobile/{protocol,adapter,projection}.ts`。
- **web**：升级 `approval-inbox.tsx`、`approval-card.tsx`、`composer.tsx`、`session-list.tsx`、`settings-shell.tsx`，新增 `settings-permissions-page.tsx` 与 `permission-settings-panel.tsx`，同步 `zh`/`en` 字典与受保护术语测试。
- **tui**：升级 `approval-dock.ts`、`approval-ui.ts`、`components/footer.ts`、`tui.ts`，新增 `permission-ui.ts` 与 `/permission` 命令、`/help` 与 `zh`/`en` 字典。
- **mobile**：更新 `apps/mobile/lib/core/api/models.dart`、`rpc_client.dart`、`features/approvals/approval_sheet.dart`、`chat_controller.dart` 及 `l10n/app_{zh,en}.arb` 生成物。
- **测试与文档**：更新固定断言 `APPLICATION_PROTOCOL = 16` 的测试及 `AGENTS.md` 中的协议版本与审批说明。
