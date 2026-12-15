# Spec Delta

## ADDED Requirements

### Requirement: 终端上下文压缩通知

终端对话记录 SHALL 将已应用的上下文压缩显示为本地化的简短系统提示。

#### Scenario: 终端收到压缩记录

- **WHEN** 终端收到或回放含压缩事件的会话
- **THEN** 每次压缩只显示一条当前语言的提示，不显示摘要正文、模型包装或展开入口
