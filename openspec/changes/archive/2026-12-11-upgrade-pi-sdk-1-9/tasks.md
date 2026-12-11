# Tasks

## 1. 升级依赖与核对运行时范围

- [x] 1.1 将根包与 `packages/{core,gateway,tui,web}/package.json` 中的八个 Pi 包精确锁定为 `1.9.1`。刷新 `pnpm-lock.yaml`，用 `pnpm install --frozen-lockfile` 和依赖树查询验证这八个包统一为 `1.9.1`。
- [x] 1.2 对账新 SDK 的模型目录、主与回退 API Key 环境变量及客户端身份。运行 Core 的 provider、模型能力及模型请求相关测试，验证 Google AI Ultra 不进入内置 API Key 目录、DeepSeek 选项和自定义 provider 仍可用。

## 2. Chord 协议与 Durable 恢复

- [x] 2.1 将 `APPLICATION_PROTOCOL` 更新为 `18`，同步应用协议的版本断言，核对启动与重连路径对 Chord 引用状态的判断。运行 Gateway 协议、并发连接与移动协议测试，验证新版连接、链路 `4` 双向拒连、`ApplicationProtocolError`、健康客户端不受影响和移动 v1 入口。
- [x] 2.2 对齐 `ChatCompactionStatus.retry` 与 Gateway schema 的可选 `from`。用 Core 和 Gateway 测试验证退避期间重连可读到相同的开始与到期时间，TUI/Web 的既有状态渲染通过回归测试。
- [x] 2.3 用 Pi 1.8.0 生成的临时 SQLite fixture 验证原地打开与升级后重启。覆盖生成和压缩的未决退避、历史与应用文档、排队与审批，以及旧记录 `from = at` 和原到期时间。运行恢复测试核对升级后的任务调度，并确认旧运行时对 v4 文档的拒绝及备份回退路径。
- [x] 2.4 运行与补足提示词、扩展热替换、模型切换和压缩有关的既有回归，验证上游增量 `pi.system` 保留当前提示词、会话历史和工具可见性。同步 `AGENTS.md` 的 Pi 版本与协议说明，并在 `docs/dev/releasing.md` 记录下一次发布所需的停服、兼容和数据库备份提示。

## 3. Codemode 与 MCP

- [x] 3.1 在 `mcp-tools.ts` 采用 `ToolRegistration.namespace`，让 Durable 按真实可调用工具回答 `api()`，清理旧的执行时命名空间 wrapper。通过 Core Codemode 和 MCP 测试验证 `api()`、原有查找入口、多个同名短工具、扁平和命名空间成员两种调用，以及脚本侧完整结果。
- [x] 3.2 为无可调用工具的 MCP 服务器保留 Codemode 提示词元数据并接入 `api()` 使用提示。用 MCP 和工具权限回归覆盖未登录到已登录的发现刷新、零服务器、`off` 下的延迟发现与直接暴露、`on`/`only`、子 agent 角色隔离、审批和 Plan 对别名调用的拦截。同步 `AGENTS.md` 的 MCP 与 Codemode 接入说明。
- [x] 3.3 验证 MCP stdio 从上游继承的有界关停。通过本地 launcher fixture 检查禁用服务器、热替换或关闭运行时能在超时边界内完成，覆盖启动器退出且管道仍打开的场景。

## 4. pi-env 与发行产物

- [x] 4.1 在工作区连接重建与关闭路径处理 `Connection.close()` 的异步完成。通过 `workspace-cache` 和文件服务测试验证启动失败可重试、旧连接清理不会关闭新连接，以及关闭后 daemon、搜索和 watcher 都已回收。
- [x] 4.2 在 npm SDK 冒烟里把 daemon 期望版本与根 manifest 的锁版对齐，并等待 daemon 退出。运行 `pnpm build:release` 和 `pnpm test:package`，验证干净安装中的 daemon 版本与能力、Codemode worker 和图片转换。运行桌面暂存测试，并在支持的宿主验证打包后的网关能从内置运行时启动。

## 5. 集成验证

- [x] 5.1 在同一依赖树上依次运行 `pnpm build`、`pnpm check` 和一套完整的 `pnpm test`。记录实际覆盖的平台，并用 `openspec validate upgrade-pi-sdk-1-9 --strict` 核对规格差异。
