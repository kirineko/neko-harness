# Tasks

## 1. Core 共享 Git 执行层与工作区 Git 服务

- [x] 1.1 新增 `packages/core/src/git-ops.ts`，通过 `LocalExecutionEnv.exec(argv)` 封装参数数组 Git 执行、`GIT_TERMINAL_PROMPT=0` / `LC_ALL=C` / `GIT_OPTIONAL_LOCKS=0` 环境隔离、超时与 `AbortSignal` 取消及按规范化仓库根的异步串行写锁，并补充单元测试验证并发写串行化、特殊字符参数与取消行为通过
- [x] 1.2 新增 `packages/core/src/workspace-git.ts` 只读能力：实现仓库探测（非 Git、子目录、空仓库 unborn HEAD、detached HEAD）、`status --porcelain=v2 -z` 与 `diff --numstat -z` 解析、单文件 staged/unstaged/untracked diff、二进制与体量上限截断及 `isProtectedPath` 凭据防护，并补充单元测试验证全部边界场景通过
- [x] 1.3 在 `packages/core/src/workspace-git.ts` 实现写操作与草稿生成：`stage`、`unstage`（兼容 unborn HEAD）、`discard`（未追踪删除强制校验 `confirmUntracked`）、`commit`（尊重 pre-commit hooks 并透传诊断错误）与有界非敏感 diff 驱动的 `generateCommitMessage`，并补充临时仓库集成测试验证钩子失败回显、越界拒绝与凭据跳过通过
- [x] 1.4 在 `packages/core/src/runtime.ts` 与 `packages/core/src/index.ts` 将工作区 Git 服务与防抖 `gitRevision` 刷新接入 `NekoSession`，导出相关类型并运行 `pnpm test packages/core` 验证通过

## 2. Gateway 协议契约与会话宿主集成

- [x] 2.1 在 `packages/gateway/src/contract.ts` 与 `packages/gateway/src/index.ts` 以可选扩展形式（保持 `APPLICATION_PROTOCOL` 不变）新增 `WireGitSummary`、`WireGitStatus`、`WireGitDiff` Schema、`ChatView.gitChanges` 可选字段及 `NekoSession` 的 7 个 Git 远程方法，并补充 Schema 校验测试验证通过
- [x] 2.2 在 `packages/gateway/src/session-host.ts` 与 `packages/gateway/src/client-session.ts` 实现服务端路由转发、会话工作区边界校验与 `gitChanges` 推送，以及客户端可选方法能力探测和旧网关降级，并运行 `TMPDIR=/tmp pnpm test packages/gateway` 验证通过

## 3. 全站 Diff 视觉引擎与三套主题配色体系

- [x] 3.1 更新 `packages/web/src/client/styles.css` 与 `packages/web/test/theme-contrast.test.ts`：在 `light`、`sakura`、`dark` 三套主题中同步定义完整的 Diff 语义 tokens（行底色、行号区底色、左强调条、词级高亮、hunk 分隔条）与 Git 状态徽章 tokens 及满行横向滚动样式，运行 `pnpm test packages/web/test/theme-contrast.test.ts` 验证三套主题键名一致且所有文本色对达到 WCAG AA
- [x] 3.2 升级 `packages/web/src/client/lib/diff-highlight.ts` 与 `packages/web/src/client/components/diff-view.tsx`：支持 `format="git"` 的 unified diff 解析（hunk 标题行、双列行号、独立 `+/-` 符号列、`\ No newline` 提示）、成对删改行轻量词级高亮（带超长行安全回退与 DOMPurify 消毒）及横向滚动铺满行布局，并补充单元测试与组件测试验证渲染、安全消毒与复制体验通过
- [x] 3.3 更新 `packages/web/src/client/components/changes-list.tsx` 及关联 Diff 调用方，移除硬编码 `#117555` 与误用的 `text-sakura-800` 删除色并统一改用 Diff 语义 token，运行对应 Web 组件测试验证无回归

## 4. Web 工作区 Git 改动面板与提交体验

- [x] 4.1 更新 `packages/web/src/client/lib/gateway.ts`、`packages/web/src/client/lib/bootstrap.ts` 与 `packages/web/src/client/lib/i18n/{zh,en}.ts`（含 `core-text.ts` 错误映射），接入会话 Git 查询/操作能力与完整双语文案，并运行 Web i18n 完整性测试验证通过
- [x] 4.2 实现工作区 Git 改动列表与底部提交组件：包含顶部分支与同步状态条、手动刷新、紧凑分段切换器（`Git 改动` / `会话操作`）、冲突/已暂存/未暂存/未追踪可折叠分组、语义状态徽章、悬停与聚焦快捷操作、本会话执行者归因徽章叠加、未追踪删除与批量撤销二次确认以及底部固定提交区（`Ctrl/Cmd+Enter`、AI 生成草稿、钩子错误内联展示），并补充组件测试覆盖核心交互与错误路径
- [x] 4.3 实现单文件 Git Diff 详情视图并集成到 `packages/web/src/client/components/workspace-panel.tsx` 与 `top-bar.tsx`：支持 `已暂存`/`未暂存` 范围切换、快捷暂存/撤销/查看当前内容、受保护/二进制/截断状态展示，保持右侧栏双顶层标签结构、非 Git/旧网关自动降级与顶栏角标同步更新，并运行 `pnpm test packages/web` 验证功能、键盘可达性与响应式布局通过

## 5. 文档同步与全量回归验证

- [x] 5.1 同步更新开发文档（如 `docs/dev/clients.md` 与 `docs/dev/sessions.md`）中工作区 Git 视图、可选扩展契约与三套主题 Diff token 约定，核对文档路径与源码引用一致
- [x] 5.2 在仓库根目录依次执行 `pnpm build`、`pnpm check` 与 `TMPDIR=/tmp pnpm test`，验证构建、类型/格式检查与全量测试全部通过，且 diff 中无无关文件或锁文件变动
