## Context

动机见 `proposal.md` 的 Why，行为契约见 `specs/network-proxy`。以下是影响方案的现状与约束：

- 所有出站请求都在**网关进程**里发出，且都走全局 `fetch`：pi-ai 的模型 SDK、联网搜索（`core/src/web-search/*`）、技能市场（`gateway/src/skill-market.ts`）、自定义服务探测（`custom-provider-discovery.ts`）、MCP HTTP / OAuth、`UpdateChecker`（网关内，以及 `neko update` 的 CLI 进程内）。仓库里没有任何 `HTTPS_PROXY` / `ProxyAgent` 引用。
- 实测 Node 24.15 下只设 `HTTPS_PROXY`，默认 `fetch` 不走代理（Node 22 未测）。pi-ai 自带的代理逻辑只服务 Bedrock / openai-codex，neko 的 provider 目录里没有它们。
- `undici@8.12.4` 已在 `pnpm-lock.yaml`（pi-ai / openai 的 peer），`engines.node >=22.19.0` 与 neko 一致；导出 `Dispatcher`、`Agent`、`ProxyAgent`（支持 `token`、`proxyTunnel`，也接受 `socks5:` 地址）、`EnvHttpProxyAgent`、`setGlobalDispatcher`、`install`。参考实现是 `reference/pi/packages/coding-agent/src/core/http-dispatcher.ts`。
- `EnvHttpProxyAgent` 的 `NO_PROXY` 匹配支持主机、子域与端口，**不支持 CIDR**；`HTTPS_PROXY` 缺省回落 `HTTP_PROXY`（本设计沿用这个语义，规格里已写明）。
- 现有「服务器级设置」模式：`app.neko.codemode-settings` 文档 + 纯模块 `codemode-mode.ts`（子路径导出，前端共用）+ 网关 `StateHub` + 契约 `neko.codemode-settings`（`{ revision, effective, source }`，`set` / `reset`）+ Web 设置页 + TUI 命令。新增服务器级契约一贯递增应用协议版本（当前 15）。
- 凭据统一存 `~/.neko/credentials.json`（0600，`FileCredentialStore`，原子写 + 锁）；自定义 provider id 只允许 `^[a-z0-9][a-z0-9._-]{0,63}$`。
- 本机（macOS）系统代理已开（`scutil --proxy` 显示 HTTP / HTTPS 代理，带 `ExceptionsList`），但进程环境没有 `HTTPS_PROXY`，所以「跟随系统」最常见的命中来源是系统代理。桌面端 `shell-env.ts` 的 `loadLoginShellEnv` 能带上终端 export 的变量，但读不到系统代理。

## Goals / Non-Goals

**Goals:**

- 一个来源解析函数、一个匹配函数，同时服务真实请求路由、状态展示与连通性测试，三者不会不一致。
- 设置变化后新请求立即生效，不重启、不重建会话；正在传输的请求不被打断。
- 单元测试可以不碰全局 `fetch`、不碰真实系统设置：来源解析、匹配、系统代理读取都是可注入的纯函数 / 小模块。
- 代理账号密码只存在凭据文件与运行时内存里。

**Non-Goals:**

- 不改子进程环境（`bash` / `job` / stdio MCP），不做按会话、按 provider 的代理。
- 不支持 SOCKS / PAC / WPAD（只检测并提示）；不提供"忽略 TLS 证书错误"选项（私有 CA 继续用 `NODE_EXTRA_CA_CERTS`）。
- 不增加 `neko.config.json` 字段；无头部署继续靠环境变量。
- 不改桌面端 Electron 主进程的更新检查，不提升移动 API 版本。
- 不做 Linux 桌面（GNOME / KDE）系统代理读取。

## Decisions

### D1 自有路由分发器，而不是 `EnvHttpProxyAgent` + 写 `process.env`

装配一个继承 undici `Dispatcher` 的 `RoutingDispatcher`：内部持有一个直连 `Agent` 和至多两个 `ProxyAgent`（HTTP 目标一个、HTTPS 目标一个，可能相同），`dispatch` 里按目标 URL 调用匹配函数选择其一。设置变化时构造新的内部分发器集合、原子替换，旧集合调用 `close()`（等在途请求结束，不 await 在设置路径上）。

