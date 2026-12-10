## Why

neko 的模型请求、联网搜索、技能市场、MCP HTTP 服务与更新检查都由网关进程发出，但现在没有任何代理支持：

- Node 的全局 `fetch` 不读 `HTTPS_PROXY` / `HTTP_PROXY`（在 Node 24.15 上实测：只设 `HTTPS_PROXY`，默认 `fetch` 仍直连），所以在需要代理的网络里，用户就算按习惯 `export HTTPS_PROXY=...` 也没有效果。
- 桌面端从 Dock / 开始菜单启动，拿不到终端里 export 的变量；macOS / Windows 上最常见的"系统代理"（系统设置里的 HTTP / HTTPS 代理）更是完全没被读取。
- 出了网络问题，用户无处确认「neko 到底有没有走代理、走的哪一个、哪些地址被排除」，只能看到零散的请求失败。
- 默认模型是国内直连的 DeepSeek，同时用户又需要代理访问其他服务，所以需要「按地址直连」的能力，而不是一刀切的全局开关。

目标是让网关里所有出站 HTTP(S) 请求有统一、可见、可配置的代理行为：默认「跟随环境」开箱即用，需要时可在设置页改成直连或手填自定义代理，并能看到当前状态、测试连通性。

## What Changes

- **新增网络代理能力（network-proxy）**：网关进程在启动时装配全局 HTTP 分发器，网关发起的所有 HTTP(S) 出站请求（模型服务、联网搜索、技能市场、MCP HTTP / OAuth、自定义服务模型探测、应用更新检查）统一经过它。运行时修改设置后，新发起的请求立即生效，不需要重启网关，也不影响已有会话。
- **三种模式（全局，非按会话）**：
  - 「跟随系统」（默认）：依次取环境变量（`HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`，大小写均可）→ 系统代理（macOS 读系统网络设置、Windows 读 Internet 选项；Linux 只读环境变量）→ 都没有则直连。
  - 「直连」：忽略环境变量与系统代理，所有请求直连。
  - 「自定义」：手填代理地址（`http://` / `https://`）、可选账号密码与「直连名单」（`NO_PROXY` 语法，支持域名后缀、`*` 通配、IP、CIDR 与端口）。
- **回环地址永远直连**：`localhost`、`127.0.0.0/8`、`::1` 在任何模式下都不经过代理，保证 Ollama 等本地模型服务与 MCP 回调不被误转发。
- **状态可见**：设置页的状态卡显示当前模式、生效来源（环境变量 / 系统代理 / 已保存 / 无）、生效代理地址（账号密码脱敏）、直连名单，系统代理里 neko 暂不支持的情形（PAC 自动配置、仅 SOCKS），以及最近一次代理环节错误（连接被拒绝、认证失败等）。代理不可用时请求直接失败，不会悄悄改走直连。
- **连通性测试**：设置页与 TUI 可一键测试，网关用短超时、不带任何密钥，向默认模型服务与更新源各发一次探测，返回每个目标"是否经过代理、是否可达、耗时、错误类型"。
- **凭据安全**：代理账号密码保存在 `~/.neko/credentials.json`（0600，沿用现有凭据存储），不进入配置文件、SQLite 文档、快照、日志或错误信息；回显只显示"已保存"。
- **网关契约（BREAKING）**：新增服务器级 `neko.network-proxy` 契约（状态订阅、设置、恢复默认、测试），**应用协议版本由 15 递增至 16**，沿用"版本不同即拒绝连接"的既有约束，不提供回退。
- **Web**：设置页新增「网络」栏目 `/settings/network`（状态卡、三态选择、自定义表单、测试按钮）。
- **TUI**：新增 `/network` 命令（状态、切换三态、编辑自定义地址与直连名单、测试）。该部分在任务清单里独立成组，可单独延后。
- **依赖**：根包与 core 新增精确锁版本的 `undici`（该版本已在 `pnpm-lock.yaml` 中作为 pi 的间接依赖存在），并确认发布包与桌面端 runtime 能带上它。

不在本次范围内：

- 不影响子进程：`bash` / `job` 工具启动的命令与 stdio MCP 服务继承网关原有环境变量，不被注入代理变量（避免把代理账号密码暴露给模型可读的环境）。
- 不支持 SOCKS 代理与 PAC / WPAD 自动配置，检测到时只在状态里提示。
- 桌面端 Electron 主进程自己的更新检查（`apps/desktop` 的 `updater.ts`）不在网关进程里，本次不改动。
- 不增加配置文件 `neko.config.json` 的代理字段，也不做按会话 / 按 provider 的代理；无头部署继续用环境变量。
- 移动端不增加设置入口，不提升移动 API 版本。

## Capabilities

### New Capabilities

- `network-proxy`: 网关出站 HTTP(S) 请求的代理模式、来源解析、直连名单、凭据保护、状态与连通性测试。

### Modified Capabilities

- `session-gateway`: 新增服务器级 `neko.network-proxy` 契约，应用协议版本 15 → 16。
- `web-ui`: 设置菜单新增「网络」栏目与对应页面。
- `terminal-ui`: 新增 `/network` 命令。

## Impact

- **core**：新增纯模块（模式 / 状态类型、校验、脱敏，浏览器安全，子路径导出供前端共用）与运行时模块（系统代理读取、分发器装配、直连名单匹配、连通性测试）；`NekoRuntime` 增加设置读写；新增 `app.neko.network-proxy` 文档；凭据存储增加代理账号密码条目；`application-version.ts` 协议常量；`cli/update.ts` 的检查路径应用默认模式。
- **gateway**：`contract.ts` 新增 `NekoNetworkProxy`；`server-services.ts` 增加状态 hub 与方法；`gateway.ts` / 入口在 runtime 打开前装配分发器；`client-session.ts` 增加客户端封装。
- **web**：设置菜单、`settings-network-page.tsx`、i18n（`zh` / `en`）、store / gateway；受保护术语（如 `NO_PROXY`、`HTTPS_PROXY`）加入 `protected-terms.json`。
- **tui**：`network-ui.ts`、`/network` 命令、`/help` 与 i18n。
- **依赖与打包**：根 `package.json` / `packages/core/package.json` 加 `undici`；`scripts/build-release.ts` 外置依赖与桌面 runtime 暂存脚本需带上它。
- **测试与文档**：协议版本被固定为 15 的现有测试（`custom-providers.test.ts`、`mcp.test.ts`）需要更新；`AGENTS.md` 的协议版本与新增"网络代理"小节同步更新。
- **未验证项**（实现阶段需要验证）：Windows 注册表读取、Node 22 上的行为、Electron 内置 Node 上的 `undici` 装配、SOCKS 以外的代理类型。
