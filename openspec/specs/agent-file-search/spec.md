# agent-file-search Specification

## Purpose

为主 agent 和内置子 agent 提供统一的只读文件发现与文本内容搜索，使模型无需任意 shell 就能从未知文件位置定位代码与证据，并获得有界、可取消且错误语义明确的结果。

## Requirements

### Requirement: 文件发现工具

系统 SHALL 提供模型可调用的文件发现工具，支持目录、字面名称匹配、单个包含型 glob 和有界结果，返回可直接读取的路径及文件类型。`query` SHALL 保持字面路径子串语义；`glob` SHALL 与 `query` 互斥。glob 不含 `/` 时 SHALL 匹配任意深度的 basename，含 `/` 时 SHALL 相对搜索根目录锚定，统一使用 `/` 分隔并规范化开头的 `./`。相对输入 SHALL 根据实际调用会话的工作目录解析，默认遵循工作区忽略规则，不依赖用户另装 fd。枚举 SHALL 沿用 Pi 跳过不可读目录项的语义，并在结果中明确说明；完整仅指原生枚举返回的范围。主 agent 和具备该工具的子 agent SHALL 使用相同接口。

#### Scenario: 不同工作区调用
- **WHEN** gateway 启动目录与子 agent 工作目录不同，子 agent 查询文件
- **THEN** 查询使用子 agent 工作目录，返回可直接传给读取工具的路径

#### Scenario: 平台和忽略规则
- **WHEN** 工作区包含带空格、中文、嵌套路径或被忽略目录，运行于 Windows/macOS/Linux
- **THEN** 有效文件均可定位，返回路径分隔符统一且忽略规则一致，不要求额外安装 fd

#### Scenario: basename 与相对路径 glob
- **WHEN** 调用方分别使用 `*.ts`、`src/**/*.ts` 或 `./src/*.{ts,tsx}` 查询
- **THEN** 第一种匹配任意深度的 TypeScript basename，后两种仅匹配搜索根目录下的对应相对路径，支持 brace 候选且结果包含路径与类型

#### Scenario: glob 与既有筛选互斥
- **WHEN** 调用方同时提供 `query` 和 `glob`
- **THEN** 工具在枚举前返回明确参数错误，不执行搜索；只提供 `query` 时仍按既有字面子串匹配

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

### Requirement: 搜索资源与错误反馈

文件发现与内容搜索 SHALL 限制扫描量、单文件字节数、结果条数、输出字节数及执行时间，支持调用取消。正则匹配 SHALL 使用线性时间引擎，glob 与正则的长度、展开和递归复杂度 SHALL 有界；超限时 MUST 明确报错而不是静默丢弃匹配或宣称搜索完整。结果 SHALL 区分完整无匹配、部分结果、读取失败和超时；截断 SHALL 明示并指导缩小目录或条件。查询 MUST NOT 修改被搜索文件。

#### Scenario: 截断与无匹配
- **WHEN** 扫描预算耗尽且尚无命中，或结果超过输出限制
- **THEN** 返回不完整或截断标记，而非完整无匹配或静默丢弃

#### Scenario: 停止与失败
- **WHEN** 调用取消、目录消失、权限不足或搜索超时
- **THEN** 及时释放查询资源，给出准确结果状态，不阻止其他会话继续运行

#### Scenario: 病态正则与复杂 glob
- **WHEN** 表达式包含可导致原生回溯引擎灾难性回溯的结构，或 glob 的长度、brace 展开、globstar 递归超过限制
- **THEN** 正则仍在线性时间预算内完成匹配；复杂 glob 在扫描前被拒绝并返回可理解的资源限制错误，不产生虚假的完整结果