- 为什么：(1) `EnvHttpProxyAgent` 没有 CIDR 与"回环内置直连"，要补就得自己再做一遍匹配，状态与测试里的"经代理 / 直连"就有两套逻辑；(2) 来源有环境变量、系统代理、已保存三种，若都经 `EnvHttpProxyAgent` 就得把它们写回 `process.env`（pi 的做法），这会泄漏给子进程，违背规格里"子进程隔离"；(3) 切换设置时只换内部集合，不必反复 `setGlobalDispatcher`。
- 备选：pi 的 `EnvHttpProxyAgent` 方案。实现更短，但 CIDR、回环、来源状态、子进程隔离都做不到，否决。
- 沿用 pi 的连接参数：`allowH2: false`、`proxyTunnel: true`（HTTP 目标也走 CONNECT 隧道，避免 undici 8.7 之后行为差异）、`connect.autoSelectFamilyAttemptTimeout: 2000`、`bodyTimeout` / `headersTimeout` 保持 undici 默认 300 秒。pi 还为每个 `Client` / `Pool` 挂了空的 `error` 监听，防止 undici 在终止流式响应体时的内部 `error` 事件变成未处理异常拖垮进程；同样的 `clientFactory` / `factory` 做法必须保留，并有测试覆盖。

### D2 来源解析与匹配是纯函数

新增纯数据流水线（不碰全局状态）：

```
resolveProxyPlan({ mode, custom, env, system }) -> ProxyPlan
  ProxyPlan = {
    source: "environment" | "system" | "saved" | "none",
    httpProxy?: URL-without-credentials, httpsProxy?: URL-without-credentials, auth?: ...,
    bypass: { entry: string; origin: "builtin" | "environment" | "system" | "saved" }[],
    unsupported?: "pac" | "socks",
  }
routeFor(url: URL, plan) -> { route: "direct" | "proxy"; proxy?: string }
```

- `mode = direct` → `source: "saved"`、无代理；`custom` → `source: "saved"`；`system` → 环境变量非空取 `environment`，否则系统代理，否则 `none`。
- 直连名单解析函数（逗号 / 空白 / 换行分隔，主机、`.host`、`*.host`、`*`、IP、IPv4 CIDR、`:端口`）同时给前端做提交前校验，所以放在浏览器安全的纯模块里。**用户保存的名单严格校验**（出错指出条目）；**环境变量与系统来源宽容解析**（无法识别的条目忽略，兼容 macOS `169.254/16` 这类缩写 CIDR 与 Windows `<local>`）。
- 内置回环条目（`localhost`、`*.localhost`、`127.0.0.0/8`、`::1`）总是并入名单，`origin: "builtin"`，状态里只读展示。
- 环境变量里的代理地址若带账号密码，运行时照常使用（`ProxyAgent` 会解析 userinfo），但进入 `ProxyPlan` / 状态前一律去掉 userinfo，只保留协议、主机、端口。
- 该函数与 `routeFor` 被 `RoutingDispatcher`、状态投影和连通性测试共用，是唯一的事实来源。

### D3 全局安装只发生在进程入口

- 网关进程入口（`packages/gateway/src/main.ts` 的真实启动路径，不是 `createGateway`）在打开 runtime 之前调用 `installNetworkDispatcher()`：创建 `RoutingDispatcher`、`undici.setGlobalDispatcher()`、仅一次 `undici.install()`（保持 `fetch` 与 dispatcher 同属一个 undici 实现，同 pi 的说明，避开 Node 26 压缩响应问题；若调用方已替换 `fetch` 则不覆盖）。`createGateway` 在测试里被大量进程内调用，不能每次都改全局。
- `NekoRuntime` 持有 `NetworkProxyService`，负责保存设置、驱动 `RoutingDispatcher.update(plan)`；未安装全局分发器时（测试、嵌入）它只维护状态，不影响全局 `fetch`。
- CLI 的 `neko update`（`packages/cli/src/update.ts`）在自己的进程里发请求，但读不到网关里保存的设置（SQLite 同时只被一个 Harness 打开）。它只安装「跟随系统」计划：环境变量 / 系统代理。这个限制写进文档与状态说明。
- `undici` 在根 `package.json` 与 `packages/core/package.json` 精确锁版本（pnpm 严格布局下 core 必须自己声明）；升级时必须读目标版本更新日志（沿用 pi 的依赖安全规则）。`scripts/build-release.ts` 把它当外置依赖，桌面端 runtime 暂存脚本按 lock 展开时必须带上它。

