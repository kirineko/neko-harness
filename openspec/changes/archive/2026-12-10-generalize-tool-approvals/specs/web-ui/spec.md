# Spec Delta

## MODIFIED Requirements

### Requirement: Web 子 agent 命令审批
Web SHALL 在输入区正上方统一展示当前主会话与子 agent（含 Codemode 嵌套调用）的全部未决工具审批，并在委派卡、子任务入口与会话侧栏显示待审批提示与数量。审批卡片 SHALL 标明来源、工具名、风险警示及完整操作预览（Bash/Job 命令与目录超时、Edit diff、Write 内容预览、MCP 参数 JSON），提供允许本次、本会话允许同类（含规则预览）、永久允许同类与拒绝（可选附原因）操作；高危调用 MUST 隐藏宽泛记住按钮。决定后移除审批卡，并提示因级联规则自动放行的其余条数。请求到来不得抢焦点或反复打开用户关闭的侧栏，关闭详情不决定审批；卡片 SHALL 使用主题 token 并保持键盘、辅助技术与多宽度响应可达。

#### Scenario: 侧栏关闭时到来
- **WHEN** 主会话或子 agent 发起 `bash`、`edit`、`write`、`job start` 或 MCP 审批而侧栏关闭
- **THEN** 输入区上方直接展示对应类型预览与操作按钮，草稿、附件与滚动位置保持不变

#### Scenario: 移动端与长命令
- **WHEN** 用户在 375、768、1440、1920 像素宽度查看多行命令、diff 或高危审批（如 `.env` 修改或 `git push --force`）
- **THEN** 详情可完整滚动阅读、高危条目隐藏宽泛记住按钮且支持拒绝附言，无页面横向溢出，不隐式授权

#### Scenario: 竞争与重连
- **WHEN** 用户点击「本会话允许同类」放行同批多条匹配待批，或另一端已处理、浏览器断线重连
- **THEN** 同批匹配的其余待批卡片一并移除并提示已自动放行数量；已结算请求不再显示可生效按钮

## ADDED Requirements

### Requirement: Web 会话权限档位切换与 /permission 命令
Web SHALL 在输入区工具栏提供当前会话权限档位切换胶囊（显示 `yolo`、`auto-edit` 或 `ask`，默认 `yolo` 低调呈现），点击可随时切换三档、查看或清除本会话临时允许规则并跳转权限设置页。输入区 SHALL 支持完整斜杠命令 `/permission`（不提供 `/perm` 简写）：`/permission ask|auto-edit|yolo` 即时切换当前会话档位，`/permission` 无参打开档位浮层或权限设置。

#### Scenario: 随时切档与会话临时规则管理
- **WHEN** 用户在运行中点击档位胶囊把当前会话从 `auto-edit` 改为 `ask`，或点击「清除」本会话临时规则
- **THEN** 胶囊状态立即更新并同步到其他已连接前端，后续调用按新档位与空临时规则求值

#### Scenario: 通过 /permission 命令切档
- **WHEN** 用户在输入区提交 `/permission auto-edit`
- **THEN** 命令不作为聊天消息发送给模型，当前会话档位切换为 `auto-edit` 且输入草稿清空

### Requirement: Web 权限设置页
Web 设置菜单 SHALL 在「MCP」与「网络」之间新增「权限」栏目（`/settings/permissions`），提供全局新会话默认档位（`yolo` / `auto-edit` / `ask`）、显式拒绝规则（`deny`，醒目提示全档位含 `yolo` 强制生效，含常用高危一键模板）、永久允许规则（`allow`）的增删与语法校验，以及恢复默认操作。界面 SHALL 支持中英双语且保留受保护术语（`/permission`、`yolo` 等）。

#### Scenario: 配置 deny 与 allow 规则
- **WHEN** 用户在 `/settings/permissions` 添加 `bash(git push --force *)` 到拒绝规则并删除一条永久允许规则
- **THEN** 规则校验通过后立即持久化并在多端同步显示；输入非法规则时就地显示错误且不破坏既有列表

#### Scenario: 后台会话待审批提醒
- **WHEN** 非当前打开的会话存在未决工具审批
- **THEN** 左侧会话列表该会话条目显示待审批徽标，审批结算后自动消失
