# Design

## Context

`neko-harness` 已具备 `GitRunner`、`WorkspaceGitService`、`pi-durable` 持久任务/文档、`Subagents`/`RoleStore` 与 `ToolApprovals`。参见 `proposal.md` 的动机与一期 A 范围。

对照源码有三处直接决定一期 A 架构的关键事实：
1. **审批工作区边界反转**：`packages/core/src/tool-approvals.ts:1300` 当前写为 `workspaceCwd = parentAgent?.cwd || agent?.cwd || ""`。子 Agent 切入外置副本目录后，必须将隔离子会话的审批边界改为子会话自身的 `effectiveCwd`，否则副本内编辑会被误判越界、而指向主目录的绝对路径反而会被 `auto-edit` 放行。
2. **`settle` 是可重放的 durable 步骤**：`packages/core/src/subagents.ts:771` 在 `runtime.commit()` 前执行外部动作，因此自动 `apply` 必须依赖持久化意图与反向预检保证崩溃重放幂等。
3. **现有锁键按单 worktree 分散**：`packages/core/src/workspace-git.ts:141` 的 `findGitLockKeySync` 对 linked worktree 返回各自 `.git/worktrees/<name>` 目录而非共享 `git-common-dir`，无法串行化共享引用与跨 worktree 操作。

## Goals / Non-Goals

**Goals:**
- 以「**交付物是持久分支、副本目录只是确定性外置缓存**」的简洁模型实现一期 A 子 Agent 物理隔离、幂等自动合回、保底分支 TTL 与同路径多轮续聊。
- 修正隔离子会话的审批边界，确保隔离真正生效且不破坏既有权限档位体验。
- 将全仓库 Git 写锁收敛为单一进程内 `git-common-dir` 锁键，杜绝锁键分裂。
- 严格控制一期 A 范围：仅实现补丁级 `apply` 与 `discard`、角色级 `isolation` 与子智能体侧栏最小闭环 UI。

**Non-Goals (Explicitly Deferred):**
- **独立副本主会话与 TUI `/worktree`（一期 B）**：`SessionWorktreeDoc`、`workspaceRoot` 归属拆分、`session-storage`/`session-fork` 适配与 TUI 启动项延后至一期 B。
- **进阶合入与 AI 协助合入（一期 C）**：`squash`/`merge` 策略、AI 协助合入（副本内合并主线解冲突为主 + 主目录未提交冲突 `main_session` 兜底）、主会话 `worktree` 工具、子 Agent 提升为主会话与工作区级管理弹窗延后至一期 C。
- **依赖与环境初始化（二期）**：本地忽略文件白名单复制/软链及初始化命令留待二期；一期 A 在子 Agent 提示词与回报中明确标注副本未预装被忽略依赖。
- **Git 高级特性与跨进程锁**：一期 A 不对 submodule、Git LFS 大文件拉取与 sparse-checkout 做特殊初始化；写锁仅保证同一网关进程内的串行化，不提供跨进程文件锁。

## Decisions

### 1. 交付物是持久分支，副本目录是确定性缓存
- **决策**：每个 `isolation: "worktree"` 子 Agent 分配一条受管持久分支 `neko/wt/<agentId>` 与一个确定性外置目录 `<dataDir>/worktrees/<sha256(commonGitDir).slice(0,16)>/<agentId>/`（子目录工作区映射 `effectiveCwd = subpath ? join(worktreeRoot, subpath) : worktreeRoot`）。
- **创建安全**：
  - `git worktree add` 显式传 `-c core.hooksPath=<empty>`（受管空钩子目录）阻止不可信仓库的 `post-checkout` 钩子在自动创建副本时静默执行任意代码；
  - 新建记录时若 Git 仓库中已存在同名陈旧分支（例如旧数据库或历史残留），**绝不直接复用**，而是自动为分支与目录追加短随机后缀并强制从本次 `baseCommit` 干净检出，杜绝旧提交污染新副本；
  - 从源工作区当前 `HEAD` 创建，**不复制主工作区未提交改动**（清晰、标准的隔离语义）；
  - 若源工作区不满足 Git Worktree 前置条件（非 Git 目录、unborn 空仓库或缺少可执行 `git`），`WorktreeManager` 返回可区分错误码，子 Agent 派发层仅对这三类不可用原因自动降级为共享目录执行并在 `SubagentIdentity`/回报中记录 `fallbackReason`（如 `not_repo` / `unborn_repo` / `git_unavailable`）；有效 Git 仓库内的创建异常或已丢弃副本续聊仍严格报错，绝不静默回落；
  - 若副本创建成功但后续 SQLite 事务因 `Delegation disabled` / `PLAN_CODER_BLOCKED` / 角色校验失败而抛错，在 `catch` 分支立即补偿删除刚创建的副本目录与分支。
