# Design

## Context

基线为 npm 1.11.0，目标为 1.12.0（上游发布提交 145f6b3a1f）。Neko 直接使用 Durable 压缩与 Bash，Plan 和审批会包装工具。Job 独立调用执行环境，在 job-engine.ts 中将超时归为 failed 并清空退出码。当前恢复测试已经覆盖 1.10.0 的嵌套审批。

## Goals / Non-Goals

目标是让原生修复覆盖直接调用、嵌套调用与重启恢复，保证超时诊断准确。排除未发布的 Chord 变更、新登录入口、provider 重排、Job 协议扩展和主动数据库迁移。

## Decisions

1. 同步升级 chord、pi-ai、pi-codemode、pi-durable、pi-env、pi-mcp、pi-schema、pi-tui，避免混用不同版本的工具类型。保留独立版本的 pi-images。现有 Chord 导入限于根、context、json、watch，无需替换已移除的 app 和 workers 组件。以实际安装产物复核类型及模型能力。
2. 压缩预算由 provider 结合上下文计算，保留 reserveTokens 的触发作用。通过可控模型捕获摘要请求，验证未注入旧上限，避免在 Neko 自设更大的固定预算。对 1.11.0 已落盘的重试检查原到期时间和恢复后的请求参数。
3. 复用原生 Bash 的输出文件读取和清理逻辑。包装器透传 caller，若转换输出须清除 outputWindow，防止脚本读回转换前的内容。保留模型和进度窗口，避免全局扩大历史消息。测试区分脚本收到的值和脚本最终返回模型的值。
4. Job 仅在超时且有 exited 时传递主进程 exitCode 和 afterMs，用于启动窗口内结果与异步报告共用的描述。维持 Job 的 exitCode=null 和 reason=timeout，避免主进程返回 0 使客户端判定成功。诊断只进入已有文本，留在内部完成路径，禁止写入命令原始输出或扩展对外结构。缺失信息沿用普通超时。停止和取消优先级不变。

## Risks / Trade-offs

- 较大的嵌套结果可能增加日志和重放开销。用接近及超出上限的输入验证截断、历史预览与审批后重放。
- SQLite 表未变仍可能存在检查点差异。用旧版实际生成的脱敏夹具覆盖未到期与已到期两条路径，保留历代测试。
- Windows daemon 和本机执行环境的错误信息可能不同。分别验证，保留 Store 版 pwsh 的历史例外，标明未实测平台。

## Migration Plan

升级前停止写入并备份完整数据目录。使用临时副本验证 schema v3、恢复、维护删除及重开，再一起更新网关和客户端。若恢复失败，停止新版并另存当前目录，恢复升级前备份和旧版程序。备份后新增进度需单独保留，禁止旧版直接写入新版库。
