# Tasks

## 1. 保留升级前证据并更新依赖

- [x] 1.1 在锁定的 1.11.0 下用临时数据目录和模拟模型生成普通审批、嵌套审批、脚本期限与压缩退避夹具，记录生成方式，检查无凭据且重开可读。
- [x] 1.2 更新根目录与 core、gateway、tui、web 声明的八种 Pi 依赖和 pnpm-lock.yaml。用 pnpm install --frozen-lockfile 和 pnpm build 验证精确版本、Chord 导入和工具类型兼容，检查锁文件无无关变动。
- [x] 1.3 核对发布包内置目录与思考强度，运行 core 模型目录、TUI 与 Web 模型选择测试，验证白名单、登录方式和两端能力投影保持一致。

## 2. 存储恢复与压缩

- [x] 2.1 比对存储表、记录编码、任务版本和初始化流程，更新 storage-schema.ts 基线及 docs/dev/session-storage.md 的备份与回退步骤。用 session-storage.test.ts 验证维护删除及重开。
- [x] 2.2 扩充 pi-upgrade-recovery.test.ts，跑通历代夹具，验证 1.11.0 审批批准一次、拒绝不执行、已完成调用不重放、原期限保留及超期撤销。
- [x] 2.3 在 compaction.test.ts 和恢复测试中捕获高思考强度摘要请求，验证不再固定使用预留量的 80%，旧退避到期后按新版预算重试且会话可继续。

## 3. Bash 与脚本调用

- [x] 3.1 检查 Plan、审批包装器与测试替身对 caller 和 outputWindow 的处理，补齐必要适配。运行 Plan 与审批测试，验证嵌套权限检查不变且转换前内容不外泄。
- [x] 3.2 扩充 codemode-runtime.test.ts，覆盖 100 KiB、1 MiB 边界、超限首尾、省略标记及读取失败回退。断言 truncated 正确，直接调用、进度和预览仍有界，并在 docs/dev/tools.md 说明两类窗口。

## 4. 命令超时

- [x] 4.1 在 job-engine.ts 传递主进程退出诊断，保留 failed、timeout 和空任务退出码。用 job-engine 与 job-report 测试覆盖零和非零退出码、无诊断、早退与异步报告，验证没有重复报告或新增协议字段。
- [x] 4.2 对 Bash 和 Job 测试主进程退出后子进程持有管道的情形，验证超时文案包含已有退出信息，取消和停止不误报。同步 docs/dev/tools.md，涉及用户文案时核对中英文。
- [x] 4.3 回归 Windows daemon 的取消、关闭和进程树清理，记录实际平台与结果，保留未经复测的 Store 版 pwsh 例外。

## 5. 集成验证

- [x] 5.1 依次运行 pnpm build、pnpm check 和 TMPDIR=/tmp pnpm test，确认全量测试无回归，记录平台跳过项。
- [x] 5.2 运行 pnpm build:release 与 TMPDIR=/tmp pnpm test:package，确认发布包可启动且依赖解析正常，检查最终 diff。

## 验证记录

- 4.3 在 macOS arm64 上通过 windows-shell-exec、windows-shell 与 job-engine 中的 Windows daemon 路径测试，覆盖取消、延迟关闭应答、停止与进程树清理。使用真实 pi-env daemon 和 POSIX 进程组。Windows 原生 Job Object、分离子进程和 Store 版 pwsh 未在该平台复测，保留现有例外。
- 5.1 macOS arm64，Node 24.15.0，pnpm 10.33.2。构建和检查通过，Vitest 387 个文件、2897 个测试全部通过，未报告跳过项。
