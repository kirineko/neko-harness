# Design

## Context

动机与范围见 proposal.md。以下是影响做法的现状，均来自静态阅读 `reference/pi`（`v1.11.0`）与本仓库源码，尚未安装 1.11.0、未做类型检查或测试。

- 没有发现编译层面的阻碍；持久存储 schema 和任务版本（含 Codemode 模块 v3）不变。新增任务类型 `pi.codemode.deadline`，由 codemode 扩展安装。
- `packages/core/src/tool-approvals.ts` 的 `normalizeIncomingToolPath` 复刻了旧上游的归一化（剥掉开头 `@`、把 Unicode 空格换成普通空格）。1.11.0 不再这样做。当前已发布版本（Pi 1.10.0）没有问题，只升级依赖才会出现审批目标与实际目标不一致。
- 上游的路径解析函数（`resolveReadToolPath`、`resolveWriteToolPath`）没有从公开入口导出。
- neko 用自己的 limiter 包住 codemode 执行（2 个名额、排队上限 60 秒）。
- 停止接口目前返回空值；上游 `abort()` 现在返回 `{ withdrawn }`。

## Goals / Non-Goals

**Goals:**

- 升级适配（步骤 1–3）单独可验收，之后再叠加四项功能。
- 审批判定与实际文件访问用同一套路径语义。
- 四项功能优先复用上游已有能力，不自建替代实现。

**Non-Goals:**

- 不改持久存储 schema，不做数据迁移脚本。
- 不提升移动 API 版本。
- 不为非 Windows 平台改命令执行方式。
- 不接入上游本次新增但 neko 未使用的能力。

## Decisions

### D1 依赖与升级前夹具

全部 `@earendil-works/pi-*` 直接依赖精确锁到 1.11.0。改依赖之前先用 1.10.0 生成带停放审批（普通工具与 Codemode 嵌套调用各一）的数据库夹具，做法沿用现有 `pi-upgrade-recovery.test.ts`。升级后再生成就无法代表旧库。

### D2 路径解析在 core 中镜像上游

在 core 新增一个解析模块，按上游 `path-utils.ts` 实现：write 按原样解析；read/edit 先试原样，不存在时按相同顺序试变体。审批判定、执行前复核、基线哈希和文件锁 key 全部使用它。每种变体都用集成测试比较"审批目标"与"实际读写的文件"，使下次升级时的偏差会让测试失败。

- 备选：从 `dist` 深路径导入。包的 `exports` 不允许。
- 备选：在工具 wrap 里先归一化路径再传给上游。这会改变上游行为，与"按原样读写"的规格冲突。

受保护路径按实际文件匹配。因此名为 `@.env` 的文件不再当作 `.env`，现有断言要改。`job` 的 `cwd` 仍以 `resolveJobCwd` 的结果为准，进入 `canonicalizeTargetPath` 时不再额外归一化。

### D3 `@` 引用

- TUI：内部候选值保留 `@`，条目设 `trigger: "@"`，由 pi-tui 编辑器在插入后去掉，续补时补回。需同时修两处依赖 `@` 的代码：`components/editor.ts` 的目录重开比较，`tui.ts` 的图片路径替换。
- core：`mentionValue` / `replaceMention` 输出纯路径，引号规则对齐上游 `buildCompletionValue`（空白、中日韩标点、`!` 开头、单段根路径）。`mentionAt` 要允许路径内部出现 `@`，否则 `@scope/` 无法续补。
- Web：没有现成的 trigger 机制。记录"已去掉 trigger"的锚点（起点与已插入文字），`mentionAt` 接受该锚点；编辑超出片段、Esc、切换草稿或会话时清除。

备选是继续插入 `@path` 并让工具剥掉它。这与上游按原样读写相反，需要长期维护一层改写。

### D4 Codemode 唤醒后的排队

停放和唤醒由上游完成。neko 只改 limiter 调用：`api.wake` 有值的执行不设排队超时，仍响应停止信号。原因是唤醒时嵌套调用的副作用可能已经发生，此时报"沙箱繁忙"会让模型以为脚本没有执行过。新脚本和重启恢复的脚本维持 60 秒。这一风险是从代码推断的，实现时先写测试复现，再改。

### D5 停止返回排队消息

- core 的 `abort()` 返回撤回项：取上游 `withdrawn`，只保留主会话中经 `queuedUserInput` 识别的用户输入，用 `userInputDraft` 还原文字（技能调用还原为 `/skill:name 参数`），图片只计数。归档、子 agent 停止和关闭流程忽略返回值。
- 本地契约：会话 `abort` 返回 `{ conversationId, items }`。桌面控制 `stopControl` 走另一条路径（`setStopConversationRun` 回调在服务端中止会话），因此回调要返回撤回项，`stopControl` 在控制状态之外一并带回，否则状态条和设置页停止时消息会丢。
- 客户端：复用单条撤回的拼接与图片提示，写回发起停止时那个会话的草稿（Web 的 `drafts`，TUI 的会话文字缓存）。
- 移动端：`chat.abort` 增加可选 `withdrawn` 与 `omitted`。按单条消息载荷上限整条装入，放不下的只计数。
- 应用协议 23 → 24。返回类型从空值变为对象，按既有规则提升版本，不依赖旧客户端能容忍它。

