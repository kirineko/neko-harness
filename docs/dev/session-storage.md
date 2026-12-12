# 会话存储维护

Pi Durable 1.9.1 的公开存储接口没有整会话删除操作。维护只支持默认无前缀的 SQLite schema v3。版本、表、列或触发器与预期不符时停止维护。升级依赖须复查迁移、记录编码、文档种类和初始化流程，在临时库执行 `pnpm test packages/core/test/session-storage.test.ts`。

- `conversations.record.parent` 指向分叉来源与锚点，`owner_conversation_id`、`owner_task_id` 指向子代理的委派方。两类关系分别检查，不能仅根据普通会话列表判断。
- `entries`、`tasks`、`submissions` 按 conversation_id 归属。文档按 scope_kind 和 owner_id 区分 session、conversation 和 task，document_revisions 通过 document_id 依附文档。修订可能是增量，不能将最后一行当作完整值。
- `record_ids` 登记各记录类型，`durable_metadata` 维护 next_id 和 next_seq。不得回退计数器。保留根 ID 1、全局设置和目录文档。全局子代理槽位使用 session 作用域。
- 写维护须先阻止新请求、排空任务并关闭运行时，再在独占维护期间复核 schema 和引用。删除使用一个事务，压缩独立执行。重开失败时应报告提交状态，禁止自动重试删除。勿直接操作正在使用的库。

## 统计抽测

Node 24.15.0，临时 SQLite 库 33 个主会话，将每份文档记录以合法尾随空白扩充 256 KiB，主文件 70,062,080 字节。8 个并发刷新共用 1 次扫描，耗时 12.5 ms，同期本地 WebSocket 模型列表请求 3.0 ms。每 2 ms 采样的进程 RSS 峰值增量约 9.8 MiB。仅为单次文件体积压力抽测，不代表大量会话或长时间写入时的延迟上界。

## 网关和根会话

本地可选契约 `neko.storage` 只在访问管理页面时取得。明细每项带 `forks`（直接分叉数，含归档和其他工作区的分叉），Web 据此在列表中标出“受分叉保护”；它只是提示，传递依赖和能否删除仍以预览按完整依赖图的判定为准。每页 50 条（Web 每页只显示 10 个，同一 50 条块内翻页不再请求），预览绑定当前连接和数据库序号，有效期两分钟。确认后先排空调用，忙碌时拒绝，关闭运行时后再次核验，完成后重建服务并断开旧连接。重开失败需要核对是否已经提交。删除不执行压缩。

删除根历史时保留 ID 1 的全局设置，内部归档标记 purged 阻止恢复，replacement 指向新的默认会话。通过 runtime.root、runtime.conversation 和默认提交使用新会话，禁止把保留 ID 当作默认会话 ID。未使用的替代会话在列表中隐藏。恢复旧数据需要停机恢复事先备份。
