# network-proxy Specification

## Purpose

定义网关进程发起的 HTTP(S) 出站请求如何选择代理：全局的三种模式（跟随系统、直连、自定义）、直连名单、代理账号密码的保密、生效状态的可见性与连通性测试，使需要代理的网络环境下的行为可预期、可检查。

## Requirements

### Requirement: 代理模式与默认值

网关 SHALL 提供全局唯一的代理模式：`system`（跟随系统）、`direct`（直连）、`custom`（自定义）。从未保存过设置时 SHALL 为 `system`。模式 SHALL 对网关内所有会话与服务生效，不按会话、工作区或 provider 区分。

#### Scenario: 全新安装
- **WHEN** 用户从未修改过网络设置
- **THEN** 当前模式为 `system`，模式来源标明「默认」

#### Scenario: 全局生效
- **WHEN** 用户把模式改为 `custom`
- **THEN** 所有已有与新建会话之后发出的请求都按新模式选择代理

### Requirement: 跟随系统模式的来源优先级

`system` 模式下，网关 SHALL 按以下顺序选取代理，取到即止：环境变量（`HTTPS_PROXY`、`HTTP_PROXY`、`NO_PROXY`，大小写均可）、操作系统代理设置（macOS 的网络代理、Windows 的 Internet 选项；其他平台没有）、直连。HTTPS 请求用 `HTTPS_PROXY`，未设置时用 `HTTP_PROXY`；HTTP 请求只用 `HTTP_PROXY`。

#### Scenario: 环境变量优先
- **WHEN** 进程环境设置了 `HTTPS_PROXY`，同时系统代理也已开启
- **THEN** 生效来源为「环境变量」，请求经 `HTTPS_PROXY` 指向的代理发出

#### Scenario: 回落到系统代理
- **WHEN** 进程环境没有任何代理变量，系统设置里开启了 HTTP / HTTPS 代理
- **THEN** 生效来源为「系统代理」，并沿用系统设置里的例外列表作为直连名单

#### Scenario: 都没有
- **WHEN** 环境变量与系统代理均未设置（或所在平台无系统代理）
- **THEN** 生效来源为「无」，请求直连

### Requirement: 直连模式

`direct` 模式下，网关 SHALL 忽略环境变量与系统代理，所有出站请求直连。

#### Scenario: 屏蔽环境变量
- **WHEN** 模式为 `direct`，且进程环境设置了 `HTTPS_PROXY`
- **THEN** 所有请求直连，状态显示直连且来源为「已保存」

### Requirement: 自定义代理配置

`custom` 模式 SHALL 使用用户保存的代理地址，只接受 `http://` 或 `https://` 且含主机的地址（端口可省略，沿用协议默认端口）。用户 MAY 另行提供账号与密码，以及直连名单。其他协议（含 `socks*`）、缺少主机或带有路径 / 查询的地址 SHALL 被拒绝并说明原因。保存的地址中 MUST NOT 内嵌账号密码；账号密码经独立字段提交。

#### Scenario: 保存有效配置
- **WHEN** 用户提交 `http://127.0.0.1:7890`、账号、密码与直连名单 `*.corp.example`
- **THEN** 模式变为 `custom`，之后发出的非直连名单请求经该代理发出，并带 Basic 认证

#### Scenario: 无效地址
- **WHEN** 用户提交 `socks5://127.0.0.1:1080`、`ftp://host` 或空地址
- **THEN** 设置被拒绝，原设置不变，错误说明支持的协议

#### Scenario: 地址里带账号密码
- **WHEN** 用户提交 `http://user:pass@host:8080`
- **THEN** 设置被拒绝并提示使用账号密码字段，错误信息不回显密码

### Requirement: 直连名单匹配规则

直连名单 SHALL 为逗号、空白或换行分隔的条目，条目 SHALL 支持：主机名（`example.com` 或 `.example.com`，匹配该域及其所有子域）、`*.example.com`（仅匹配子域）、`*`（全部直连）、IPv4 / IPv6 字面量、IPv4 CIDR（如 `10.0.0.0/8`），以及可选的 `:端口` 后缀。匹配 SHALL 不区分大小写，并忽略主机名末尾的点。

#### Scenario: 域及子域
- **WHEN** 名单含 `corp.example`，请求目标为 `https://api.corp.example/v1`
- **THEN** 该请求直连