备选：停止前客户端自己逐条撤回。视图里只有有界预览，且与运行存在竞争。备选：把撤回内容放进会话视图广播。其他连接会收到不属于它们的草稿。

进入 `target.abort` 之前已被放入上下文的排队项不在返回里，它们已出现在 transcript。

### D6 Windows 命令走 pi-env 辅助进程

仅 `win32` 用 `DaemonCommandsExecutionEnv` 替换 `workspace-files.ts` 里的 `LocalExecutionEnv`，构造参数相同。命令使用独立的 `Connection`：文件搜索在启动超时或协议不支持时会丢弃自己的连接，共用会连带杀掉运行中的命令。上游连接断开后会在下次请求时自动重建。

连接中断时上游返回 `unknown`。前台命令在错误信息中补充"结果未知"；job 引擎把 `unknown` 结算为 `lost`，新增结束原因 `connection-lost`（core、契约、摘要、Web 文案同步），不再记作 `spawn-error`。`shell_unavailable` 与 `spawn_error` 保持现有处理。

备选是继续依赖 `taskkill /T`。它找不到父进程已退出的后代。

### D7 TUI 文件链接

给 Markdown 主题提供 `resolveLink`，逻辑参照上游 `resolveLinkUrl`，并收紧三点：UNC 与 `//host` 在访问文件系统之前拒绝（Windows 上探测它们会发起网络访问）；`file://` 带主机名时拒绝、本地 `file://` 也要求文件存在；原样找不到时再试百分号解码。基准目录取当前会话视图的工作区，不用启动目录。子 agent 详情和技能预览只处理绝对路径与网络链接。

### D8 Codemode 调用路径

`CodemodeCallView` 增加可选 `path`。结束态取 `details.calls[].subject.path`；运行中上游的 live 槽没有 subject，从 `slot.arguments.path` 取（read/write/edit）。上游只给 write/edit 声明了 `subject`，read 在 neko 的 read wrap 上补声明。长度上限沿用上游的 1024。契约对象本来是开放的，新增可选字段；不回填历史结果。改动索引所用的 `NestedChangesDoc` 保留，它需要 diff 和增删行数，`subject` 代替不了。

### D9 停止与重置不算出错

会话列表状态由运行记录推导。`unanswered` 中原因为 `aborted` 或 `reset` 的记为空闲，其余仍记为出错。运行失败原因本身不变，停止后的"继续"入口照常显示。

### D10 回答末尾说明在前端映射

`Stopped.`、截断和 `Error: …` 沿用现有做法，core 仍下发英文，三端在显示时映射。错误详情保持原文。契约夹具记录 core 的原句，措辞改变时测试失败。

### D11 Web 本地链接打开工作区面板

链接解析放在独立模块，只接受工作区内的目标，复用现有工作区面板的文件与目录定位，不新增网关接口。DOMPurify 会丢掉未知协议的 `href`，所以盘符、带行号的文件名和本地 `file:` 链接先改写成路径写法。`file:` 的路径部分以 `//` 开头时不改写，否则会变成指向该主机的网络链接。

### D12 TUI 草稿用展开后的文本回写

pi-tui 的 `Editor.setText()` 会清空大段粘贴登记，用 `getText()` 回写只会剩下占位符。整体回写一律用 `getExpandedText()`。图片路径替换只改一段文字，在 `BoundedEditor` 增加 `replaceRange`，保证改动前后的粘贴内容都不丢。

### D13 移动端调用路径按预算附带

单页至少保留一个条目，100 条长多字节路径就能超过帧上限。投影先组装不带路径的工具项，再按调用顺序补路径，补到 80 KiB 为止。调用本身不丢弃。

## Risks / Trade-offs

- [不带路径时，极端的全中文参数与错误仍可能使单个工具项接近 128 KB 帧上限] → 升级前已存在，本变更不处理。

- [镜像的路径解析与上游以后分叉] → 审批目标与实际文件的对照测试覆盖每种变体。
- [模型仍按旧习惯给路径加 `@`，读取失败或写出 `@` 目录] → 与上游行为一致；补全已改为插入纯路径。
- [升级前停放、路径解析改变的审批不再能放行] → 预期行为，复核按摘要拒绝。
- [唤醒脚本无超时等待，名额长期被占时一直排队] → 停止可中断；占用名额的脚本本身有运行上限。
- [停止请求返回前断线，撤回内容丢失] → 写入规格，不做持久化暂存。
- [Windows 命令环境来自辅助进程启动时的环境] → neko 只在启动时改 `process.env`，配置的 `shellEnv` 随每次请求传递。
- [Windows 行为无法在开发机验证] → 任务中单列 Windows 验证项，未验证前不宣称通过。
- [远程网关下 TUI 本机没有目标文件] → 链接退化为文字。
- [上游 Windows 辅助进程体积增大] → 打包桌面端时核对产物与签名清单。

## Migration Plan

1. 发布说明提示：升级前备份数据库；路径开头的 `@` 现在按原样处理；本地客户端与网关需一起升级重启。
2. 库按原地打开，无需手动迁移。
3. 回退：恢复升级前的备份并安装旧版本。
