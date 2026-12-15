# Spec Delta

## ADDED Requirements

### Requirement: 压缩摘要作为系统内容导出

三种格式 SHALL 按提交顺序保留压缩系统项与可用摘要，不受是否包含 thinking 的选项影响。导出 MUST NOT 将压缩记录标记为用户发言或重新添加模型提示包装。

#### Scenario: 导出多条压缩记录

- **WHEN** 导出含多次已应用压缩的会话
- **THEN** Markdown 在各系统提示下保留对应正文，HTML 默认折叠并安全渲染正文，JSON 系统项的 compactionSummary 逐字符保留摘要

#### Scenario: 无摘要的历史记录

- **WHEN** 压缩记录只有系统提示
- **THEN** 三种格式仅保留提示，不输出空折叠区或额外摘要字段
