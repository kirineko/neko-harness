---
title: 模型、会话与工作区约定
type: reference
audience: [A2, A3]
runs: no
verified_on: 2026-12-14
sources:
  - packages/core/src/runtime.ts
  - packages/core/src/credential-providers.ts
  - packages/core/src/prompt/snapshots.ts
  - packages/core/src/queued.ts
  - packages/core/src/fork-point.ts
  - packages/core/src/session-metadata.ts
  - packages/core/src/workspace.ts
  - packages/core/src/file-changes.ts
  - packages/core/src/git-ops.ts
  - packages/core/src/workspace-git.ts
  - packages/core/src/worktree-types.ts
  - packages/core/src/worktree-manager.ts
---

# 模型、会话与工作区约定

文件名默认相对 `packages/core/src/`。事务、watch 与可选网关能力见 [Pi 运行时](pi-runtime.md)。

## 模型与凭据

- **目录**：`credential-providers.ts` 为浏览器安全的共享模块。内置 ID 全部保留。改 `envVar` / `fallbackEnvVars` 时用 `provider-settings.test.ts` 与 Pi `checkAuth` 对账。DeepSeek 默认启用且不可关闭。
- **内置模型更新**：网关先恢复 `~/.neko/models-store.json`，再按已启用且已配置的服务从 pi.dev 拉取与 `PI_AI_VERSION` 匹配的聊天目录。仅比 SDK 更新的目录按模型 ID 覆盖，保留 SDK 独有项。校验通过但不比 SDK 新的目录记为未变化，保留正文和 ETag 供条件请求使用。成功后四小时再查，失败五分钟后重试，同服务合并请求。手动检查跳过等待。设置 `NEKO_MODEL_CATALOG_OFFLINE=1` 仅禁用目录联网，缓存损坏或版本不匹配时回到 SDK。
- **选择**：`listModels()` 查全量模型与能力；`listSelectableModels()` 只列已启用服务，`available` 表示可用性。凭据或自定义服务变化后刷新列表。
- **新会话**：会话显式指定 > CLI `--model` > UI 保存值 > 配置 `defaultModel` > `DEFAULT_MODEL`。设默认时校验模型和服务启用状态；已保存的服务停用后不静默回退。远端独有的默认模型尚未加载时保留请求的思考强度，加载后按模型能力调整。
- **准入**：输入、压缩、子 agent 启动、命名统一走 `guardProvider`。区分 `PROVIDER_DISABLED`、`PROVIDER_KEY_REQUIRED` 与 `PROVIDER_NOT_FOUND`，网关保留错误前缀。派发前检查模型是否存在。角色指定的模型缺失时提示在 Web 设置中修改角色模型，继承或沿用的模型缺失时提示切换模型。代码注入的服务不受管，不查。
- **自定义服务**：`~/.neko/providers.json` 只存结构和环境变量名，禁止明文 `apiKey`。`WatchedJsonConfigFile` 负责原子写盘与热重载，损坏保留上次有效配置。显式删除服务也清理已保存的密钥。授权切换、ID 冲突与回退见[模型服务登录](model-login.md)。

## 提示词、技能与排队

- `prompt/` 按 `preamble`、`rules`、`project_context`、`skills`、`cwd` 组装。只读 `~/.agents/AGENTS.md` 和工作区根 `AGENTS.md`，不向上遍历。
- 同名技能以工作区 `.agents/skills/<name>/SKILL.md` 优先于用户目录。常驻提示只放元数据。`/skill:<name>` 在 core 准入时展开，未知名称透传；前端只用 `chat.skills()` 补全。
- 提交时准备资源快照，输入进入 transcript 后才激活。排队、拒绝、撤回不影响当前轮。同批以最后一个输入快照为准；工具轮复用会话快照，重启按磁盘重建。
- `pi.inbox` 是排队依据。`projectQueued` 只投影用户输入，排除内部写入、任务报告、子 agent 轮次和计划决定。预览限长，不含图片数据或技能正文。
- 忙时默认 `followUp`（回答后）；`steer` 在当前工具轮后放入。改单条引导是撤回再受理，使用 `steer:<原 requestId>` 并迁移快照；失败返回已撤回原文。列表以新投影为准。
- `withdraw` 只在 `withdrawn` 时恢复文字草稿，不恢复图片。`abort` 撤回全部排队并中止运行。Web、TUI、移动端都在排队后操作单条引导或撤回。

## 分叉与命名

| 操作 | 必须保持的行为 |
| --- | --- |
| 用户消息分叉 | `before`，不含子 agent 轮次。原文回填草稿，不发送；图片不恢复，返回 `imagesDropped` |
| 助手回答分叉 | 仅 `stopReason === "stop"`，`after` 保留回答，无草稿 |
| 锚点校验 | 客户端共用 `forkAnchorOf`；服务端在复制事务内用 `resolveForkPoint` 重验，非法报 `FORK_POINT_INVALID` |
| 状态继承 | 按锚点取模型、思考强度与子 agent 历史，不取最新值。仅保留源会话首条用户消息时继承当前标题 |
| 重命名 | `normalizeManualTitle` 去控制字符、折叠空白，长度按 `MANUAL_TITLE_MAX_CHARS`。拒绝子 agent 与已归档会话；不改消息或排序 |
| 自动命名 | 生成前和提交结果时都查 `titleLocked`。手动标题优先，已发生的 `namingUsage` 仍记账；前端规范化用 `rename.test.ts` 对拍 |

