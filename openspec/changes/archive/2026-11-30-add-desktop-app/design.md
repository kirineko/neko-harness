# Design

## Context

- 变更背景与范围见 [proposal.md](./proposal.md)，外部可观测行为要求见 `specs/*/spec.md`。
- 仓库现状与约束：
  - `packages/core` 与 `packages/gateway` 运行在 Node.js（`>= 22.19.0`）上，强依赖内置 `node:sqlite`、`node:worker_threads`（`@earendil-works/pi-codemode`）、`@earendil-works/pi-env` 本地命令执行，以及基于 Node-API v9 的原生模块 `sharp`；`scripts/build-release.ts` 已能用 `rolldown` 将 `gateway` 打成单文件入口并附带 `dist/client/` 与 `dist/skills/`。
  - `packages/web` 前端 SPA 启动时请求 `/api/info` 获取 `gatewayWs` 与 `serverId`，随后直连网关 Chord v2 WebSocket（`APPLICATION_PROTOCOL = 13`）；本机打开工作区（`/api/local/session`、`/api/open`）与手机配对管理（`/api/mobile/*`）走同源 HTTP 请求；外观、界面语言、面板宽度和外部打开目标均保存在浏览器 `localStorage` 中。
  - 参考项目 `doc_agent` 已验证「无 Apple Developer ID / Windows Authenticode 商业证书 + 应用层非对称密钥对签名 `.sig` + 静态 `latest.json`（`Cache-Control: no-cache`）+ 阿里云 OSS 主渠道与 GitHub Release 备渠道 + 全局更新进度遮罩与过期临时产物清理」的发版与自更新闭环。
  - 唯一发版工作流 `.github/workflows/release.yml` 绑定了 npm Trusted Publisher（文件名 `release.yml` 与 `npm` environment 不可改名）。

## Goals / Non-Goals

**Goals:**
- 零分叉复用 `packages/web` 客户端与本机管理逻辑，保持浏览器版 `neko web` 与桌面版 `neko harness` 界面、路由、快捷键和双语文案一致，不提升网关协议版本。
- 让 `gateway` 子进程在桌面安装包内以与 npm 发布包一致的普通文件系统目录运行，规避 `.asar` 归档对 `worker_threads`、`sharp` 与内置技能目录扫描的兼容风险。
- 在不依赖商业操作系统证书的前提下，用纯 Node `node:crypto` Ed25519 实现防篡改、防降级重放的跨平台自动更新与双通道回退。

**Non-Goals:**
- 不引入 `Squirrel.Mac` / `electron-updater`（其在无 Apple Developer ID 签名时无法在 macOS 上通过系统签名校验）。
- 不做常驻系统托盘后台守护、多窗口会话隔离或自定义无边框窗口标题栏。
- 本次 CI 构建不产出 `darwin-x64` 或 Linux 安装包（开发态与单元测试仍保持三端可跑）。

## Decisions

### D1 工作区包结构、Electron 版本锁定与 `extraResources/runtime` 布局

```text
neko harness.app / resources/ (或 Windows resources/)
  +-- app.asar                  # Electron 主进程与 preload 最小打包产物
  +-- runtime/                  # extraResources 普通目录（非 ASAR）
        +-- gateway.js          # build:release 产出的网关启动器
        +-- gateway-main.js     # 网关主 bundle
        +-- skills/             # 内置技能目录（BUILTIN_SKILLS_DIR 原样命中 ./skills/）
        +-- client/             # packages/web/dist/client 静态资源
        +-- package.json        # 暂存脚本生成：{ "type": "module" } + 根 dependencies 精确版本（name 不得为 `neko-harness`）
        +-- node_modules/       # 独立生产安装产出的实体目录（无符号链接），仅含当前目标平台的原生二进制
```

