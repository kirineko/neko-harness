# Proposal

## Why

Pi 1.10.0 修复了 Qwen Token Plan 的思考强度映射，更新了 OpenAI 模型目录，并优化了长对话和非 ASCII 文本的终端渲染。此次升级还会改变持久工具任务的格式，需要在用户打开旧会话前验证待审批任务和嵌套调用的恢复行为。

## What Changes

- 将根包及各 workspace 声明的八个 Pi 生态依赖从 1.9.1 统一精确锁定到 npm 1.10.0，同步锁文件。
- 沿用 Durable 的 `pi.tool` v4 到 v5 迁移，保证普通工具和同版本脚本的停放调用仍等待原决定。Codemode 模块由 v2 升为 v3，跨版本脚本按上游规则报错结束并取消关联审批，已完成的副作用不重复执行。**BREAKING** 回退到 1.9.1 时使用升级前的数据库备份，不承诺旧运行时能打开已写入 v5 任务的库。
- 采用 1.10.0 内置模型能力和价格数据，核对 GPT-6.3 Astra 与 Qwen Token Plan，并保持现有 provider 准入范围。
- 验证 TUI、工作区文件搜索、工具权限和发行产物。使用 Extension.namespaces 替换空服务包装，连接等待另行提案。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-runtime` 覆盖 1.9.1 任务恢复、回退和 1.10.0 内置工具基线。
- `model-providers` 将内置目录与思考能力基线更新到 1.10.0。

## Impact

涉及根包、core、gateway、tui、web 的依赖声明、pnpm 锁文件、恢复测试夹具、发布验证和升级说明。沿用现有网关与移动协议，不引入新的配置项或服务。
