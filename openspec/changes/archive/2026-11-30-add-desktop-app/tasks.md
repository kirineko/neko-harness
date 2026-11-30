# Tasks

## 1. 工作区脚手架与同源像素小鲸鱼图标流水线

- [x] 1.1 在 `pnpm-workspace.yaml` 显式加入 `apps/desktop`，创建 `apps/desktop/package.json`（`private: true`，锁定内置 Node `>= 22.19.0` 的 Electron 与 `electron-builder` 版本）及 TypeScript 配置，并把 `apps/desktop` 接入根工具链（`vitest.config.ts` 的 `include` 追加 `apps/desktop/test/**/*.test.{ts,tsx}`，根 `tsconfig.json` 或独立 tsconfig 覆盖 `apps/desktop` 源码与测试并纳入 `pnpm check`）；版本号取自根 `package.json`（打包时经 `extraMetadata.version` 注入，不在 `apps/desktop/package.json` 手工维护）；运行 `pnpm install` 并运行单测验证 Electron 内置 Node 版本满足根 `package.json` 的 `engines.node` 要求，且确认 `pnpm test apps/desktop` 与 `pnpm check` 确实会覆盖桌面包
- [x] 1.2 从 `packages/web` 抽离与 TUI 同源的像素小鲸鱼共享数据模块（`28x21` 主矩阵、`24x16` 紧凑矩阵及标准配色），实现 `scripts/generate-desktop-icons.ts` 通过 `sharp` 最近邻整数倍缩放生成 macOS `.icns`、Windows 多尺寸 `.ico` 与窗口 PNG 图标，运行 `pnpm test packages/web apps/desktop` 验证 Web 欢迎页与 Favicon 行为不变且生成的 `.icns` / `.ico` 容器头与各尺寸帧合法

## 2. 本机接口复用、网关命令扩展与桌面宿主核心（web / desktop）

- [x] 2.1 在 `packages/web` 抽离可同时服务回环 HTTP 与桌面进程内调用的本机接口路由（`/api/info`、`/api/local/session`、`/api/open`、`/api/mobile/*`）及受信任桌面源守卫，并为 `ensureNekoGateway` 增加可选 `command` 与 `env` 覆盖（不污染调用方 `process.env`）、让网关入口启动后立即移除 `ELECTRON_RUN_AS_NODE`、把静态资源服务抽为 HTTP 与特权协议共用的函数并补全 `.woff` / `.ttf` 等 MIME；运行 `pnpm test packages/web packages/gateway` 验证回环 HTTP 跨站拒绝、CSRF 校验、桌面受信任特权源用例、`env` 覆盖生效，以及网关子进程（`bash` / `job` 工具）环境中不含 `ELECTRON_RUN_AS_NODE` 全部通过
- [x] 2.2 在 `apps/desktop` 实现 POSIX 登录 Shell 环境有界探测（只用 `env -0` 加唯一首尾标记，不依赖 Node；含超时回退）、窗口位置尺寸持久化（`~/.neko/desktop-window.json` 含离屏复位）、`neko-app://app` 特权协议处理（SPA 静态托管与 `/api/*` 内存路由）、外部链接拦截（仅 `http:` / `https:` 交系统浏览器打开）以及基于 `ELECTRON_RUN_AS_NODE=1` 的 `~/.neko` 网关复用与标准桌面退出生命周期，并在 `ApplicationProtocolError` 或网关启动失败时仍打开窗口、经 `/api/info` 下发 `gatewayIncompatible` / `gatewayError`；运行 `pnpm test apps/desktop` 验证环境探测、协议安全边界、外链拦截、网关生命周期与「不兼容外部网关仍可打开窗口」单测通过，并在 Electron 实机确认 `neko-app://app` 下 `fetch` 实际携带的 `Origin` / `Sec-Fetch-Site` 与守卫判定一致

## 3. Ed25519 签名更新器、双源回退与临时文件清理（desktop / scripts）

- [x] 3.1 实现基于 `node:crypto` 的桌面更新包 Ed25519 签名与验签模块（规范化消息绑定版本号、平台键与文件 `sha512`）、密钥生成命令以及 `scripts/generate-desktop-latest.ts` 清单生成脚本；运行单测验证合法签名通过、包体篡改或跨版本/跨平台重放被拒绝，且产出的 `latest.json` 包含正确的主备渠道地址与签名
- [x] 3.2 在 `apps/desktop` 实现桌面更新器核心：启动延迟与后台定时/聚焦轮询、阿里云 OSS 主渠道至 GitHub Release 备渠道自动回退、流式下载进度上报、Ed25519 验签、更新前优雅关闭自管网关、macOS 只读挂载卷检测与 `.app.tar.gz` 独立替换重启脚本、`win32-x64` NSIS 静默安装拉起（追加 `/D=<当前安装目录>`；经 `os.tmpdir()` 下的临时 `.cmd` 脚本由 `cmd.exe /c`（`cwd: os.tmpdir()`、`detached`）等待原进程退出、运行安装器、重启新版并自删，辅助进程不得是安装目录内的可执行文件），以及启动时后台清理超 24 小时的残留临时更新文件；运行 `pnpm test apps/desktop`（使用本地双源 HTTP 测试服与临时目录夹具）验证故障回退、验签失败清理、只读卷拦截与超期文件清理通过

