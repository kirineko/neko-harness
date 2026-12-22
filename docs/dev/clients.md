---
title: 客户端开发约定
type: reference
audience: [A2, A3]
runs: no
verified_on: 2026-12-14
sources:
  - packages/core/src/i18n/protected-terms.json
  - packages/web/src/client/styles.css
  - packages/web/src/client/components/session-list.tsx
  - packages/web/src/client/components/workspace-panel.tsx
  - packages/web/src/client/components/diff-view.tsx
  - packages/web/src/client/components/subagent-worktree-section.tsx
  - packages/web/src/local-api.ts
  - packages/tui/src/language-settings.ts
  - apps/mobile/lib/l10n/app_zh.arb
  - apps/desktop/src/updater.ts
  - scripts/stage-desktop-runtime.ts
---

# 客户端开发约定

## 界面语言

各端语言偏好独立，默认 `zh`，不经网关。core 不感知界面语言。

| 客户端 | 文案入口 | 偏好 |
| --- | --- | --- |
| Web | `packages/web/src/client/lib/i18n/{zh,en}.ts` | `neko.language` |
| TUI | `packages/tui/src/i18n/{zh,en}.ts` | `--lang` > `NEKO_LANG` > `~/.neko/tui.json` |
| 移动端 | `apps/mobile/lib/l10n/app_{zh,en}.arb`，提交 gen-l10n 生成物 | `PrefsStore` |

- Web / TUI 用 `t(key, params)`；日期集中在各端 `format`。英文简短、首字母大写、句末不加句号，统一写 `sub-agent`。
- 命令、协议字段、工具名等同步 `packages/core/src/i18n/protected-terms.json`。双语都保留受保护术语。CJK 扫描白名单必须注明理由。
- core 推送文案变更同步 `packages/core/test/fixtures/core-ui-strings.json` 与相应客户端 `core-text` 映射。检查 `core-ui-strings.test.ts`、字典和硬编码扫描。已知遗留：英文模式仍可能显示网关拼接的中文错误。
- 问题、选项、计划标题和反馈用纯文本。计划步骤和备注用各端 Markdown 组件；Web 经 DOMPurify，TUI 先去控制字符。pi-tui 的 `render` 可返回缓存的只读数组，追加前先浅拷贝。

## TUI 链接

终端支持超链接时，`theme/link-target.ts` 决定 Markdown 链接能否点击：`http`、`https`、`mailto` 原样打开；本机已存在的文件（含本地 `file://`）转成文件 URL，忽略 `:行`、`:行:列` 和 `#L行` 后缀，原样找不到时再试百分号解码。UNC、`//host` 和带主机名的 `file://` 在访问文件系统前拒绝，其他协议和不存在的文件只显示文字与目标。相对路径按当前会话视图的工作区解析；子智能体详情和技能预览不传工作区，只处理绝对路径。远程网关下本机没有目标文件，链接同样退化为文字。

## Web 链接

`packages/web/src/client/lib/file-link.ts` 区分外部链接和本地文件链接。本地链接不让浏览器跳转，聊天页改在右侧工作区打开：文件进查看器，目录在树里展开（不带 `/` 的目录链接由查看器读到 `Not a file.` 后转过去），`:行`、`:行:列` 和 `#L行` 后缀忽略。只接受工作区内的路径，其余给出提示；子智能体面板里只解析绝对路径。带行号的文件名、Windows 盘符和无主机的 `file:` 链接须先改写成路径写法，否则 DOMPurify 会丢掉 `href`。技能预览没有工作区，点击本地链接不做任何事。

## Web 外观与布局

以下路径相对 `packages/web/src/client/`。偏好只存浏览器，跨标签同步使用 `storage` 事件。

| 偏好 | 维护入口 | 约束 |
| --- | --- | --- |
| `neko.appearance` | `lib/appearance.ts`、`index.html`、`styles.css` | 首屏与运行时属性保持一致，非法值逐项回落。包含主题、聊天视图模式（`light`「精简」默认 / `raw`「完整」，顶栏与外观设置双向同步，主会话与子智能体侧栏共用，精简模式外露关键信息与非 CUA 工具图片、折叠过程并提供防假死进行中活动卡与滑动窗口步骤时间线）与聊天排版（只改正文与输入框，不影响代码块、工具卡或侧栏） |
| `neko.panelWidth` | `lib/layout.ts`、`lib/panel-width.ts` | 工作区、任务、子 agent 互斥且共用宽度。拖动只改内存，结束才持久化。窄屏抽屉不用该宽度 |
| `neko.sidebarWorkspaces` | `lib/sidebar-state.ts` | 默认只展开当前工作区；切换用 `follow`，成功移除后 `forget` |
| `neko.workspaceFilter` | `lib/workspace-filter.ts` | 先筛选再搜索，始终保留当前工作区。近 7 天边界、活跃时间与分组和排序共用 |
| `neko.commandHistory` | `lib/command-history.ts` | 斜杠命令与技能的最近使用记录（最多 20 条，仅存 key，不存参数）；用于空查询置顶与搜索同层加权 |

