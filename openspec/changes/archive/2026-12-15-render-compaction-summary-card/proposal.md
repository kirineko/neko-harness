# Proposal

## Why

Pi 用用户角色向模型传递压缩摘要，当前投影把它当成用户输入，导致原始提示和长摘要占满对话区，还可能进入输入历史。用户需要知道压缩发生的位置，并能按需查看摘要。

## What Changes

- 将已提交的压缩条目投影为系统事件，统一处理实时更新和历史回放，不改变模型上下文。
- Web 与桌面端默认折叠摘要卡片，展开后可阅读 Markdown 和复制正文。
- TUI 和移动端只显示本地化的压缩提示；无可用摘要时 Web 也只显示提示。
- 三种会话导出均保留可用的压缩摘要，不再将其标记为用户输入。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `session-gateway`: 区分压缩事件与用户输入，为系统项提供可选摘要。
- `web-ui`: 在 Web 和桌面共享的对话区展示折叠卡片。
- `terminal-ui`: 在终端展示简短的压缩通知。
- `mobile-ui`: 在移动端展示简短的压缩通知。
- `conversation-export`: 在系统项中保留压缩摘要，HTML 默认折叠。

## Impact

涉及 Core 会话投影与导出、网关视图传输、各端展示和中英文文案。复用现有系统消息与 Markdown 能力，不新增依赖、不迁移数据库、不修改 Pi 或原生压缩策略。
