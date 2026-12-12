# Spec Delta

## MODIFIED Requirements

### Requirement: 内容搜索工具

系统 SHALL 提供只读文本搜索，支持字面字符串、RE2 正则、大小写选项、搜索目录和文件筛选，返回文件路径、行号与有界上下文。搜索文本 SHALL 以必填参数 `query` 提供，与文件发现工具的 `query` 同名；旧名 `pattern` MUST NOT 再被接受。`regex` 缺省为 `false`，此时 `query` SHALL 保持字面语义；为 `true` 时 SHALL 使用 RE2 逐行匹配。`filePattern` SHALL 保持字面路径子串语义，`glob` SHALL 使用与文件发现一致的规则且与 `filePattern` 互斥。工具 MUST NOT 接受任意 shell 命令，也 MUST NOT 在不支持的正则语法上回退到 JavaScript `RegExp`。二进制及超出处理限制的文件 SHALL 跳过并报告不完整性，不伪装为完整无匹配。

#### Scenario: 搜索到读取闭环
- **WHEN** explore 搜索一个函数名并读取命中文件附近内容
- **THEN** 搜索返回有效路径及准确行号，原生读取工具能够据此读取证据

#### Scenario: 复杂输入
- **WHEN** 搜索文本含引号、反引号、美元符号或 shell 元字符，且未启用 `regex`
- **THEN** 按字面文本搜索，不执行命令或写入文件

#### Scenario: 正则与大小写
- **WHEN** 调用方启用 `regex` 并使用 alternation、字符类或行锚点，或关闭大小写敏感
- **THEN** 工具按 RE2 逐行匹配并返回准确行号与上下文；默认大小写敏感行为保持不变

#### Scenario: 不支持或非法正则
- **WHEN** RE2 无法编译表达式，或表达式使用其不支持的正则特性
- **THEN** 工具在扫描文件前返回明确错误，不回退到 JavaScript `RegExp`，也不产生部分匹配结果

#### Scenario: 内容 glob 筛选
- **WHEN** 调用方用 `*.ts` 或 `src/**/*.ts` 筛选正文搜索，或同时提供 `filePattern` 与 `glob`
- **THEN** 前者仅读取匹配文件，后者在扫描前返回明确参数错误；只提供 `filePattern` 时仍按字面子串筛选

#### Scenario: 以 query 提供搜索文本
- **WHEN** 调用方以 `query` 提供搜索文本，并按需附带 `regex`、`path`、`filePattern`、`glob`、`caseSensitive`、`contextLines`、`limit`
- **THEN** 工具按该文本搜索，匹配语义、结果格式与完整性标记和此前以 `pattern` 提供时一致

#### Scenario: 旧参数名 pattern 被拒绝
- **WHEN** 调用方只提供 `pattern` 而未提供 `query`
- **THEN** 工具在扫描文件前以缺少必填参数 `query` 的明确错误拒绝调用，不静默搜索，也不返回「无匹配」的结果
