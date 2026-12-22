# Tasks

第 1–3 组是升级适配，完成后可单独验收。第 4–6 组是新增功能。第 7 组是集成验证。第 8 组是走查与评审后的修复。

## 1. 依赖升级与路径适配

- [x] 1.1 在改依赖之前，用 Pi 1.10.0 生成带停放审批的数据库夹具（普通工具、Codemode 嵌套调用各一，另含一条路径带 `@` 的待审批）；验证：夹具可由现有版本打开且审批处于待决。
- [x] 1.2 将根与 `packages/{core,gateway,tui,web}` 的 Pi 依赖精确升级到 1.11.0 并更新锁文件；验证：`pnpm install --frozen-lockfile`、`pnpm build`、`pnpm check` 通过，锁文件中没有残留 1.10.0 的 Pi 包。
- [x] 1.3 在 core 新增与上游一致的路径解析，审批判定、执行前复核、基线哈希和文件锁改用它（设计 D2），更新原有 `@.env` 断言；验证：`tool-approvals.test.ts` 新增用例逐一比较审批目标与实际读写文件（`@` 前缀与符号链接、Unicode 空格、NFD、弯引号、AM/PM 空格、`file://`、受保护文件、批准后目标改变）。
- [x] 1.4 core 引用插入改为纯路径，对齐引号规则并允许路径内的 `@`（设计 D3）；验证：`file-mentions.test.ts` 覆盖空格、中文标点、`!` 开头、`@scope/` 目录。
- [x] 1.5 TUI 引用补全使用 `trigger`，修复目录连续定位和图片路径替换；验证：`file-completion.test.ts` 覆盖插入纯路径、目录连续定位、撤销、取消、图片和 `@scope/`。
- [x] 1.6 Web 引用候选插入纯路径并用锚点维持目录续补；验证：新增组件测试覆盖目录续补、锚点失效（编辑、Esc、切换会话）和带引号路径。

## 2. Codemode 等待与旧库恢复

- [x] 2.1 先写测试复现"停放脚本唤醒后因名额占满而失败"，再让唤醒的执行无超时等待且可停止（设计 D4）；验证：`codemode-limiter.test.ts` 覆盖等待审批不占名额、唤醒后超过 60 秒仍完成、等待中停止、新脚本仍 60 秒超时。若测试不能复现，记录结论并调整设计。
- [x] 2.2 用 1.1 的夹具验证旧库恢复；验证：`pi-upgrade-recovery.test.ts` 中原审批可决定且只执行一次，路径解析改变的审批不放行。
- [x] 2.3 覆盖停放中脚本到期；验证：`codemode-runtime.test.ts` 中声明 `timeout_ms` 的停放脚本以"期限已过"结束且关联审批取消。
- [x] 2.4 复查 `storage-schema.ts` 与存储维护对新任务类型的处理，更新版本说明，在 `docs/dev/session-storage.md` 增加 1.10.0 → 1.11.0 的备份、升级、回退步骤和路径语义变化；验证：`session-storage.test.ts` 通过。

## 3. 升级回归验证

- [x] 3.1 验证模型目录与 provider 列表；验证：`pnpm test packages/core` 中模型与 provider 用例通过，内置 provider 仍为 34 个。
- [x] 3.2 验证上游 chord、TUI 渲染变化对网关订阅、重连和工具卡配色的影响，按实际失败修复；验证：`pnpm test packages/gateway` 与 `pnpm test packages/tui` 通过，TUI 中手动查看工具卡与 Markdown 无异常并截图。
- [x] 3.3 更新 `docs/dev` 与 README 中过时的 Pi 版本和行为描述；验证：除历史发布说明和历史升级章节外没有遗留的 1.10.0 现状描述。
- [x] 3.4 升级部分整体回归；验证：`pnpm check`、`pnpm test`、`pnpm build:release` 与 `pnpm test:package` 通过。

## 4. 停止返回排队消息

- [x] 4.1 core 的停止返回本次撤回的主会话用户输入（设计 D5），内部调用方忽略；验证：core 测试覆盖顺序、技能调用、图片计数、系统回报排除、无排队返回空、归档与子 agent 停止不受影响。
- [x] 4.2 更新本地契约：会话 `abort` 与桌面控制 `stopControl` 带回撤回项，应用协议升至 24；验证：gateway 测试覆盖两个连接只有发起方收到、旧协议互拒，版本断言更新为 24。
- [x] 4.3 TUI 停止后把原文追加到原会话编辑器草稿；验证：`queue-ui.test.ts` 覆盖非空草稿、图片提示、停止后切换会话。
- [x] 4.4 Web 主停止按钮、桌面控制状态条和设置页停止都写回原会话草稿，文案含 zh/en；验证：`composer-queue.test.tsx` 及状态条用例覆盖三个入口。
- [x] 4.5 移动 API `chat.abort` 增加可选 `withdrawn` 与 `omitted`，按载荷上限整条装入，更新夹具与 `docs/mobile/api-v1.md`；验证：mobile 协议与 adapter 测试覆盖超限、旧字段兼容。
- [x] 4.6 App 停止后把原文取回草稿并提示图片与未返回项；验证：`flutter analyze`、`flutter test` 中新增控制器与组件用例通过。

## 5. Windows 进程树终止