Web 与 TUI 分叉入口须明确「只回退对话，不还原磁盘文件」。原会话不变，来源显示名称，不展示内部 ID。

## 工作区

- **登记**：统一走 `registerWorkspace(path, explicit)`。启动扫描已有会话与分叉跳过墓碑；显式添加、指定 cwd 新建和启动 `defaultCwd` 清除墓碑。目录与墓碑同次提交。
- **移除**：按 `WORKSPACE_UNKNOWN` → `WORKSPACE_LAST` → `WORKSPACE_BUSY` 校验。只移除登记，不删文件、不归档会话。目录过滤墓碑路径，显式加回后恢复。Web 移除成功后才切换，启动目录和最后一个工作区不可移除。
- **浏览**：根目录取会话 cwd，只收相对路径。复用 `WorkspaceFiles`、`relativeQuery` 和 `workspaceTarget`，保留 realpath 越界检查。遵循 gitignore，不列 `.git`，不跟随符号链接；受保护文件只见不读。目录子项超 `BROWSE_LIMITS.children` 标记 `limited`；底层枚举截断标记 `incomplete`。
- **本次改动**：`ChangeTracker` 按 callId 配对成功的 `edit` / `write`，含子 agent 与 [Codemode 嵌套调用](tools.md)。不含 bash；`write` 缺旧内容时按整文件新增。revision 按成功次数累计，超 `CHANGE_LIMITS` 标记截断。
- **工作区 Git**：`git-ops.ts` 通过 `LocalExecutionEnv.exec(argv)` 参数数组直接调用 `git`（Windows 独立解析受信任绝对路径、单文件命令启用 `--literal-pathspecs`、注入 `GIT_TERMINAL_PROMPT=0` / `LC_ALL=C`，只读附加 `GIT_OPTIONAL_LOCKS=0`），并以单一进程内 `git-common-dir` 锁键（兼容普通仓库、子目录、linked worktree、submodule、`GIT_DIR` 与 `core.worktree`）FIFO 串行化写操作；`workspace-git.ts` 解析子目录前缀、`porcelain=v2 -z` 与 `numstat -z`，支持相对指定 `baseCommit` 的聚合状态与单文件 Diff（不依赖分支名），按仓库级重命名关系传播凭据保护至全部范围及 AI 输入，未追踪符号链接经 `lstat` + `readlink` 合成 `120000` 预览且删除只 unlink 链接项，单文件路径做段级规范化（拒绝目录及 `dir/.`、放行合法特殊字符如 `"`），子目录提交用索引查询并在截断时安全拒绝，暂存撤销通过 `lstat` 与子树检查保护目录及 `.gitignore` 替代文件，取消暂存区分 `R`/`C`；`summary()` 仅做轻量 porcelain 探测（`added`/`removed` 为 `null`），网关投影异步刷新 `ChatView.gitChanges` 并通过 `watchWorkspace` 独立监听实际 `.git` 目录（含子目录与 worktree）。
- **受管独立副本（Worktree）**：`worktree-manager.ts` 与 `WorktreesDoc`（`scope: "session"`）在 `<dataDir>/worktrees/<repoHash>/<agentId>/` 外置托管子 Agent 副本，持久交付物为受管分支 `neko/wt/<agentId>`（该分支在 TTL 到期前会出现在仓库 `git branch` 列表中）。创建时以受管空 hooks 目录跳过不可信 `post-checkout` 钩子并支持子目录映射，且拒绝复用陈旧同名分支；结算前先打内部 checkpoint 提交（关闭 GPG 签名与 hooks 并兜底身份），经 `merging` 意图与 `git apply --reverse --check` 幂等 `apply` 回主目录后仅回收目录、按 7 天 TTL 保留保险分支（启动与每 6 小时定时淘汰已过期 `directory_cleaned` 分支；`awaiting_review` / `conflict` 等活跃未处理副本不自动过期以防丢代码，会话归档亦保留）；续聊同路径重建分支并安全并入 `baseBranch` 新提交。不对 submodule、Git LFS 与 sparse-checkout 做特殊初始化。

### 子智能体角色

用户文件在数据目录的 agents/ 下，项目文件在工作区 .agents/agents/ 下。例如将下面的内容保存为 tester.md。模型分别通过 user:tester、project:tester 识别。Web 设置中确认项目文件后才可用，修改内容须重新确认。模型和思考等级缺省继承，接续沿用原配置，父权限始终动态检查。省略 tools 使用基础角色工具集。

```md
---
base: coder
enabled: true
description: 运行指定测试并汇总结果
tools: [read, bash, job]
maxTurns: 12
---
仅运行指定测试。汇报失败位置和可复现命令。
```
