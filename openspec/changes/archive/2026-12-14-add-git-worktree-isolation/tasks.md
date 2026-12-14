# Tasks

## 1. Core 共享锁、相对基线 Diff 与 Worktree 引擎

- [x] 1.1 在 `packages/core/src/git-ops.ts` 与 `packages/core/src/workspace-git.ts` 将仓库写锁收敛为单一进程内 `git-common-dir` 锁键（兼容普通仓库、子目录、linked worktree、submodule、`GIT_DIR` 与 `core.worktree`），并补充单元测试验证主仓库与 linked worktree 共享同一 FIFO 写锁（运行 `TMPDIR=/tmp pnpm test packages/core/test/git-ops.test.ts packages/core/test/workspace-git.test.ts` 通过）
- [x] 1.2 扩展 `packages/core/src/workspace-git.ts` 实现基于指定 `baseCommit` 到当前工作树的聚合状态与单文件 unified diff（锚定 `baseCommit` 不依赖分支名，完整继承凭据重命名保护、二进制检测与行数/字节截断），补充多提交 + 未提交 + 副本内改 HEAD + 凭据重命名测试（运行 `TMPDIR=/tmp pnpm test packages/core/test/workspace-git.test.ts` 通过）
- [x] 1.3 新增 `packages/core/src/worktree-types.ts`（浏览器安全类型、错误码与常量）和 `packages/core/src/worktree-manager.ts`（`WorktreesDoc` `scope: "session"` 与 `WorktreeManager`）：实现确定性外置副本创建（`-c core.hooksPath=<empty>`、子目录映射、非 Git/unborn 拒绝）、checkpoint 提交（`-c commit.gpgsign=false --no-verify` + 身份兜底）、保留保险分支与 TTL 淘汰、补丁级无副作用预检（`git apply --check` + 主分支一致校验）、基于 `merging` 意图与 `git apply --reverse --check` 的幂等 `apply`、安全清理与孤儿 `prune`（拒绝主工作树与非受管目录）；编写真实 Git 仓库测试并更新 `docs/dev/sessions.md`（运行 `TMPDIR=/tmp pnpm test packages/core/test/worktree-manager.test.ts` 通过）

## 2. 子 Agent 角色隔离、审批边界修正与幂等生命周期

- [x] 2.1 扩展 `packages/core/src/subagent-profiles.ts` 新增可选 `isolation?: "shared" | "worktree"` 字段（校验仅 `base === "coder"` 允许，纳入快照固定与项目角色信任哈希），补充角色校验与信任变更测试（运行 `TMPDIR=/tmp pnpm test packages/core/test/subagent-profiles.test.ts` 通过）
- [x] 2.2 修正 `packages/core/src/tool-approvals.ts` 隔离子会话的工作区审批边界：当子会话执行目录与父会话不同时取子会话自身 `effectiveCwd` 作为 `workspaceCwd`，使副本内编辑正常遵循父会话档位与规则、指向父主目录的越界写入触发 `outside_workspace` 高危拦截；补充审批边界测试并更新 `docs/dev/tools.md`（运行 `TMPDIR=/tmp pnpm test packages/core/test/tool-approvals.test.ts` 通过）
- [x] 2.3 扩展 `packages/core/src/subagents.ts`、`prompt/prompt.ts` 与 `runtime.ts`：按角色 `isolation` 分配确定性外置副本（非 Git / unborn / 缺 `git` 显式降级共享目录并记录原因；有效仓库创建失败或事务校验失败严格报错并补偿清理）、在隔离子 Agent 提示词与回报中注入目录隔离与未预装依赖诚实提示、在 `settle` 实现幂等自动收口（无改动回收目录保持 `directory_cleaned` / 权限允许且未切分支且非 Plan 模式自动 `apply` + 保留保险分支 / 冲突、切分支、Plan 模式或 `ask`/`auto-edit` 保留副本）、在 `continue` 实现活跃复用（附带冲突/切分支提示）或同路径重建与主线安全同步（已丢弃拒绝回落主目录），并在 Plan 模式禁止手动/自动 `apply`；编写多轮续聊、无改动后续聊、陈旧分支防污染、非 Git 降级、并发双 coder 自动合入、冲突保护、崩溃重放幂等与 Plan 拦截测试（运行 `TMPDIR=/tmp pnpm test packages/core/test/worktree-manager.test.ts packages/core/test/subagent-worktree.test.ts` 通过）