- 在 `pnpm-workspace.yaml` 显式加入 `apps/desktop`（不写通配 `apps/*` 以免干扰 Flutter 目录 `apps/mobile`）；`apps/desktop` 为 `private: true`，精确锁定内置 Node `>= 22.19.0` 的 Electron 与 `electron-builder` 版本，打包脚本启动时校验 Electron 内置 Node 版本满足根 `package.json` 的 `engines.node`。
- 新增组装脚本 `scripts/stage-desktop-runtime.ts`：先确保完成 `pnpm build:release`，再将 `dist/{gateway.js,gateway-main.js,skills,client}` 复制到 `apps/desktop/build/runtime/`，并按下列规则生成运行时依赖，由 `electron-builder` 作为 `extraResources` 原样拷入应用包：
  - **ESM 边界**：`gateway.js` / `gateway-main.js` 是 `format: "esm"` 产物（`build-release.ts` 将根 `dependencies` 保持 external），脚本必须在 `runtime/` 写入含 `"type": "module"` 与根 `dependencies` 精确版本的 `package.json`，否则 Node 会按 CommonJS 解析 `.js`。该 `package.json` 的 `name` 不得为 `neko-harness`：`packages/core/src/application-updates.ts` 的 `installedVersion` 读取相对网关 bundle 的 `../package.json`（打包后即 `resources/package.json`，该路径本身不存在，结果恒为空）且只认 `name === "neko-harness"`。`runtime/package.json` 使用不同名字是纵深防御：即使布局日后变化，自管网关的 npm「已安装版本」也不会被误判，不产生与桌面更新相冲突的 CLI 升级状态。
  - **实体依赖**：仓库 pnpm 为严格符号链接布局，不能直接复制 `node_modules`（打包后尤其在 Windows 上符号链接会失效）。脚本 MUST 以仓库 `pnpm-lock.yaml` 为唯一版本来源做生产展开：使用 `node-linker=hoisted` 的 pnpm 生产安装（`--prod --frozen-lockfile`，如 `pnpm deploy --prod` 或临时配置后的等价命令，具体命令在实现时以可对根包生效的方式验证），CI 与本机均可在已有 pnpm store 下 `--offline` 复现，禁止对生成的 `package.json` 做无 lockfile 的 `npm install`（会重新在线解析传递依赖，与精确锁定的版本漂移，也使离线与沙箱环境下的测试不稳定）。展开须在与目标平台一致的 CI runner 上执行，使 `sharp` 等原生可选依赖按本机平台解析；暂存测试断言展开结果中每个包的版本与 `pnpm-lock.yaml` 一致且目录内无符号链接。
  - **平台裁剪与完整性校验**：仅保留目标平台与架构的 `@img/sharp-*` 与 `@earendil-works/pi-env` 的 `pi-env-<platform>-<arch>` 守护进程二进制（该包 `bin/` 下含多平台目录），并断言 `@silvia-odwyer/photon` 的 `photon_rs_bg.wasm`、`pi-codemode` worker 入口文件与内置 `skills/` 均存在；缺失或混入其他平台二进制时脚本失败。
- 桌面主进程拉起自管网关时，以 `ELECTRON_RUN_AS_NODE=1` 环境变量调用 `process.execPath` 执行 `extraResources/runtime/gateway.js`。这样既无需额外捆绑第二份 Node 可执行文件，又让 `gateway`、`pi-codemode` worker、`node:sqlite` 与 `sharp` 全部运行在真实文件系统路径上。该变量只能出现在网关子进程的**启动环境**中：它由 `ensureNekoGateway` 新增的可选 `env` 覆盖传入（不写入 Electron 主进程自身的 `process.env`），且网关入口（`gateway-main`）在启动后第一时间执行 `delete process.env.ELECTRON_RUN_AS_NODE`，保证 `bash` / `job` 工具、stdio MCP 服务器及经工具拉起的其他 Electron 应用（如 VS Code、Cursor）不继承该变量。
- **版本单一事实来源**：桌面包版本取自根 `package.json`，`apps/desktop` 打包时经 `electron-builder` 的 `extraMetadata.version` 注入，`packages/web` 构建的 `NEKO_BUILD_VERSION` 与之相同；`apps/desktop/package.json` 不手工维护版本号，`scripts/release-preflight.ts` 与 `docs/dev/releasing.md` 的发版流程无需新增版本维护点，并以测试断言两处一致。
- **工具链接入**：`vitest.config.ts` 的 `include` 追加 `apps/desktop/test/**/*.test.{ts,tsx}`，根 `tsconfig.json` 的 `include` 追加 `apps/desktop/src/**/*.ts` 与 `apps/desktop/test/**/*.ts`（或为其建立独立 tsconfig 并接入根 `pnpm check`），确保根级 `pnpm test` 与 `pnpm check` 不会静默跳过桌面包。
- 备选方案：把 `gateway` 与 `node_modules` 一并塞进 `app.asar` 并配置 `asarUnpack`。`worker_threads`、动态模块解析与相对路径扫描在跨平台 ASAR 边界极易踩坑，不如独立的 `extraResources/runtime/` 清晰可靠。

