# Proposal

## Why

当前 `neko-harness` 已支持多 `coder` 子 Agent 共享目录并发与工作区真实 Git 审阅提交（`workspace-git`），但共享工作树仍存在两类核心短板：内置 `edit`/`write` 乐观锁无法覆盖 `bash`、MCP 与外部命令写入，且多并发子 Agent 的构建与测试会互相污染；同时改动混在同一工作区中无法按子 Agent 单元独立审阅或丢弃。现基于已落地的 `GitRunner` 与 `WorkspaceGitService` 底座分阶段引入受管 Git Worktree（前台面向用户称「独立副本」），本变更作为**一期 A**，先彻底打通“引擎 + 子 Agent 物理隔离 + 审批边界修正 + 幂等安全收口 + 同路径续聊”的最小闭环。

## What Changes

本变更为 Git Worktree 能力拆分为 **一期 A → 一期 B → 一期 C → 二期** 路线中的 **一期 A**（后续一期 B 落独立副本主会话与 TUI，一期 C 落 `squash`/`merge`、AI 协助合入、子 Agent 提升为主会话与管理弹窗，二期落工作区级依赖/环境初始化配置）：

- **受管 Git Worktree（独立副本）引擎与持久分支模型**：
  - 交付物定义为每个子 Agent 一条受管持久分支（`neko/wt/<agentId>`），物理副本目录仅作为该分支的确定性外置缓存（`<dataDir>/worktrees/<repoHash>/<agentId>/`），完整支持子目录工作区映射、detached HEAD 与非 Git/unborn 明确降级。
  - 将 `GitRunner` 与 `WorkspaceGitService` 的仓库写锁统一收敛为单一进程内 `git-common-dir` 写锁，消除多套锁键并存。
  - 结算清理前先在受管分支打内部 checkpoint 提交（关闭 GPG 签名与 hooks 并兜底 Git 身份），`apply` 到主目录后**仅删除副本目录、按 TTL 保留保险分支**，彻底避免用户主目录误操作丢代码。
- **相对基线聚合 Diff 与补丁级预检**：
  - 在 `workspace-git` 扩展「相对指定 `baseCommit` → 当前工作树」的聚合状态与单文件凭据保护 Diff（不依赖分支名，免疫子 Agent 自行 `checkout`/`reset`/`rebase`）。
  - 一期 A 聚焦 `apply`（补丁级无副作用预检 `git apply --check` + 主目录分支一致性检查）与 `discard`（显式确认删除目录与分支），绝不弄脏主工作区。
- **子 Agent 隔离、审批边界修正、幂等自动收口与同路径续聊**：
  - **角色级配置与非 Git 降级**：扩展 `subagent-profiles` 支持 `isolation?: "shared" | "worktree"`（仅 `base: "coder"` 可用，纳入校验、快照固定与项目角色信任哈希）；不向 `subagent` 工具暴露多余模型参数。当角色启用 `worktree` 但当前工作区为非 Git 目录、尚无首次提交（unborn HEAD）或缺少 `git` 时，自动降级为共享目录运行并在回报与 UI 显式标注原因；有效 Git 仓库的创建故障或已丢弃副本续聊仍严格拒绝、不静默回落。
  - **审批边界修正**：修正 `tool-approvals` 中隔离子会话的工作区判定——取子会话自身 `effectiveCwd` 而非父会话 `cwd`，使副本内编辑正常遵循父会话档位与规则，而写入主目录的绝对路径被判为 `outside_workspace` 拦截。
  - **幂等自动收口与创建补偿**：创建后事务校验失败立即补偿清理；`settle` 先持久化 `merging` 意图并在重放时以 `git apply --reverse --check` 判重，无改动静默回收目录，权限允许且无冲突/未切分支时自动 `apply` 回主目录并保留保险分支，遇冲突、主分支切换、Plan 模式或 `ask`/`auto-edit` 档位时保留副本待审阅。
  - **同路径续聊**：`continue` 时若副本目录活跃则复用；若目录已合入回收而持久分支仍在，则在**同一确定性路径**重建工作目录并安全并入主分支新提交，上下文里的路径与第一轮成果天然保留，下轮仅把新增增量 `apply` 回主目录。
  - **诚实环境提示**：一期尚未做依赖自动初始化，在子 Agent 提示词与回报中明确说明副本不含被忽略依赖，不得伪造未运行的测试结果。
