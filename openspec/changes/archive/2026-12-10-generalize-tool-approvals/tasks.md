# Tasks

## 1. Core 权限纯模块与共享 Shell 词法解析器

- [x] 1.1 新建 `packages/core/src/permissions.ts` 并在 `packages/core/package.json` 导出子路径 `@neko-harness/core/permissions`（浏览器安全，零 Node 依赖），定义 `PERMISSION_MODES`（`ask`/`auto-edit`/`yolo`，默认 `yolo`）、`PERMISSION_LIMITS`、规则解析/校验/格式化（`bash`/`job`/`edit`/`write`/`mcp`）、风险标记与 `suggestPermissionRule`，并新增单元测试通过 `pnpm test packages/core/test/permissions.test.ts` 验证所有规则语法、边界长度与高危不生成宽泛规则。
- [x] 1.2 新建 `packages/core/src/shell-parse.ts` 实现纯 TS POSIX Shell 词法拆解器（引号、转义、控制分隔符、前置环境变量剥离、重定向与命令替换检测）与双配置只读/高危分类器（`"plan"` 保持既有 Plan 模式契约；`"approval"` 移出 `curl`/`wget` 并纳入静态检查与 `gh`/`docker`/`kubectl` 只读查询），重构 `packages/core/src/plan-bash.ts` 复用它；通过 `pnpm test packages/core/test/plan-bash.test.ts packages/core/test/shell-parse.test.ts` 验证。
- [x] 1.3 更新 `packages/core/src/config.ts` 增加 `permissions?: { defaultMode?, allow?, deny? }` 解析、校验与合并，更新 `packages/core/src/i18n/protected-terms.json` 与 `packages/core/test/fixtures/core-ui-strings.json`（纳入 `/permission` 与审批核心文案），通过 `pnpm test packages/core/test/config.test.ts packages/core/test/core-ui-strings.test.ts` 验证。

## 2. Core 持久化策略、通用审批引擎与 Subagent/Plan/Codemode/MCP 集成

- [x] 2.1 扩展 `packages/core/src/tool-approvals.ts` 与 `packages/core/src/runtime.ts`：新增 `PermissionSettingsDoc`（全局设置）、`SessionPermissionsDoc`（会话档位与临时规则，`history: "rewindable"`, `fork: "asOf"`），升级 `ApprovalsDoc` 支持主会话/子 agent/Codemode 嵌套与多工具预览、规范化摘要及旧记录原地归一化，并实现 7 步确定性求值链；通过单元测试验证默认 `yolo`、显式 `deny` 在 `yolo` 生效与旧数据兼容。
- [x] 2.2 在 `ToolApprovals` 实现 4 项决定（`allow_once`/`allow_session`/`allow_always`/`deny` 含可选 `reason`）、`setPermissionMode`（含切至 `yolo` 自动唤醒非 `deny` 待批）、`clearSessionPermissionRules` 与并发级联唤醒（单事务先读后 `Promise.all(tx.signal)`），并在 `wraps` 与 `jobs.ts`/`mcp-tools.ts` 补齐 `bash`/`job start`/`edit`/`write`/MCP 执行端二次复核（含 `realpath` 符号链接越界判定与 `mcp-manager.ts` 透传 `destructive` 标注）；通过 `pnpm test packages/core/test/tool-approvals.test.ts` 验证。
- [x] 2.3 更新 `packages/core/src/subagents.ts` 与启动恢复 `prepareApprovalConversations`：为所有主会话与 `coder`/`explore` 装配 `neko-tool-approvals`，使 `coder` 实时继承父会话档位与会话规则、`explore` 只读 bash 全档免批且非只读 bash 在普通模式随父档位、**在父会话 Plan 模式下全档位（含 `yolo`）硬拦截**；通过 `pnpm test packages/core/test/subagents.test.ts packages/core/test/plan.test.ts packages/core/test/codemode.test.ts packages/core/test/mcp.test.ts` 验证。

## 3. Gateway 契约升级（协议 16 → 17）与 Mobile 兼容适配