### D2 特权协议 `neko-app://app`、进程内 `/api/*` 路由与窗口安全边界

- 在 `app.whenReady()` 之前调用 `protocol.registerSchemesAsPrivileged` 注册 `neko-app`（开启 `standard`、`secure`、`supportFetchAPI`、`corsEnabled`），固定主窗口加载地址为 `neko-app://app/`。
  - 固定 `origin`（`neko-app://app`）彻底解决了 `startWebServer({ port: 0 })` 每次重启更换端口导致 `localStorage`（`neko.appearance`、`neko.language`、`neko.panelWidth`、`neko.openTarget`）丢失的问题，同时不再占用任何本地 HTTP 端口。
- 在 `packages/web` 中将 `/api/info`、`/api/local/session`、`/api/open` 与 `/api/mobile/*` 的路由分发逻辑抽离为既可接受 Node `IncomingMessage/ServerResponse`、也可被进程内内存请求调用的本机接口层：
  - `neko web` HTTP 服务器继续走 `local-guard.ts` 的回环 socket + `Host` + `Origin` (`http:`) + `x-neko-csrf` 守卫。
  - 桌面主进程的 `protocol.handle("neko-app", ...)` 将 `/api/*` 请求转发至同一套本机业务处理器：校验请求发起方确认为主窗口受信任源（`Origin` 为空或 `neko-app://app`，且 `Sec-Fetch-Site` 缺省或为 `same-origin`）并继续强制写操作携带 `x-neko-csrf` 令牌；其余路径按 SPA 静态文件规则从 `runtime/client/` 读取回退 `index.html`。
  - 实现时必须以 Electron 实机测试确认渲染进程对 `neko-app://app/api/*` 发起 `fetch` 时实际携带的 `Origin` 与 `Sec-Fetch-Site`（同源 GET 通常不带 `Origin`），并据此固化守卫判定，确保与 `local-guard.ts` 的判定顺序和失败语义一致（跨源或来源不明一律 403）。
  - 静态资源服务从 `packages/web/src/server.ts` 抽为 HTTP 与 `neko-app://` 共用的纯函数，其 MIME 表补全 `.woff`、`.ttf`（KaTeX 字体）等缺项，并以测试断言前端构建产物里出现的每种扩展名都有对应 MIME。
- 窗口安全配置：`BrowserWindow` 启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。监听 `webContents` 的 `will-navigate` 与 `setWindowOpenHandler`：阻止一切非 `neko-app://app` 导航，仅对合法的 `http:` 与 `https:` 外链调用 `shell.openExternal` 在系统默认浏览器打开，其余协议直接拒绝。
- 备选方案：桌面主进程仍启动 `127.0.0.1` 固定端口 HTTP 服务器。固定端口会与用户本地启动的 `neko web` 或其他程序冲突，回退随机端口又会清空 `localStorage`，故采用特权协议。

### D3 登录 Shell 环境补齐、共享 `~/.neko` 网关与窗口生命周期

