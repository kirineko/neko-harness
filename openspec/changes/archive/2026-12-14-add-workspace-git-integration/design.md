# Design

## Context

详见 [proposal.md](./proposal.md) 中的背景与变更范围。当前系统具备以下基础约束与可复用能力：

- **命令执行底座**：`packages/core/src/workspace-files.ts` 通过 `WorkspaceFiles.env(cwd)` 提供 `LocalExecutionEnv`，其 `exec(argv, options, context)` 支持直接传递参数数组而不经由 Shell，在 Windows 缺少 Git Bash（`ShellUnavailableEnv`）时也允许执行 `argv` 形式的可执行文件。
- **路径与凭据防护**：`workspace-files.ts` 已定义 `relativeQuery`、`workspaceTarget` 与 `isProtectedPath`（拦截 `.env` 非模板文件与私钥文件正文下发）；`packages/core/src/change-limits.ts` 已提供 `clipDiff` 截断机制。
- **会话改动追踪**：`packages/core/src/file-changes.ts` 的 `ChangeTracker` 基于 `pi-durable` 条目聚合本会话 `edit`/`write` 工具改动，可提供按工作区相对路径索引的 `agents` 归因列表。
- **网关扩展约定**：`packages/gateway/src/contract.ts` 与 `client-session.ts` 采用可选扩展探测模式（见 `session-gateway` 规格中的工作区浏览向后兼容要求），新增可选方法与 `ChatView` 可选字段不需提升 `APPLICATION_PROTOCOL`。
- **Web 主题与 Diff 现状**：`packages/web/src/client/styles.css` 维护纸白（`light`）、樱花（`sakura`）、夜墨（`dark`）三套主题，且由 `packages/web/test/theme-contrast.test.ts` 严格校验「三套主题 token 名完全一致」与「所有关键前景/背景色对达到 WCAG AA」。当前 `changes-list.tsx` 存在增删统计硬编码色值（`#117555` 与 `text-sakura-800`，在纸白主题下删除数显示为靛蓝色），且 `DiffView` / `diff-highlight.ts` 仅支持 `edit`/`write` 格式，缺乏 unified Git diff 双列行号、hunk 标题、词级高亮与横向铺满背景。

## Goals / Non-Goals

**Goals:**
- 建设干净、可复用的 `packages/core` 共享 Git 执行层，同时满足本次工作区 Git 集成与后续文件级 Checkpoint、Git Worktree 隔离的复用需求。
- 为工作区提供真实、安全、有界的 Git 状态、单文件 Diff、暂存/取消暂存、撤销/删除与辅助提交能力（含可选 AI 生成提交信息草稿）。
- 在不增加顶层 Tab 的前提下，让 Web / Desktop 右侧工作区栏的「改动」视图兼具低心智负担、高信息密度与清晰的视觉层次。
- 统一升级全站 `DiffView` 渲染与三套主题的 Diff/Git 配色 token 体系，全部通过自动化 WCAG AA 对比度测试守护。

**Non-Goals:**
- 不在本次变更中实现文件级 Checkpoint 回溯（ROADMAP #2.3）或 Git Worktree 并行 Coder（ROADMAP #8.3），但 Git 执行层设计需为其留出无耦合接口。
- 不实现分支切换、rebase、stash、push/pull 远端同步或复杂合并冲突编辑器（冲突文件在状态列表中显式标注并可查看 diff）。
- 不为 TUI 或移动端新增工作区 Git 视图（TUI 留给 ROADMAP #12）。
- 不新增第三方 Git 原生库或 npm 依赖，直接复用宿主 `git` 可执行文件。

## Decisions

### 1. 共享 Git 执行层（`packages/core/src/git-ops.ts`）

**选择**：新增独立的 `git-ops.ts`，通过 `LocalExecutionEnv.exec(["git", "-C", cwd, ...args], { env, timeoutMs }, ctx)` 执行 Git 命令，而非使用 `child_process.exec` 拼装 Shell 字符串或引入 `isomorphic-git`。

