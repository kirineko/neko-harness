# workspace-worktree Specification

## Purpose

为受托管的 Git Worktree（前台称「独立副本」）提供确定性外置目录与持久分支生命周期、统一进程内共享仓库写锁、checkpoint 提交与保底分支 TTL、补丁级无副作用预检与幂等应用回主目录，以及安全清理与 Git 特性边界约束。

## Requirements

### Requirement: 持久分支与确定性外置副本目录
系统 SHALL 将每个独立副本的持久交付物定义为专属受管本地分支（`neko/wt/<id>`），其物理 Worktree 目录仅作为该分支的外置缓存，位于宿主数据目录 `<dataDir>/worktrees/<repoHash>/<id>/`，不污染源仓库目录树。当源工作区位于仓库子目录时，执行目录 SHALL 精确映射到 `<worktreeRoot>/<subpath>`。创建副本时 MUST 不复制源工作区未提交改动、不运行不可信仓库的 `post-checkout` 钩子；对非 Git 目录、缺少 `git` 或尚无首次提交（unborn HEAD）的仓库 MUST 返回明确错误码并拒绝创建，不留残余目录。

#### Scenario: 子目录与 detached HEAD 正常创建
- **WHEN** 源工作区为仓库子目录 `packages/core` 或仓库处于 detached HEAD 状态，系统为子 Agent 创建独立副本
- **THEN** 系统在受管外置确定性路径创建 Worktree 与持久分支，执行目录指向 `<worktreeRoot>/packages/core`，基线记录对应提交 SHA 与分支信息

#### Scenario: 非 Git 或空仓库拒绝创建
- **WHEN** 源工作区不是 Git 仓库、缺少可执行 `git` 或尚无任何提交
- **THEN** 系统返回可区分错误码（如 `WORKTREE_UNAVAILABLE`、`WORKTREE_UNBORN_REPO`），不在磁盘留下空目录或悬空分支

### Requirement: 副本 Checkpoint 提交与保底分支 TTL
在结算合入或回收独立副本目录前，若副本相对上次基线存在未提交或未追踪改动，系统 SHALL 在受管分支上自动创建一条内部 checkpoint 提交：调用 MUST 显式禁用 GPG 签名与提交钩子（`-c commit.gpgsign=false --no-verify`），并在未配置仓库/全局 `user.name` 或 `user.email` 时提供安全兜底身份。成功应用到主目录后，系统 SHALL 仅回收副本目录并保留受管分支一段 TTL（默认 7 天）作为防误删保险，到期后按安全策略回收；用户显式确认丢弃时才立即删除目录与分支。

#### Scenario: 无 Git 身份或开启 GPG 签名仍可正常打 Checkpoint
- **WHEN** 宿主环境未配置 `user.name`/`user.email` 或全局启用了 `commit.gpgsign=true`，受管副本结算时包含未提交改动
- **THEN** 系统顺利创建内部 checkpoint 提交并推进副本基线，不因身份缺失或 GPG 交互失败而阻塞

#### Scenario: 合入后保留保险分支与显式丢弃彻底删除
- **WHEN** 副本改动已成功应用到主目录，随后用户在主目录误执行 `git restore`；或用户对未合入副本显式确认丢弃
- **THEN** 前者仅回收了副本目录，受管分支在 TTL 内仍保留该轮完整提交可供找回；后者在显式确认后同时删除副本目录与受管分支

### Requirement: 补丁级无副作用预检、主分支一致校验与幂等应用
一期 A 的合入策略为补丁应用（`apply`）与丢弃（`discard`）。执行 `apply` 前，系统 SHALL 校验源工作区当前分支与副本记录的 `baseBranch` 一致，并对增量补丁执行补丁级无副作用预检（`git apply --check` 及未追踪路径碰撞检查，不做跨文件重命名三方合并），预检 MUST NOT 修改源工作区文件或索引。执行 `apply` 前 MUST 先在持久存储写入含轮次、提交区间、补丁摘要与源 HEAD 的 `merging` 意图；崩溃重放时 SHALL 通过 `git apply --reverse --check` 判断补丁是否已落盘，避免重复应用或将已合入改动误判为冲突。

#### Scenario: 补丁预检冲突或主分支已切换时保护主工作区
- **WHEN** 副本增量补丁与主工作区存在行级重叠冲突，或主工作区已从原 `baseBranch` 切换到其他分支
- **THEN** 预检拦截不触碰主工作区，返回明确状态（`conflict` 及冲突文件列表，或 `branch_changed`），副本保持活跃等待用户处理

#### Scenario: apply 成功后崩溃重放幂等恢复
- **WHEN** `git apply` 已成功写入主工作区，但宿主在事务提交完成前异常重启，随后重放同一轮结算
- **THEN** 系统依据已持久化的 `merging` 意图与反向预检识别补丁已落盘，直接完成状态收敛与目录回收，不误报冲突也不重复写入

### Requirement: 安全清理、对账与高级 Git 特性边界
系统 SHALL 在 session 作用域持久文档中追踪受管独立副本记录，并与 `git worktree list --porcelain` 对账识别缺失目录（`missing`）以安全 `prune`。销毁含未合入改动的副本与分支 MUST 要求显式强制确认标记；任何删除与注销操作 MUST 校验目标位于受管目录内，绝不触碰主工作树或用户自建 Worktree。系统 SHALL 在文档与接口契约中明确：一期 A 不对 submodule、Git LFS 大文件拉取与 sparse-checkout 做特殊初始化，受管副本锁仅保证同一网关进程内的并发安全。

#### Scenario: 拒绝删除主工作树或外部自建 Worktree
- **WHEN** 清理请求指向源主工作树或用户通过外部 `git worktree add` 创建的目录
- **THEN** 系统立即拒绝执行且不修改目标目录或分支

#### Scenario: 缺失目录孤儿对账与强制丢弃确认
- **WHEN** 受管副本目录被外部手工删除，或用户尝试丢弃含未合入改动的活跃副本但未带确认标记
- **THEN** 前者被标记为缺失并可通过清理安全 `prune`；后者被拒绝并返回需要确认的提示，携带显式确认后才移除目录与分支
