# Spec Delta

## MODIFIED Requirements

### Requirement: 三档权限模式与动态切换
系统 SHALL 提供 `ask`、`auto-edit` 与 `yolo` 三档权限模式，默认档位为 `yolo`。全局默认档位按 UI 保存值 > 配置文件 `permissions.defaultMode` > `yolo` 解析；每个主会话 SHALL 支持在任意时刻动态切换当前档位（未覆盖时跟随全局默认），且切档立即影响后续工具调用。会话分叉 SHALL 继承分叉时刻的档位与会话临时规则。桌面控制的应用授权请求不属于档位可放行的审批：切换档位 MUST NOT 改变其未决状态。

#### Scenario: 默认档位与会话覆盖
- **WHEN** 用户未修改配置启动新会话，随后在会话内切换为 `auto-edit`
- **THEN** 新会话起始档位为 `yolo`；切换后该会话立即按 `auto-edit` 拦截写命令、越界写、敏感路径写与非只读 MCP，不影响其他会话

#### Scenario: 切至 yolo 自动放行未决审批
- **WHEN** 会话处于 `ask` 或 `auto-edit` 且存在未决审批，用户将当前会话切换为 `yolo`
- **THEN** 未命中显式 `deny` 规则的未决审批自动结算放行并继续执行；命中 `deny` 的调用保持拦截

#### Scenario: 切至 yolo 不放行应用授权
- **WHEN** 会话存在一条未决的桌面控制应用授权请求，用户将当前会话切换为 `yolo`
- **THEN** 该请求保持未决并继续等待用户在桌面端或 Web 端明确决定，其余未命中 `deny` 的未决审批照常自动放行

### Requirement: 规则语法与确定性求值顺序
系统 SHALL 支持 `bash(<pattern>)`、`job(<pattern>)`、`edit(<scope>)`、`write(<scope>)` 与 `mcp(<server>:<tool>)` 规则语法，并提供全局显式 `deny`、全局永久 `allow` 与会话临时 `allow` 三组规则。求值顺序 MUST 固定为：Plan 模式护栏 > 桌面控制应用授权护栏（只作用于受管 `cua__*` 桌面控制调用，全档位含 `yolo` 生效）> 全局 `deny`（全档位含 `yolo` 生效）> `yolo` 放行 > 内置只读安全白名单 > 全局/会话 `allow` 规则 > `auto-edit` 工作区内非敏感编辑放行 > 人工审批。`cua__*` 桌面控制调用 MUST 只由应用授权护栏判定，不参与其后各步求值，也不受 `mcp(...)` 规则影响。

#### Scenario: yolo 下显式 deny 依然生效
- **WHEN** 全局 `deny` 包含 `bash(git push --force *)` 或 `write(**/.env*)`，且会话档位为 `yolo`
- **THEN** 命中规则的调用在执行前被直接拒绝并返回规则拒绝原因，不因 `yolo` 放行

#### Scenario: 非法规则被拒绝保存
- **WHEN** 用户提交空规则、未知工具前缀或非法模式语法
- **THEN** 系统拒绝保存并返回可读校验错误，既有规则集保持不变

#### Scenario: cua 桌面控制调用只看应用授权
- **WHEN** 会话档位为 `ask`，模型在已授权应用的窗口内调用 `cua__click` 或 `cua__run_steps`
- **THEN** 该调用直接执行，不因 `ask` 档位进入逐次审批；同一会话对未授权应用的 `cua__launch_app` 无论档位都进入应用授权询问

### Requirement: 风险标记与高危防呆
系统 SHALL 对待审批调用标注风险标记：`outside_workspace`（写/改路径在会话工作区外）、`protected_path`（命中受保护凭据文件如 `.env`、`*.pem`、`*.key`、SSH 私钥）、`destructive_command`（如 `rm -rf`、`git push --force`、`git reset --hard`、`sudo`、`| sh`）、`mcp_destructive`（MCP 标注 `destructiveHint: true`）与 `sensitive_app`（桌面控制请求授权的应用属于敏感应用）。命中任一高危标记时，审批 MUST NOT 生成宽泛的「允许同类」推荐规则，且已有宽泛 `allow` 规则（如 `bash(git *)`、`edit(workspace)`）MUST NOT 静默放行高危调用。带 `sensitive_app` 的应用授权 MUST NOT 接受永久允许。

#### Scenario: 高危命令不提供宽泛记住规则
- **WHEN** 模型在 `auto-edit` 下请求执行 `git push --force origin main` 或修改 `.env`
- **THEN** 审批请求携带对应高危标记且不提供宽泛记住规则，仅允许本次批准或拒绝

#### Scenario: 宽泛规则不吞掉破坏性子命令
- **WHEN** 用户已在本会话允许 `bash(git *)`，模型随后执行 `git reset --hard HEAD~3`
- **THEN** 该调用命中 `destructive_command`，不被 `bash(git *)` 放行，仍需单独审批

#### Scenario: 敏感应用不可永久允许
- **WHEN** 一条应用授权请求带 `sensitive_app` 标记，客户端提交永久允许
- **THEN** 决定被拒绝并返回可识别错误，请求保持未决；允许本次运行或本会话仍可提交

## ADDED Requirements

### Requirement: 桌面控制应用授权复用持久审批
桌面控制的应用授权请求 SHALL 作为持久审批记录保存，与其他审批共用多端原子结算、断线重连恢复以及停止或归档时的失效规则。请求 MUST 标明预览类型为应用授权（`computer_app`）并携带应用名称、应用标识与风险标记，决定为允许本次运行、本会话允许、始终允许或拒绝；授权绑定规范化应用标识，标识不同的应用 MUST 重新询问。

#### Scenario: 多窗口同时决定
- **WHEN** 两个已打开的桌面端或 Web 页面同时对同一条应用授权提交不同决定
- **THEN** 只有一个决定生效，各页面同步显示相同终态

#### Scenario: 等待期间网关重启
- **WHEN** 网关在等待应用授权期间重启
- **THEN** 重连后同一请求仍可决定，不重复询问也不自动放行

#### Scenario: 停止运行使请求失效
- **WHEN** 用户在应用授权未决时停止运行，随后另一页面提交允许
- **THEN** 迟到的决定不生效，应用不被启动