- **安全与跨平台**：参数数组彻底杜绝 Shell 注入，且绕过 Windows `ShellUnavailableEnv` 的字符串命令限制；未来切换到 `RemoteExecutionEnv`（SSH）时也无需重写执行层。
- **环境隔离**：统一注入 `GIT_TERMINAL_PROMPT=0`、`LC_ALL=C`、`GIT_OPTIONAL_LOCKS=0`（只读查询使用，避免只读 `status` 与用户后台操作争抢 `.git/index.lock`）以及 `-c core.quotepath=false`。
- **每仓库串行写锁**：模块内维护按规范化 `repoRoot` 索引的 Promise 链锁，所有写命令（`add`、`restore`、`rm`、`reset`、`commit`）必须获取锁后串行执行；只读命令支持 `AbortSignal` 随时取消且设超时保护（如 `status` 8s、`diff` 10s）。

**备选方案**：使用 `isomorphic-git`（放弃：无法支持完整 `.gitignore`、hooks、filters 与现代 git 索引格式，且包体积大、大仓性能差）。

### 2. 工作区 Git 服务与数据边界（`packages/core/src/workspace-git.ts`）

**仓库探测与路径归一化**：
- 执行 `git rev-parse --show-toplevel --git-dir --is-inside-work-tree --show-prefix`。
- 当工作区位于仓库子目录（`prefix !== ""`）时，Git 状态与 diff 查询限定在该工作区前缀范围内，并把返回路径统一换算为工作区相对路径（`/` 分隔），与文件浏览器和 `ChangeTracker` 的路径口径完全一致，方便叠加本会话 Agent 归因徽章。
- 通过 `git status --porcelain=v2 -z --branch --untracked-files=all` 一次解析分支名、HEAD OID、detached 状态、unborn 状态（`# branch.oid (initial)`）、ahead/behind 计数以及每个文件的 `XY` 状态（区分 `staged`、`unstaged`、`untracked`、`conflict`，同一文件同时有暂存与未暂存时分别出现在两个分组中）。
- 分别运行 `git diff --numstat -z --cached` 与 `git diff --numstat -z` 获取已暂存和未暂存的精确增删行数（`-` 标记二进制文件）；未追踪文本文件按小体积上限抽样统计行数，超大或含 NUL 字节则标记 `binary` / `large`。

**边界与防护**：
- 体量上限（定义在 `GIT_LIMITS`）：状态文件数上限（例如 500）、单文件 Diff 字节上限（256 KiB）、未追踪文件预览上限（128 KiB）、AI 生成提交信息输入的 Diff 摘要上限（16 KiB）。超出时显式返回 `truncated: true`。
- 路径与凭据防护：
  - 所有文件级查询与写操作路径先过 `relativeQuery()` 校验；对仍存在于磁盘的文件用 `workspaceTarget()` 校验真实路径未经符号链接逃逸，对已删除文件校验其父目录未逃逸。
  - 凡命中 `isProtectedPath(path)` 的文件（`.env` 非模板、`.pem`/`.key`/私钥等），在状态列表中标注 `protected: true`，请求 `gitDiff` 时直接返回 `{ kind: "protected" }` 而绝不调用 `git diff` 读取正文。

**写操作细节**：
- `stage(paths | "all")`：`git add -- <paths>`（或 `git add -A -- .` 限定当前工作区前缀）。
- `unstage(paths | "all")`：unborn HEAD 使用 `git rm --cached -- <paths>`，常规仓库使用 `git restore --staged -- <paths>`（遇到不支持 `restore` 的旧版 Git 回退 `git reset HEAD -- <paths>`）。
- `discard(path, scope, confirmUntracked)`：
  - `scope === "unstaged"`（tracked）：`git restore --worktree -- <path>`；
  - `scope === "staged"`（tracked）：先 `unstage` 再按需恢复或仅取消暂存（接口语义明确区分：`unstage` 只移出暂存区，`discard` 丢弃改动）；
  - `scope === "untracked"`：必须显式传 `confirmUntracked: true`，通过 `workspaceTarget()` 校验后删除文件，拒绝越界或目录误删。
