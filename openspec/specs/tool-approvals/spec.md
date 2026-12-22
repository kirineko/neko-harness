# tool-approvals Specification

## Purpose

为需要用户授权的工具调用提供逐次审批，明确展示待执行操作并保存用户决定，使多端观察、断线重连、进程恢复和任务取消时的授权边界一致，避免未经批准执行或自动重复执行有副作用的操作。

## Requirements

### Requirement: 逐次明确授权
系统 SHALL 按权限档位、规则与只读白名单判定主会话、Codemode 嵌套调用与子 agent 的每次工具调用（`bash`、`job start`、`edit`、`write` 与非只读 MCP 工具）。需要审批的调用 MUST 在执行前暂停并展示来源（主会话、子 agent 或 Codemode）、工具名、目标操作预览（完整命令与目录/超时、编辑 diff、写入内容预览或 MCP 参数）与风险标记；用户 SHALL 可选择允许本次、本会话允许同类、永久允许同类或拒绝（可选附简短原因）。授权 MUST 绑定具体调用及其规范化操作内容与工作目录，未经放行不得执行；操作内容或目录变化时旧授权不得放行。

#### Scenario: 允许与拒绝
- **WHEN** 用户对一条待审批工具调用选择允许本次或拒绝（可附原因）
- **THEN** 允许时仅放行该次调用并执行；拒绝时不启动工具并将拒绝状态及可选原因返回模型

#### Scenario: 操作改变
- **WHEN** 待执行命令、目标路径、编辑参数、工作目录或超时与获批快照不一致
- **THEN** 旧授权不能放行改变后的操作，系统在执行前拒绝执行或发起新的明确审批

#### Scenario: 新调用和无客户端
- **WHEN** 审批期间没有连接的前端，或需审批工具再次发起未命中记住规则的新调用
- **THEN** 未获决定的请求保持持久等待而不自动放行；未命中记住规则的新调用仍需单独批准

#### Scenario: Codemode 嵌套调用
- **WHEN** 待批调用来自 Codemode 脚本的嵌套工具调用
- **THEN** 嵌套调用与直接调用遵守相同的权限求值、审批等待与执行端复核规则

### Requirement: 持久审批与竞争处理
系统 SHALL 持久保存审批身份、操作内容、来源（主会话或子 agent 及其当前委派轮次）、风险标记、推荐规则与决定，提供 `pending`、`allowed`、`denied`、`cancelled` 状态。接续子 agent 时 SHALL 将新请求关联当前轮而非历史轮；相同调用恢复 SHALL 复用原请求；多端决定 SHALL 原子结算，仅首次有效决定生效，重复或冲突提交返回已结算状态。审批状态 MUST 与工具执行结果分开表达，允许不代表执行成功。

#### Scenario: 双端同时操作
- **WHEN** Web 允许与 TUI 拒绝同一请求同时到达
- **THEN** 只有一个决定生效，两端最终展示相同结果，工具不重复执行

#### Scenario: 重连与等待期重启
- **WHEN** 前端断线或 gateway 在等待审批时重启
- **THEN** 重连后仍可处理同一未决请求；已持久保存的决定与会话临时允许规则不丢失、不重复询问

#### Scenario: 接续轮的新命令
- **WHEN** 同一子 agent 在第二轮再次请求未命中记住规则的需审批命令
- **THEN** 产生属于第二轮的新审批，原单次批准不复用；结果附于该次调用

#### Scenario: 旧轮决定迟到
- **WHEN** 上一轮已停止或结算、下一轮已开始，客户端对旧请求提交决定
- **THEN** 仅返回旧请求最终状态或失效错误，不能授权、取消或更改下一轮的命令

### Requirement: 取消与执行恢复边界
停止子任务、停止主任务或归档所属主会话 SHALL 使未决审批失效，并取消相应等待；迟到决定 MUST NOT 启动已取消任务。等待用户审批期间即使宿主进程连续多次异常退出并重开，SHALL 保持未决等待而不消耗任务重启上限、不误判为执行中断；进入执行阶段的 Bash 中断后 MUST NOT 自动重跑，必须报告可能已部分执行。取消不承诺回滚已发生的效果。

