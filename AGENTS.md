# neko-harness 开发手册

Node.js + pnpm monorepo。`packages/core` 管运行时，`packages/gateway` 管协议与连接，`packages/{cli,tui,web}` 和 `apps/{desktop,mobile}` 是各端入口。

## 工作边界

- 不主动 git commit；检查最终 diff，不夹带无关文件或锁文件变动。
- `reference/` 只读；除非任务明确要求，不改 `openspec/`。Pi 依赖精确锁版，升级走显式 OpenSpec 变更，不修改上游代码。
- 开发和测试用的真实 API Key 只从环境变量读取，不打印、不落盘。

## 常用命令

在仓库根目录执行。开发用 Node 24（`.node-version`），发布包支持 Node ≥ 22.19；pnpm 版本取根 `package.json` 的 `packageManager`。

```bash
pnpm install --frozen-lockfile
pnpm build                  # 干净检出先构建，Web 类型检查依赖各包产物
pnpm check                  # Biome + 类型检查；自动修复用 pnpm check:write
pnpm pad --write [路径]     # 补全 Biome 插件要求的声明间空行（不带 --write 仅预览）
pnpm test packages/core     # 换成目标包或测试文件
pnpm test                   # 全量
pnpm test:serial            # 串行复现时序问题
pnpm neko tui               # 或 pnpm neko web；仅启动网关用 pnpm neko serve
```

- **同一台机器不要并跑两套全量测试**，进程检测会互相干扰。POSIX 网关测试和冒烟用 `TMPDIR=/tmp`，避免 Unix socket 路径超长。
- 桌面端先 `pnpm --filter @neko-harness/desktop exec install-electron`，否则本地相关测试会跳过。编译用 `node scripts/build-desktop.ts`。
- 发布包：`pnpm build:release` 后用 `pnpm test:package` 冒烟，或 `node scripts/package-desktop.ts` 打包桌面端（Windows 需 MSVC）。

## 改动与验证

- TypeScript strict，遵守 `tsconfig.base.json`；相对导入带 `.ts`，源码可由 `node --conditions=neko-source` 直接运行。`.tsx` 仅限 Web 客户端及其测试。不用 Bun。Biome：Tab、双引号、行宽 120。
- 各包只导入自身声明的依赖。根脚本用相对路径引用工作区源码，读根清单用 `scripts/manifest.ts`；根包不加 `workspace:` 依赖。
- 从 `vitest` 显式导入测试 API。模块替换用 `vi.doMock` 后动态导入；替换 ESM 命名导出用 `vi.mock`。测试子进程用 `test/process.ts` 的 `spawnProcess`。
- 用户可见文案不硬编码，`zh` / `en` 同步更新。改契约或限额时同步相关规格、客户端与测试夹具（含 Dart 契约）；若需改 `openspec/`，先确认任务范围。
- 文档遵循 [docs/README.md](docs/README.md)，移动路径同步引用和源码注释。模块细节写入专题，不堆回本文件。

## 按任务查阅

动手前按下表选读相关专题，不必通读。

| 改动范围 | 参考 |
| --- | --- |
| Pi、事务、任务停放、watch、Schema、Chord | [运行时与网关](docs/dev/pi-runtime.md) · [存储维护与回退](docs/dev/session-storage.md) |
| 模型、提示词、技能、排队、分叉、工作区 | [会话与工作区](docs/dev/sessions.md) · [模型登录](docs/dev/model-login.md) |
| job、待办、提问、Plan、Codemode、审批、MCP、代理 | [工具与权限](docs/dev/tools.md) |
| 国际化、Web 布局、本机接口、Electron | [客户端约定](docs/dev/clients.md) |
| 移动端 | [API v1](docs/mobile/api-v1.md) · [构建与测试](apps/mobile/README.md) |
| 发版、桌面产物、官网 | [发布维护](docs/dev/releasing.md) · [发布说明](docs/releases/README.md) |