- **备选方案与取舍**：相比「合入后删分支 + 续聊抓主目录全量脏改动构造合成 `C_seed`」的方案，持久分支模型天然保留 Git 祖先关系、省去 `carryUncommitted`/`C_seed`/重绑 `cwd`/4 类跳过计数，且与后续一期 C 的 `squash`/`merge` 完全自洽。

### 2. Checkpoint 提交 + 保留分支 TTL 保险
- **决策**：在结算合入或回收副本目录前，若副本相对 `lastCheckpointCommit`（初始为 `baseCommit`）存在未提交或未追踪改动，先在受管分支内执行内部 checkpoint 提交：
  - 统一附加 `-c commit.gpgsign=false --no-verify`，并在仓库/全局缺少 `user.name` 或 `user.email` 时通过 `-c user.name=neko-worktree -c user.email=neko-worktree@local` 兜底，避免无身份或 GPG 弹窗导致失败；
  - 若 `coder` 在副本内自行执行了 `git checkout`/`reset`/`rebase` 导致脱离受管分支，仍先以 `git diff baseCommit` 准确读取净变更，并在需打 checkpoint 前将其安全锚定回受管分支（或记录实际提交 SHA 为 `toCommit`）。
- **目录回收与分支 TTL**：`apply` 成功后仅执行 `git worktree remove` 回收目录，**保留本地分支 `neko/wt/<agentId>` 默认 7 天（TTL）**；在启动与后台定时清理时淘汰超过 TTL 且处于 `directory_cleaned`（`auto_merged` / `no_changes_cleaned`）的分支；活跃未处理副本（`awaiting_review` / `conflict`）不设自动过期以防丢代码，仅在用户显式确认「丢弃」时立即删除目录和分支。

### 3. 单一进程内 `git-common-dir` 写锁
- **决策**：废弃 `WorkspaceGitService` 与 `GitRunner` 各自维护的锁键差异，统一在 `GitRunner` 暴露单一 `resolveCommonGitDir(cwd)`（通过 `git rev-parse --path-format=absolute --git-common-dir` 解析并按规范化目录缓存；在同步入口先用规范化目录/读取 `.git` 文件及 `commondir` 指针建立 FIFO 占位，再收敛到共享 `git-common-dir`，兼容普通仓库、子目录、linked worktree、submodule、`GIT_DIR` 与 `core.worktree`）。所有 `WorkspaceGitService` 写操作与 `WorktreeManager` 写操作共用同一 `GitRunner` 进程内锁表。

### 4. 审批边界修正（隔离子会话取自身 `effectiveCwd`）
- **决策**：在 `packages/core/src/tool-approvals.ts` 的上下文解析中：
  - 普通共享目录子 Agent：`agent.cwd === parentAgent.cwd`，行为不变；
  - 独立副本子 Agent：`agent.cwd` 为受管副本 `effectiveCwd`（不同于 `parentAgent.cwd`），`workspaceCwd` MUST 取 `agent.cwd`。
  - 由此：副本内相对路径写操作正常归属工作区内（`auto-edit` 放行非敏感编辑、`ask` 审批可正常记住合理规则）；通过绝对路径或 `..` 尝试写入 `parentWorkspaceRoot` 自动命中 `outside_workspace` 高危风险并在 `ask`/`auto-edit` 下强制拦截审批。
  - 同时在隔离子 Agent 的系统提示词中明确告知其当前隔离目录与禁止修改原主工作区，以及新副本未预装被忽略依赖（如 `node_modules`、`.env`），未运行的测试不得伪造通过。