### D4 系统代理读取

- macOS：`scutil --proxy`（`execFile`，不经 shell，3 秒超时）。取 `HTTPEnable/HTTPProxy/HTTPPort`、`HTTPSEnable/...`、`ExceptionsList`；`ProxyAutoConfigEnable=1` → 记 `pac`；只有 `SOCKSEnable=1` → 记 `socks`。
- Windows：`reg.exe query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"`（`execFile`，3 秒超时）。取 `ProxyEnable`、`ProxyServer`（`host:port` 或 `http=...;https=...;socks=...`）、`ProxyOverride`（`;` 分隔，含 `<local>`）、`AutoConfigURL`。
- 其他平台返回"无"。
- 读取器接受可注入的 `exec`，解析是纯函数，用真实命令输出样例做测试夹具；Windows 部分**未在真机验证**，实现阶段必须在 Windows 上手动验证一次并把样例补进夹具。
- 刷新时机：网关启动、设置变化、每次连通性测试前，以及 `system` 模式下的 15 秒轮询（`unref` 的定时器，结果变化才重建计划并广播）。用户用 Clash 之类的工具切换系统代理后，最迟约 15 秒生效；环境变量只在启动与设置变化时读取（进程环境运行中不变）。
- 备选：事件监听（macOS `SCDynamicStore`、Windows `RegNotifyChangeKeyValue`）需要原生模块，否决；每次请求现读命令太贵，否决。

### D5 持久化：SQLite 文档 + 凭据文件，不进配置文件

- 设置放 `app.neko.network-proxy` 文档（根会话、与 `codemode-settings` 同一模式，`checkpointWhen: () => false`），形状 `{ mode: "system" | "direct" | "custom" | null, custom: { url, username?, bypass: string[] } | null }`；`mode: null` = 从未保存（`modeSource: default`）。切换到 `system` / `direct` 不清空 `custom`（规格要求保留），「恢复默认」才整体清除。
- 密码存 `credentials.json` 里的保留 id `neko:network-proxy`，值为 `{ type: "api_key", key: <password> }`；账号名存文档（非机密）。冒号不满足 provider id 规则，不会与 provider 条目碰撞。需要核对 `runtime.ts` 里 `credentials.list()` 的消费者对未知 id 的处理（目录外 id 必须被忽略，且不能被"清理失效凭据"逻辑删除）。
- 设置、凭据的写入顺序：先写凭据再写文档；文档写失败时回滚本次新写的凭据（或在读取时以文档为准，孤儿凭据无害并在下次保存 / 恢复默认时清理）。读取失败 → 状态标 `credentialsUnavailable`，自定义模式照常经代理发请求但不带认证（规格已定）。
- 不加配置文件字段，原因：配置文件会被项目目录里的 `neko.config.json` 合并（仓库内文件可改写网络路由是信任问题），且 UI 保存值本来就优先于它。无头部署用环境变量。
- 备选：`~/.neko/network.json`。CLI `neko update` 可读，但要另写原子写盘 / 热重载 / 损坏处理（`json-config-file.ts` 虽可复用），并且与 codemode / context 等同类设置不一致，否决。

### D6 网关契约 `neko.network-proxy`（应用协议 15 → 16）

参照 `NekoCodemodeSettings`：`remote("neko.network-proxy", { version: 1, params: {}, state: { snapshot }, methods: { set, reset, test } })`。

