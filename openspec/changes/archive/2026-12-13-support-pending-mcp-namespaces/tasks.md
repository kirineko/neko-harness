# Tasks

## 1. 连接状态与扩展刷新

- [x] 1.1 扩展 core 的 MCP 模拟 transport，分别控制连接、工具发现和授权挑战。用空列表到空列表的用例复现状态变化未触发 onToolsChange 的问题。
- [x] 1.2 在 mcp-manager.ts 将影响声明的状态纳入注册签名。验证连接成功、失败、断线、实际重连、禁用和移除的通知，以及过期连接和纯日志更新不重装扩展。
- [x] 1.3 在 mcp-tools.ts 统一映射原生 ToolNamespace.pending，仅 connecting 置位。验证空服务、已有工具的服务和真实 OAuth 登录提示。

## 2. 发现、等待与结算

- [x] 2.1 在 on 和 only 下核对提示词、api() 查询和搜索。证明查询无需等待工具列表即可返回，已就绪服务不受其他服务连接影响。
- [x] 2.2 用真实 Codemode 和可控 MCP 服务验证脚本先调用、工具后注册。覆盖扁平名和成员别名，断言同一脚本收到完整结构化结果且只调用一次。
- [x] 2.3 验证无匹配工具、授权挑战、连接失败与服务移除及时结束等待。核对上游 60 秒边界及注册表刷新不延长等待的行为，验证用户取消或脚本到期后不补发。

## 3. 权限与回归

- [x] 3.1 对延迟解析工具验证审批注册名、风险标注、允许一次与拒绝的调用次数，以及 Plan 对非只读工具的限制。
- [x] 3.2 验证 coder 继承、explore 和 plan 子 agent 隔离、off 模式 tool_search、direct 暴露、零服务和同版本脚本恢复不回归。
- [x] 3.3 更新 AGENTS.md 的 MCP 行为说明，依次运行 pnpm build、pnpm check、pnpm test 和 openspec validate support-pending-mcp-namespaces --strict，记录结果。

## 验证记录

- 2026-12-13 在 macOS arm64 运行 pnpm build、pnpm check、pnpm test 和 OpenSpec 严格校验，全部通过。329 个文件共 2301 项测试，Biome 报 34 条警告。
- 使用内存 MCP transport、真实 Codemode 和 Durable 验证等待与授权。模拟时钟在 30 秒时触发无关注册表更新，60 秒时核实原生超时。未接入真实外部 MCP 服务。
- 交叉审查后复验：首次连接、工具调用与工具列表刷新统一处理 OAuth 授权失败，移除工具投影中的 oauthSupported，保留设置快照的 oauth.supported。新增刷新 401 和单 worker 忙碌后取消释放用例，直接核对首次等待与 30 秒刷新后的 state.until 均为起点加 60 秒。重新执行构建、检查和全量测试，329 个文件共 2303 项通过，Biome 警告数仍为 34。