### 5. `WorktreesDoc` 持久模型与幂等 `settle` 自动收口
- **决策**：
  - 定义 `WorktreesDoc`（`kind: "app.neko.worktrees"`, `scope: "session"`, `version: 1`，与 `OrchestrationDoc` / `SlotsDoc` 同属 pi-durable 全局存储级 session 作用域文档），保存 `items: WorktreeRecord[]`：
    - 核心字段：`id`（子 Agent 为 `agentId`）、`parentSessionId`、`childId`、`agentId`、`parentWorkspaceRoot`、`repoRoot`、`commonGitDir`、`subpath`、`worktreeRoot`、`effectiveCwd`、`branch`、`baseBranch`（`string | null`）、`baseCommit`、`lastCheckpointCommit`、`status`（`"active" | "directory_cleaned" | "discarded" | "missing"`）、`outcome`（`"active" | "auto_merged" | "no_changes_cleaned" | "awaiting_review" | "conflict" | "branch_changed" | "discarded"`）、`conflictFiles?: string[]`、`lastSummary?: WorktreeChangeSummary`、`mergeIntent?: WorktreeMergeIntent`、`branchExpiresAt?: number`、`createdAt`、`updatedAt`。
    - `WorktreeMergeIntent`：`{ roundId: number; fromCommit: string; toCommit: string; patchHash: string; parentHead: string; state: "pending" | "applied" | "conflict" | "branch_changed" }`。
  - **幂等 `settle` 流程**（在共享 `git-common-dir` 写锁内执行）：
    1. 检查 `WorktreeRecord.mergeIntent?.roundId === input.taskId`：
       - 若已为 `applied` → 直接复用结果并确保目录已回收；
       - 若为 `pending` → 生成 `fromCommit..toCommit` 补丁，在主工作区执行 `git apply --reverse --check`：若通过说明崩溃前 `git apply` 已落盘，直接标记 `applied` 并回收目录；否则继续执行预检与应用。
    2. 首次结算：
       - 若副本无相对 `lastCheckpointCommit` 的新增改动 → 回收目录、标记 `status: "directory_cleaned"` 与 `outcome: "no_changes_cleaned"`，保留持久分支并设置 TTL（不标为 `discarded`，保证后续轮次仍可正常 `continue`）；
       - 若有改动 → 在受管分支打 checkpoint 提交得到 `toCommit`，计算 `fromCommit..toCommit` 补丁与摘要；
       - 检查父会话权限策略与状态：若处于 Plan 模式、或 `ask` 档位、或 `auto-edit` 档位下包含受保护敏感文件/状态截断 → 保留副本目录，标记 `awaiting_review`；`yolo` 档位或 `auto-edit` 档位仅含普通文件时允许自动合入；
       - 若主工作区当前分支与 `baseBranch` 不一致（含从分支切为 detached HEAD）→ 不写入主工作区，保留副本目录，标记 `branch_changed`；
       - 执行补丁级预检（`git apply --check`，若失败再用 `git apply --reverse --check` 判定改动是否已完整存在于主目录）：冲突则标记 `conflict`、记录 `conflictFiles`、保留副本目录并向主 Agent 提供脱敏冲突 Diff 以便整合后经 `subagent action="resolve"` 清理副本；
       - 预检通过 → 持久化 `mergeIntent(state: "pending")` → 执行 `git apply --binary` → 标记 `mergeIntent.state = "applied"`、更新 `lastCheckpointCommit = toCommit`、设置 `branchExpiresAt = now + 7d`、回收副本目录并递增主工作区 Git 修订号。

### 6. 同路径多轮 `continue` 续聊与相对基线聚合 Diff
- **同路径续聊**：
  - `SubagentIdentity` 新增 `isolation?: "shared" | "worktree"` 与 `worktreeId?: string`；
  - `continue` 时若 `worktree.status === "discarded"` 或持久分支已被清除 → 拒绝续聊返回 `WORKTREE_DISCARDED`（绝不回落主目录）；
  - 若 `worktree.status === "active"` → 直接复用原目录与分支；若上轮为 `conflict` 或 `branch_changed`，在续聊指令中附带冲突文件清单或主分支差异提示（一期 A 不自动对活跃冲突副本执行 `git merge`）；
  - 若 `worktree.status === "directory_cleaned"` 且持久分支存在 → 在**同一确定性路径**执行 `git -c core.hooksPath=<empty> worktree add <worktreeRoot> <branch>` 重建目录（子会话 `cwd` 无需变更，历史路径继续有效）；若 `baseBranch` 存在且相对分支领先，尝试无副作用合并检查，无冲突则将 `baseBranch` 并入受管分支（并同步推进基线以避免重复 `apply` 主线提交），有冲突则中止合并并在本轮指令附注冲突文件与主分支信息，由子 Agent 在副本内自行处理。
