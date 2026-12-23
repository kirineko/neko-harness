# neko-harness 演进路线图（Roadmap）

> 基线版本：`v0.7.0`（Pi SDK `1.8.0`，应用协议 `17`，39 份 OpenSpec 能力规格）。
> 本文档整理自对 `neko-harness` 代码、上游 `reference/pi`（1.8.0 及 `p2`/`p4` 参考实现）与主流 Coding Agent（Claude Code、Codex CLI、OpenCode、Cursor Agent）的综合对标，用作后续 OpenSpec 变更规划的输入。

## 当前基线优势

在推进新能力前，先明确已经具备的底座优势：

- **多端统一持久运行时**：基于 `pi-durable` + `chord` v2 + SQLite，TUI / Web / Electron 桌面端 / Flutter 移动端共享同一网关与实时状态，崩溃可恢复。
- **完整结构化工作流**：Plan 模式（三层只读护栏 + 原子批准落盘）、可续聊子 Agent（`explore`/`plan`/`coder` + 持久信号停放，支持后台并行、自定义角色与回报）、后台任务（`job`）、Todo、`ask_user`、消息排队与单条 Steer / Withdraw。
- **前沿工具范式**：Codemode（QuickJS WASM 沙箱脚本 + 嵌套改动追踪）与 MCP（stdio + Streamable HTTP + OAuth 2.1 + `tool_search` + Codemode 虚拟命名空间）。
- **分发与工程体验**：Electron 桌面端与 Ed25519 签名自更新（含原生 Win32 C GUI 替换器）、全局 `undici` 路由代理、中英双语 i18n、技能市场、上下文压缩与工具结果裁剪。

## 三大差距来源总览

```text
[A] 已经在依赖中的 Pi 1.8.0 能力（低成本高回报，尚未接出）
    * pi-ai/oauth       : 9 家 OAuth 订阅登录 + Anthropic / Bedrock / Vertex / Azure
    * pi-durable        : fork(entryId) / snapshotAsOf / reset(handoff)
    * pi-durable hooks  : afterRun / onYield / afterTools / beforeTool 持久门禁
    * pi-env            : RemoteExecutionEnv (SSH) / openTerminal (PTY) / openProcess
    * pi-telemetry      : 零依赖 Trace / Metrics 契约（已在 durable / ai 内置）
    * pi-tui            : TuiAltScreen / 鼠标 / 视口内搜索 / OSC 133
    * pi-mcp            : MCP Resources / 无状态 2026-07-28 subscriptions/listen

[B] pi-coding-agent / p2 / p4 已有，但 neko 尚未引入的工程范式
    * Headless CLI      : -p / --print / --mode json / 管道 stdin / SDK
    * Project Trust     : .agents / 项目级 MCP / 扩展加载前的信任边界
    * Prompt Templates  : 参数化 Markdown 斜杠命令
    * Evals & Bench     : vitest-evals + Docker 对照评测体系
    * Virtual Models    : 动态模型路由 + 失败回退 + Cache Warming

[C] 主流 Coding Agent 标配，Pi 核心也需在应用层补齐的能力
    * OS 级执行沙箱      : macOS Seatbelt / Linux Landlock-bwrap / Docker
    * 文件级 Checkpoint : 随对话回溯一键还原磁盘文件（含 bash 改动）
    * 通用权限策略       : allow / ask / deny 规则 + 会话级"始终允许"
    * LSP 代码智能       : 编辑后自动类型/编译诊断 + 定义/引用跳转
    * Git Worktree 隔离 : 多 coder 子 Agent / 多任务并行写代码
    * 声明式 Hooks+记忆  : PreToolUse / PostToolUse / Stop Shell 钩子 + 跨会话记忆
```

---

## P0：核心短板与最高杠杆改进

> 目标：补齐安全底线、高频容错痛点、自动化入口与主流订阅模型接入。