- **Gateway 契约升级（BREAKING）与最小子 Agent 侧栏 UI**：
  - 新增所属主会话子 Agent 独立副本的状态/Diff/预检/合入/丢弃 RPC 及摘要与回报字段，**BREAKING** 将 `APPLICATION_PROTOCOL` 由 `21` 提升至 `22`（移动端 API 保持向后兼容）。
  - Web `/settings/subagents` 为 `coder` 类角色提供「共享当前目录 / 独立副本（互不干扰）」切换；子智能体侧栏与卡片展示独立副本徽章、收口状态、相对基线 Diff 审阅以及「合入主目录」「丢弃副本」操作。

## Capabilities

### New Capabilities

- `workspace-worktree`: 受管外置 Git Worktree（独立副本）生命周期、单一进程内共享 `git-common-dir` 锁、持久分支与 checkpoint 提交保险（TTL）、补丁级无副作用预检与幂等 `apply`、主分支切换检测、安全清理与 Git 高级特性边界说明。

### Modified Capabilities

- `workspace-git`: 新增基于指定 `baseCommit` 到当前工作树的聚合状态与单文件凭据保护 Diff（不依赖分支名），并将仓库级写锁收敛到共享 `git-common-dir`。
- `subagents`: 支持基于角色配置的 `worktree` 隔离、创建失败补偿清理、终态幂等自动收口（无改动回收 / 无冲突 `apply` + 保险分支 / 冲突或切分支或审批档位保留）、多轮 `continue` 同路径重建与主线同步，以及未初始化依赖的诚实提示。
- `subagent-profiles`: 角色配置新增可选 `isolation` 字段（仅 `base: "coder"` 允许设为 `worktree`），纳入校验、快照固定与项目角色信任范围。
- `tool-approvals`: 修正隔离子会话的工作区边界取子会话自身 `effectiveCwd`（而非父会话 `cwd`），保护副本内合法编辑不被误判越界、且指向主工作区的越界写被正确拦截。
- `plan-mode`: 明确 Plan 模式下禁止对主目录执行子 Agent 独立副本的自动或手动 `apply` 写回（保留只读查看与丢弃）。
- `session-gateway`: 扩展子 Agent 独立副本查询、相对基线 Diff、补丁预检、合入与丢弃 RPC 及摘要/回报元数据，将应用协议版本升至 22（移动端保持兼容）。
- `web-ui`: `/settings/subagents` 为 `coder` 角色提供「独立副本」隔离开关；子智能体侧栏与卡片展示独立副本收口状态、内嵌相对基线 Diff 审阅与「合入主目录 / 丢弃副本」操作。

## Impact

- **Core (`packages/core`)**: 新增 `worktree-types.ts`、`worktree-manager.ts`，扩展 `git-ops.ts`（统一 `git-common-dir` 锁）、`workspace-git.ts`（相对 `baseCommit` 聚合 Diff 与共用锁）、`file-changes.ts`（隔离子会话按自身副本目录归一化相对路径）、`subagent-profiles.ts`、`subagents.ts`（含 Plan 模式阻断自动合入与 `resolve` 冲突收口）、`tool-approvals.ts`、`prompt/prompt.ts`、`subagent-report.ts`、`runtime.ts`（含 Plan 模式阻断手动 `apply` 与启动自检/分支 TTL 定期清理）、`application-version.ts`（协议 22）。
- **Gateway (`packages/gateway`)**: 扩展 `contract.ts`、`session-host.ts`、`client-session.ts`、`gateway.ts`、`index.ts`；`mobile/projection.ts` 经核对无需改动，由网关与移动端测试验证保持 API v1 兼容且不泄露宿主路径。
- **Web / Desktop (`packages/web`)**: 新增 `subagent-worktree-section.tsx`（复用 `diff-view.tsx`），扩展 `settings-roles-page.tsx`、`subagent-panel.tsx`、`subagent-cards.tsx` 及 `zh`/`en` 双语国际化与 `core-text.ts`。
- **测试与文档**: 新增 Core/Gateway/Web 单元与真实 Git 集成测试，同步更新 `docs/dev/sessions.md`、`docs/dev/tools.md`、`docs/dev/clients.md` 与 `docs/ROADMAP.md`。
