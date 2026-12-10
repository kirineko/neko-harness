# Tasks

## 1. 依赖与纯模块（core，浏览器安全）

- [x] 1.1 在根 `package.json` 与 `packages/core/package.json` 以精确版本 `8.12.4` 加入 `undici`，运行 `pnpm install` 后确认 `pnpm-lock.yaml` 只新增 importers 条目、`undici` 版本不变，`pnpm install --frozen-lockfile` 通过
- [x] 1.2 新增纯模块 `packages/core/src/network-proxy-mode.ts` 并在 `packages/core/package.json` 增加子路径导出（仿 `./codemode-mode`）：模式常量、状态 / 输入类型、错误类型枚举、代理地址校验（仅 `http(s)://`，拒绝 userinfo / 路径 / 查询）与脱敏、直连名单解析（用户来源严格报错、环境与系统来源宽容忽略）。用 `pnpm test packages/core/test/network-proxy-mode.test.ts` 覆盖规格场景：域及子域、`*.` 仅子域、`*`、IP、IPv4 CIDR、`:端口`、大小写与末尾点、`10.0.0.0/99` 报错、`socks5://` / 空地址 / 带账号密码地址被拒绝
- [x] 1.3 新增 `resolveProxyPlan` 与 `routeFor`（纯函数，设计 D2），用 `pnpm test packages/core/test/network-proxy-plan.test.ts` 验证：环境变量 > 系统代理 > 无、HTTPS 回落 `HTTP_PROXY` 而 HTTP 不回落、`direct` 忽略环境变量、`custom` 使用保存值、回环内置直连且不可被覆盖、环境变量里的 userinfo 在计划中被去除、`169.254/16` 与 `<local>` 等宽容条目

## 2. 系统代理读取

- [x] 2.1 实现 macOS 读取：`execFile("scutil", ["--proxy"])`（3 秒超时、无 shell）与纯解析函数，夹具来自真实输出（脱敏），用 `pnpm test packages/core/test/system-proxy.test.ts` 验证 HTTP+HTTPS、仅 SOCKS（标 `socks`）、PAC（标 `pac`）、HTTP 与 SOCKS 并存（用 HTTP、不提示）、`ExceptionsList` 解析
- [ ] 2.2 实现 Windows 读取：`reg.exe query` 同样用 `execFile`，解析 `ProxyEnable` / `ProxyServer`（单值与 `http=...;https=...;socks=...` 两种）/ `ProxyOverride`（含 `<local>`）/ `AutoConfigURL`，夹具覆盖这些形态，同一测试文件通过；**在 Windows 真机上跑一次真实命令核对夹具**，未核对前在设计文档与发版说明里标注「Windows 未验证」
- [x] 2.3 读取器对不支持的平台返回「无」，`exec` 失败 / 超时返回「无」且不抛出；`exec` 可注入，测试不触碰真实系统设置，用同一测试文件验证

## 3. 路由分发器与全局安装

- [x] 3.1 实现 `RoutingDispatcher`（设计 D1）：内部直连 `Agent` 与 `ProxyAgent`（`allowH2: false`、`proxyTunnel: true`、`autoSelectFamilyAttemptTimeout: 2000`，自定义认证用 `token`），每个 `Client` / `Pool` 挂空 `error` 监听；`update(plan)` 原子替换并 `close()` 旧集合。用 `pnpm test packages/core/test/network-dispatcher.test.ts` 验证：测试内起本地转发代理，目标用非回环主机名（如 `upstream.test`）以免被回环内置规则直连；覆盖 HTTP 目标经代理、HTTPS 目标发出 `CONNECT` 且带 `Proxy-Authorization`、直连名单命中直连、回环目标直连、代理端口无监听时请求失败且目标服务器零命中（不回退直连）、407 被识别、`update` 后新请求用新计划而在途请求完成
- [x] 3.2 记录代理环节错误：包装 handler 错误回调，用设计 D7 的错误映射识别连接代理失败 / 407 / `CONNECT` 失败，写入 `lastProxyError`（类型、主机、时间，不含认证），每秒最多更新一次，成功经代理的响应或计划变化时清除。用同一测试文件验证记录、节流与清除，并断言错误对象与记录中不含账号密码子串
- [x] 3.3 实现 `installNetworkDispatcher()`（`setGlobalDispatcher` + 仅一次 `undici.install()`，已被替换的 `fetch` 不覆盖），在 `packages/gateway/src/main.ts` 的真实启动路径、`runtime` 打开之前调用；`createGateway` 不调用它。`neko update` 在 `packages/cli/src/update.ts` 的检查路径安装「跟随系统」计划。用 `pnpm test packages/core/test/network-dispatcher.test.ts packages/cli` 验证：安装后全局 `fetch` 经代理；重复安装幂等；`createGateway` 前后全局 `fetch` 不变

