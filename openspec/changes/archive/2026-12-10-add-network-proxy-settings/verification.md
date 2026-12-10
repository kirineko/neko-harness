# 验证记录

记录 `add-network-proxy-settings` 实现后的验证过程与结果。环境：macOS（darwin arm64）、Node 24.15.0 与 22.19.0（fnm）、Electron 45.5.0（内置 Node v24.22.3）、`undici` 8.12.4。所有「代理」都是本机临时起的替身服务：对每个 `CONNECT` 记录请求行后返回 502，不向真实主机转发，也不使用真实密钥。

## 8.1 打包

- `pnpm build:release` 成功；`dist/cli.js`、`dist/gateway-main.js` 把 `undici` 当外置依赖（`scripts/build-release.ts` 以 `manifest.dependencies` 为外置列表）。
- `artifacts/neko-harness-0.6.9.tgz` 的 `package/package.json` 的 `dependencies` 含 `"undici": "8.12.4"`。
- `pnpm test:package`（npm 全局安装 tarball 后冒烟）新增检查：给 `neko web` 拉起的网关设置 `HTTPS_PROXY` 指向替身代理，连上网关后断言 `networkProxy` 快照来源为 `environment`，触发「测试连接」后替身代理收到 `CONNECT …:443`。证明发布包里的网关入口确实装了全局分发器。Node 24 与 Node 22.19.0 均通过（166 个文件）。

## 8.2 桌面端运行时

- `node scripts/stage-desktop-runtime.ts --out /tmp/…` 成功，暂存目录含 `node_modules/undici`（8.12.4），无符号链接。
- 用暂存的 `gateway.js` 加 Electron 二进制（`ELECTRON_RUN_AS_NODE=1`，与桌面端拉起网关的方式一致），隔离 `HOME` 与存储，设置 `HTTPS_PROXY`：快照来源 `environment`，「测试连接」后替身代理收到 `CONNECT api.deepseek.com:443` 与 `CONNECT registry.npmjs.org:443`。这证明 undici 在 Electron 内置 Node 上可加载并路由。
- 代理变量的传递：`apps/desktop/src/shell-env.ts` 的 `mergeShellEnv` 合并登录 Shell 探测到的全部变量，`gateway-host.ts` 只在 `bundled` 模式追加 `ELECTRON_RUN_AS_NODE`。新增 `apps/desktop/test/desktop-host.test.ts` 用例：登录 Shell 导出 `HTTPS_PROXY` / `https_proxy` / `NO_PROXY`，经 `loadLoginShellEnv` 与 `startDesktopGateway` 后出现在传给网关子进程的 `env` 里。
- 模型请求：用核心运行时（`installNetworkDispatcher` 后创建，等价于网关入口顺序）设置 `HTTPS_PROXY` 与假 `DEEPSEEK_API_KEY` 提交一个问题，替身代理收到 4 次 `CONNECT api.deepseek.com:443`（含重试），答复以 `Proxy response (502) !== 200 when HTTP Tunneling` 失败，`lastProxyError.code` 为 `proxy-unreachable`；没有回退直连。

## 8.3 Node 版本

| 范围 | Node 24.15.0 | Node 22.19.0 |
| --- | --- | --- |
| `network-dispatcher.test.ts` + `gateway/network-proxy.test.ts`（35 例） | 通过 | 通过 |
| `core/test/network*`、`system-proxy`、`gateway/network-proxy`、`packages/cli`（15 个文件 152 例） | 见 8.6 完整测试 | 通过 |
| `pnpm test:package` | 通过 | 通过 |

Node 22 只有 `node:sqlite` 的 `ExperimentalWarning`，与本变更无关（发布启动器已过滤）。

## 8.4 端到端（真实网关进程 + 替身代理）

网关用源码入口 `packages/gateway/src/main.ts` 启动，隔离 `HOME` 与存储，进程环境 `HTTPS_PROXY` 指向替身代理 A；客户端经 WebSocket 连接，依次操作：

1. 跟随系统：快照 `mode: system`、来源 `environment`、路由 `proxy`；「测试连接」两个目标都标 `proxy`，代理 A 收到 `CONNECT api.deepseek.com:443` 与 `CONNECT registry.npmjs.org:443`。
2. 切到自定义（替身代理 B，带账号密码，直连名单 `registry.npmjs.org`）：快照 `mode: custom`、来源 `saved`、`hasPassword: true`；测试结果 `api.deepseek.com` 经代理、`registry.npmjs.org` 标「直连」且可达；代理 B 只收到 `CONNECT api.deepseek.com:443`，代理 A 零请求。
3. 自定义地址改成无监听端口（即「停掉代理」）：两个目标都经代理失败，错误 `connection-refused`，`lastProxyError.code` 为 `connection-refused`；没有任何目标回退直连。
4. 恢复默认：`mode: system`、`modeSource: default`、`custom: null`、来源回到 `environment`、`lastProxyError: null`；再测试，代理 A 又收到两个 `CONNECT`。

界面侧：Web `/settings/network` 按任务 6.4 在浏览器手动检查过（浅色 / 深色、窄屏）。TUI `/network` 用 tuistory 手动检查过：面板展示、无效 `socks5://` 报错且保留输入、保存自定义（密码遮罩）、测试连接显示 `api.deepseek.com 经代理 可达 HTTP 401`（代理日志 `CONNECT api.deepseek.com:443 auth=yes`）与 `registry.npmjs.org 直连 可达`、恢复默认需二次确认并回到跟随系统。

## 未验证

- **Windows 系统代理读取（任务 2.2）**：`reg.exe query` 的解析只用夹具测过，没有在 Windows 真机上核对真实输出。发版说明需标注「Windows 系统代理未验证」。
- **桌面端 GUI**：没有启动打包后的桌面应用，只验证了暂存运行时在 Electron 内置 Node 上的网关行为与环境变量传递。
- **联网搜索（Tavily）**：没有单独触发；它与模型请求一样使用全局 `fetch`（`web-search/tavily.ts` 缺省 `fetchImpl = fetch`），由同一分发器路由，未做独立端到端检查。
- **真实上游代理**：替身代理一律返回 502，经代理成功完成 TLS 的场景由 `network-dispatcher.test.ts` 里的本地转发代理覆盖（HTTPS 目标发出带 `Proxy-Authorization` 的 `CONNECT`），没有对接真实商用代理或 PAC / SOCKS（这两种形态明确只提示不支持）。
- **Linux 桌面系统代理**：只读环境变量，不读 GNOME / KDE 设置（设计如此）。
