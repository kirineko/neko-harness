## ADDED Requirements

### Requirement: 脚本读取 Bash 输出

脚本调用 Bash 时，系统 SHALL 在完整输出可安全读取时提供最多 1 MiB 的结构化输出，若工具字节上限更大则采用更大值。truncated MUST 反映脚本收到的内容是否省略了输出。模型直接调用和进度显示仍使用原有窗口。

#### Scenario: 超过模型窗口但在脚本预算内

- **WHEN** 同一命令输出 100 KiB 的普通文本且完整输出可读
- **THEN** 默认配置下脚本获得完整文本且 truncated 为 false，模型直接调用仍受 2000 行和 50 KB 的限制

#### Scenario: 超过脚本预算

- **WHEN** 默认配置下完整输出可读且超过 1 MiB
- **THEN** 脚本获得含首尾和省略标记的文本，truncated 为 true

#### Scenario: 仅能安全返回尾部

- **WHEN** 命令成功且保留窗口已截断，但完整输出不可读或包装器已转换输出
- **THEN** 返回安全的保留尾部，truncated 为 true，不泄露转换前的内容，不重新执行命令