## 4. 设置服务、持久化与连通性测试

- [x] 4.1 新增 `app.neko.network-proxy` 文档（`checkpointWhen: () => false`，设计 D5）与 `NetworkProxyService`：`set`（含密码 `keep` / `set` / `clear` 三态、先校验再持久化）、`reset`、状态投影（脱敏、`credentialsUnavailable`）；代理密码写入保留凭据 id `neko:network-proxy`。用 `pnpm test packages/core/test/network-proxy-service.test.ts` 验证：重启后恢复且首个请求即用它、切到 `direct` / `system` 保留自定义配置、`reset` 清除文档与凭据、持久化失败状态不变、凭据不可读时仍启动并以无认证方式经代理、含密码的状态 / 广播 / 错误 JSON 里搜不到密码；同时验证带有该未知文档的存储被旧结构读取的行为（对照 `codemode-settings` 先例）并记录结果
- [x] 4.2 核对 `packages/core/src/runtime.ts` 中 `credentials.list()` 的所有消费者，确保保留 id 不被当成 provider、也不会被「清理失效凭据」逻辑删除，用 `pnpm test packages/core/test/credentials.test.ts` 新增用例（已保存代理密码时凭据状态与自定义 provider 清理不受影响）验证
- [x] 4.3 `system` 模式下加入 15 秒轮询（`unref` 定时器，间隔为常量，计时器可注入），读取结果变化才重建计划并更新状态，非 `system` 模式不轮询；用 `pnpm test packages/core/test/network-proxy-service.test.ts` 验证轮询发现系统代理开关、模式切换后停止轮询、关闭 runtime 后定时器释放
- [x] 4.4 实现连通性测试（设计 D7）：目标由网关决定（默认模型 provider `baseUrl` 的 origin、更新源 origin），`GET` + `redirect: "manual"` + 5 秒超时、不带凭据头，`via` 来自 `routeFor`，错误枚举映射集中一处，单飞（运行中重复调用返回当前运行），设置变化使结果作废并清空；用 `pnpm test packages/core/test/network-proxy-test.test.ts` 验证经代理可达、命中直连名单标「直连」、代理不可用标错误类型、超时、并发单飞、不含密钥头与账号密码
- [x] 4.5 在 `NekoRuntime` 暴露 `networkProxy()` / `setNetworkProxy()` / `resetNetworkProxy()` / `testNetworkProxy()` 与状态订阅入口，导出到 `packages/core/src/index.ts`；用 `pnpm test packages/core` 验证现有核心测试无回归

## 5. 网关契约与应用协议

- [x] 5.1 在 `packages/gateway/src/contract.ts` 新增 `NekoNetworkProxy`（`snapshot`、`set`、`reset`、`test`，密码三态用封闭联合），在 `server-services.ts` 增加 `StateHub` 与方法（设置变化、轮询变化、测试开始 / 结束、`lastProxyError` 变化都 `revision + 1` 并广播），在 `client-session.ts` 增加客户端封装并导出；用 `pnpm test packages/gateway/test/network-proxy.test.ts`（仿 `codemode-settings.test.ts`）验证：双端同步、未 attach 与重连取最新状态、无效地址 / 名单条目与持久化失败被拒绝且状态不变、测试状态同步、广播与错误不含密码
- [x] 5.2 把 `APPLICATION_PROTOCOL` 由 15 改为 16，同步更新把版本钉成 15 的 `packages/gateway/test/custom-providers.test.ts` 与 `packages/gateway/test/mcp.test.ts`；用 `pnpm test packages/gateway packages/core/test/application-version.test.ts packages/tui/test/gateway-startup.test.ts` 验证新旧协议互相被明确拒绝

## 6. Web 设置页