- `commit(message)`：校验 `message.trim()` 非空且暂存区存在变更；执行 `git commit -m <message>`（不加 `--no-verify`），成功返回新提交短 SHA 与主题行，失败时返回可读的错误信息及 hook 原始诊断输出。
- `generateCommitMessage()`：优先取已暂存 diff（若暂存区为空则取工作区全部非受保护文本 diff 摘要，跳过凭据文件），裁剪至 16 KiB 后通过 `runtime` 现有模型通道（`models.completeSimple`，遵循当前会话或默认已启用模型及凭据校验，无可用模型时返回明确错误）生成简洁提交信息草稿，绝不自动提交。

### 3. 网关契约与轻量修订号刷新

**选择**：延续 `workspaceDir` / `changesList` 的可选扩展模式，不提升 `APPLICATION_PROTOCOL`。

- `ChatView` 新增可选字段 `gitChanges?: WireGitSummary`：
  - `{ available: boolean; branch?: string | null; detached?: boolean; unborn?: boolean; ahead?: number; behind?: number; files: number; staged: number; unstaged: number; untracked: number; conflicts: number; added: number; removed: number; revision: number }`。
  - 缺省表示旧网关不支持；`available: false` 表示非 Git 目录或宿主机无 `git`。
- `NekoSession` 新增可选方法：
  - `gitStatus()` -> `WireGitStatus`
  - `gitDiff({ path, scope })` -> `WireGitDiff`（`scope: "staged" | "unstaged" | "untracked"`）
  - `gitStage({ paths?, all? })` -> `WireGitStatus`
  - `gitUnstage({ paths?, all? })` -> `WireGitStatus`
  - `gitDiscard({ path, scope, confirmUntracked? })` -> `WireGitStatus`
  - `gitCommit({ message })` -> `{ sha: string; summary: string; status: WireGitStatus }`
  - `gitGenerateCommitMessage()` -> `{ message: string }`
- **修订号刷新策略**：利用 `WorkspaceFiles` 已有文件系统监听回调、工具执行完成事件与所有 Git 写操作完成后递增按工作区缓存的 `gitRevision`（防抖 300ms），驱动 `session-host` 刷新 `ChatView.gitChanges`，客户端仅在右侧栏可见且 `revision` 变化时按需拉取完整 `gitStatus` 与当前打开的 `gitDiff`，同时保留手动刷新按钮。

### 4. 工作区面板 UI 信息架构设计

为了将用户心智负担降到最低，右侧栏顶层保持「文件」与「改动」两个 Tab 不变：

```text
+----------------------------------------------------------+
| 工作区                                            [关闭] |
+----------------------------------------------------------+
| [ 文件 ]   [ 改动 5 ]                                    |
+----------------------------------------------------------+
| (branch) main  ↑1 ↓0      [刷新]  [ Git 5 | 会话操作 3 ] |
+----------------------------------------------------------+
| v 冲突 (1)                                               |
|   [U] runtime.ts        packages/core/src                |
| v 已暂存 (2)                                  [全部取消] |
|   [M] git-ops.ts        +128 -14    [主 agent]   [-]     |
|   [A] workspace-git.ts  +210 -0     [coder-1]    [-]     |
| v 未暂存 (2)                        [全部暂存] [全部撤销] |
|   [M] styles.css        +64 -8      [主 agent]  [+] [↺]  |
| v 未追踪 (1)                                  [全部暂存] |
|   [?] git-panel.tsx     +180        [主 agent]  [+] [✕]  |
+----------------------------------------------------------+
| +------------------------------------------------------+ |
| | 输入提交信息 (Ctrl/Cmd+Enter 提交)...                | |
| +------------------------------------------------------+ |
| [✦ AI 生成]                         [ 提交已暂存 (2) ]   |
+----------------------------------------------------------+
```

