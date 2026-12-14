# Spec Delta

## MODIFIED Requirements

### Requirement: Web 技能命令菜单

Web composer SHALL 在输入 `/`、`/skill`、`/skill:` 前缀，或以 `/` 加技能裸名、缩写、子序列及描述关键词搜索时，于命令菜单中列出当前会话匹配的技能；条目 SHALL 显示名称、单行截断的简述与来源级别标记，内置级技能 MUST 显示可辨识的「内置」标记；不展示完整描述全文。选中后填入 `/skill:<name> `；提交时 MUST 原样发送，展开由 core 完成。

#### Scenario: 菜单列出技能

- **WHEN** 用户在输入框键入 `/skill` 或 `/skill:`
- **THEN** 菜单列出当前会话的技能条目，每条为名称加一行截断简述

#### Scenario: 内置技能标记

- **WHEN** 菜单中包含内置级技能
- **THEN** 该条目显示「内置」标记，与用户级/项目级技能可区分

#### Scenario: 选中填入

- **WHEN** 用户通过方向键、鼠标、Enter 或 Tab 选中某技能条目
- **THEN** 输入框变为 `/skill:<name> `，等待参数输入

#### Scenario: 原样提交

- **WHEN** 用户提交 `/skill:pdf 参数`
- **THEN** 原文发送给 gateway，不在客户端展开

#### Scenario: 加载与连接恢复

- **WHEN** 技能列表正在加载、加载失败、没有匹配项，或会话连接恢复
- **THEN** 菜单显示对应反馈而非消失；连接就绪或重新打开菜单后重新查询，旧会话响应不覆盖新会话

#### Scenario: 空工作区

- **WHEN** 当前工作区尚未建立会话且用户查询技能
- **THEN** 菜单提示先新建会话，不伪造空技能列表

#### Scenario: 裸名与缩写直达技能

- **WHEN** 当前会话存在技能 `openspec-explore`，用户输入 `/explore`、`/oe` 或 `/skill:exp`
- **THEN** 菜单命中 `/skill:openspec-explore` 并按相关度排在前列，选中后填入 `/skill:openspec-explore `

## ADDED Requirements

### Requirement: Web 斜杠命令模糊搜索与排序

Web 斜杠命令菜单 SHALL 对内置命令、技能裸名、完整 `/skill:` 名称及 `/permission` 档位参数执行大小写不敏感的多信号模糊匹配，并按「裸名精确 > 裸名前缀 > 词边界与连续子串 > 子序列模糊 > 完整名称 > 描述连续子串」排序；描述匹配 MUST 仅匹配连续子串且对纯 ASCII 查询要求至少 2 个字符（CJK 至少 1 个字符）。补全搜索 MUST NOT 放宽提交时的精确命令解析规则。

#### Scenario: 大小写不敏感与子序列模糊命中

- **WHEN** 用户输入 `/CMPT` 或 `/permission edit`
- **THEN** 菜单分别命中 `/compact` 与 `/permission auto-edit`；直接提交未补全的 `/perm ask` 仍按既有规则处理而非当作有效简写

#### Scenario: 中英文描述兜底且防单字母噪音

- **WHEN** 用户在中文界面输入 `/压缩` 或 `/权限`
- **THEN** 菜单通过描述子串命中 `/compact` 或 `/permission`；用户输入单字母 `/a` 时 MUST NOT 仅因英文描述含字母 `a` 而召回无关技能

#### Scenario: 命名空间限定搜索

- **WHEN** 用户输入 `/skill:oe`
- **THEN** 菜单仅在技能集合中按裸名匹配并排序，不混入非技能内置命令

### Requirement: Web 斜杠命令命中高亮与视图分组

Web 斜杠命令弹层 SHALL 使用主题语义 token 高亮命中字符（兼容亮色、樱花与暗色主题对比度）。空查询浏览态 SHALL 按「最近使用（如有，最多 3 项）/ 命令 / 技能」分组展示，分组标题不参与选项聚焦；输入搜索词后 SHALL 切换为平铺的相关性排序列表，且样式与 `@` 文件补全弹层保持统一。

#### Scenario: 搜索高亮与平铺排序

- **WHEN** 用户输入 `/oe` 命中 `/skill:openspec-explore`
- **THEN** 弹层以平铺相关性列表展示结果，并高亮 `o`、`e` 等命中字符，在全部主题下保持清晰对比度且无横向溢出

#### Scenario: 空查询分组展示

- **WHEN** 用户输入 `/` 且本地存在最近使用记录、当前会话包含内置命令与技能
- **THEN** 弹层依次展示「最近使用」「命令」「技能」分组，方向键导航直接落在实际候选项上，不选中分组标题

### Requirement: Web 斜杠命令光标替换与工具栏搜索