### 1. 通用工具权限审批与项目信任边界
- [x] 将 [`packages/core/src/tool-approvals.ts`](../packages/core/src/tool-approvals.ts) 从「仅拦截 `explore` 子 Agent 的 `bash`」泛化为主 Agent 与所有子 Agent（含 Codemode 嵌套调用）通用的权限策略系统。
- [x] 支持可配置规则档位（`yolo` 默认 / `auto-edit` / `ask`，会话级随时可切换）、按工具/命令模式配置全局 `allow` / `deny`（`deny` 全档位强制拦截）、会话级与全局级记住同类规则（含并发级联唤醒）、敏感路径（`.env`、私钥等）与工作区外越界警示保护以及 MCP 破坏性工具（`destructiveHint` / 非 `readOnlyHint`）确认。
- [ ] 引入 Project Trust 机制（参考 `reference/pi/packages/coding-agent/docs/security.md`），在加载项目级资源（后续项目 `.mcp.json`、Hooks、扩展等）前进行工作区信任确认。
- [ ] 为非 `127.0.0.1` 绑定的网关 WebSocket（[`packages/gateway/src/ws-listener.ts`](../packages/gateway/src/ws-listener.ts)）补充认证 Token 保护。

### 2. 历史点分叉（Fork at Entry）、对话回溯（Rewind）与文件级 Checkpoint
- [x] 扩展 [`packages/core/src/runtime.ts`](../packages/core/src/runtime.ts)，支持从任意历史条目分叉（用户消息 `before`、助手最终回答 `after`，不再局限于最新条目），并在 Web / Desktop 与 TUI（`/rewind`）补齐分叉入口，以及会话手动重命名（Web 会话菜单、TUI `/rename`；手动标题锁定自动命名）。变更 `fork-at-entry`，网关应用协议 19。
- [x] 对话级 Rewind 以「按锚点分叉」实现：新会话停在所选消息之前并回填原文（图片不恢复），原会话保持完整，只回退对话、不还原磁盘文件。不做原地 `snapshotAsOf()` 回退。
- [ ] 引入不污染用户提交历史的文件级 Checkpoint（例如基于 Git shadow tree / `git write-tree`），在每轮写操作前记录快照，支持一键回溯对话与磁盘文件（同时覆盖 `edit`、`write` 与 `bash` 改动）。

### 3. Headless / 非交互 CLI 模式（`neko run` / `-p` / `--json`）
- [ ] 在 [`packages/cli/src/main.ts`](../packages/cli/src/main.ts) 新增非交互子命令/模式：支持单次运行输出纯文本（`-p` / `--print`）、JSONL 事件流（`--output-format json|stream-json`）、读取管道 `stdin`（如 `git diff | neko run "review"`）、指定工作区/模型/工具集与无持久化（`--no-session`）。
- [ ] 参考 `pi-coding-agent` CLI（`reference/pi/packages/coding-agent/docs/cli.md`）与 `pi-durable` 的 `17-print.ts` / `18-json.ts`，同时作为 CI 集成与后续 Agent Evals 的基础入口。

### 4. OAuth 订阅模型登录与主流云厂商 Provider 接入
- [x] **4A** 在 Web、桌面端和 TUI 接入 ChatGPT（`openai`）、OpenRouter PKCE、Kimi Code 设备码登录及 Anthropic 直连 API Key。支持浏览器回调与手动粘贴、凭据持久化和按需刷新。OAuth 与 Key 独立保存、手动切换，授权失效不自动切换计费方式。自定义服务预留全部 Pi 内置 ID。变更 `add-model-oauth-login`，网关应用协议 20。
- [ ] **4B** 评估 GitHub Copilot、xAI 等其他服务的 OAuth 接入条件，单独评估 `openai-codex`。Claude 订阅登录不纳入计划。
- [ ] **4C** 补充企业云厂商（AWS Bedrock、Google Vertex AI、Azure OpenAI）的身份认证与端点配置。

### 5. 升级内置代码搜索为正则 + Glob
- [x] 升级 [`packages/core/src/agent-file-search.ts`](../packages/core/src/agent-file-search.ts) 的 `search_text`（支持正则、大小写、文件 glob 过滤、上下文行）与 `find_files`（支持 glob 模式）。
- [x] 减少模型为简单检索回退调用 `bash`（`rg`/`fd`）的次数，从根源改善 `explore` 子 Agent 频繁触发 bash 审批的体验。