- **登录 Shell 环境补齐（macOS / Linux）**：
  - 从 Finder / Dock 启动时，GUI 进程的 `PATH` 仅含系统基础目录，缺少 Homebrew、`nvm`/`fnm`、`uv`/`python3`、`code` 及用户在 `.zshrc`/`.bashrc` 中导出的模型 API Key。
  - 主进程启动早期在 POSIX 非终端环境下运行一次受限子进程：`${SHELL || "/bin/sh"} -ilc '<唯一起始标记>; env -0; <唯一结束标记>'`（只依赖 shell 与 `env`，不依赖用户是否安装 Node；按首尾标记截取、忽略 rc 文件的额外输出，`stdin: "ignore"`，硬超时 `3000ms`），提取环境变量并与当前 `process.env` 合并（以解析出的 `PATH` 与补齐的用户变量更新主进程派发给 `gateway` 与 `open-target` 的环境字典）。超时或非零退出时立即杀死探测子进程并静默回退原 `process.env`，绝不阻塞启动。
- **网关复用与关停**：
  - 默认使用 `DEFAULT_STORAGE_PATH`（`~/.neko/neko.sqlite`），工作目录默认取用户主目录（已登记的工作区列表由 `~/.neko` 数据库恢复）。
  - 复用 `ensureNekoGateway`：为 `gateway-spawn.ts` 增加可选 `command`（取代当前固定的 `gatewayCommand`，使其指向 `process.execPath` + `runtime/gateway.js`）与可选 `env`（替代当前写死的 `process.env`，承载登录 Shell 合并环境与 `ELECTRON_RUN_AS_NODE=1`）覆盖；若本机已有兼容网关则 `spawned = null` 直接接入；若无活跃网关则拉起内置网关。
  - **协议不兼容不得阻断窗口**：`gateway-spawn.ts` 的 `probeAddress` 遇 `ApplicationProtocolError` 会重新抛出。桌面主进程 MUST 捕获该错误（及其他网关启动失败），仍创建主窗口并加载 `neko-app://app/`；进程内 `/api/info` 在无可用网关句柄时返回 `gatewayIncompatible: true`（协议不兼容）或 `gatewayError`（其他失败，文本经截断）及已知的外部网关地址，前端据此直接按 `incompatible` 状态展示「请重启外部本地网关」并停止重试，不尝试再拉起第二个网关。窗口生命周期与退出流程在无网关句柄时同样正常（无自管网关需关闭）。
  - 生命周期：Windows / Linux 在 `window-all-closed` 触发 `app.quit()`；macOS 在 `window-all-closed` 保持进程存活，`activate` 时若无窗口则重建主窗口；`before-quit` 拦截退出流程，异步等待 `gateway.close()`（仅当 `spawned !== null` 时终止自管网关）完成后再真正退出进程。
- **窗口尺寸记忆**：将窗口位置、宽高与最大化状态原子保存在 `~/.neko/desktop-window.json`；恢复时校验矩形与当前可用显示器工作区存在交集，避免外接显示器拔出后窗口落在屏幕外。

### D4 应用层 Ed25519 验签更新器、双源回退与平台原地替换

```text
CI (release.yml)                               Desktop Main Process
----------------                               --------------------
build .app.tar.gz / *-setup.exe                startup(+3s) + 2h timer + focus(>=30m)
        |                                                |
        v                                                v
sha512 + canonical message                     fetch latest.json (no-store):
"neko-harness-update-v1\n<ver>\n<plat>\n<sha>"   [1] Aliyun OSS --> [2] GitHub Release
        |                                                |
        v (sign with NEKO_UPDATER_PRIVATE_KEY)           v
emit .sig + latest.json                        push DesktopUpdateState via IPC
upload to OSS (no-cache) & GH Release                    |
                                                         v (user clicks Update)
                                               stream bundle (OSS -> GH fallback)
                                               compute sha512 & verify Ed25519 pubkey
                                                         |
                                                         v
                                               stop owned Gateway -> apply & relaunch
```