**关键交互细节**：
- **视图记忆**：切换 `Git 改动` / `会话操作` 视图以及折叠分组状态在当前会话开合面板期间保留，切换会话时重置；非 Git 仓库或旧网关下隐藏分支条、分段开关与底部提交区，直接呈现 `会话操作`。
- **行内操作可见性**：列表行使用清爽的 2 行结构（主行：状态徽章 + 文件名 + `tabular-nums` 增删统计 + 快捷操作；副行：截断目录路径 + 本会话执行者胶囊）；快捷操作按钮默认弱化或悬停/键盘聚焦（`group-hover` / `group-focus-within`）清晰显露，触摸/窄屏下常驻可见，确保键盘和移动端均可无障碍操作。
- **二次确认保护**：单个未追踪文件删除与批量撤销工作区改动弹出内联/模态确认框，明确提示「不可撤销」并列出受影响文件数。
- **Diff 详情页**：顶部吸顶工具栏含返回、文件名与完整路径提示、范围切换分段（当该文件同时存在 `已暂存` 与 `未暂存` 改动时显示）、增删统计胶囊，以及 `暂存/取消暂存`、`撤销`、`查看当前内容` 按钮。

### 5. 全站 Diff 视觉与三套主题配色体系

本次同步升级 `packages/web/src/client/components/diff-view.tsx`、`packages/web/src/client/lib/diff-highlight.ts` 与 `packages/web/src/client/styles.css`，使 Git Diff、会话工具改动、聊天工具卡与审批预览共享一致的高可读性设计。

#### 5.1 语义 CSS Token 设计（三套主题同名同步）

彻底移除 `changes-list.tsx` 中的硬编码 `#117555` 与误用的 `text-sakura-800`，全部改用语义 Diff tokens。新增并调校以下 token（确保 `light`、`sakura`、`dark` 三个块键名完全一致，且在 `packages/web/test/theme-contrast.test.ts` 中纳入自动化 WCAG AA >= 4.5:1 校验）：

| Token 组 | 纸白 `light`（默认） | 樱花 `sakura` | 夜墨 `dark` | 用途 |
| --- | --- | --- | --- | --- |
| `--diff-add` | `#0d7448` | `#0f7550` | `#7ee787` | 新增行符号、`+N` 统计文字 |
| `--diff-add-bg` | `rgb(26 163 101 / 0.11)` | `rgb(23 158 108 / 0.11)` | `rgb(46 160 67 / 0.15)` | 新增行主体底色 |
| `--diff-add-gutter-bg` | `rgb(26 163 101 / 0.19)` | `rgb(23 158 108 / 0.19)` | `rgb(46 160 67 / 0.24)` | 新增行行号与符号列底色 |
| `--diff-add-word` | `rgb(26 163 101 / 0.28)` | `rgb(23 158 108 / 0.28)` | `rgb(46 160 67 / 0.36)` | 行内词级新增高亮 |
| `--diff-add-border` | `#1e9e64` | `#229d6d` | `#3fb950` | 新增行左侧 3px 指示条 |
| `--diff-del` | `#b42318` | `#9e2545` | `#ff7b72` | 删除行符号、`-N` 统计文字 |
| `--diff-del-bg` | `rgb(217 45 32 / 0.10)` | `rgb(190 42 82 / 0.10)` | `rgb(248 81 73 / 0.15)` | 删除行主体底色 |
| `--diff-del-gutter-bg` | `rgb(217 45 32 / 0.18)` | `rgb(190 42 82 / 0.18)` | `rgb(248 81 73 / 0.24)` | 删除行行号与符号列底色 |
| `--diff-del-word` | `rgb(217 45 32 / 0.25)` | `rgb(190 42 82 / 0.25)` | `rgb(248 81 73 / 0.36)` | 行内词级删除高亮 |
| `--diff-del-border` | `#d92d20` | `#c73a60` | `#f85149` | 删除行左侧 3px 指示条 |
| `--diff-hunk-bg` | `#eef2ff` | `#eef7fd` | `#1b2434` | `@@ ... @@` hunk 分隔条底色 |
| `--diff-hunk-text` | `#3d4885` | `#0b5b8c` | `#8cb4f5` | hunk 分隔条文字（实测 AA >= 4.5） |
| `--git-modified` | `#9a5b00` | `#9a5600` | `#e3b341` | `M` 修改状态徽章前景 |
| `--git-added` | `#0d7448` | `#0f7550` | `#7ee787` | `A` 新增状态徽章前景 |
| `--git-deleted` | `#b42318` | `#9e2545` | `#ff7b72` | `D` 删除状态徽章前景 |
| `--git-renamed` | `#4343ab` | `#006ea7` | `#a6b6f0` | `R` 重命名状态徽章前景 |
| `--git-untracked` | `#0b6676` | `#006ea7` | `#6dbad0` | `?` 未追踪状态徽章前景 |
| `--git-conflict` | `#b42318` | `#9e2545` | `#ffa198` | `U` 冲突状态徽章前景 |