- **相对基线聚合 Diff（`workspace-git`）**：
  - 扩展 `WorkspaceGitService` 提供 `statusFromBase(baseCommit)` 与 `diffFromBase(baseCommit, path)`，直接基于 `baseCommit → 当前工作树`（使用独立临时 `GIT_INDEX_FILE` 或 `git diff baseCommit` + 未追踪文件检验，显式 `--no-relative --src-prefix=a/ --dst-prefix=b/ --no-ext-diff --no-color`），完整复用既有仓库级凭据重命名保护、二进制检测与行数/字节上限。

### 7. 角色配置、协议 22 与最小闭环 Web UI
- **`subagent-profiles.ts` 与 `subagent` 工具**：`Profile` 新增 `isolation: opt(oneOf(["shared", "worktree"]))`；校验 `base !== "coder" && isolation === "worktree"` 抛错；不向 `subagent` 工具增加 `isolation`/`carryUncommitted`/`autoMerge` 创建参数，仅新增受权限与状态约束的 `action: "resolve"`（仅限 `yolo` / `auto-edit` 非敏感文件且副本处于 `conflict` 态时，供主 Agent 在主目录整合冲突后清理副本目录）。
- **Gateway 协议 22**：升级 `APPLICATION_PROTOCOL = 22`，通过所属主会话服务暴露子 Agent 独立副本的 `status`、`diff`、`preflight`、`apply`、`discard` 方法；`SubagentSummary` / `Delegation` / 结构化回报附带可选 `worktree` 元数据；`mobile/projection.ts` 保持移动 API v1 兼容。
- **Web UI**：前台统一用「独立副本 / Isolated copy」文案；`/settings/subagents` 仅对 `base: coder` 角色展示工作目录模式切换；子智能体侧栏与卡片展示收口状态徽章，对活跃保留副本内嵌相对基线 Diff 与「合入主目录」「丢弃副本」主按钮。

## Risks / Trade-offs

- **[Windows 目录移除受文件句柄占用]** → 回收副本目录前先释放该目录的 `WorkspaceFiles` 监听器并等待关联后台 `job` 退出；移除操作带退避重试，仍被外部占用时返回可恢复错误并保留持久记录一致性。
- **[副本不含被忽略依赖导致测试无法直接运行]** → 二期实现环境初始化前，一期 A 通过子 Agent 系统提示词与回报字段显式告知环境限制，防止模型伪造验证结论。
- **[主目录在两轮之间存在未提交手动改动时，续聊副本看不到这些未提交改动]** → 这是持久分支隔离模型刻意选择的清晰语义；若第二轮增量恰好与主目录未提交改动重叠，`apply` 预检会安全拦截并保留副本供用户或后续一期 C 的 AI 整合处理，绝不覆盖用户改动。
- **[补丁级预检不做三方重命名合并]** → 在 spec 中明确定义为补丁级预检；遇到重命名冲突时安全拦截并保留副本，一期 C 再引入 `merge-tree` 与 AI 解冲突。

## Migration Plan

1. 既有 SQLite 数据库无需表结构迁移：`WorktreesDoc` 默认为空列表，`SubagentIdentity.isolation` 与 `Profile.isolation` 缺省均为 `"shared"`。
2. 本地 Chord 应用协议由 `21` 升至 `22`，旧客户端与新网关（或反向）在握手信息处明确互拒并提示重启升级；Mobile API 保持兼容不受影响。
3. 归档同步主 `session-gateway` spec 时，将 `应用协议版本` 同步至 `22`（替换历史残留的 `19` 描述）。