## 4. 桌面更新前端桥接、全局进度遮罩与版本协同（core / web / desktop）

- [x] 4.1 实现 `apps/desktop` 受限 `preload` 桥接（`window.nekoDesktop`），更新 `packages/core/src/application-version.ts` 与 `packages/web` 更新动作判定以接入宿主实时推送状态，并在连接外部旧版 CLI 网关或协议不兼容时优先提示重启外部本地网关；同步在 `AGENTS.md` 补充桌面端架构与更新约定，运行 `pnpm test packages/core packages/web` 验证全部版本组合状态判定正确
- [x] 4.2 更新 Web 顶栏 `UpdateNotice`（桌面壳下屏蔽 `install` / `refresh-page` / `restart-tui`，保留 `incompatible` 与 `restart-service`）、「关于与更新」页面并新增根级 `UpdateProgressOverlay` 组件与中英双语字典（桌面宿主展示新版本与「立即更新并重启」、触发前保存升级文字草稿并拦截未发附件（扩展 `upgrade-draft.ts` 支持 `localStorage` 后端、短有效期与读取即清除，浏览器路径仍用 `sessionStorage`）、展示圆环百分比或旋转加载态及正在安装提示、失败关闭遮罩保留草稿；普通浏览器保持复制 `neko update` 不变）；运行 `pnpm test packages/web` 验证双宿主交互、三套主题对比度、双语字典对账与 CJK 扫描测试通过

## 5. 运行时组装、CI 双通道发布流水线与项目文档

- [x] 5.1 实现 `scripts/stage-desktop-runtime.ts`（将 `build:release` 产出的 `gateway.js`、`gateway-main.js`、`skills/`、`client/` 组装至 `apps/desktop/build/runtime/`，生成含 `"type": "module"` 且 `name` 非 `neko-harness` 的 `runtime/package.json`，以 `pnpm-lock.yaml` 为准做 hoisted 生产展开（`--frozen-lockfile`，可离线复现，禁用无 lockfile 的 `npm install`）得到无符号链接的实体 `node_modules`，仅保留目标平台的 `sharp` 与 `pi-env` 守护进程二进制，并断言 photon WASM 与 `pi-codemode` worker 入口存在）与 `apps/desktop` 的 `electron-builder` 配置（产品名 `neko harness`、`com.kirineko.neko-harness`、`darwin-arm64` `.dmg` + `.app.tar.gz` ad-hoc 签名、`win32-x64` NSIS `*-setup.exe`），运行组装校验测试确认目录结构完整且无多余平台二进制混入
- [x] 5.2 更新 `.github/workflows/release.yml`（保持 `release.yml` 文件名与 `npm` environment 不变）：接入 `desktop-check`、`desktop-build` 矩阵门禁与 Ed25519 `.sig` 签名，并在 `github-release` 中（补充 `sparse-checkout` 的 `scripts` 与根 `package.json`，增加 `actions/setup-node@v7` 的 `24.x`）集成 `latest.json` 生成、阿里云 OSS 上传（`--cache-control no-cache`）与 GitHub Release 资产上传，正式 tag 缺 `NEKO_UPDATER_PRIVATE_KEY` 即失败、仅演练经 `NEKO_UPDATER_PUBLIC_KEY` 注入临时公钥，同步更新 `docs/dev/releasing.md` 与中英文根目录 `README`（遵循 `docs/README.md` 语言规则），验证文档引用与演练/发版条件逻辑一致

## 6. 全量构建与跨包集成验证

- [x] 6.1 运行 `pnpm build && pnpm check && pnpm test`，确认全仓库构建、Biome 格式检查、TypeScript 类型检查与所有包测试全部通过
- [x] 6.2 运行 `pnpm build:release && pnpm test:package` 并执行本机桌面运行时组装与网关子进程启动冒烟验证，确认 CLI 发布包与桌面端内置网关均可正常启动、加载内置技能并干净退出

## Workflow follow-up

- 确认仓库 CI 更新签名与主分发渠道 Secrets 就绪后，通过 `gh workflow run release.yml` 执行一次完整演练确认双平台桌面打包与签名全绿。
- 实现并评审通过后归档 `add-desktop-app` 变更，将新增的 `desktop-app` 与各增量 specs 同步回 `openspec/specs/`。