（实现时在 `theme-contrast.test.ts` 中对上述所有纯色前景与其对应背景——含 `--color-surface`、`--color-base`、`--color-tianyi-50` 及 `--diff-hunk-bg`——执行自动对比度校验，若微调色值以测试实测 >= 4.5 为准。）

#### 5.2 Diff 渲染结构与行内词级差异算法

- **支持 `format: "edit" | "write" | "git"`**：
  - `git` 模式解析标准 unified diff：
    - 识别 `@@ -oldStart[,oldCount] +newStart[,newCount] @@[ context]` 为 `kind: "hunk"` 行，展示紧凑的 hunk 栏（可附带函数/类上下文片段）；
    - 自动递增双列行号 `oldNum` / `newNum`，独立渲染两列等宽右对齐行号 + 1 列居中 `+/-` 符号列 + 代码正文列；
    - 优雅处理 `\ No newline at end of file` 元信息行（弱化斜体提示，不计入行号）。
  - `edit` / `write` 模式延续原有行号语义，同时自动受益于新的左强调条、行号区着色、成对词级高亮与满行横向滚动背景。
- **轻量词级差异高亮（Intra-line Diff）**：
  - 在同一连续变更块中，当删除行组与新增行组长度相等（或取前 `min(del, add)` 对、单块 <= 24 对且单行 <= 1000 字符）时，计算每对旧/新行的公共前缀与公共后缀（或按标识符/空白分词的小规模 LCS），标记出精准变化区间 `[start, end)`。
  - 在 `splitHighlightedLines` 产出的语法高亮 HTML 上，以纯文本字符偏移量安全切分并插入 `<mark class="diff-word-add">` / `<mark class="diff-word-del">`（保证标签平衡，且随后经过 `DOMPurify.sanitize` 白名单消毒）。超长/压缩文件行自动回退为仅行级着色，避免主线程卡顿。
- **布局与可复制性**：
  - Diff 视口采用 `overflow-auto` 包裹 `min-w-full w-max` 的网格/行容器，行背景与左侧 3px `box-shadow: inset 3px 0 0 var(--diff-*-border)` 随内容宽度延伸至最右侧，绝不出现横向滚动后底色截断。
  - 行号列与符号列均设 `user-select: none` 与 `font-variant-numeric: tabular-nums`，拖选复制代码时不会混入行号和 `+/-` 符号。

## Risks / Trade-offs

- **[大仓库 `git status` 延迟]** → 只读命令使用 `GIT_OPTIONAL_LOCKS=0`、超时保护（8s）与 `AbortSignal` 取消，并按 `gitRevision` 防抖（300ms）仅在面板展开或状态变化时按需拉取完整列表，绝不阻塞模型运行。
- **[多会话共享同一工作区造成状态联动]** → 明确告知 Git 改动反映当前工作区仓库的真实状态，并通过叠加本会话执行者归因徽章帮助用户区分「本会话改动」与「工作区既有改动」；写锁按规范化 `repoRoot` 全局共享，防止跨会话并发操作打架。
- **[未追踪文件删除与批量撤销的不可逆风险]** → 后端强制要求未追踪删除携带 `confirmUntracked: true` 标记，前端弹出明确二次确认框；后续 Phase 2（文件级 Checkpoint）上线后可进一步在撤销前自动留存快照兜底。
- **[AI 提交信息生成发送敏感内容或过长 Diff]** → 生成前严格跳过 `isProtectedPath` 凭据文件、二进制文件，并将 diff 摘要裁剪至 16 KiB 以内；生成仅填充输入框草稿，绝不自动提交。
- **[三套主题下 Diff 词级高亮与语法高亮叠加导致对比度下降]** → 将所有新增前景/底色 token 纳入 `packages/web/test/theme-contrast.test.ts` 的三套主题自动化对比度守护，确保亮色、樱花与暗色均清晰耐看。