#### Scenario: 仅子域
- **WHEN** 名单含 `*.corp.example`，请求目标为 `https://corp.example`
- **THEN** 该请求仍经代理

#### Scenario: CIDR 与端口
- **WHEN** 名单含 `10.0.0.0/8` 与 `internal.example:8443`
- **THEN** 目标 `http://10.2.3.4/` 直连；`https://internal.example:8443` 直连，而 `https://internal.example:443` 经代理

#### Scenario: 无效条目
- **WHEN** 用户在自定义名单里提交无法识别的条目（如 `10.0.0.0/99`）
- **THEN** 设置被拒绝并指出该条目，原设置不变

### Requirement: 回环地址始终直连

任何模式下，目标为 `localhost`、`*.localhost`、`127.0.0.0/8`、`::1` 的请求 SHALL 直连，不可被直连名单以外的方式覆盖，也不需要用户在名单里列出。

#### Scenario: 本地模型服务
- **WHEN** 模式为 `custom`，用户配置了本地 Ollama 的 `http://localhost:11434` 自定义模型服务
- **THEN** 对它的请求直连，不经过代理

### Requirement: 覆盖范围与子进程隔离

代理选择 SHALL 覆盖网关进程发起的全部 HTTP(S) 请求：模型服务请求、联网搜索、技能市场、MCP HTTP 服务（含 OAuth）、自定义服务的模型探测与应用更新检查。网关 MUST NOT 向 `bash`、`job` 工具启动的命令及 stdio MCP 服务注入代理环境变量，它们继承网关原有环境。

#### Scenario: 各类请求一致
- **WHEN** 模式为 `custom` 并保存了代理
- **THEN** 模型请求、联网搜索、技能市场、MCP HTTP、模型探测与更新检查均经该代理发出（直连名单命中的目标除外）

#### Scenario: 子进程不受影响
- **WHEN** 模式为 `custom`，模型调用 `bash` 执行 `env`
- **THEN** 输出里没有由 neko 设置的代理变量，也没有代理账号密码

### Requirement: 设置即时生效

修改模式或自定义配置成功后，网关 SHALL 让之后新发起的请求使用新设置，无需重启网关或新建会话；已经在传输中的请求 SHALL 按发起时的设置完成或失败，不被强制中断。

#### Scenario: 运行中切换
- **WHEN** 会话正在流式输出时，用户把模式从 `system` 改为 `direct`
- **THEN** 当前流不受影响，下一次模型请求直连

### Requirement: 代理失败不回退直连

当请求应经代理发出而代理不可达、拒绝认证或隧道建立失败时，请求 SHALL 以网络错误失败，MUST NOT 自动改走直连。网关 SHALL 把最近一次代理环节错误（错误类型、时间、代理主机）记入状态供界面显示；错误对象、日志与状态 MUST NOT 包含代理账号密码。

#### Scenario: 代理未启动
- **WHEN** 自定义代理地址指向一个没有监听的端口，会话发起模型请求
- **THEN** 本次请求失败，没有任何请求直连到目标服务，状态里出现「连接被拒绝」的最近代理错误

#### Scenario: 认证失败
- **WHEN** 代理返回 407
- **THEN** 请求失败，状态里出现「代理认证失败」的最近代理错误，错误对象与日志不含账号密码

#### Scenario: 恢复后清除
- **WHEN** 此后一次经代理的请求成功，或设置被修改
- **THEN** 最近代理错误被清除

### Requirement: 代理账号密码的保存与保密

代理账号密码 SHALL 保存在 `~/.neko/credentials.json`（权限 0600，沿用现有凭据存储的原子写入与锁），MUST NOT 写入配置文件、会话数据、日志或错误信息。网关返回的状态、广播与错误 MUST NOT 包含密码；账号名 MAY 显示，密码只以「已保存」标记呈现。

#### Scenario: 状态不泄露密码
- **WHEN** 客户端读取网络代理状态
- **THEN** 状态包含账号名与「已保存密码」标记，不含密码本身

#### Scenario: 清除认证
- **WHEN** 用户提交不带账号密码的自定义配置，或恢复默认
- **THEN** 已保存的代理账号密码从凭据存储中移除

