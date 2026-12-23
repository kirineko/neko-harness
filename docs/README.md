# 文档索引 / Documentation index

| 文档 | 内容 | 语言 |
| --- | --- | --- |
| [../README.md](../README.md) | 项目介绍、安装、使用与配置 | English |
| [README.zh-CN.md](README.zh-CN.md) | 同上，中文主版本（两版不一致时以中文为准） | 中文 |
| [mobile/api-v1.md](mobile/api-v1.md) | 手机端 JSON-RPC 协议 | 中文 |
| [dev/pi-runtime.md](dev/pi-runtime.md) | Pi 事务、任务、视图与网关契约 | 中文 |
| [dev/sessions.md](dev/sessions.md) | 模型、提示词、会话与工作区 | 中文 |
| [dev/tools.md](dev/tools.md) | 工具、Plan、Codemode、审批、MCP 与代理 | 中文 |
| [dev/clients.md](dev/clients.md) | 国际化、Web 布局、本机接口与桌面更新 | 中文 |
| [dev/model-login.md](dev/model-login.md) | 模型凭据与升级 | 中文 |
| [dev/session-storage.md](dev/session-storage.md) | 会话存储维护与验证 | 中文 |
| [dev/context-evaluation.md](dev/context-evaluation.md) | 压缩质量评测的运行方式、场景与基线 | 中文 |
| [dev/harness-evaluation.md](dev/harness-evaluation.md) | Harness 端到端横向评测方案与竞品基线 | 中文 |
| [dev/releasing.md](dev/releasing.md) | 发布流程与失败处理 | 中文 |
| [ROADMAP.md](ROADMAP.md) | 演进路线图与优先级规划 | 中文 |
| [releases/](releases/README.md) | 各版本发布说明（`vX.Y.Z.md`，同时是 GitHub Release 正文） | 中文 |
| [../apps/mobile/README.md](../apps/mobile/README.md) | Flutter 手机端的构建、测试与发版 | 中文 |
| [../AGENTS.md](../AGENTS.md) | 开发命令、改动约束与专题导航 | 中文 |
| [../openspec/](../openspec/) | 变更提案与能力规格 | 中文 |

## 位置约定

- 面向用户的入口文档放在仓库根目录与 `docs/`；按主题建子目录（`dev/` 开发与发布、`mobile/` 手机协议、`releases/` 发布说明）。
- 只属于某个包的文档跟随该包（如 `apps/mobile/README.md`）。
- 文档用到的图片放在 `docs/assets/`（WebP，宽度不超过 1600 px），避免把大图塞进仓库根目录。
- `docs/releases/` 的路径被 `.github/workflows/release.yml` 与 `scripts/release-preflight.ts` 使用，改动需同步。
- 英文文档不含中文（语言名除外）；开发者内部文档只有中文。
