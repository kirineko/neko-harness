# Design

## Context

见 [proposal.md](proposal.md)。根包与 Core、Gateway、TUI、Web 共用八个精确锁版的 Pi 包。上轮升级采用 Chord 链路协议 `4`，当前应用协议为 `17`。Core 以 Durable 的 SQLite 存储和 `pi.live` 为权威，投影已有压缩重试状态。MCP 把所有服务器安装在同一个可热替换扩展 `neko-mcp`，通过 `wrapSection` 和 `wrapTool` 向 Codemode 提供虚拟命名空间。

## Goals / Non-Goals

**Goals**

- 使用上游已发布的协议、持久化迁移和工具发现机制，保持旧数据和已配置工具可用。
- 用两代客户端、数据库副本及打包产物验证兼容边界。

**Non-Goals**

- 文件模糊补全索引、模型排名界面、OAuth 模型服务和重试进度界面各有独立的产品范围。
- 上游 `v1.9.1` 之后的变更留给下一次正式版本对齐。

## Decisions

### D1. 精确锁定 npm `1.9.1`

在根包和四个 workspace manifest 一次性升级 `chord`、`pi-ai`、`pi-codemode`、`pi-durable`、`pi-env`、`pi-mcp`、`pi-schema`、`pi-tui`，以 `pnpm install` 刷新锁文件。源码对照使用标记为 `v1.9.1` 的 `85d8aa110`，类型和运行时以 npm 产物为准。分包升级会在绑定同版本 Chord 的依赖树里形成两个版本，给类型、打包和握手带来额外组合。

Google AI Ultra 需要应用专用 OAuth 客户端。`provider-settings.test.ts` 继续以 `builtinProviders()` 中符合纯 API Key 条件的集合及 `checkAuth()` 为真相，另用现有模型能力与请求身份测试核对 DeepSeek 和 Pi 的版本标识。

### D2. 同步发布 Chord 链路和应用协议

由 Chord 5 执行原生握手。在 Core 的 `application-version.ts` 将 `APPLICATION_PROTOCOL` 设为 `18`，使网关应用信息、客户端比较和启动提示对齐。只依赖链路层拒连会让独立的应用协议检查无法表达这次兼容变化。沿用现有 `ApplicationProtocolError` 映射，验证旧 Chord 4 的客户端和网关双向失败、健康连接继续工作。检查 Chord 缓存已结束引用的最后状态是否被启动和重连路径当作仍然在线，只有存在此类读取时才加上引用状态判定。移动 HTTPS/WSS JSON-RPC 继续经独立 v1 入口访问。

### D3. 由 Durable 迁移活动会话文档

上游 `pi.live` v4 同时覆盖生成和压缩退避，缺失的 `from` 由 Durable 根据已有的 `at` 补齐。继续走现有 SQLite 打开路径。自行重写 `pi.live` 会重复上游迁移，并使并发提交和故障恢复更难验证。利用 1.8 生成的临时 SQLite fixture，分别覆盖未到期生成和压缩重试，检查状态、历史、排队及待审批项在升级和重启后保留，且任务继续按照原调度时间运行。

`projection.ts` 保留正在生成的重试状态和已存在的压缩投影。对 `ChatCompactionStatus.retry` 和 Gateway schema 增加可选 `from`，沿用 `at` 与 `error`。已有 TUI/Web 状态继续显示正在重试，旧文档迁移与新重试均可从协议观察时间。提示词和工具声明变化使用上游增量 `pi.system`，通过模型切换、扩展变更与压缩后对话测试确认提示词快照和历史投影。

### D4. 保留 MCP 扩展身份，注册原生工具命名空间

在 `mcp-tools.ts` 生成每个服务器的 `ToolNamespace`，由其 `ToolRegistration.namespace` 交给 Durable。现有单一 `neko-mcp` 扩展身份继续支撑热替换、子 agent 角色隔离与 Plan 对账。让 Durable 从实际 `agent.callable` 组装 `api()` 的目录，去掉执行时为分组而替换 `api.agent` 的 wrapper。保留声明所需的空命名空间元数据，仅在渲染时补足暂无可调用工具的启用服务器及登录指引。将每个服务器拆成独立持久扩展会扩大热加载、会话对账和角色筛选的改动面。

保留规范化的工具名、`structuredOutputSchema`、模型侧截断策略、权限批准回调及只读保护。脚本使用 Durable 的默认内联预算与查找函数，`api()` 返回当前可调用目录。给多服务器同名和命名空间成员调用加回归用例，通过既有嵌套调用与权限引擎验证 canonical 工具身份。新增接口采用上游实现，既有 `searchTools()` 和 `describeNamespace()` 脚本照常运行。

### D5. 在关停边界等待传输结束并校验发布包

`workspace-files.ts` 的启动失败、重置与 `close()` 路径都持有 daemon connection。连接需要重建时，先从共享状态取下并捕获该旧实例，取消其工作并追踪新版 `Connection.close()`，避免迟到清理关闭后来创建的连接。管理器关闭时等待进行中的搜索、watcher 与 daemon 清理，沿用既有并发和超时约束。MCP stdio 采用上游 `1.9.1` 的关闭期限和进程清理，由本地 fixture 验证启动器提前退出时 `runtime.close()` 能完成。

打包冒烟中的 daemon 版本期望与根 manifest 的精确版本统一，从打包结果验证版本、已有 `listFiles`/`fsyncdir` 能力和退出。继续检查桌面暂存及干净 npm 安装中的平台 daemon、Codemode worker、`pi-images` WASM 和图片 worker，确保无源码目录也能运行。

## Risks / Trade-offs

- **旧网关仍在运行**。升级发布说明提示先让当前工作结束，停止旧网关，再重新打开升级后的客户端。握手失败沿用有界错误路径。
- **`pi.live` v4 无法由 Pi 1.8 反向读取**。在停服时制作升级前备份，回退使用备份，备份之后的数据继续保留在升级过的库中。
- **命名空间缺少工具时上游无法从工具推导元数据**。在 Codemode 提示词回归中覆盖未登录服务器及热加载后的真实工具，验证角色和权限边界。
- **运行时依赖在本地源码可用而在产物缺失**。同时验证 npm 安装后的实际 daemon 启动、图片转换与沙箱执行，并检查桌面暂存布局。

## Migration Plan

1. 对齐依赖和锁文件，完成 Core、Gateway 和打包适配后运行回归测试。数据库验证只使用临时副本。
2. 发布说明列出协议变化和数据回退边界。运行中的用户先停止旧网关、备份数据，再更新并启动网关、TUI 或 Web。
3. 如需回退，停止新版运行时，保留已升级数据库，恢复升级前的备份后启动旧版。旧版客户端与旧版网关配套使用。