#### Scenario: 凭据不可读
- **WHEN** 凭据存储无法读取，且已保存的模式为 `custom` 并要求认证
- **THEN** 网关仍正常启动，状态标明凭据不可用；请求以不带认证的方式经代理发出，不回退直连

### Requirement: 设置的持久化、校验与恢复默认

网关 SHALL 把用户保存的模式与自定义配置持久化，重启后恢复。设置 SHALL 先校验再持久化；校验或持久化失败时 SHALL 返回可识别错误，保持原设置不变且不发布成功状态。「恢复默认」SHALL 清除已保存的模式、自定义配置与代理账号密码，回到 `system`。

#### Scenario: 重启恢复
- **WHEN** 用户保存了 `custom` 配置后重启网关
- **THEN** 模式、地址、直连名单与认证与重启前一致，首个出站请求就使用它

#### Scenario: 切换模式保留自定义配置
- **WHEN** 用户已保存自定义配置，之后把模式改为 `direct` 或 `system`
- **THEN** 已保存的自定义地址、名单与账号密码保留，改回 `custom` 无需重新输入

#### Scenario: 恢复默认
- **WHEN** 用户点击恢复默认
- **THEN** 模式回到 `system`，来源回到「默认」，保存的自定义地址、名单与账号密码被清除

#### Scenario: 持久化失败
- **WHEN** 保存时存储写入失败
- **THEN** 操作被拒绝并返回错误，生效状态保持不变

### Requirement: 系统代理中不受支持的形态

`system` 模式下，如果系统设置使用了 PAC / 自动配置脚本，或只启用了 SOCKS 代理，网关 SHALL 不使用它们，请求按「无代理」直连，并在状态里标明检测到的不受支持形态，供界面提示用户改用「自定义」。

#### Scenario: 仅 SOCKS
- **WHEN** 系统只开启了 SOCKS 代理，环境变量也未设置
- **THEN** 请求直连，状态标明「检测到仅 SOCKS 代理，暂不支持」

#### Scenario: HTTP 代理与 SOCKS 并存
- **WHEN** 系统同时开启了 HTTP 代理与 SOCKS 代理
- **THEN** 使用 HTTP 代理，不提示不受支持

### Requirement: 生效状态

网关 SHALL 提供代理的生效状态：已保存的模式及其来源（默认或已保存）、当前实际路由（经代理或直连）、生效来源（环境变量、系统代理、已保存、无）、生效代理地址（只含协议、主机、端口，不含认证）、合并后的直连名单（含回环内置项并标明来源）、不受支持形态提示、最近一次代理环节错误，以及最近一次连通性测试结果。状态 SHALL 在设置变化后更新并通知所有已连接前端。

#### Scenario: 环境变量带账号密码
- **WHEN** `HTTPS_PROXY=http://user:pass@proxy.example:8080`
- **THEN** 状态里的代理地址显示为 `http://proxy.example:8080`，不含 `user:pass`

#### Scenario: 状态刷新
- **WHEN** 任一前端保存了新设置
- **THEN** 其他已连接前端收到更新后的状态，最近一次测试结果被清空

### Requirement: 连通性测试

网关 SHALL 提供按需的连通性测试：对一组由网关决定的目标（默认模型服务所在地址、更新源）各发一次短超时探测，不携带任何密钥。每个目标的结果 SHALL 包含主机、本次是经代理还是直连、是否可达、耗时与错误类型；收到任何 HTTP 响应即视为可达。客户端 MUST NOT 能指定任意目标地址。测试 SHALL 使用当前生效的设置，不修改任何设置。

#### Scenario: 经代理可达
- **WHEN** 模式为 `custom` 且代理正常，用户点击测试
- **THEN** 结果显示各目标「经代理」「可达」及耗时

#### Scenario: 命中直连名单
- **WHEN** 默认模型服务的主机命中直连名单
- **THEN** 该目标的结果标明「直连」

#### Scenario: 不可达
- **WHEN** 代理不可用
- **THEN** 结果标明「经代理」「不可达」及错误类型（如连接被拒、超时、认证失败），不含账号密码

#### Scenario: 并发与超时
- **WHEN** 用户连续点击测试，或某目标长时间无响应
- **THEN** 同一时刻只有一次测试在运行，每个目标在短超时内结束