- **主题**：组件用 token，禁止 `text-white` / `bg-white` 等字面量色（二维码除外）。默认色阶在 `@theme` 与 light 块保持一致；阴影在各主题块写字面量。全站 Diff 增删统计与渲染（`diff-view.tsx` / `changes-list.tsx` / `git-changes-panel.tsx`）统一使用 `--diff-*` 与 `--git-*` 语义 tokens（三套主题同名同步定义），支持 unified Git diff 双列行号、hunk 标题、成对词级高亮与满行横向滚动。改色跑 `theme-contrast.test.ts`。
- **右面板**：复用 `components/resize-handle.tsx`，保留键盘、双击恢复与 ARIA。根元素 `lg:relative` 贴右，`lg:max-w-[60vw]` 兜底，调整柄仅宽屏显示。工作区栏保持「文件」与「改动」两标签：Git 仓库默认展示真实 Git 改动并叠加本会话执行者徽章，支持切换回「会话操作」与单文件 Diff 范围切换；非 Git 目录或旧网关自动降级为仅显示会话工具改动。
- **工作区树**：`components/session-list.tsx` 编排。箭头只折叠，不切换；非当前工作区名称打开最近会话，不新建。跨工作区打开会话用 `openSession`，`attachTo` 仅限当前工作区。
- **新建入口**：行入口只在当前展开面板且非搜索时显示；面板头的加号可在其他工作区新建。添加工作区用 `folder-plus`。修改操作按钮显隐时同时检查 hover、键盘聚焦和触屏常驻规则。

### 上下文压缩提示

Core 按 `pi.compaction` 条目识别已应用的压缩，不按消息角色或正文猜测。投影保留系统提示 `[context compacted]`，可识别的摘要正文放在可选字段 `compactionSummary`。原始历史不折叠，压缩记录不进入输入历史，也不提供分叉入口。

Web 和桌面端共用 `components/message-list.tsx`。每条摘要默认折叠，展开时才渲染 Markdown，复制的是去掉模型包装后的 Markdown 原文，展开期间复制按钮常显。摘要区最高为视口的 60%，超出时内部滚动，被裁切的一侧由 `.scroll-shadow` 渐隐提示；摘要里的标题字阶由 `.compaction-summary` 收紧。缺少正文时只显示本地化系统提示。TUI 和移动端始终只显示提示，移动 API v1 不传摘要正文。

### 内置模型目录

Web 和桌面端在内置服务详情单独提供模型列表刷新。使用本机 `neko.model-catalog` 订阅检查状态，目录版本变化时 Web 和已打开的 TUI 选择器重拉模型列表，忽略旧请求结果。重连时重新获取快照，刷新目录不更改会话选择，也不触发额度查询。

### 模型 OAuth 额度