#### Scenario: 停止和批准竞争
- **WHEN** 用户停止任务时另一端正在批准命令
- **THEN** 按已提交的任务和审批状态处理，取消后不得启动新命令；已经启动的命令沿现有取消流程停止

#### Scenario: 等待期连续异常重启
- **WHEN** 待审批命令处于等待决定期间，宿主进程连续异常退出并重开超过任务重启上限次数，随后用户点击允许
- **THEN** 该审批始终保持未决且不被计为任务崩溃中断，用户允许后该命令正常启动执行一次

#### Scenario: 执行期间重启
- **WHEN** 获批命令进入执行阶段后 gateway 重启
- **THEN** 返回明确中断结果，不自动重复执行；模型发起的后续新调用重新审批

### Requirement: 后台任务不绕过 explore 审批边界
`job` 工具 MUST 拒绝 explore、plan 和未获授权的角色。主会话与允许该工具的 coder 的 `job` 工具中 `list`、`output`、`stop`、`takeover` 属只读或收敛控制操作 SHALL 免批放行；`job start` 启动后台命令 MUST 与主会话 `bash` 适用相同的权限档位、词法白名单、显式 `deny`/`allow` 规则与审批流。当 `job start` 指定可选 `cwd` 时，审批预览与执行复核 MUST 使用同一规范化后的目标工作目录计算 `canonicalDigest`，确保实际执行目录与用户批准的目录一致。

#### Scenario: explore 无法启动后台命令
- **WHEN** explore 子 agent 需要执行长期命令
- **THEN** 其工具集中没有 `job`，仍受其角色工具边界与权限策略约束

#### Scenario: 审批流程不受影响
- **WHEN** 主会话存在运行中 job，同时主会话或子 agent 提交新的待审批调用
- **THEN** 审批的展示、决定与结算行为与没有运行中 job 时相同

#### Scenario: 主会话 job start 受权限档位控制
- **WHEN** 主会话处于 `ask` 或 `auto-edit` 档位且模型调用 `job start`（可选指定子目录 `cwd`）启动非只读命令
- **THEN** 系统在启动子进程前进入持久审批等待，预览与复核均绑定规范化后的目标 `cwd`；`job list`/`output`/`stop`/`takeover` 仍直接放行

#### Scenario: Coder 启动后台命令
- **WHEN** Coder 经直接调用或 Codemode 请求未获准的非只读 job
- **THEN** 显式 deny（含匹配的 bash 禁止规则）直接拦截，否则按父会话当前策略判定，需审批时绑定当前轮次、命令、解析后的目录和超时，取消后迟到批准不得启动进程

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

### Requirement: 结构化 Shell 词法分析与只读白名单
系统 SHALL 使用结构化 POSIX Shell 词法解析器将 `bash` 与 `job start` 命令拆分为无引号嵌套的独立命令段，剥离前置环境变量赋值并识别重定向、管道与命令替换。仅当全部命令段均命中只读白名单且不含危险参数、写重定向、heredoc、后台 `&`、命令替换或 `eval`/`bash -c`/`sudo` 时，才判定为只读安全命令。通用审批只读白名单 MUST 排除 `curl` 与 `wget`，并 SHALL 包含常见只读静态检查（`tsc --noEmit`、`biome check`、`ruff check`、`mypy`、`go vet`、`cargo check`）与只读平台 CLI（`gh`/`docker`/`kubectl` 只读查询）。

#### Scenario: 前置环境变量与只读组合命令免批
- **WHEN** 会话处于 `ask` 或 `auto-edit`，模型执行 `NODE_ENV=test tsc --noEmit && git status`
- **THEN** 词法解析剥离 `NODE_ENV=test` 后确认两段均为只读安全命令，直接放行不弹审批

#### Scenario: curl 与混合危险命令必须拦截
- **WHEN** 模型在 `auto-edit` 下执行 `curl https://example.com` 或 `git status && rm -rf build`
- **THEN** `curl` 不在只读免批中、后者第二段非只读，两者均进入审批（或被 `deny` 规则拦截）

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