```
snapshot: {
  revision,
  mode, modeSource: "default" | "saved",
  custom: { url, username?, hasPassword, bypass: string[] } | null,
  effective: {
    route: "proxy" | "direct",
    source: "environment" | "system" | "saved" | "none",
    proxyUrl?: string,                       // 无 userinfo
    bypass: { entry, origin }[],
    unsupported?: "pac" | "socks",
    credentialsUnavailable?: boolean,
    checkedAt,                               // 系统代理最近一次读取时间
  },
  lastProxyError: { code, host, at } | null,
  test: { state: "idle" | "running" | "done", at?, results: TestResult[] },
}
set: { mode, custom?: { url, username?, password: {kind:"keep"} | {kind:"set", value} | {kind:"clear"}, bypass } }
reset: {}
test: {}
```

- `set` 的 `password` 用封闭的三态，避免"空字符串"歧义；`mode !== "custom"` 时不带 `custom` 即保留已存值。
- 网关沿用 `StateHub`：设置变化、轮询发现来源变化、测试开始 / 结束、`lastProxyError` 变化都 `revision + 1` 并广播。`lastProxyError` 每秒最多更新一次，避免代理故障时每个失败请求都推送。
- 应用协议递增会让旧客户端 / 旧网关互相拒绝，这是既定约束；`custom-providers.test.ts` 与 `mcp.test.ts` 把协议版本钉成 15，需要同步更新。`APPLICATION_PROTOCOL` 与 `AGENTS.md` 里的描述同步。
- 备选：做成像 `plan` / `todos` 那样的"可选扩展"，不递增协议。但网络页没有网关支持就无法工作，旧网关降级体验反而更糟；与 codemode / MCP / custom-providers 的先例一致，选择递增。

### D7 连通性测试

- 目标由网关决定：默认模型所在 provider 的 `baseUrl` 的 origin（取不到则略过）与更新源 origin。客户端不能传目标，避免网关被当成任意内网探测器。
- 每个目标一次 `GET <origin>/`，`redirect: "manual"`，不带任何凭据头，5 秒超时（`AbortSignal.timeout`）；收到任何 HTTP 状态码即"可达"。结果项 `{ host, via: "proxy" | "direct", ok, status?, ms, error? }`，`via` 来自同一个 `routeFor`，不是事后猜测。
- 错误类型封闭枚举：`connection-refused`、`timeout`、`dns`、`tls`、`proxy-auth`、`proxy-unreachable`、`unknown`；错误映射集中在一处，输入是 undici / Node 的错误码，输出里不带原始消息（避免 URL / 认证泄漏）。
- 同一时刻最多一次测试（`test` 在运行中再次调用直接返回当前运行）；设置变化会使进行中的结果作废。

### D8 代理环节错误的记录

`RoutingDispatcher` 在把请求交给 `ProxyAgent` 时包装 handler 的错误回调，用 D7 同一份错误映射识别"代理环节"错误（连接代理失败、407、CONNECT 失败），记入 `lastProxyError` 后原样传播错误，**不重试、不回退直连**。原因：pi-ai 的 SDK 会把底层错误包成通用的 "Connection error."，用户在聊天里看不到根因，状态卡的"最近代理错误"是唯一可靠的可见面。一次经代理的成功响应或设置变化会清除它。

### D9 前端

- 新增 core 纯模块（子路径导出，例如 `@neko-harness/core/network-proxy-mode`）：三态常量、状态类型、直连名单解析 / 校验、代理地址校验与脱敏、错误类型枚举。Web / TUI / 网关契约共用，沿用 `codemode-mode.ts` 的做法。
- Web：`settings-shell.tsx` 在 `mcp` 与 `appearance` 之间加 `network` 菜单项（`globe` 已被语言页占用，新增一个 `network` 图标）；`settings-network-page.tsx` 含状态卡、三态单选、自定义表单（密码三态交互：留空 = keep、输入 = set、"清除"按钮 = clear）、直连名单文本域（提交前用共享校验）、测试按钮与结果表。`lib/gateway.ts` / `store.ts` 按 codemode 的接线方式订阅与调用。文案进 `zh` / `en` 字典，`NO_PROXY`、`HTTPS_PROXY`、`HTTP_PROXY`、`CIDR`、`PAC`、`SOCKS` 进 `protected-terms.json` 对拍；CJK 扫描测试保持绿色。
- TUI：新增 `network-ui.ts` 与 `/network` 命令，结构参照 `codemode-ui.ts`、`context-ui.ts`；密码输入复用 `/login` 的遮罩输入。该组任务在 tasks 里独立成组，可单独延后而不影响 Web 与网关。
- 移动端：不增加设置入口；移动 API 与其版本不变。

