# Tasks

## 1. core：分叉点解析、回填文本与锚点谓词

- [x] 1.1 抽出 `queued.ts` 里由 content 与 `InputData` 还原文本、图片数、技能的部分为 `userInputDraft`，`queuedUserInput` 改用它；验证：既有排队与撤回测试全部通过，且新增用例确认技能还原为 `/skill:<name> <args>`、默认图片提示不计入文本、图片只计数。
- [x] 1.2 新增纯模块 `packages/core/src/fork-point.ts`（`resolveForkPoint` 与错误常量 `FORK_POINT_INVALID`，常量在 `index.ts` 导出），按 design D1 实现锚点存在性、`before` / `after` 规则、上一条条目取法与对 `toolUse` 回答的工具调用配对检查；验证：`fork-point.test.ts` 覆盖用户消息、助手最终回答、任务回报 / 计划决定 / 子 agent 输入、不存在的条目、仍带未决调用的回答、被中断或出错的回答、并行工具调用、引导消息插入、被中断回答的孤立 toolCall 不阻挡之后的分叉、第一条消息之前（`at` 为 `undefined`）。
- [x] 1.3 新增浏览器安全纯模块 `packages/core/src/fork-anchor.ts`（`forkAnchorOf(item)`）并在 `packages/core/package.json` 增加子路径导出（含 `neko-source` / `types` / `import` 三项）；验证：单测覆盖 user（含 `subagentRoundId`）、`stopReason` 为 `stop` / `toolUse` / `aborted` 的 assistant、tool 与 system 项，且 `pnpm build` 后 Web 能解析该子路径。
- [x] 1.4 `session-display.ts` 的 `SessionDisplay` 增加可选 `forkedFrom`，新增纯助手 `forkSource(session, all)`（按 `sessionId` 在列表里找源会话名称，找不到返回 `undefined`）；验证：单测覆盖找到、已归档找不到、无来源三种情况，排序助手行为不变。

## 2. core：按锚点分叉

- [x] 2.1 在 `runtime.ts` 把 `forkConversation` 主体抽成内部 `forkAtPoint`，`forkConversation(id)` 保持“最新条目、不回填”，新增 `forkConversationAt(id, anchor)` 返回 `{ session, restored? }`；解析与创建在同一个 `harness.commit` 内完成，`NekoRuntime` 类型同步；验证：既有 `forkConversation` 相关测试（`workspace.test.ts`、`todos.test.ts`、`plan.test.ts` 等）不改动即通过。
- [x] 2.2 名称继承按 design D4：保留历史含用户输入才继承 `title || firstPromptPreview` 与 `titleLocked` 并置 `naming = "ready"`，否则按空副本；验证：用例覆盖在第 2 轮回答处分叉继承名称、第一条消息之前分叉显示占位并在自身首轮问答后命名。
- [x] 2.3 `NekoConversationInfo` 新增可选 `forkedFrom`，`listConversations()` 从 `ConversationRecord.parent` 读取（`sessionId` 为字符串、`entryId` 为 `parent.at`）；验证：用例覆盖新分叉、历史上的末尾分叉、空副本无来源、源会话归档后分叉会话仍带来源。
- [x] 2.4 `runtime` 层用例（`fork-at.test.ts`，用 faux provider 构造多轮对话）：`before` 得到前 N 轮历史与回填文本、`after` 得到含回答的历史且不回填、不带锚点行为不变；分叉点之后原会话改了待办 / 权限 / 计划，新会话仍是分叉点当时的值；原会话有后台任务、未决问题、排队输入、用量时新会话都不继承；原会话运行中也能分叉；含图片的消息回填文字并返回 `images` 计数；`before` 一条在工具轮后的引导消息得到完整的工具调用与结果；非法锚点抛 `FORK_POINT_INVALID:` 且不新增会话；磁盘文件分叉前后不变。

## 3. core：手动重命名与自动命名让位

- [x] 3.1 `session-metadata.ts` 增加可选 `titleLocked`、`normalizeManualTitle`（去控制字符、折叠空白、不截断）与 `RENAME_INVALID` 常量；`SessionMetadataManager` 增加 `rename(id, title)`，一次提交写 `title` 与 `titleLocked`，不碰 `lastMessageAt` / `status` / `ActivityDoc`；验证：单测覆盖空白、控制字符、恰好 80 个与 81 个字符（按码点计）、多字节字符。
- [x] 3.2 `reconcile` 在 `titleLocked` 时把本该写 `"pending"` 的位置写 `"ready"` 且不创建命名任务；命名任务在 `generate` 开始处与结果提交的事务内读 `titleLocked`，为真则不发请求或丢弃标题、仍合并 `namingUsage`；验证：`session-naming.test.ts` 增加用例——首轮回答前重命名后不发命名请求且标题不变；用可控 faux provider 让命名请求挂起，重命名后再放行，标题保持手动值且用量仍记录；重命名后 `firstPromptPreview` 仍被记录。
- [x] 3.3 `runtime.ts` 增加 `renameConversation(id, title)`：拒绝子 agent 与已归档会话，运行中的会话可重命名，成功后目录订阅者收到更新；验证：用例覆盖运行中重命名不中断运行、不写入对话记录、列表排序与 `lastMessageAt` 不变、重启后标题保持、分叉继承手动标题。