- **为什么自研 Ed25519 更新器而非 `electron-updater`**：
  - `electron-updater` 在 macOS 强依赖 `Squirrel.Mac`（`ShipIt`），无 Apple Developer ID 商业签名时系统校验必败；Windows 侧关闭 Authenticode 后仅靠明文 YAML 的 `sha512` 也缺乏独立私钥签名保护。
  - Node `>= 22.19` 原生 `node:crypto` 直接支持 Ed25519 `sign` / `verify`。将签名绑定到规范化载荷 `"neko-harness-update-v1\n" + version + "\n" + platformKey + "\n" + sha512Hex`，客户端边流式写临时文件边算 `sha512`，下载完毕用构建期内置的 Ed25519 公钥（SPKI Base64）校验签名：默认值是提交在 `apps/desktop` 源码里的公开公钥常量；仅当构建环境变量 `NEKO_UPDATER_PUBLIC_KEY` 显式设置时才覆盖（只用于 `workflow_dispatch` 演练，见 D7），正式 tag 构建 MUST 忽略该覆盖并校验产物内置公钥等于源码常量，既无需将百兆安装包读入内存，又能防止跨版本或跨平台包体替换攻击。
- **`latest.json` 结构与双源回退**：
  - 顶层包含 `version`、`notes`、`pub_date` 与 `platforms`（键名为 `darwin-arm64`、`win32-x64`），每项含主地址 `url`（OSS）、备用地址 `fallbackUrl`（GitHub Release 同名资产）、`signature`（Base64 Ed25519 签名）与 `size`（字节数，供缺失响应头时兜底进度计算）。
  - 客户端内置默认端点列表：若构建期注入了主分发渠道根地址（由 CI 环境变量 `OSS_BUCKET` + `OSS_REGION` 或 `NEKO_OSS_BASE_URL` 推导），依次请求主渠道 `<ossBase>/latest.json` 与备用渠道 GitHub Releases `latest.json`；未注入主渠道地址时直接请求备用渠道。单源请求带 `cache: "no-store"` 与 `10s` 超时；下载包体同样先试清单中的主地址 `url`，连接失败、超时或非 2xx 时自动切换 `fallbackUrl`（GitHub Release 同名资产）。
- **各平台无商业证书原地安装闭环**：
  - **macOS (`darwin-arm64`)**：
    1. `electron-builder` 关闭自动商业证书发现（`CSC_IDENTITY_AUTO_DISCOVERY=false`），保留 Apple Silicon 必需的 ad-hoc 签名（`identity: "-"`），同时产出首次安装的 `.dmg` 与应用内更新用的 `.app.tar.gz`（对 `.app` 目录打包以保留符号链接与可执行位）。
    2. 路径可写性前置检查：从 `process.execPath` 定位当前 `.app` 包路径；若路径位于 `/Volumes/`（用户直接在挂载的 `.dmg` 内运行）或对 `.app` 自身及父目录无写权限，立即拒绝启动更新并返回可读提示（请先移入 `/Applications`）。
    3. 下载与验签通过后，在临时目录 `neko-harness-<ver>-updater-<id>/` 解压 `.app.tar.gz`，对解压出的 `neko harness.app` 执行 `/usr/bin/xattr -cr` 清除潜在隔离扩展属性并确认 `Contents/MacOS/` 主可执行文件存在。
    4. 优雅停止自管 `gateway`，随后拉起 `detached: true, stdio: "ignore"` 的独立 `/bin/sh` 替换脚本并调用 `app.quit()`：脚本等待原 PID 退出后，将原 `.app` 原子重命名为同目录备份、移入新 `.app`（若移入失败则回滚备份），清理临时目录并通过 `/usr/bin/open -n <appPath>` 重新拉起新版应用。
  - **Windows (`win32-x64`)**：
    1. `electron-builder` 产出 NSIS `neko-harness_<ver>_x64-setup.exe`（`oneClick: false` 或支持被动覆盖安装至用户目录，无需管理员提权即可升级）。
    2. 下载至临时目录并完成 Ed25519 验签后，优雅停止自管 `gateway`。NSIS 以 `/S` 静默运行时默认安装到缺省目录且完成后不会自动启动应用，因此：安装器调用 MUST 追加 `/D=<当前安装目录>`（取自 `process.execPath` 所在目录，且 `/D=` 必须是最后一个参数、路径不加引号），保证用户自定义过安装目录时原地覆盖；辅助进程 MUST NOT 是安装目录下的任何可执行文件（含 `process.execPath` 加 `ELECTRON_RUN_AS_NODE=1`）：Windows 会锁定正在运行的 exe，NSIS 覆盖安装会因此失败，辅助进程的工作目录同样不得落在安装目录内。因此定案为：把临时脚本 `neko-harness-<版本>-updater-<随机id>.cmd` 写入 `os.tmpdir()`（命名符合下方过期清理规则，由清理兜底），以系统 `cmd.exe /c` 启动，选项为 `cwd: os.tmpdir()`、`windowsHide: true`、`detached: true`、`stdio: "ignore"`，并 `unref()`。脚本依次：等待原主进程 PID 退出（轮询 `tasklist` 并设上限）→ 执行已验签的 `setup.exe /S /D=<安装目录>` 并等待其结束 → 启动新版 `neko harness.exe` → 自删脚本与已用完的安装包。主进程拉起脚本后调用 `app.quit()` 释放文件锁。安装器退出码非零或新版未能启动时，用户手动重新启动应用即可恢复，遗留的临时安装包由启动时的过期清理兜底。
