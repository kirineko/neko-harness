# Spec Delta

## ADDED Requirements

### Requirement: 移动端上下文压缩通知

移动端对话记录 SHALL 将已应用的上下文压缩显示为本地化的简短系统提示。

#### Scenario: 实时接收或加载历史

- **WHEN** 移动端收到包含压缩记录的增量更新或历史快照
- **THEN** 每次压缩只显示一条当前语言的系统提示，不显示用户气泡、摘要正文或展开入口