## 4. gateway：契约、服务与应用协议

- [x] 4.1 `contract.ts`：`SessionSummarySchema` 增加 `opt(forkedFrom)`，`NekoSessionManagement` 增加 `forkAt` 与 `rename`（design D7 的形状），导出对应类型；`list()` 映射 `forkedFrom`；验证：`pnpm check` 通过。
- [x] 4.2 `server-services.ts` 实现 `forkAt` 与 `rename`（`serialize`、未知或已归档会话映射 `gone`、带前缀错误透传、`forkAt` 返回 `session` / `draft` / `imagesDropped`）；验证：`management.test.ts` 增加 Unix socket 与 WebSocket 两种传输的用例——按锚点分叉与重命名的摘要和错误一致、并发分叉得到两个独立会话、未知会话返回 `gone`、目录更新带上新会话与新标题。
- [x] 4.3 `APPLICATION_PROTOCOL` 由 18 升到 19（`application-version.ts`），同步 `protocol-version.test.ts` 与 `AGENTS.md` 中的版本号；验证：新增用例确认新客户端连仍报告协议 18 的网关会在应用信息检查处以 `ApplicationProtocolError` 失败（旧客户端连新网关是同一处比较，仓库内无法运行旧版客户端，不单独验证），`forkedFrom` 目录条目通过 schema 往返（分叉会话带、普通会话不带）；既有的协议版本与升级状态测试全部通过。

## 5. Web：分叉入口、草稿回填、重命名与标记

- [x] 5.1 `GatewayConnection` 增加 `forkSessionAt` 与 `renameSession`（走 `#operate`，分叉写草稿发生在 attach 之前，重命名不切换会话），`bootstrap.ts` 暴露动作并注入草稿回调；`composer.tsx` 导出 `seedComposerDraft`（只在新会话草稿为空时写入）与一次性聚焦；验证：Web 单测覆盖分叉后切到新会话、草稿已填入且获得焦点、未自动发送、重复点击只创建一个会话、失败时停留原会话并可重试、含图片提示未恢复。
- [x] 5.2 `message-list.tsx` 在用户气泡与助手最终回答操作区增加分叉按钮（`forkAnchorOf` 决定是否渲染；悬停 / 聚焦显示、触屏常驻、含对象类型的可访问名称与“只回退对话，不还原磁盘文件”提示），子 agent 只读视图不显示；验证：组件测试覆盖有 / 无入口的条目类型、键盘聚焦可达、提示文案。
- [x] 5.3 `session-list.tsx` 增加“重命名”菜单项与对话框（预填、字数上限提示、Enter / Esc、提交期间锁定、服务端拒绝在框内显示、取消后焦点回到菜单按钮），并在行内显示分叉标记（新增图标，悬停说明“分叉自 …”，源会话不可见时只说明为分叉会话，不展示内部 ID）；验证：组件测试覆盖重命名成功不切换会话不动排序与草稿、空名称被拒、Esc 取消焦点回到触发控件、标记与归档源会话；375 像素宽度下无横向溢出（真实浏览器或现有的布局测试方式验证）。
- [x] 5.4 `zh.ts` / `en.ts` 补全文案（分叉按钮、提示、重命名对话框、标记、错误提示、图片未恢复），`core-text` 映射 `FORK_POINT_INVALID:` 与 `RENAME_INVALID:`；验证：Web 字典与受保护术语测试、CJK 扫描测试通过，英文文案符合“简短、首字母大写、句末无句号”。

## 6. TUI：/rewind、/rename 与分叉标记

