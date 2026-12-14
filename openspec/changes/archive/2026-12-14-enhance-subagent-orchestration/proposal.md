# Proposal

## Why

ROADMAP 第 10 项希望主智能体能在委派后继续工作。当前主工具等待整轮结算，同目录 Coder 串行且无法启动 job。即使前后端修改互不重叠，用户也只能等待。模型和工具策略固定，用户无法在 Web 管理团队共享的角色与个人偏好。

## What Changes

- 新增后台创建与接续、按轮等待和取回报告、停止、补充指令与阶段回报。保留旧调用的前台语义。
- 允许多个 Coder 共享目录并行，提供可配置配额和内置文件工具的冲突检测。Worktree 隔离与合并留给第 8 项。
- 允许 Coder 使用受审批的 job，明确退出、移交、取消及恢复时的责任。
- 在 Web 设置增加子智能体专页，管理全局策略、内置角色、用户和项目角色。会话侧栏负责运行中任务。禁止递归委派及子智能体间直接通信。

## Capabilities

### New Capabilities

- `subagent-profiles` 管理角色来源、信任、模型与工具边界及配置快照。

### Modified Capabilities

- `subagents` 支持后台生命周期、通信、共享工作区并发和角色解析。
- `background-jobs` 支持 Coder 轮次所属进程和报告路由。
- `tool-approvals` 按父会话策略审批 Coder 的 job。
- `prompt-context` 公开可用角色描述和协作规则。
- `session-gateway` 同步设置与按轮控制操作。
- `web-ui` 提供独立设置页与会话内协作入口。

## Impact

涉及 Core 持久任务、配置、提示词、文件工具与权限，Gateway 协议和 Web。TUI、桌面及移动端兼容新增字段与角色展示，同步中英文、协议夹具和开发文档。沿用锁定的 Pi 版本，保留历史轮次、分叉只读边界及用量统计。