额度是当前授权的辅助信息，不是会话 Token 或上下文占比。Web 在模型服务详情提供刷新：每个窗口一行（名称、进度条、百分比、倒计时），底部是更新时间和失败原因，剩余低于 20% 的行换用警示色。模型选择器不显示额度，也不因打开而查询；输入区聚焦或轻触用量按钮时，弹层在会话统计下方只列各窗口的剩余和重置倒计时，更新时间与失败原因留在设置卡片。最低有效剩余比例严格小于 20% 且空间足够时才额外提示。TUI 在 `/login` 详情用 Ctrl+G 刷新、方向键滚动，窗口名和倒计时同样按界面语言本地化，失败时显示原因；两行页脚只在身份栏剩余宽度内展示摘要。过期或失败不告警。ChatGPT 登录没有额度接口时，两端只给出说明和官方用量页链接，不提供刷新。倒计时本地更新，不触发网络。服务未启用时不占位。参见[额度服务与验证](model-login.md#可选额度服务)。

模拟数据布局回归记录（非真实账号验证）：

- Web：Chrome 在 320、375、1200 px 下组合中英文与亮暗主题检查。窄屏收起低额提示，宽屏显示；卡片刷新未改变高度，模型行保持 34 px，未观察到横向溢出或操作被遮挡。窗口按行重排后，又用种子数据在 360、420、1000、1100 px 复查设置卡片（含 Kimi 5 小时加每月、旧值加失败原因、无数据只显示原因）和输入区弹层的中英文、亮暗主题，无横向溢出。
- TUI：中英文与亮暗主题的组件渲染测试覆盖 40/100 列登录面板、40 至 150 列页脚；无超宽，刷新保留旧值位置，原用量行不变。后台抑制依赖终端支持焦点报告。

## 本机接口

- `packages/web/src/local-api.ts` 同时服务回环 HTTP 与桌面 `neko-app://app`。`/api/open` 与 `/api/mobile/*` 共用 `checkLocalRequestOrigin` 和 `readGuardedRequestJson`。改守卫同时跑 `local-api.test.ts`、`mobile-admin.test.ts`。
- 打开工作区不经网关。`GET /api/local/session` 提供 CSRF 与可用目标，非本机访问隐藏入口。`POST /api/open` 只接受存在的绝对目录。`open-target.ts` 每次重新探测，直接 spawn，不用 shell，路径只作参数。WSL 按 Windows 处理。

## Electron 桌面端

- `apps/desktop` 的版本取根 `package.json`，和 CLI 共用 `~/.neko`。主进程托管静态前端与本机接口，不开本地 HTTP 端口。外链仅允许 HTTP(S) 交给系统浏览器。
- `scripts/stage-desktop-runtime.ts` 组装 `extraResources/runtime/`，依锁文件展开实体依赖，按平台裁剪二进制。`ELECTRON_RUN_AS_NODE=1` 只传给网关子进程，入口立即删除，不污染工具与外部应用。
- 更新经受限 preload 推送状态。下载优先 OSS，回退 GitHub Release；用 Ed25519 校验版本、平台与归档摘要。更新前草稿短期保存，读取后清除。
- macOS 拒绝直接从只读卷更新，独立替换脚本等待应用退出。Windows 优先同盘暂存和原生替换器，失败回滚；不可写或旧清单回退 NSIS。产物与签名见[发布维护](releasing.md)。

### 子智能体管理

Web 设置的 `/settings/subagents` 延迟连接本机角色服务。全局策略按版本保存。配置范围分两级：先选用户级或项目级，项目级再选工作区（没有工作区时提示先打开一个）；编辑期间锁定作用域，冲突保留草稿。允许工具是按基础角色列出的复选框，默认全部勾选，列表来自 `@neko-harness/core/subagent-tools`（角色校验与子智能体创建也用它）；全部勾选等于不写 `tools`，沿用基础角色，取消勾选写入显式白名单，全部取消则写入空数组。信任只针对已保存的版本。会话侧栏的补充指令和 Job 接管请求绑定主会话及轮次，分叉历史只读。移动端展示 profileId，旧端继续按基础角色显示。

聊天里的子智能体调用显示为可点击的卡片，打开该子智能体的面板。回报卡片按投递顺序列出每条回报，长文折叠、阻塞默认展开、截断时提示；没有 `subagentReport` 的旧网关回退为系统文本。面板里每个 job 的输出按 jobId 保存，运行中每 1.5 秒刷新；停止和接管只在轮次运行时可用。面板头部的状态行（标识、模式、轮次、用量、耗时）固定为一行，窄时先截断标识和用量；状态行、进度备注和后台任务可分别折叠，偏好存浏览器本地的 `neko.subagentCollapsed`，对所有子智能体共用。设置页读取失败与保存失败分开提示，保存冲突后用文件当前版本重试，信任或撤销不丢草稿。草稿固定在打开时的工作区，之后工作区列表变化也不改保存位置；信任只绑定打开表单时审阅的版本，文件在别处变化后信任和撤销按钮停用，需关闭后重新打开。侧栏补充指令的输入框只在发送该草稿的请求完成时清空，期间继续输入的新草稿保留。已发出但子智能体还没读到的补充指令，在发送表单上方的“待送达”区以虚线卡片和“排队中”标记显示（文字最多两行，悬停看全文），子智能体读入后从该区消失、进入对话；分叉历史是冻结的只读视图，不显示这一区。数据来自子智能体视图的 `ChatView.queued`，没有新增字段。

独立副本（Git Worktree 一期 A）在 Web 前台使用通俗表述（「独立副本」「合入主目录」「丢弃副本」），默认仍为共享目录，仅 `base: coder` 角色在 `/settings/subagents` 的「工作目录模式」中可显式切换为独立副本（切换基础角色至 `explore`/`plan` 时自动禁用并复位）。子智能体卡片与侧栏头部展示独立副本徽章、通俗收口状态（已自动合入、无改动已清理、待审阅、存在冲突、主分支已切换、已丢弃、已以共享目录运行及降级原因）和改动统计，分支与基线提交收纳在悬浮提示中；副本处于活跃保留态时，侧栏内嵌 `SubagentWorktreeSection` 展示相对基线的改动文件列表与单文件 Diff 审阅（复用 `DiffView` 及凭据/二进制/空态保护），空闲时提供「合入主目录」与带二次确认的「丢弃副本」操作。

### 桌面控制（Computer Use，实验性）

桌面控制仅对 macOS 与 Windows 的 Web 与 Electron 桌面端开放，不在 TUI 与移动端暴露。设置页位于 `/settings/computer-use`（设置菜单中位于「工具权限」之后、「网络」之前，带「实验性」徽标），首次开启必须经风险确认对话框（初始焦点落于取消按钮，不落于确认按钮）；支持切换三项子能力（前景控制、剪贴板、录屏）、一键安装/更新 Cua Driver、平台权限检测与系统设置快捷入口、管理始终允许应用以及立即停止。会话内以专用 `computer_app` 授权卡（敏感应用隐藏「始终允许」、`yolo` 下仍保持弹出）、`ComputerCard`（`cua__*` 动作摘要、截图与局部放大、批量步骤/脚本调用日志、`unverifiable`/`suspected_noop` 区分、复用 `/api/open` 打开录屏目录）与不抢焦点的 `ComputerUseBar` 状态条呈现。