- **残留临时文件异步清理（对齐 `doc_agent`）**：
  - 应用启动后异步扫描 `os.tmpdir()`（最多扫描 512 项），仅匹配 `neko-harness-<X.Y.Z>-updater-*` 临时目录与临时 `.cmd` 脚本、以及 `neko-harness_<X.Y.Z>_x64-setup.exe` 临时安装包（严格校验三段稳定版本号格式），删除 `birthtime/mtime` 距今超过 24 小时的条目，错误静默忽略。

### D5 前端更新桥接、外部旧网关协同与全局进度遮罩

- **Preload 最小桥接**：`window.nekoDesktop` 仅暴露结构化克隆安全的四个方法：
  - `getUpdateState(): Promise<DesktopUpdateSnapshot>`
  - `subscribeUpdateState(cb: (state: DesktopUpdateSnapshot) => void): () => void`
  - `checkForUpdates(): Promise<DesktopUpdateSnapshot>`
  - `startUpdate(): Promise<void>`
  其中 `DesktopUpdateSnapshot` 包含 `checkState`、`latestVersion`、`notes`、`phase`（`"idle" | "downloading" | "installing" | "error"`）、`downloadedBytes`、`totalBytes`、`error`。
- **与 `application-updates` 状态机整合**：
  - 普通浏览器环境（`window.nekoDesktop === undefined`）：完全保持现有 npm `UpdateChecker` 与复制 `neko update` 命令行为不变。
  - 桌面宿主环境（`window.nekoDesktop !== undefined`）：
    1. 协议不兼容（`incompatible`，含 D3 中主进程因 `ApplicationProtocolError` 未取得网关句柄的情形）或连接了外部旧版 CLI 网关（`gatewaySpawned === false` 且网关运行版本低于桌面前端版本）优先报告 `incompatible` / `restart-service`，提示重启外部本地网关，避免误导用户重复下载桌面安装包。
    2. 在桌面壳下 `UpdateNotice`（`packages/web/src/client/components/update-notice.tsx`）与 `useUpdateAction` 区分处理：**保留** `incompatible` 与 `restart-service`；**屏蔽** `install`（复制 `neko update`）、`refresh-page`、`restart-tui` 等仅面向 CLI/浏览器的动作。外部网关因仍开启 npm 更新检查而报告的 `install` 因此不会在桌面端出现。
    3. 其余情况下改由 `DesktopUpdateSnapshot` 驱动：当存在高于 `RUNNING_VERSION` 的已验证桌面版本时，顶栏 `UpdateNotice` 与 `/about` 页展示新版本号与「立即更新并重启」按钮。
    4. 点击「立即更新并重启」时，先校验无未发送图片附件与进行中提交，再保存升级草稿，然后调用 `window.nekoDesktop.startUpdate()`。注意现有 `packages/web/src/client/lib/upgrade-draft.ts` 的 `readUpgradeDraft` / `saveUpgradeDraft` / `removeUpgradeDraft` 全部基于 `sessionStorage`，应用进程退出重启后会被清空，因此该模块 MUST 扩展为可选存储后端：桌面更新路径使用 `localStorage`（固定特权源下跨重启保留），草稿记录追加保存时间戳并带短有效期（如 10 分钟，过期视为无草稿），新版启动读取后立即移除；`removeUpgradeDraft` 同步增加 `storage` 参数。浏览器 `reloadForUpgrade` 路径保持 `sessionStorage` 行为不变，并以测试覆盖两种后端。