- [x] 6.1 新增 `rewind-ui.ts` 并在 `tui.ts` 注册 `/rewind`：统一选择面板列出 `forkAnchorOf` 允许的条目（最新在前、类型加单行预览、固定显示“只回退对话，不还原磁盘文件”），较早记录补齐中显示 Loading，确认后经 `management.forkAt` 分叉并 `switchSession`，`before` 回填编辑器且不自动发送、含图片提示；`/fork` 保持不变；验证：TUI 测试覆盖选用户消息回退并回填、选助手回答分叉、取消保留草稿、无可选项提示、失败提示、连续确认只创建一个会话。
- [x] 6.2 注册 `/rename <标题>`（整段文字为标题；缺省显示用法与当前标题；拒绝与不支持时显示错误；运行中可用；不写入聊天记录）；验证：测试覆盖成功、缺省、超长、运行中重命名，且 `/sessions` 列表同步更新、排序不变（TUI 状态栏不显示会话标题，不在范围内）。
- [x] 6.3 `workspace.ts` 的 `sessionPickerItems` 为带 `forkedFrom` 的会话加标记字形与详情“分叉自 …”（不展示内部 ID，不改排序与搜索规则）；`labels.ts` 命令表与 `/help` 增加 `/rewind`、`/rename`，斜杠补全可发现；中英文字典补全；验证：TUI 测试覆盖 120x40、80x24、60x16 下标题、相对时间与当前标记保持可见，输入 `/re` 的补全含两个新命令，字典与受保护术语测试、CJK 扫描测试通过。

## 7. 文档、对账与集成验证

- [x] 7.1 `core-ui-strings.json` 与 `core-ui-strings.test.ts` 加入 `FORK_POINT_INVALID:`、`RENAME_INVALID:`；`protected-terms.json` 加入 `/rewind`、`/rename`；验证：`pnpm test packages/core/test/core-ui-strings.test.ts` 与三端字典测试通过。
- [x] 7.2 更新 `README.md` 与 `docs/README.zh-CN.md` 的命令表和会话管理说明、`AGENTS.md` 增加“会话分叉与重命名”约定（锚点语义、只回退对话、`titleLocked`、`forkedFrom` 来自 `ConversationRecord.parent`、新增网关方法与应用协议升到 19）、`docs/ROADMAP.md` 第 2 项更新勾选与说明；验证：中英文档内容一致，英文文档不含中文，`docs/README.md` 的放置规则未被破坏。
- [x] 7.3 集成验证：运行 `pnpm check`，并分别运行 `pnpm test packages/core`、`pnpm test packages/gateway`、`pnpm test packages/web`、`pnpm test packages/tui`；再用真实 Web（`pnpm neko web`）与 TUI（`pnpm neko tui`）对一个多轮会话手动走一遍“回退 → 回填 → 重新发送”和“重命名 → 重启网关后保持”，验证原会话保持完整，并把没有覆盖到的部分如实记录。

## 8. 复查修复

- [x] 8.1 锚点分叉不再用源会话当前的模型与思考强度覆盖分叉点的值（`forkAtPoint` 对 `at` 有值的分叉只设 `cwd`，末尾分叉与空副本不变）；子 agent 引用的 `historyThrough` / `historyUsage` 冻结在保留轮次末尾，不取子会话最新（design D2）；验证：`fork-at-state.test.ts` 两个用例，去掉修复后各自失败。
- [x] 8.2 TUI `/rewind`：预览经 `plainLine` 净化；新增 `applyRewind`，面板在请求进行中被 Esc 关闭后不切换会话也不改编辑器（只提示分叉已创建），切换到分叉失败时重新附着原会话；验证：`rewind-ui.test.ts` 新增净化、成功、附着失败、取消后迟到结果四个用例，去掉修复后净化与迟到结果用例失败。
- [x] 8.3 Web：重命名对话框按服务端规则（`normalizeTitleInput`，与 `normalizeManualTitle` 对拍）计数与提交；纯图片消息的空草稿也触发聚焦；没有正文的最终回答仍显示分叉入口；验证：`session-rename-ui`、`fork-at`、`fork-entry-ui` 与 `rename.test.ts` 新增用例，逐项去掉修复后均失败。
- [x] 8.4 复查：排队中被取消的子 agent 轮次不再充当冻结边界（`forkAtPoint` 查找后续轮次时要求 `inputEntryId` 已写入）；TUI 回退面板在连接新会话期间锁定（`PickerPanel.locked`、`RewindPanelState.lock`，连接失败时解锁），Esc 与 Ctrl+C 只在 `switchSession` 之前有效；验证：`fork-at-state.test.ts` 新增排队取消用例（修复前 `historyThrough` 为 51、应小于 48），`rewind-ui.test.ts` 新增锁定与失败解锁两个用例，去掉锁定检查后前者失败。
- [x] 8.5 未处理：锚点分叉校验时把锚点之前的全部条目读入内存再校验（只在极大会话下有意义，未实测，属可选优化）；第二轮复查再次提出，仍按用户决定暂不处理。