## 3. Gateway 契约升级（协议 22）与服务编排

- [x] 3.1 将 `packages/core/src/application-version.ts` 的 `APPLICATION_PROTOCOL` 升至 `22`，在 `packages/gateway/src/contract.ts` 与 `client-session.ts` 扩展所属主会话的子 Agent 独立副本方法（`status`、`diff`、`preflight`、`apply`、`discard`）及 `SubagentSummary`/`Delegation`/结构化回报的可选 `worktree` 元数据，验证协议互拒测试（运行 `TMPDIR=/tmp pnpm test packages/gateway/test/protocol-version.test.ts packages/gateway/test/application-updates.test.ts` 通过）
- [x] 3.2 在 `packages/gateway/src/session-host.ts` 与 `gateway.ts` 接入全部子 Agent 独立副本 RPC（含归属校验、Plan 模式拒绝 `apply`、合入后递增主工作区 Git 修订号并广播目录/视图更新），并核对 `packages/gateway/src/mobile/projection.ts` 无需改动即可保持移动 API v1 兼容且不泄露宿主路径；补充网关集成与移动端兼容测试（运行 `TMPDIR=/tmp pnpm test packages/gateway/test/subagent-worktree.test.ts packages/gateway/test/mobile/` 通过）

## 4. Web / Desktop 子智能体隔离配置与侧栏闭环 UI

- [x] 4.1 扩展 Web 状态/客户端封装与 `zh`/`en` 双语国际化文案（前台使用「独立副本」「合入主目录」「丢弃副本」等通俗表述），并在 `/settings/subagents`（`settings-roles-page.tsx`）设置页为 `base: coder` 角色增加「工作目录模式」切换（`共享当前目录` / `独立副本（互不干扰）`，切换至 `explore`/`plan` 时自动禁用复位）及角色卡片徽章；补充设置页与 i18n 测试（运行 `pnpm test packages/web/test/roles-settings.test.tsx packages/web/test/i18n-dictionary.test.ts packages/web/test/i18n-no-hardcoded.test.ts` 通过）
- [x] 4.2 扩展 `packages/web/src/client/components/subagent-cards.tsx` 与 `subagent-panel.tsx`：展示「独立副本」徽章、通俗收口状态与改动统计，对活跃保留副本内嵌相对基线改动列表与单文件 Diff 审阅（复用全站 Diff 组件与凭据保护），并提供「合入主目录」与带二次确认的「丢弃副本」主按钮及冲突/切分支原因反馈，同步更新 `docs/dev/clients.md`；补充组件测试（运行 `pnpm test packages/web/test/subagent-worktree-ui.test.tsx` 通过）

## 5. 跨包构建与全量验证

- [x] 5.1 运行 `pnpm build` 与改动文件的 `biome check` / `pnpm check` 确认全仓库构建与类型检查无错误，并同步更新 `docs/ROADMAP.md` 记录一期 A 完成状态与后续分期路线
- [x] 5.2 在 `TMPDIR=/tmp` 下执行全量测试套件 `TMPDIR=/tmp pnpm test`，确认全部包（Core、Gateway、Web、TUI、CLI）测试通过且无无关文件变动

## Workflow follow-up

- 评审完成后归档 OpenSpec 变更 `add-git-worktree-isolation`（一期 A）并同步主 specs（含将 `session-gateway` 主 spec 的协议版本同步至 22）。
- 后续独立发起 **一期 B**：用户级「独立副本」主会话（`workspaceRoot` 归属拆分、`session-storage`/`session-fork` 适配、Web 侧栏新建入口/状态条与 TUI `--worktree`/`/worktree`）。
- 后续独立发起 **一期 C**：`squash`/`merge` 策略、AI 协助合入（副本内合入主线解冲突为主 + 主目录未提交冲突 `main_session` 兜底）、主会话 `worktree` 工具、子 Agent 提升为主会话与工作区级独立副本管理弹窗。
- 后续独立发起 **二期**：工作区级 Worktree 依赖与环境初始化配置（白名单复制/软链 + 可选初始化命令）。