- **全局进度遮罩 `UpdateProgressOverlay`**：
  - 挂载于 Web 应用根组件，当 `desktopUpdate.phase === "downloading" || "installing"` 时渲染 `z-[60]` 半透明阻断遮罩与居中主题卡片（遵循全站 `sakura / light / dark` design tokens，不写硬编码字面量色）：
    - `downloading` 且 `totalBytes > 0`：SVG 圆环按百分比填充，显示中英双语「正在下载 vX.Y.Z… N%」。
    - `downloading` 且无 `totalBytes`：旋转圆环加「正在下载更新…」。
    - `installing`：旋转圆环加「正在安装，即将重启…」。
    - 失败时 `phase` 回落并弹出页内错误通知，遮罩立即消失，保留原草稿供用户继续使用。

### D6 同源像素小鲸鱼图标生成流水线

- 在 `packages/web`（或 `packages/core` 纯数据模块）抽离共享像素小鲸鱼定义（`28x21` 主矩阵 `WHALE_GRID`、`24x16` 紧凑矩阵 `WHALE_SPRITE` 及标准浅色小鲸鱼色板：`#12265e` 轮廓、`#0b1942` 眼睛、`#356bf6` 身体、`#82b4ff` 高光、`#7cc8ff` 喷水、`#ffffff` 肚皮、`#bce4ff` 阴影、`#ff9bb3` 腮红），Web `WelcomeWhale`、Favicon 测试与桌面图标脚本共用同一数据源。
- 新增 `scripts/generate-desktop-icons.ts`：
  - 使用根依赖 `sharp` 按整数倍最近邻缩放渲染，禁止双线性模糊插值。
  - 针对 macOS `.icns`（16 至 1024px 标准 iconset 槽位）与大尺寸窗口图标：在 Apple HIG 规范的圆角矩形安全区（1024px 画布中 `824x824` 圆角底板，柔和浅蓝粉底色 `#f4f9ff` -> `#fff5f8` 加细微内描边）中央绘制整数倍放大的 `28x21` 像素小鲸鱼，保证 `#12265e` 深蓝轮廓在深色程序坞与任务栏上清晰醒目。
  - 针对 Windows `.ico`（内嵌 16 / 24 / 32 / 48 / 64 / 128 / 256 PNG 帧）：16px 与 24px 帧采用 `24x16` 紧凑小鲸鱼矩阵以保持极小尺寸像素可读，32px 及以上采用带底板的 `28x21` 矩阵。
  - 直接用纯 TypeScript 拼装标准 ICNS 与 ICO 二进制容器头，使图标生成脚本在 Linux / macOS / Windows 上均可无外部系统工具运行并通过单元测试校验尺寸与魔数。

### D7 发布流水线 `release.yml` 与密钥配置

- 保持 `.github/workflows/release.yml` 文件名与 `publish` job 的 `environment: npm` 不变。
- 在 `preflight` 之后并行增加：
  - `desktop-check`（`ubuntu-26.04`）：验证桌面包类型检查、更新器 Ed25519 验签/回退/清理单测、特权协议路由单测与图标生成测试。
  - `desktop-build`（矩阵：`macos-latest` 构建 `darwin-arm64` 的 `.dmg` 与 `.app.tar.gz`，`windows-latest` 构建 `win32-x64` 的 `*-setup.exe`）：先执行 `pnpm build:release` 与运行时组装，再打包桌面产物并用 `NEKO_UPDATER_PRIVATE_KEY` 签出 `.sig`，上传 `desktop-*` artifacts。公钥策略：正式 tag 发布缺少该 Secret MUST 直接失败，且构建忽略 `NEKO_UPDATER_PUBLIC_KEY` 覆盖、校验产物内置公钥与源码常量一致；仅 `workflow_dispatch` 演练且未配置该 Secret 时，构建脚本生成一次性临时密钥对，经 `NEKO_UPDATER_PUBLIC_KEY` 注入临时公钥并用其做签名自检，演练产物不上传发布，从而临时公钥不可能进入正式包。