### D10 桌面端

不改桌面主进程。网关子进程在桌面端经 `ELECTRON_RUN_AS_NODE` 运行，同样走进程入口安装；环境变量取自 `loadLoginShellEnv` 合并后传给网关的环境（实现时确认这一路径确实把终端 export 的代理变量带进网关子进程），系统代理由网关自己用 `scutil` / `reg` 读取，所以从 Dock 启动的桌面端也能命中系统代理。`apps/desktop/src/updater.ts` 的更新检查仍是 Electron 主进程里的 `fetch`，本次不动，状态说明里不承诺它走代理。

## Risks / Trade-offs

- [`undici.install()` 替换全局 `fetch` / `Response` 等，可能影响依赖 `instanceof` 或内置 `fetch` 行为的代码] → 与 pi 一致只装一次；`pnpm test` 全量、`pnpm test:package`（npm 安装 tarball 冒烟）、Node 22 与 Node 24 各跑一遍；桌面端 runtime（Electron 内置 Node）手动冒烟一次模型请求与联网搜索。
- [默认 DeepSeek 国内直连，用户配全局代理后它也被绕行或被代理拒绝] → `system` 模式沿用用户自己的例外规则；`custom` 模式提供直连名单；状态卡与测试结果明确展示默认模型服务是"经代理"还是"直连"。
- [系统代理变更最迟约 15 秒才被感知] → 状态卡显示最近检测时间；测试前强制重读；轮询间隔做成常量。
- [Windows 注册表读取、Node 22 行为、Electron 内置 Node 上的 `undici` 装配未验证] → 任务里列出专门的验证项，未验证前不在文档里宣称支持。
- [代理地址带 userinfo 的环境变量被用于连接，但绝不能出现在状态、日志、错误里] → 脱敏集中在 `resolveProxyPlan` 出口一处，测试用含密码的 `HTTPS_PROXY` 断言状态 / 广播 / 错误里没有密码子串。
- [`credentials.json` 里多了非 provider 条目，可能被现有"枚举 / 清理"逻辑误处理] → 核对 `credentials.list()` 消费者并加测试（已保存代理密码时，凭据状态列表与"清理失效自定义 provider 凭据"不受影响）。
- [HTTP 代理 TLS 链路里的企业中间人证书] → 不做忽略证书开关，沿用 `NODE_EXTRA_CA_CERTS`；错误类型 `tls` 在测试结果里可见。
- [协议递增使旧网关 / 旧客户端互相拒绝] → 既有约束；发版说明里提示"升级后需重启网关"。

## Migration Plan

- 首次使用无迁移：未保存设置即 `system`，行为等价于"现状 + 读取环境变量 / 系统代理"。**行为变化**：之前设了 `HTTPS_PROXY` 也不生效，升级后会生效；这正是本变更要修的问题，但发版说明需要写明，并说明如何改为「直连」。
- 回滚：回退到上一版本后，旧版本不会读取 `neko:network-proxy` 凭据条目；旧版本打开含有 `app.neko.network-proxy` 未知文档的存储是否正常，需要在实现阶段按 `codemode-settings` 的先例验证一次（任务 4.1）。

## Open Questions

- SOCKS 支持：`undici` 8.12 的 `ProxyAgent` 已可接受 `socks5:` 地址，后续单独变更再放开，不影响本次规格与任务。
- Linux 桌面系统代理（`gsettings`）与桌面端 Electron 主进程更新检查是否跟随代理：后续按需求另开变更。
- `system` 模式轮询间隔（15 秒）的取值可以在实现后根据实测调整，不影响规格。