Web 斜杠命令触发与替换 SHALL 感知输入框光标位置：只要光标位于行首（允许前导空白）命令段或 `/permission` 单参数段内即可展开补全，确认时 MUST 仅替换该片段并保留后续参数及撤销栈。通过工具栏命令按钮手动展开菜单时，弹层 SHALL 提供自动聚焦的内嵌搜索框，无需先输入 `/` 即可筛选，选中后在已有草稿前安全前置插入或替换前导命令而不清空正文。

#### Scenario: 保留参数的光标局部替换

- **WHEN** 输入框内容为 `/skill:alpha 请总结变更`，用户将光标移至 `/skill:alpha` 末尾并改为 `/skill:b` 后确认 `/skill:beta`
- **THEN** 输入框更新为 `/skill:beta 请总结变更`，后续正文保留且不产生多余空格

#### Scenario: 工具栏按钮搜索并前置插入

- **WHEN** 输入框已有文本 `帮我整理会议纪要`，用户点击工具栏命令按钮并在弹层内嵌搜索框中输入 `pdf` 后确认 `/skill:pdf`
- **THEN** 输入框变为 `/skill:pdf 帮我整理会议纪要` 并恢复输入框焦点，原有正文不被覆盖

### Requirement: Web 斜杠命令键盘跳转与终态直达

Web 斜杠命令菜单打开时，`ArrowUp` / `ArrowDown` SHALL 支持首尾循环，`PageUp` / `PageDown`（及 `Ctrl+N` / `Ctrl+P`）SHALL 支持快速翻页跳转，且 MUST NOT 劫持输入框的 `Home` / `End` 光标移动。`Tab` MUST 始终只将候选补全到输入框；`Enter` 或点击对无需后续参数的终态命令（`/plan` 与 `/permission ask|auto-edit|yolo`）SHALL 直接执行，对 `/compact` 与 `/skill:<name>` SHALL 补全并留尾随空格，对 `/permission` SHALL 补全并继续展开三档子菜单。

#### Scenario: 列表循环与翻页跳转

- **WHEN** 命令菜单打开且当前选中第 1 项，用户按 `ArrowUp` 或在长列表中按 `PageDown`
- **THEN** `ArrowUp` 循环跳转至最后一项，`PageDown` 向下跳转一页并自动滚动使选中项可见；按 `Home`/`End` 仍移动输入框光标

#### Scenario: Enter 终态直达与 Tab 仅补全

- **WHEN** 用户在命令菜单高亮 `/plan` 或 `/permission auto-edit`
- **THEN** 按 `Enter` 或点击立即触发对应切换并按既有规则处理结果与草稿；按 `Tab` 仅将完整命令填入输入框而不执行

### Requirement: Web 斜杠命令技能静默刷新与输入法兼容

Web SHALL 按会话对技能列表采用缓存优先并后台静默刷新策略：会话就绪后可预热技能，每次展开命令菜单仍静默查询最新技能以反映磁盘变更，期间 MUST NOT 清空既有列表导致闪烁；刷新返回时若当前高亮项仍存在 SHALL 保持高亮位置稳定；首次加载尚未完成且输入框为命令查询时 MUST 避免抢按 `Enter` 将未补全命令误发为普通消息。中文等输入法组字期间 SHALL 保持命令菜单可见，仅抑制候选选择与提交按键，组字结束后立即更新过滤结果。

#### Scenario: 静默刷新不闪烁且保持选中

- **WHEN** 用户关闭并再次输入 `/` 打开命令菜单，且磁盘已新增一个技能
- **THEN** 菜单立即展示缓存技能无空白闪烁，后台刷新完成后新技能平滑出现，用户当前高亮项不意外跳回首项

#### Scenario: 中文输入法组字搜索不闪烁关闭

- **WHEN** 用户输入 `/` 后使用拼音输入法输入 `压缩`
- **THEN** 组字期间菜单保持开启且不误选候选或发送消息，确认文字 `压缩` 后立即筛选出 `/compact`

### Requirement: Web 斜杠命令最近使用记录

Web SHALL 在浏览器本地存储（`neko.commandHistory`）中记录近期使用或选中的命令与技能标识（仅保存命令/技能 key，MUST NOT 保存参数或聊天内容，容量有上限，存储不可用时静默降级）。该记录 SHALL 用于空查询时置顶展示最近使用项，并在搜索结果中作为同级排序的柔和加权因子，不得压过更高等级的精确或前缀匹配。

#### Scenario: 常用技能在模糊搜索中优先

- **WHEN** 用户近期使用过 `/skill:openspec-explore`，随后输入 `/open`
- **THEN** 在前缀匹配集合中 `/skill:openspec-explore` 排在未使用过的同前缀技能之前；若用户输入精确名 `/plan`，`/plan` 仍排在首位

#### Scenario: 本地存储隐私与降级

- **WHEN** 用户执行 `/compact 只保留关键结论` 或浏览器禁用本地存储
- **THEN** 本地存储仅记录 `compact` 标识而不包含 `只保留关键结论`；存储不可用时命令菜单与搜索照常工作不报错
