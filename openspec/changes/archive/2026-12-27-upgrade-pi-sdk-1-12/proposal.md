# Proposal

## Why

Pi 1.11.0 的压缩摘要可能在高思考强度下耗尽输出预算，阻塞后续对话。脚本读取较长的 Bash 输出时还会丢失开头，后台命令超时时也无法区分主进程仍在执行和子进程仍占用输出管道。

## What Changes

- 将八个直接依赖的 Pi 包统一精确锁定到已发布的 1.12.0，验证旧库恢复、审批、脚本期限及压缩重试。
- 采用原生摘要预算与脚本专用 Bash 输出窗口，保留模型直接调用和进度显示的现有限额。
- 在 Bash 和 Job 现有文本中说明超时前已退出的主进程状态，保持失败语义。
- 按新版本验证模型目录与两端思考强度映射，保留 provider 白名单、授权方式及排序。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-runtime` 覆盖跨版本恢复、压缩请求和内置 Bash 诊断。
- `codemode` 规定脚本读取长输出的边界与回退行为。
- `background-jobs` 区分主进程退出与整个 Job 超时。
- `model-providers` 更新内置模型与能力基线。
- `builtin-model-catalog` 明确多端刷新场景使用仅远端提供的模型。
- `web-ui` 保持 Web 与 TUI 选择器使用相同版本的能力数据。

## Impact

涉及根目录和 core、gateway、tui、web 清单、pnpm 锁文件、核心运行时、测试夹具与开发文档。预计沿用 SQLite v3 和现有客户端协议。升级前备份完整数据目录，回退时恢复备份。