- [x] 6.1 在 `settings-shell.tsx` 的 `MENU` 于 `mcp` 与 `appearance` 之间加入 `network`（新增 `network` 图标），添加 `/settings/network` 路由与 `settings-network-page.tsx` 骨架，`zh` / `en` 字典补菜单与页面标题，`NO_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY` / `CIDR` / `PAC` / `SOCKS` 加入 `protected-terms.json`；用 `pnpm test packages/web/test/network-settings.test.tsx`（仿 `codemode-settings.test.tsx`）验证菜单顺序、`aria-current` 与窄屏菜单可点
- [x] 6.2 在 `lib/gateway.ts` / `lib/store.ts` 接入 `neko.network-proxy` 订阅与调用，实现状态卡（模式与来源、实际路由、生效来源、脱敏地址、直连名单含只读回环项、不受支持形态提示、最近代理错误）；网关状态未到达时页面显示加载中且选项 / 保存不可用；用同一测试文件验证默认状态、PAC / SOCKS 提示、状态未到达与多页同步
- [x] 6.3 实现三态单选与自定义表单（地址、账号、密码三态交互、直连名单文本域用共享校验、恢复默认确认、字段旁错误、失败保留表单内容、说明文字写明只作用于网关请求且新请求立即生效）；用同一测试文件验证保存成功后密码框清空并显示「已保存」、留空保留密码、无效输入不丢表单、恢复默认清空表单，并断言 DOM 与发出的请求之外找不到密码回显
- [x] 6.4 实现「测试连接」按钮与结果表（主机、经代理 / 直连、可达、耗时、错误类型；进行中置灰；设置变化后清除并提示结果只对应当前设置）；用同一测试文件验证通过、失败、进行中与保存后清除；再用 `pnpm test packages/web` 确认 CJK 扫描、字典对拍与主题对比度测试无回归，并用 `pnpm neko web` 在浏览器里手动打开 `/settings/network`，在浅色与深色主题、窄屏下各检查一遍

## 7. TUI `/network`（可单独延后，不阻塞 Web 与网关）

- [x] 7.1 新增 `packages/tui/src/network-ui.ts` 与 `/network` 命令（结构参照 `codemode-ui.ts` / `context-ui.ts`），面板显示模式与来源、路由、生效来源、脱敏地址、直连名单与不受支持提示，可切换三态与恢复默认，网关状态未到达时不允许提交，`/help` 列出命令；`zh` / `en` 字典补文案；用 `pnpm test packages/tui/test/network-ui.test.ts` 验证
- [x] 7.2 面板支持编辑自定义地址、账号、密码（遮罩，不回显已保存密码）、直连名单与触发测试，校验失败显示网关错误并保留输入，测试结果逐目标显示；用同一测试文件验证规格里的编辑、无效输入与运行测试场景，并用 `pnpm test packages/tui` 确认 CJK 扫描与字典对拍无回归

## 8. 打包、文档与整体验证

- [x] 8.1 确认 `scripts/build-release.ts` 把 `undici` 当外置依赖、发布包的 `dependencies` 含它；运行 `pnpm build:release` 与 `pnpm test:package`，验证 npm 安装 tarball 后网关冒烟启动且全局 `fetch` 已安装分发器
- [x] 8.2 确认桌面 runtime 暂存脚本按 lock 展开时带上 `undici`：运行 `node scripts/stage-desktop-runtime.ts` 后检查暂存目录里存在该包；在桌面端（Electron 内置 Node）手动冒烟一次模型请求与联网搜索经代理（实际范围与未覆盖项见 `verification.md`），并确认 `loadLoginShellEnv` 合并后的代理变量确实传到网关子进程（设计 D10）
- [x] 8.3 在 Node 22.19+ 与 Node 24 上各运行一遍 `pnpm test packages/core/test/network-dispatcher.test.ts packages/gateway/test/network-proxy.test.ts`，记录 Node 22 的结果（当前未验证）
- [x] 8.4 端到端手动验证：起一个本地转发代理，`pnpm neko web` 里依次验证「跟随系统」命中系统代理 / 环境变量、切到「自定义」后代理收到模型请求的 `CONNECT`、直连名单命中的主机不经过代理、停掉代理后状态卡出现最近代理错误且请求不回退直连、恢复默认后一切回到初始；把观察结果写进变更的验证记录
- [x] 8.5 文档：更新 `AGENTS.md`（`APPLICATION_PROTOCOL` 改 16，新增「网络代理」小节：文档与凭据位置、全局安装只在进程入口、子进程不注入、`neko update` 只用跟随系统计划），在 `README.md` 与其中文对应文档补网络代理说明（模式、来源优先级、直连名单语法、回环始终直连、行为变化提示）；用文档中的命令与路径逐条核对与实现一致，英文文档不含中文
- [x] 8.6 整体检查：`pnpm check` 与 `pnpm test`（协议常量与共享契约变更，值得跑完整套；不与其他完整测试同时运行），全部通过后再收尾

## Workflow follow-up

- 评审通过后用 `/openspec-archive-change` 归档，并确认 `openspec/specs/` 里 `network-proxy` 能力被创建。
- 发版说明需写明：`HTTPS_PROXY` / 系统代理现在会生效、如何改为「直连」、升级后需重启网关（应用协议 16），以及 Windows 系统代理与 Node 22 的验证状态。
