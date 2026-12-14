# Proposal

## Why

当前工作区右侧栏的「改动」视图仅聚合 agent 通过 `edit` / `write` 产生的工具调用，看不到 `bash`、MCP 或外部命令造成的文件变动，`write` 覆盖旧文件也只能显示为整文件新增，且无法直接撤销改动或提交。此外，现有工作区面板的信息层级较松散，Diff 视图存在硬编码配色（增删统计色在纸白与夜墨主题下失真或对比度不足）、缺少 hunk 头部样式、双列行号与行内词级高亮等视觉短板。补齐 ROADMAP 第 8 项的真实 Git 视图、共享 Git 基础层与全面升级的面板/Diff UI，既能直接提升日常审阅与提交体验，也为后续文件级 Checkpoint（第 2 项）与 Git Worktree 并行 Coder（第 8 项）建立可复用的底层与界面基础。

## What Changes

- 在 `packages/core` 引入共享的 Git 执行基础层与工作区 Git 服务，基于参数数组执行（不依赖 Shell、兼容 Windows 无 Git Bash 环境），提供每仓库串行写锁、仓库探测（含子目录、空仓库与 detached HEAD 场景）、真实 `git status` / `git diff` 解析、大文件与 Diff 体量截断，以及凭据类敏感文件路径防护。
- 支持面向工作区的文件级 Git 操作：单文件与批量暂存/取消暂存、已跟踪文件撤销恢复、未追踪文件二次确认删除，以及提交（保留用户 Git hooks 校验并透传失败输出，支持可选 AI 生成提交信息）。
- 在 `packages/gateway` 暴露会话工作区 Git 查询与操作方法，并在会话视图中提供轻量 Git 改动摘要与修订号，按需刷新列表与单文件 Diff。
- 在 Web / Desktop 右侧工作区栏保持「文件」与「改动」两个顶层标签不变，并系统性完善面板与 Diff 的 UI 设计：
  - 工作区位于 Git 仓库时，「改动」默认呈现真实 Git 改动（顶部分支与同步状态条、紧凑分段开关 `Git 改动 | 会话操作`、已暂存/未暂存/未追踪/冲突可折叠分组、语义化状态徽章与悬停快捷操作、本会话 Agent 改动归因徽章以及底部固定提交区）；非 Git 目录自动降级为仅展示本会话工具操作记录。
  - 升级全站共用的 Diff 视图与配色体系（覆盖 Git Diff、会话工具改动、聊天工具卡与审批预览）：消除增删统计硬编码颜色，为纸白（`light`）、樱花（`sakura`）、夜墨（`dark`）三套主题建立语义完整的 Diff 与 Git 状态 design tokens（行底色、行号区底色、左侧强调条、行内词级高亮、hunk 分隔条、文件状态色），支持标准 unified Git diff 的双列行号（旧行/新行）、专用 `+/-` 符号列、hunk 标题样式、横向滚动铺满整行以及行内细粒度差异高亮，并纳入自动化 WCAG AA 对比度测试守护。
- 本变更聚焦 Core、Gateway 与 Web / Desktop，不引入 TUI 工作区/Git 视图（留给 ROADMAP 第 12 项），也不包含文件级 Checkpoint 与 Worktree 隔离（后续按阶段分拆为独立变更）。

## Capabilities

### New Capabilities

- `workspace-git`: 提供工作区 Git 仓库探测、状态与真实 Diff 查询、凭据路径保护与有界截断，以及受串行锁保护的暂存、撤销与辅助提交能力。

### Modified Capabilities

- `session-file-changes`: 调整「改动」标签页呈现约定——在 Git 仓库下以真实 Git 改动为默认视图并将本会话 `edit`/`write` 记录作为次级切换视图，在 Git 文件行保留本会话执行者标记，非 Git 目录保持原行为。
- `session-gateway`: 为已附着会话扩展工作区 Git 状态、单文件 Diff 与写操作（暂存、取消暂存、撤销、提交及可选提交信息生成）接口，并提供按修订号刷新的轻量摘要。
- `web-ui`: 维持右侧工作区栏双标签结构，在「改动」标签内提供升级后的 Git 状态/Diff 审阅、暂存/撤销/提交交互与非 Git 降级提示，并统一升级面板与 Diff 的视觉设计及三套主题配色体系。

## Impact

- 涉及 `packages/core`（共享 Git 执行层、工作区 Git 服务、AI 提交信息生成与会话摘要）、`packages/gateway`（Chord 契约与 `session-host` / `client-session`）与 `packages/web`（工作区面板、Git/会话改动视图、升级后的 `DiffView` / `diff-highlight`、三套主题 CSS tokens、`theme-contrast.test.ts` 对比度测试、中英文 i18n 文案与组件测试）。
- TUI、Electron 桌面端与移动端保持兼容，不破坏既有文件浏览与会话工具改动能力；后续将同步更新契约测试与开发文档。
- 不升级锁定的 Pi 依赖，不引入新的外部运行时二进制依赖（仅依赖宿主已安装的 `git`）。