### Requirement: 记忆授权与并发级联唤醒
用户选择「本会话允许同类」或「永久允许同类」时，系统 SHALL 校验推荐规则合法且非高危，将规则写入会话临时规则或全局永久规则，并立即重新求值当前会话（含子 agent）中所有仍处于 `pending` 的审批：凡被新规则放行者 MUST 自动结算为 `allowed` 并唤醒执行，无需逐条重复确认。

#### Scenario: 同轮并行测试命令一键全放行
- **WHEN** 模型同轮并行发起 3 条 `pnpm test <file>` 调用并全部进入待批，用户对第 1 条选择「本会话允许 `bash(pnpm test *)`」
- **THEN** 规则写入会话临时规则，第 1 条及另外 2 条匹配的待批自动唤醒执行，随后同会话（含 `coder` 子 agent）的 `pnpm test` 调用均免批

### Requirement: 隔离子会话的工作区审批边界
当子 agent 运行在独立副本中（其执行目录与父会话工作区不同）时，统一权限审批系统 MUST 以该子会话自身的独立副本执行目录（`effectiveCwd`）而非父会话工作目录作为工作区边界来判定 `edit`/`write`/`bash`/`job` 的相对路径与越界风险。子 agent 写入其独立副本内部非敏感文件 SHALL 视为工作区内编辑并正常遵循父会话的权限档位与规则；子 agent 尝试通过绝对路径或 `..` 写入父会话主工作区（`parentWorkspaceRoot`）或其他副本外路径 MUST 被标记为 `outside_workspace` 高危风险，在 `ask` 与 `auto-edit` 档位下强制审批且不得被宽泛工作区规则静默放行。

Worktree 隔离属于协作边界而非 OS 级强制安全沙箱：在 `yolo` 档位下 `outside_workspace` 按既有策略不拦截，依赖隔离子 agent 系统提示词约束（强制只读写自身副本目录、禁止修改父主目录绝对路径）；OS 级强制沙箱归入路线图独立演进项。

#### Scenario: 隔离子 agent 写入副本内文件遵循工作区内规则
- **WHEN** 父会话处于 `auto-edit` 档位，独立副本中的 `coder` 子 agent 编辑其副本内的相对路径 `src/app.ts`
- **THEN** 审批系统以副本执行目录为边界判定该写入位于工作区内且非敏感，按 `auto-edit` 规则直接放行，不误判为 `outside_workspace`

#### Scenario: 隔离子 agent 尝试写入父主目录被判为越界拦截
- **WHEN** 父会话处于 `auto-edit` 或 `ask` 档位，主 agent 任务文本携带了主目录绝对路径，独立副本中的 `coder` 子 agent 尝试 `edit` 或 `write` 父主目录中的文件
- **THEN** 审批系统因目标不在子会话副本目录内而标注 `outside_workspace` 高危风险，暂停等待人工审批且不生成宽泛放行规则，防止击穿隔离边界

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

### Requirement: 审批目标与实际访问路径一致

对 read、write、edit，系统 SHALL 用与实际读写相同的路径解析来确定权限判定、工作区内外判断、受保护路径匹配、审批展示、执行前复核与改动基线的目标文件。执行时解析出的目标与获批快照不一致时 MUST NOT 执行。

#### Scenario: 以 @ 开头的符号链接

- **WHEN** 工作区内名为 `@link` 的符号链接指向工作区外，会话档位为 `auto-edit`，模型写入 `@link/config`
- **THEN** 审批按工作区外的实际目标判定并要求确认，未获批准前不写入

#### Scenario: 容错匹配到受保护文件

- **WHEN** read 或 edit 经文件名容错匹配实际访问另一个文件名
- **THEN** 受保护路径与工作区边界按实际访问的文件判定

#### Scenario: 升级前停放的审批

- **WHEN** 升级前停放审批的路径按新解析指向另一个文件，用户批准
- **THEN** 旧授权不放行，系统拒绝执行或发起新的审批
