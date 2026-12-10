# Spec Delta

## MODIFIED Requirements

### Requirement: TUI 子 agent 命令审批
TUI SHALL 在状态栏与子任务列表统一显示当前主会话及子 agent（含 Codemode 嵌套调用）的待审批提示与数量，并在输入框上方 `ApprovalDock` 展示来源、工具名、高危警示与完整操作预览（Bash/Job 命令及目录超时、Edit diff、Write 预览或 MCP 参数）。审批选项 SHALL 支持「允许本次 / 本会话允许同类（预览规则）/ 永久允许同类 / 拒绝」，高危调用不显示宽泛记住项；支持上下选择、`Enter` 确认、数字键 `1`–`4` 快捷选择、`R` 键输入可选拒绝理由、`[` / `]` 切换多条待批及滚轮/`PgUp`/`PgDn` 滚动长内容。关闭详情、`Esc` 与未定义普通字母 MUST NOT 隐式授权；决定后移除审批区，级联放行的匹配待批同步清除。新增操作 SHALL 纳入 `/help`。

#### Scenario: 主视图进入审批
- **WHEN** 主会话或子 agent 等待审批而用户在主视图编辑草稿，用户按 `2` 或上下选择「本会话允许同类」
- **THEN** 输入区上方自动展示并聚焦审批区，确认后写入会话临时规则并级联放行同批匹配待批，原草稿与附件保留

#### Scenario: 窄屏长命令
- **WHEN** 在 60x16 或 80x24 终端查看多行命令、diff 或高危审批（如 `.env` 修改、`git push --force`），用户按 `R` 输入简短拒绝理由并回车
- **THEN** 高危审批不提供宽泛记住项，可滚动查看完整内容，`Esc` 不授权，理由随拒绝结果返回模型

#### Scenario: 决定已失效
- **WHEN** 另一端已决定请求、会话切换为 `yolo` 或任务被停止
- **THEN** 待审批区立即移除该请求且旧控件不再发起重复执行，允许状态不被误显示为命令成功

## ADDED Requirements

### Requirement: TUI /permission 命令与状态栏档位指示
TUI SHALL 提供完整斜杠命令 `/permission`（不提供 `/perm` 简写）：`/permission ask|auto-edit|yolo` 即时切换当前会话权限档位；无参数 `/permission` 打开交互式权限面板，支持切换当前会话档位、设置全局默认档位、清除本会话临时规则以及查看/增删全局 `allow` 与 `deny` 规则。`StatusFooter` 在 `yolo` 档位保持简洁不额外占位，切换为 `auto-edit` 或 `ask` 时在主行显示对应档位标签，并在副行显示全会话待批数量。`/permission` 必须纳入 `/help` 与补全列表并支持中英双语。

#### Scenario: /permission 即时切换与状态栏同步
- **WHEN** 用户在 TUI 输入 `/permission auto-edit`
- **THEN** 当前会话立即切换为 `auto-edit`，`StatusFooter` 主行出现 `auto-edit` 标识，命令不发送给模型

#### Scenario: 交互式权限面板管理规则
- **WHEN** 用户输入 `/permission` 打开面板，新增一条 `deny` 规则或将全局默认改为 `ask`
- **THEN** 规则校验后立即持久化并同步至其他已连接客户端，按 `Esc` 关闭面板回到编辑区
