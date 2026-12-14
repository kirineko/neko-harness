# Spec Delta

## MODIFIED Requirements

### Requirement: 安全执行与仓库级写串行化
系统 SHALL 通过参数数组直接调用 `git` 可执行文件而不经由 Shell 解析，防止命令注入并兼容无 Bash 的平台环境。针对同一 Git 仓库（按共享 `git-common-dir` 归一化标识，覆盖普通仓库、子目录与 linked worktree）的所有进程内写操作（暂存、取消暂存、撤销、提交及 Worktree 增删与合入）MUST 通过单一进程内 FIFO 写锁串行排队执行以避免索引与引用锁冲突，同时允许只读查询取消且不得阻塞会话中的模型推理。

#### Scenario: 并发写操作排队
- **WHEN** 同一仓库（或其 linked worktree）连续收到两个暂存、提交或 Worktree 管理写请求
- **THEN** 第二个写操作等待前一个完成后再执行，不产生 `.git/index.lock` 或引用锁竞争失败

#### Scenario: 参数包含 Shell 元字符
- **WHEN** 文件路径或提交信息包含反引号、`$()`、分号或引号
- **THEN** 系统将其作为字面参数传递给 `git`，不会触发任何 Shell 命令执行

## ADDED Requirements

### Requirement: 相对指定基线提交的聚合状态与凭据保护 Diff
系统 SHALL 支持以指定提交 SHA（`baseCommit`）为基线、对比目标工作区当前完整工作树（涵盖自 `baseCommit` 以来的提交及当前未提交/未追踪改动）返回聚合变更状态与单文件 unified diff。该查询 MUST 直接锚定 `baseCommit` 而非依赖分支名，确保即便工作树内发生 `git checkout`、`reset` 或 `rebase` 仍能准确反映相对原基线的完整变更，并完整继承工作区 Git 的仓库级凭据重命名保护、二进制标记与行数/字节截断上限。

#### Scenario: 聚合多提交与未提交改动并免疫副本内改分支
- **WHEN** 独立副本自 `baseCommit` 起产生了 2 次提交与 1 个未提交修改，甚至副本内切换了临时 HEAD，客户端请求相对 `baseCommit` 的聚合状态与单文件 Diff
- **THEN** 系统返回合并后的净变更文件列表、增删统计与准确 unified diff，不因分支名变化而报错或漏算改动

#### Scenario: 聚合 Diff 中的凭据文件与重命名保护
- **WHEN** 独立副本相对 `baseCommit` 修改了 `.env` 或将 `.env` 重命名为普通文本文件，客户端请求该文件的相对基线 Diff
- **THEN** 状态列表保留该条目，Diff 接口返回受保护标记且不泄露任何凭据正文