### 6. 补齐 Push / PR 级基础 CI
- [ ] 在 `.github/workflows/` 增加面向 `push` / `pull_request` 的基础校验流水线（运行 `pnpm check` 与 `pnpm test`），不再仅依赖 tag 触发的 `release.yml`。

---

## P1：核心编码能力跃迁

> 目标：在执行安全、代码质量闭环、多 Agent 并行与日常高频体验上追平一线 Coding Agent。

### 7. OS 级执行沙箱（与审批策略解耦）
- [ ] 将「沙箱边界（能碰到什么）」与「人工审批（何时询问用户）」解耦，利用 `pi-durable` 按会话注入 `ExecutionEnv` 的能力实现分级隔离。
- [ ] 第一阶段：轻量 OS 沙箱（macOS `sandbox-exec` / Seatbelt、Linux `bwrap` / Landlock），支持 `read-only` / `workspace-write`（限制写入在工作区与临时目录，可选网络开关）。
- [ ] 第二阶段：提供容器化 `ExecutionEnv`（Docker / OrbStack），面向高风险与长时全自动任务。

### 8. Git 深度集成与 Worktree 并行 Coder
- [x] Web / Desktop 工作区面板已接入真实的 `git status` / `git diff`，可查看包括 `bash` 在内的工作区改动，也可切回会话操作记录。支持逐文件审阅、暂存、取消暂存、撤销、生成 AI 提交信息草稿与提交。变更 [`add-workspace-git-integration`](../openspec/changes/archive/2026-12-14-add-workspace-git-integration/proposal.md)。
- [x] 解除 [`packages/core/src/subagents.ts`](../packages/core/src/subagents.ts) 中「同目录仅允许 1 个活跃 `coder`」的串行锁：同一主会话默认四个并发轮次共享目录，内置 `edit` / `write` 按读取基线做冲突检测，Coder 可在审批下使用 `job`。变更 `enhance-subagent-orchestration`。
- [x] **子 Agent 独立副本（Git Worktree 隔离）**：支持为 `base: coder` 角色显式启用外置「独立副本」（默认仍为共享目录，非 Git / 空仓库 / 缺 `git` 显式降级并告知原因），统一进程内 `git-common-dir` 写锁、相对 `baseCommit` 聚合 Diff 与凭据保护、修正隔离子会话审批边界、支持 `yolo` 与 `auto-edit`（非敏感文件）无感知自动合入 + 7 天 TTL 保险分支定时清理 + 同路径续聊重建 + 冲突交由主 Agent 整合静默收口、Plan 模式拦截合入，并在 Web / Desktop 提供 `/settings/subagents` 配置与子智能体侧栏审阅、一键「合入主目录」与确认「丢弃副本」闭环。变更 [`add-git-worktree-isolation`](../openspec/changes/archive/2026-12-14-add-git-worktree-isolation/proposal.md)，网关应用协议 22。
- [ ] **独立副本主会话与 TUI 支持**：支持从 Web 侧栏与 TUI（`--worktree` / `/worktree`）直接以独立副本启动主会话，拆分会话 `workspaceRoot` 归属并适配存储与分叉。
- [ ] **进阶合入策略与工作区级副本管理**：支持 `squash` / `merge` 合入策略、副本内自动合并主线解冲突、将子 Agent 副本提升为独立会话，以及工作区级统一副本管理面板。
- [ ] **工作区级依赖与环境初始化**：支持按项目配置被忽略文件（如 `.env`、依赖缓存）的白名单复制或软链及可选初始化命令，让新副本开箱即可运行测试与构建。

### 9. LSP 代码智能与编辑后自动验证闭环
- [ ] 集成多语言 LSP 客户端（按项目特征自动发现 TypeScript、Python、Go、Rust、Dart 等常用 Language Server），在 `edit` / `write` 后将新增类型/语法诊断即时反馈给模型。
- [ ] 暴露只读 `lsp` 工具（definition、references、hover、documentSymbol、diagnostics），提升大仓重构精度。
- [ ] 基于 `pi-durable` 的 `GenerationTask.afterRun` / `onYield`（参考 `32-tests-after-edits.ts`），支持按项目配置编辑后的自动验证任务（如自动跑 lint / typecheck / 定向测试并回喂失败结果）。