- [x] 3.1 将 `packages/core/src/application-version.ts` 的 `APPLICATION_PROTOCOL` 由 `16` 递增至 `17`；在 `packages/gateway/src/contract.ts` 新增服务器级 `NekoPermissions`（`neko.permissions`），扩展 `ChatView`（`permissions`、`approvals`）、`SessionSummary`（`awaitingApproval`）与 `NekoChat`（`setPermissionMode`、`clearSessionPermissionRules`、`decideApproval`），并在 `server-services.ts`、`session-host.ts`、`subagent-host.ts`、`gateway.ts`、`client-session.ts` 完成服务端与客户端接线；同步更新协议版本断言测试，通过 `pnpm test packages/gateway` 验证。
- [x] 3.2 扩展 `packages/gateway/src/mobile/{protocol,adapter,projection}.ts`：保持移动 API v1 向后兼容（不升主版本），在 `approvals.list`/`get`/`decide` 纳入主会话与 `coder` 待批并增加可选 `toolName`/`summary`/`preview`/`risk`/`suggestedRule`/`source` 与 `scope: "once" | "session"`/`reason`（拒绝移动端提交 `always`），通过 `pnpm test packages/gateway/test/mobile` 验证。

## 4. Web / Desktop UI 实现

- [x] 4.1 升级 `packages/web/src/client/components/approval-inbox.tsx` 与 `approval-card.tsx` 直接消费 `ChatView.approvals` 与 `chat.decideApproval`：支持 Bash/Job、Edit（复用 `DiffView`）、Write 与 MCP 参数预览、来源与 Codemode 标记、高危警示条（隐藏宽泛记住按钮）、4 项操作、可选拒绝附言及级联放行提示；更新 `session-list.tsx` 展示 `awaitingApproval` 徽标；通过 Web 审批组件测试验证。
- [x] 4.2 在 `packages/web/src/client/components/composer.tsx` 新增权限档位切换胶囊（`yolo`/`auto-edit`/`ask` 切换、会话临时规则展示与清除、直达设置页链接）与 `/permission` 完整斜杠命令补全及执行（无 `/perm` 简写）；在 `settings-shell.tsx`（`mcp` 与 `network` 之间）新增 `/settings/permissions` 路由与 `settings-permissions-page.tsx` / `permission-settings-panel.tsx`（默认档位、`deny` 规则含高危快捷模板、`allow` 规则增删校验与恢复默认）。
- [x] 4.3 补齐 Web `lib/i18n/{zh,en}.ts` 双语文案与语义主题 token，运行 `pnpm test packages/web` 验证审批卡片、权限设置页、`/permission` 命令、`theme-contrast.test.ts` 与 CJK/受保护术语扫描全部通过。

## 5. TUI 实现

- [x] 5.1 升级 `packages/tui/src/approval-dock.ts`、`approval-ui.ts` 与 `components/footer.ts`：直接消费 `ChatView.approvals` 与 `chat.decideApproval`，支持多工具预览、高危警示、2–4 项动态选项、`1`–`4` 快捷键、`R` 键拒绝附言、`[`/`]` 切换多条待批与级联清除；在 `StatusFooter` 主行展示非 `yolo` 档位标签、副行展示全会话待批数量；通过 TUI 审批与状态栏测试验证。
- [x] 5.2 新增 `packages/tui/src/permission-ui.ts` 并在 `packages/tui/src/tui.ts` 注册完整斜杠命令 `/permission`（无 `/perm` 简写：`/permission ask|auto-edit|yolo` 即时切档、无参打开交互面板管理会话档位/全局默认/会话规则/全局 `allow` 与 `deny` 规则），同步 `/help` 与 `packages/tui/src/i18n/{zh,en}.ts`，通过 `pnpm test packages/tui` 验证（含 CJK 与受保护术语测试）。

## 6. Mobile（Flutter）轻量适配

- [x] 6.1 更新 `apps/mobile/lib/core/api/models.dart`、`rpc_client.dart`、`features/chat/chat_controller.dart` 与 `features/approvals/approval_sheet.dart`：解析新增可选审批字段，展示来源、工具名、高危警示与操作预览，支持「允许本次」「本会话允许同类」（有 `suggestedRule` 时）与「拒绝」，同步更新 `apps/mobile/lib/l10n/app_{zh,en}.arb` 并重新生成本地化代码；通过 `flutter test`（若环境含 Flutter 工具链）与 Dart CJK/术语测试验证。

## 7. 文档同步与全仓集成验证

- [x] 7.1 更新 `AGENTS.md`（协议版本 17、权限档位/规则引擎与 `/permission` 约定）、`README.md` / `docs/README.zh-CN.md` 中的审批与 `/permission` 说明，并在 `docs/ROADMAP.md` 同步状态；核对文档链接与中英文规范。
- [x] 7.2 执行全仓构建、静态检查与全量测试：`pnpm build && pnpm check && pnpm test`，确认零类型错误、零 lint 问题且全量测试通过。

## Workflow follow-up

- 待评审通过并实现完成后，使用 `/openspec-archive-change` 归档 `generalize-tool-approvals` 并把增量规格同步回主规格。