- `publish` job 的 `needs` 更新为 `[preflight, verify, android-check, android-build, desktop-check, desktop-build]`，确保桌面端构建失败时不会提前发出残缺版本的 npm 包。
- `github-release` job 当前只 `sparse-checkout: docs/releases` 且没有 Node：本变更 MUST 把 `scripts` 与根 `package.json` 加入 `sparse-checkout`，并增加 `actions/setup-node@v7`（`node-version: '24.x'`，与其他 job 一致）后，再下载 `apk` 与 `desktop-*` artifacts，调用 `scripts/generate-desktop-latest.ts` 汇总签名与发布说明生成 `latest.json`：
  - 当仓库已配置 OSS 凭据与目标存储桶环境变量时，安装 `ossutil` v2 将桌面产物上传至 `oss://<bucket>/releases/v<version>/` 并将 `latest.json` 以 `--cache-control no-cache --content-type application/json` 上传至 `oss://<bucket>/latest.json`。
  - 将 APK、桌面安装包、更新包、`.sig` 与 `latest.json` 一并上传至 GitHub Release `v<version>`（`--clobber` 幂等可重跑）。

## Risks / Trade-offs

- [无 Apple Developer ID 公证导致首次下载 `.dmg` 触发 macOS Gatekeeper 提示] → 与 `doc_agent` 一致，在 README 与发布说明中说明首次安装遇拦截时的系统设置放行方式；一旦用户完成首次放行，后续应用内通过进程内流式下载与 `xattr -cr` 解压的 `.app.tar.gz` 不会附加浏览器下载隔离标记，可顺畅原地更新；未来接入 Apple 证书时无需改动更新协议。
- [Ed25519 更新私钥丢失将导致旧版客户端无法验证新包] → 在 `docs/dev/releasing.md` 明确密钥生成命令（`scripts/desktop-updater-keygen`）、GitHub Secret `NEKO_UPDATER_PRIVATE_KEY` 备份要求与公钥轮换流程。
- [`latest.json` 被代理或未来接入的 CDN 缓存导致推送延迟] → OSS 上传显式指定 `--cache-control no-cache`，客户端请求强制 `cache: "no-store"`。
- [Windows 更新时网关或 MCP 子进程持有文件句柄阻塞覆盖] → 更新安装器拉起前先在主进程 `await gateway.close()` 完整释放 SQLite 与全部 MCP `stdio` 子进程，再退出 Electron 主进程。
- [`sharp` 跨架构打包体积膨胀] → `stage-desktop-runtime.ts` 仅拷贝目标平台与架构对应的单个 `@img/sharp-*` 包，剔除其他平台二进制与开发依赖。

## Migration Plan

1. 生成桌面更新器 Ed25519 密钥对：公开公钥写入桌面端源码验签常量，私钥与对象存储主渠道凭据存入仓库 CI Secrets（构建期从环境变量推导主渠道地址，规范与配置文件中不写入具体实例地址或密钥内容；未配置主渠道前自动退回纯 GitHub Release 通道）。
2. 先通过 `gh workflow run release.yml` 执行手动演练，验证 Linux / macOS / Windows 测试、Android 构建及 `darwin-arm64` + `win32-x64` 桌面安装包与更新包签名构建全绿。
3. 首个包含桌面端的稳定版 `vX.Y.Z` 发版后，用户从 OSS 或 GitHub Release 下载 `.dmg` / `*-setup.exe` 完成首次安装；后续版本即可通过应用内推送横幅一键升级。
4. 回滚策略：若某次版本发现问题，发布新补丁号 `vX.Y.(Z+1)` 覆盖 `latest.json` 即可将已安装客户端升级至修复版；桌面端与 CLI 共用 `~/.neko` 且不改存储 schema，用户随时可切回 `neko web` 或 `neko tui`。