### 10. 子 Agent 进化：按角色配模型、自定义角色与异步后台模式
- [x] 支持按子 Agent 角色独立配置模型与思考等级（内置角色可覆盖，自定义角色可声明），缺省继承父会话，不再强制统一模型。
- [x] 支持用户级与项目级自定义子 Agent 定义文件（用户数据目录 `agents/` 与工作区 `.agents/agents/<name>.md`，声明提示词、允许工具集、模型、思考等级、轮次上限与 `coder` 角色可选 `isolation: "worktree"` 隔离模式；项目文件须在 Web 设置中确认信任）。
- [x] 引入后台异步子 Agent：主 Agent 派发后继续推进，用 `wait` / `result` / `stop` / `send` 按轮控制，终态与进展、阻塞回报自动送达（同批合并，进展会提前结束正在进行的 `wait`），重启后恢复；Web 提供独立的子智能体设置页和会话侧栏。变更 `enhance-subagent-orchestration`，网关应用协议 21。

### 11. 声明式生命周期 Hooks 与 Prompt 模板
- [ ] 在 `neko.config.json` / 项目配置（受 Project Trust 保护）中支持声明式 Shell Hooks（`PreToolUse`、`PostToolUse`、`AfterRun`、`Notification`），满足自动格式化、敏感信息拦截、外部通知等自动化场景。
- [ ] 引入轻量 Prompt 模板（如 `~/.agents/prompts/*.md` 与 `<workspace>/.agents/prompts/*.md`，支持 `$1` / `$ARGUMENTS` 位置参数替换），以 `/name` 斜杠命令方式复用高频提示词。