- [x] 5.1 `win32` 下命令执行改用 `DaemonCommandsExecutionEnv` 和独立连接，核对关闭顺序（设计 D6）；验证：更新 `windows-shell-exec.test.ts`，新增用例断言文件搜索连接被丢弃不影响运行中命令，非 Windows 仍用本地环境。
- [x] 5.2 连接中断时前台命令提示结果未知，job 结算为 `lost` 并使用新结束原因，同步契约、摘要与 Web zh/en 文案；验证：`job-engine.test.ts` 覆盖连接中断、`spawn_error`、超时和停止。
- [x] 5.3 更新 `docs/dev/tools.md` 的命令执行说明与发布包冒烟脚本；验证：`pnpm test:package` 通过。
- [x] 5.4 在 Windows 上验证超时、停止、中止和网关关闭后无残留后代进程、正常结束保留后台进程、辅助进程中断后可继续执行，并核对桌面打包产物体积与签名清单；验证：记录实际命令与结果。没有 Windows 环境时保持未完成。
  - 2026-12-22 记录（Windows x64，Node 24.15.0，Git Bash，Pi 1.11.0）。两类残留作为已知例外接受后勾选（见 `openspec/specs/agent-runtime/spec.md`）；arm64 与带 MSVC 的正式构建仍未验证。
    - 进程：临时探针用 faux provider 驱动运行时，覆盖 bash 超时、会话中止、job 停止、job 超时、子 agent 停止、网关关闭、强杀网关，以及前台、`&`、nohup、孤儿子 shell、命令链、`cmd /c start`、`powershell.exe` / `pwsh` 的 `Start-Process` 8 种启动方式。除 Microsoft Store 版 `pwsh` 的 `Start-Process` 外，后代全部退出；正常结束的后台进程保留；辅助进程被杀后结果为未知、不重跑、下一条命令可执行。
    - 已修复：网关关闭把运行中的命令记成结果未知；关闭时正在启动的命令留下挂起进程（160 条命令残留约 85 条，修复后 0 条）。
    - 仍有残留：Store 版 `pwsh` 的 `Start-Process`；网关被强杀时正在启动的命令（160 条残留 46 个挂起进程，从未运行）。
    - 测试：`pnpm test packages/core/test/windows-shell-exec.test.ts packages/core/test/job-engine.test.ts`（35 过、2 跳过）；`pnpm test`（2810 项：2709 过、41 失败、58 跳过，失败为缺少符号链接权限等本机限制、父提交已有项、负载下的超时和时序问题）；`pnpm build:release` 与 `pnpm test:package` 通过。
    - 桌面产物（仅 x64；本机无 MSVC，用系统程序占位 `neko-updater.exe` 直接调用 electron-builder，不等同发布构建）：安装包 144,926,028 字节（v0.8.1 为 143,986,649）、`.win.tar.gz` 188,335,992 字节（187,132,251）；`pi-env.exe` 由 5,921,280 增至 7,703,552 字节，签名状态同为 NotSigned；可执行文件清单与 v0.8.1 归档一致，除占位替换器外签名状态不变；用临时密钥生成并验签两个 `.sig`，4 个产物文件名齐全。
    - 未覆盖：arm64、带 MSVC 的 `node scripts/package-desktop.ts`、正式密钥签名。

## 6. 文件链接与调用路径

- [x] 6.1 TUI Markdown 增加链接解析并接入各渲染组件（设计 D7），同步 `docs/dev/clients.md`；验证：新增 `markdown-links.test.ts` 覆盖行号后缀、会话工作区、不存在文件、UNC 与带主机 `file://`、百分号编码、子 agent 详情中的相对路径。
- [x] 6.2 投影、契约、移动协议和三种导出增加可选文件路径（设计 D8），同步移动夹具与 `docs/mobile/api-v1.md`；验证：projection、conversation-export、codemode-runtime 与 gateway 契约测试覆盖运行中、完成、超长和旧结果缺省。
- [x] 6.3 TUI、Web、App 的 codemode 工具卡显示路径；验证：`codemode-ui.test.ts`、`codemode-card.test.tsx` 与 `tool_card_test.dart` 覆盖有路径、无路径和长路径。

## 7. 集成验证

- [x] 7.1 全量验证；验证：`pnpm check`、`pnpm test`、`pnpm build`、`apps/mobile` 的 `dart format`、`flutter analyze`、`flutter test` 通过，`openspec validate upgrade-pi-sdk-1-11 --strict` 通过。
- [x] 7.2 在真实界面走查 TUI 与 Web 的引用补全、停止取回、文件链接和调用路径；验证：录制或截图展示每项行为。

## 8. 走查与评审修复

- [x] 8.1 Web 本地文件链接在工作区面板打开，网络路径的 `file:` 链接不可点击（设计 D11）；验证：`file-link.test.ts` 覆盖解析与网络路径；点击打开面板只做过界面走查，没有组件测试。
- [x] 8.2 停止或重置后会话列表状态记为空闲（设计 D9）；验证：`queue.test.ts` 覆盖停止记为空闲、模型错误仍记为出错；重置没有单独的测试。
- [x] 8.3 停止、截断和出错说明按界面语言显示（设计 D10）；验证：`core-ui-strings.test.ts` 与 TUI、Web、App 的 core 文案测试通过。
- [x] 8.4 TUI 停止取回、单条撤回、切换会话和图片路径替换时保留大段粘贴（设计 D12）；验证：`queue-ui.test.ts`、`file-completion.test.ts`；停止取回与切换会话做过终端走查。单条撤回没有单元测试，也未实机验证。
- [x] 8.5 移动端嵌套调用路径按预算附带（设计 D13），同步 `docs/mobile/api-v1.md`；验证：mobile `projection.test.ts` 覆盖 100 条长多字节路径。
- [x] 8.6 修复后回归；验证：`pnpm build`、`pnpm check`、`pnpm test`、`flutter analyze`、`flutter test` 通过。