### 12. 多端体验补齐与已知技术债清理
- [x] **实验性桌面控制（Computer Use，macOS / Windows）**：基于私有受限 `cua-driver`（Capability Manifest v3 + 持久 Stdio MCP）在主会话提供按需加载的精选 `cua__*` 工具集（最多 27 项，含批量 `run_steps`、脚本 `run_script` 与可选前景控制/剪贴板/录屏子能力），提供按应用授权护栏（`yolo` 下仍确认、敏感应用禁始终允许）、单会话互斥控制与截图上下文上限；Web 与 Electron 桌面端新增 `/settings/computer-use`（含驱动一键下载更新、macOS/Windows 权限检测与配置入口、风险确认弹窗）、应用授权卡、`ComputerCard` 与控制状态条，TUI 与移动端按边界裁剪。变更 `add-computer-use`，网关应用协议 23。
- [ ] **Web / Desktop**：暴露全局用量与费用统计看板（后端 [`runtime.globalUsage()`](../packages/core/src/runtime.ts) 已就绪）；支持会话重命名；让 Electron 主进程更新检查遵循 `/settings/network` 配置的代理策略。
- [ ] **TUI**：支持 `!cmd`（执行并注入上下文）与 `!!cmd`（仅执行不注入）内联 Shell；补齐工作区/改动视图、自定义模型服务与 MCP 的增删改；评估启用 `pi-tui` 1.8.0 的 `TuiAltScreen`、鼠标滚轮与视口内搜索（`Ctrl+Shift+F`）。
- [ ] **Mobile**：补齐 `runFailure` 后的 `chat.continue`、图片上传与后台任务状态查看。
- [ ] **i18n 收尾**：清理英文模式下网关硬编码中文错误与顶级 `neko --help` 中文输出（见[客户端开发约定](dev/clients.md#界面语言)）。

---

## P2：平台化、可观测性与系统护城河

> 目标：建立跨会话长期记忆、远程执行能力与量化评测体系。

### 13. 跨会话记忆、SQLite FTS5 全文检索与层级指令文件
- [ ] 为 SQLite 存储建立 FTS5 全文索引，支持跨历史会话内容全文搜索（突破目前仅搜标题与首条预览的限制）。
- [ ] 增强项目指令加载：支持 monorepo 向上查找与按目录作用域懒加载子目录 `AGENTS.md`，并兼容读取 `CLAUDE.md`。
- [ ] 设计结构化跨会话项目记忆（如 `~/.neko/memory/<workspace>/` + `memory` 工具 + 设置页可查看/编辑/清理），沉淀项目偏好、踩坑记录与约定。

### 14. 基于 `pi-env` 的远程 SSH 工作区与内置交互终端（PTY）
- [ ] 解锁已打包在依赖中的 `@earendil-works/pi-env` 远程能力：`RemoteExecutionEnv` + `connectSsh`（主机指纹校验、SHA-256 校验自动部署 Rust daemon），支持在 Web / Desktop / Mobile 中直接操作远程 Linux / GPU 开发机工作区。
- [ ] 接入 `pi-env` 的 `openTerminal`（本地与远程 PTY）与 `openProcess`（远程 stdio MCP），在 Web / Desktop 工作区侧栏提供真正的交互终端，补齐当前 `bash`/`job` 无 TTY 无法交互排障的短板。

### 15. 可观测性（`pi-telemetry`）与自动化 Agent 评测体系（Evals）
- [ ] 将 `@earendil-works/pi-telemetry` 接入 `Harness.open` 与网关，记录 Run / Turn / Tool / Compaction 的 Span 树与指标（首字延迟、Prompt Cache 命中率、工具耗时与失败分布），支持本地诊断视图与 OpenTelemetry 导出。
- [ ] 参考 `reference/pi/packages/evals`（`vitest-evals` + Docker 隔离），基于 P0 的 `neko run --json` 构建核心回归评测集，持续量化验证提示词、压缩策略、工具结果裁剪、Codemode 与跨模型改动是否真正提升通过率。

### 16. MCP 协议深度补全
- [ ] 在 Project Trust 就绪后，支持项目级 `.mcp.json`（含对全局同名的 `enabled` / `exposure` 覆盖）。
- [ ] 接入 `pi-mcp` 已支持的 MCP Resources（`list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource` 与 `@` 资源引用）。
- [ ] 补齐无状态 MCP `2026-07-28` 协议的 `subscriptions/listen` 工具列表变更订阅（消除目前需手动重连的限制），并评估接入 MCP Prompts 与 Roots。

---

## P3：中长期演进与差异化探索

### 17. Virtual Models（智能路由 / 自动容灾）与 Prompt Cache 保温
- [ ] 参考 `reference/pi/packages/coding-agent/docs/virtual-models.md`，支持虚拟模型路由（主 provider 限流/5xx 自动 fallback、或按规划/执行阶段自动切换不同模型）。
- [ ] 参考 `pi-ai` 的 `cache-warming.ts`，为长上下文会话提供按经济阈值可选的 Prompt Cache 保温能力。

### 18. 移动端跨网远程访问与正式签名分发
- [ ] 为 Android 构建（[`.github/workflows/release.yml`](../.github/workflows/release.yml)）配置正式 Release 签名密钥，支持跨版本覆盖安装升级。
- [ ] 在现有 LAN TLS 基础上，提供安全的跨网访问方案（如 Tailscale / Cloudflare Tunnel 引导，或参考 `pi-env agent` 出站中继模式）。

### 19. 进程级会话隔离与用户 TS 扩展包生态
- [ ] 参考 `reference/pi/apps/p4` 的 per-session worker 进程隔离模式，在高并发重负载（多 MCP / Codemode / LSP）场景下隔离单会话故障与内存占用。
- [ ] 在 Project Trust 完备后，探索加载用户/项目级 TypeScript 扩展（如 `.agents/extensions/*.ts`）及 `pi-durable` 运行时热重载能力。

### 20. 会话目标 `/goal`（暂缓）
- [ ] 设定完成条件，空闲时有界地自动续做，支持暂停、恢复和清除（设计见 OpenSpec 变更 `add-session-goal`）。出现经常手动输入“继续”或无人值守需求后再评估；无人值守先做 `neko run`。

---

## 专题：长会话上下文管理与压缩后恢复

沿用 `pi-durable` 的历史摘要与近期原文保留机制。目标是让模型在多次压缩后仍能遵守用户最新要求、核对早期决策，并从正确的任务步骤继续工作。本节聚焦当前会话，跨会话项目记忆见第 13 节。

按下面的顺序实施，每项对应一个 OpenSpec 变更。摘要提示和默认裁剪策略先不改，由评测结果决定。

### P0：找回原话，并能衡量压缩质量

- [x] **历史检索**：提供模型可调用的只读工具，按关键词查找消息、按条目读取相邻原文。限制返回长度，遵守会话权限与分叉边界，禁止读取父会话在分叉点之后的消息。
- [x] **检索补齐**（[`extend-session-history`](../openspec/changes/archive/2026-12-23-extend-session-history/proposal.md)）：不带关键词浏览用户原话，读回获批过的计划；计划修改意见和提问答复算作用户原话。
- [x] **最小评测**（[`add-context-evaluation`](../openspec/changes/archive/2026-12-23-add-context-evaluation/proposal.md)）：用要求撤销、连续压缩、任务接续等场景，对比各上下文策略（见[评测说明](dev/context-evaluation.md)）。离线运行只验证请求内容与流程，质量结论需要真实模型。

### P1：压缩后恢复

- [x] **恢复块**（[`restore-task-context`](../openspec/changes/archive/2026-12-23-restore-task-context/proposal.md)）：压缩后每个主会话请求附带从历史推导的最近用户原话、获批计划和未完成待办，下次压缩前保持稳定以保护提示缓存。后台任务和子 Agent 只提示派发前先查询。

### 评测门控：出现证据后再做

- [ ] **会话要求账本**（`preserve-session-constraints`）：仅当评测显示恢复块启用后仍会丢失或误用用户要求时实施。2026-12-23 评测（含早期约束被挤出恢复块的场景）未发现这类样本，暂不实施。
- [ ] **摘要质量**：评测显示摘要遗漏关键决策、已排除方案或待验证项时，再评估定制摘要。
- [ ] **工具结果裁剪**：对比裁剪前后的 Token 消耗、重复读取次数和任务完成率，再决定是否调整默认策略。
- [ ] **分项用量**：分项展示项目指令、摘要、近期消息和工具结果的估算 Token 占用，标明压缩与裁剪各自节省的用量。

---

## 附：多端功能对齐差距摘要

| 能力 | Core / Gateway | TUI | Web / Desktop | Mobile |
| --- | --- | --- | --- | --- |
| 会话分叉（Fork）与重命名 | 已支持按锚点分叉与手动重命名 | 已支持（`/fork`、`/rewind`、`/rename`） | 已支持（分叉按钮、会话菜单重命名） | 不提供（按设计） |
| 工作区浏览与改动 Diff | 已支持 Git 改动与会话 `edit`/`write` 记录 | 缺失 | 已支持 Git 改动与会话操作视图切换 | 缺失 |
| 自定义模型 / MCP 完整增删改 | 已支持 | 仅启停/密钥/重连 | 已支持 | 不提供 |
| 全局 Token / 费用统计 | 已实现（`globalUsage`） | 仅单会话页脚 | 仅单会话栏 | 仅单会话快照 |
| 内联 Shell（`!cmd`） | — | 缺失 | 缺失 | 不适用 |
| 运行失败后继续（`continueRun`） | 已支持 | 已支持（`/continue`） | 已支持 | 缺失（只展示失败） |
| 图片上传 | 已支持 | 已支持 | 已支持 | 仅查看（不可上传） |
| 后台任务（Jobs）面板 | 已支持 | 已支持（`/jobs`） | 已支持 | 仅看回报消息 |
| 实验性桌面控制（Computer Use） | 已支持（macOS / Windows，默认关闭） | 不提供（按设计） | 已支持（`/settings/computer-use`） | 不提供（按设计） |

---

## 附：按产品主轴调整排期的参考

不同产品定位会影响 P0 / P1 的执行顺序：

- **偏「个人主力开发工作台」（对标 Claude Code / Cursor）**：优先 `OAuth 订阅模型` -> `历史分叉 + 文件 Checkpoint` -> `正则搜索 + LSP 诊断` -> `Git + Worktree 并行`。
- **偏「自动化 / CI / 评测引擎」（对标 Codex Exec）**：优先 `Headless CLI` -> `通用权限 + OS 沙箱` -> `声明式 Hooks` -> `Evals + pi-telemetry`。
- **偏「多端常驻个人 Agent」（对标 Pi `p4`）**：优先 `通用审批（含移动端审批）` -> `pi-env 远程 SSH / PTY` -> `跨会话记忆 + FTS5 全文搜索` -> `移动端跨网连接`。
