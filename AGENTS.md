# AGENTS.md

## 项目

neko-harness：基于 Pi 生态（pi-durable / pi-ai / chord / pi-env / pi-tui / pi-schema / pi-codemode / pi-mcp 1.10.0，全部精确锁版本）的 agent harness monorepo。发布包运行在 Node.js（≥ 22.19，下限取自根 `package.json` 的 `engines.node`）上，用 npm 全局安装；开发工具链是 pnpm（版本固定在 `packageManager`）加 Node（开发推荐 24，见 `.node-version`）：vitest 跑测试、rolldown 打发布包、Node 直接运行 `.ts` 源码与脚本（类型擦除），仓库不依赖 Bun。设计决策见 `openspec/changes/archive/2026-10-11-bootstrap-neko-harness/design.md`。

## 常用命令

```bash
pnpm install --frozen-lockfile # 安装（按 pnpm-lock.yaml 安装；pnpm 版本取自 package.json 的 packageManager）
pnpm build                 # tsc 构建全部 workspace 包（web 含 vite build）
pnpm test                  # vitest（Node 上运行；源码条件、文件间并行、每个文件独立进程）
pnpm test:serial           # 文件逐个顺序执行（--no-file-parallelism，约 2 分钟）；怀疑并行引入的失败或时序问题时先用它复现
                           # 不要在同一台机器上同时跑两套完整测试：部分用例用 ps 按固定标记判断进程，会互相干扰
pnpm test packages/core    # 只跑某个包或某个文件
pnpm check                 # biome check + 根/Web 客户端类型检查（Web 客户端的检查读取各包构建出的类型，干净检出先 pnpm build）
pnpm check:write           # biome 修复 + 根/Web 客户端类型检查
pnpm --filter @neko-harness/desktop exec install-electron  # 下载 Electron 二进制：pnpm 默认不跑依赖安装脚本，
                           # 未下载时 apps/desktop 中依赖它的测试在本地跳过（CI 必跑），桌面端构建与打包也需要它
node scripts/build-desktop.ts      # 编译桌面主进程与 preload（apps/desktop/dist）；开发态网关用 PATH 上的 node 跑网关源码
node scripts/package-desktop.ts    # 图标 + 编译（Windows 需 MSVC cl.exe 编 neko-updater.exe）+ 组装 runtime + electron-builder 打包当前平台（Windows 额外产出 .win.tar.gz，先 pnpm build:release）

pnpm neko tui           # 启动终端 UI（自动拉起 gateway；需 DEEPSEEK_API_KEY）
pnpm neko web           # 启动 Web UI（静态 8322，自动拉起 gateway WS 8321）
pnpm neko serve         # 仅启动 gateway（Unix socket + WebSocket）
# 或构建后：node packages/cli/dist/main.js tui|web|serve（bin 名 neko）
# 发布产物：pnpm build:release 用 rolldown 生成 dist/（neko.js / gateway.js 是无依赖的启动器：检查 Node 版本、
#           过滤 Node 22 的 node:sqlite 实验性警告，再加载 cli.js / gateway-main.js）；
#           pnpm test:package 用 npm 安装 tarball 并在 Node 上冒烟
```

发版：推送 `vX.Y.Z` tag 触发 `.github/workflows/release.yml`（唯一的发版流水线，没有 push / PR CI），流程与发布说明（`docs/releases/vX.Y.Z.md`）见 `docs/dev/releasing.md`。GitHub Pages 官网 `https://kirineko.github.io/neko-harness/` 由独立的 `.github/workflows/pages.yml` 部署（仅官网部署，不参与发版验证）：`site/` 零依赖静态源码经 `node scripts/build-site.ts` 生成 `site/dist/`（构建期按 `--version` / `SITE_RELEASE_VERSION` > 最新 `vX.Y.Z` tag > 根 `package.json` 解析版本并烘焙 OSS / GitHub 下载直链），触发边界为官网相关路径（`site/**`、`scripts/build-site.ts`、`packages/core/src/whale-art.ts`、`pages.yml`）推送 main、`Release` 正式 tag 发版成功的 `workflow_run` 与手动 `workflow_dispatch`。

单个示例（需要 `DEEPSEEK_API_KEY`）：`node --conditions=neko-source packages/core/examples/chat.ts`

## 约定

- TypeScript strict + `noUncheckedIndexedAccess` + `erasableSyntaxOnly` + `verbatimModuleSyntax`（`tsconfig.base.json`，风格参照 `reference/pi`）。
- 相对导入带 `.ts` 扩展名（`rewriteRelativeImportExtensions` 在构建时改写成 `.js`）；开发时 TS 由 Node 直接运行（`node --conditions=neko-source <入口>.ts`，依赖 `erasableSyntaxOnly`；`.tsx` 只在 Web 客户端与其测试里，由 vite / vitest 转译），构建用 tsc；源码、测试与脚本都不要调用 `Bun.*`（`build-release.ts` 会拒绝含 `Bun.` / `import.meta.require` 的产物）。
- Node 不能监听超过系统上限的 Unix socket 路径（macOS 103 字节、Linux 107 字节，Bun 可以）：gateway 的 socket 在数据目录下，超长时启动报「Unix socket 路径过长」（`toStartupError`）。测试经 `vitest.config.ts` 把 POSIX 上的 `TMPDIR` 设为 `/tmp`（macOS 的系统临时目录本身约 50 字节），启动 gateway 的脚本与冒烟同样用 `/tmp`。
- pnpm 用默认的严格 `node_modules` 布局：每个包只能导入自己 `package.json` 声明的依赖，根目录脚本用相对路径引用 workspace 源码（根包是对外发布的包，不声明 `workspace:` 依赖）。脚本读根 `package.json` 走 `scripts/manifest.ts`（`module: Node16` 不接受 JSON 的 import attributes）。
- 测试用 vitest：从 `vitest` 显式导入 `expect` / `it` / `vi` 等；模块替换用 `vi.doMock` 加其后的动态 `import()`（不提升，Web 测试的惯用写法），需要替换 ES 模块命名导出（如 `node:child_process` 的 `spawn`）时用 `vi.mock` 把它换成默认走原实现的 `vi.fn`。拉起子进程用 `test/process.ts` 的 `spawnProcess`；`test/setup.ts` 让 `navigator` 等浏览器全局可被 jsdom 覆盖。
- Biome：tab 缩进、双引号、lineWidth 120（`biome.json`）。
- 上游 pi 依赖为实验性包：只升版本不裹代码，升级走显式 OpenSpec 变更；core/gateway 做薄封装隔离上游类型。
- 文档放置规则见 `docs/README.md`：入口文档在根目录与 `docs/`（`dev/`、`mobile/`、`releases/`），包内文档跟随包；英文文档不含中文，开发者内部文档只有中文。改文档路径要同步引用（含源码注释）。
- 不要修改 `openspec/`（除非该变更本身要求）与 `reference/`（只读参考，已 gitignore）。
- 不要提交 lockfile 之外的意外文件；不主动 git commit。
- 真实 API key 只从环境变量读取，不打印、不落盘。

## 模型 provider

- 凭据 / provider 目录是 core 的纯模块 `credential-providers.ts`（子路径 `@neko-harness/core/credential-providers`，前端共用）：`MODEL_PROVIDERS`（随 Pi 1.10.0 对账的支持 API Key 的 34 个 provider，封闭集合；含可选 `fallbackEnvVars` 兼容上游回退环境变量，使 `credentialStatus` 与 `checkAuth` 一致）与 `SEARCH_CREDENTIAL_PROVIDERS`（Tavily）。目录的 `envVar` 与 `fallbackEnvVars` 由 `provider-settings.test.ts` 与 Pi 的 `checkAuth` 对账，升级 Pi 时该测试失败即需显式更新目录；Anthropic 仅接受 API Key。所有 Pi 内置 ID（包括尚未开放的服务）均保留，自定义服务不得占用。
- 运行时注册目录内全部 Pi provider，但只有「已启用」的才可选：启用集合存于 `app.neko.provider-settings` 文档（缺省仅 deepseek，DeepSeek 锁定不可取消），`listSelectableModels()` 只含已启用 provider 的模型并带 `available`（有无凭据），`listModels()` 仍是全部模型供按会话模型查找（投影、图片能力）。经 `options.providers` 注入的非目录 provider（测试 faux）不受启用 / Key 门禁。
- 受理输入、`compact`、子 agent 启动与会话命名统一走 `guardProvider`：先 `PROVIDER_DISABLED`，再 `PROVIDER_KEY_REQUIRED`（`CODE: 文案` 前缀，网关原样透传），对已删除自定义 provider / 模型则报 `PROVIDER_NOT_FOUND`。`--model` / `defaultModel` 指向未启用 provider 不阻止启动，只在提交时拦截。自动压缩 `triggerPercent` 按每个模型自己的窗口计算（见「Pi 1.10 使用要点」），与启用了哪些 provider 无关。
- 自定义与本地模型 provider：全局结构配置在 `~/.neko/providers.json`（`custom-providers.ts` 浏览器安全纯模块导出 `@neko-harness/core/custom-providers`；`custom-provider-config.ts` 复用 `json-config-file.ts` 的 `WatchedJsonConfigFile`，与 `custom-provider-manager.ts` / `custom-provider-discovery.ts` 提供原子写盘、热重载、损坏保留与短超时模型探测）。支持 4 种 Pi 懒加载协议（`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`），允许本地 `http://` 与 `auth: "none"` 无密钥模式（发请求自动注入 `"local"` 占位凭据）；`providers.json` 禁止明文 `apiKey`，密钥统一复用 `~/.neko/credentials.json`（`0600`）与可选 `apiKeyEnv` 回退，显式删除自定义 provider 同步清理其保存密钥。网关新增 `neko.custom-providers` 契约并扩展 `neko.credentials` / `neko.models`（`providerName`），应用协议 15；Web `/settings` 通过顶部分段切换「内置服务 / 自定义服务」管理（内置服务 `md` 以上是左侧可搜索的 `ProviderList`（每行带状态点）加右侧详情卡，窄屏退回 `ProviderCombobox`；有 OAuth 的服务在详情卡里按 `CredentialSourceCard` 分「OAuth / API Key」两个来源并标出「当前使用」，取消登录、复制设备码与粘贴回调不受卡片保存中状态影响），TUI `/login` 新增自定义分组管理启停与密钥。
- 网关 `neko.credentials` v3（应用协议 20，登录与手动切换见 `docs/dev/model-login.md`）：`statuses` 是按 provider id 的映射（覆盖内置与已注册自定义模型 provider 及 Tavily，模型 provider 带 `enabled`），`setEnabled` 修改启用；`neko.models.list` 返回可选模型。Web 在凭据或自定义服务状态变化后重拉模型列表；设置页：`/settings` = 模型服务，`/settings/search` = 联网搜索（Tavily Key 与搜索服务选择）。
- 新会话模型的解析链：会话级显式指定 > CLI `--model`（core 的 `options.modelOverride`）> UI 保存的默认模型（`app.neko.default-model` 文档，`{ model: NekoModelRef | null }`）> 配置文件 `defaultModel`（`options.model`）> 内置 `deepseek/deepseek-flash`。网关 `neko.default-model` 契约发布 `{ effective, source: cli|saved|config|default }` 并提供 `set`/`clear`（校验目录内已知模型且 provider 已启用，不查 Key）；Web 模型选择器与 TUI `/model`（`d` 键）对可选模型「设为默认」，无 Key 条目不可设。保存值的 provider 后被取消启用时不回退，新会话照取、提交时 `PROVIDER_DISABLED`。

## 提示词与技能

- 系统提示词由 core 的 `neko-prompt` 扩展按五节组装：`preamble` / `rules` / `project_context` / `skills` / `cwd`（`packages/core/src/prompt/`）。
- 项目指令注入两级 AGENTS.md：`~/.agents/AGENTS.md` 与 `<workspace>/AGENTS.md`；不向上遍历、不识别其他文件名。
- Skills 目录：`~/.agents/skills/<name>/SKILL.md` 与 `<workspace>/.agents/skills/<name>/SKILL.md`（YAML frontmatter，同名项目级优先）；提示词只注入元数据，正文由模型用 read 工具自取。新用户输入提交时准备资源快照，只有该输入进入 transcript 后才激活；无新输入 placement 的工具轮复用活动快照。排队、被拒绝或撤回的输入不提前影响当前 run；快照按会话隔离，各节共享一次构建。进程重启后按当前磁盘资源重建。
- 显式调用：`/skill:<name> [args]` 在 core 准入层展开为 `<skill>` 用户消息（未知技能透传）；被调用技能的元数据与正文同次读取，不常驻保存全部技能正文。同批多输入的系统资源以最后一个输入快照为准，已展开正文保持原样。前端经 `chat.skills()` 实时取列表做补全，查询不改变活动快照，不本地展开。

## 排队与插队

- 忙时输入由 pi-durable 持久排队：`whenBusy: "followUp"`（缺省，回答后放入）或 `"steer"`（当前工具轮后放入）。Web 与移动端发送一律排队，输入区不预选引导，引导/撤回在排队条上；TUI 同样忙时 Enter 只排队，排队区用 Alt+↑ 选中、↑/↓ 移动，Enter=Steer、Esc=只撤回选中项（`queueKeyAction`，选择期间 Esc 不停止运行）。
- 排队真相是 `pi.inbox`：core 的 `projectQueued`（`queued.ts`）只投影用户输入（排除 `write`、`jobReport`、`subagentRoundId`），经 `ChatView.queued`（缺省 = 旧网关，空数组 = 支持且无排队）到各端；预览有界（`QUEUED_PREVIEW_CHARS`），不含图片数据与技能正文。
- 单条撤回走 `NekoSession.withdraw` → gateway `chat.withdraw` / 移动 `chat.withdraw`，返回 `withdrawn | placed | settled | unknown`，`withdrawn` 时带完整原文用于取回草稿（图片不恢复）；`abort` 仍撤回全部排队并中止运行。
- 排队项改引导走 `NekoSession.steer` → `chat.steer`：pi-durable 无改模式接口，core 撤回原项后以相同 content/entry 用 `whenBusy: "steer"` 重新受理（requestId `steer:<原>`，资源快照经 `resourceSnapshots.move` 迁移），返回新的提交 id，前端以视图列表为准；重新受理失败按撤回返回原文。前端用 `queueClient`（`QUEUE_UNSUPPORTED`）探测能力，沿用 jobs 的可选扩展模式，不提升应用协议。

## 后台任务

- core 的 `job` 工具（`packages/core/src/jobs.ts`、`job-engine.ts`）基于 `env.exec` 运行后台命令（不用 pty）；任务状态存 `app.neko.jobs` 文档，运行中输出只在内存。任务结束/崩溃经 `jobReport` 输入回报并触发新一轮，投影为带 `jobId` 的 `system` 项，不进入输入历史。
- 前端入口：Web 顶栏「任务」面板、TUI `/jobs`；经网关 `jobOutput`/`jobStop`（`jobsClient`）和 `ChatView.jobs` 读取，`ChatView.jobs` 缺省表示旧网关。数值上限集中在 `JOB_LIMITS`，改动需同步 spec。

## 待办与提问

- `todo` / `ask_user`（`packages/core/src/todos.ts`、`user-questions.ts`）只给主 agent：`MAIN_ONLY_TOOLS`（`subagents.ts`）在子 agent 新建、启动修复中剔除，执行端再校验角色。限制、校验、答案草稿助手全在纯模块 `interactions.ts`（子路径 `@neko-harness/core/interactions`，前端与 `contract.ts` 共用，改数值需同步 spec 与 Dart 契约）。两工具均 `replay: "safe"`、`executionMode: "sequential"`（整轮串行）、`callers: ["model"]`。
- Todo：`app.neko.todos`（rewindable / `fork: "asOf"`），模型整体 `replace`、用户只读；`replace` 的调用级回执（task 文档）与列表同次 commit，`list` 纯读取无回执。
- 提问：问题记录是 `app.neko.question` 文档 family（key = 工具 task id，`fork: "initial"`），`app.neko.questions` 只存未决 id 索引。回答走 `NekoSession.respondQuestion` → gateway `questionRespond`，不是聊天输入；首次有效结算为准，之后返回原记录；`live()` 检查 task owner 链，停止/归档/重启对账把失效未决问题置 `cancelled`。回答 = `{ kind: "answer", optionIds?, text? } | { kind: "skip" }`（选项可与文字并存；`optionIds` 按选项顺序规范化）。`recommended` 只是提示，不预选。排队的 steer / followUp 都等问题结算后才进入上下文。
- 可选能力：`ChatView.todos` / `ChatView.questions` 缺省 = 旧网关，空 = 支持且无内容；`SessionSummary.awaitingAnswer`（缺省 = 不支持，会话 `status` 仍是 `running`）。前端用 `todosClient` / `questionsClient`（`client-session.ts`）探测，不提升应用协议。问题与选项一律按纯文本显示。

## Plan 模式

- 会话级只读规划模式（`packages/core/src/plan.ts`、`plan-doc.ts`、`plan-bash.ts`）：agent 先调研、用 `submit_plan` 提交结构化计划，用户批准后才获得写权限并自动执行。权威是 `app.neko.plan` 文档（`PlanDoc`，rewindable / `fork: "asOf"`，`{ mode, revision, items }` 保留最近 5 条，每条带 `version`、`taskId`、`status`、`dispatched`）；agent 配置（`tools.remove` edit/write/job、`modelTools.add` submit_plan、`instructions`）只是它的投影，`syncPlanAgent` 在受理输入前与启动时对账（以 `instructions === PLAN_INSTRUCTIONS` 为标记，幂等 `configure`），重启中断可自愈。
- `submit_plan`（`deferred`、`sequential`、`terminate`）只在 plan 模式经 `modelTools.add` 暴露，按工具 task id 幂等；提交后 run 结束，计划待批准，会话空闲。切换模式与决定只在空闲时受理（`PLAN_BUSY:` 前缀错误），经 `admit` 串行。决定是 `NekoSession.respondPlan`（gateway `planRespond`），不是聊天输入：按 `version` 首次有效结算；决定、退出模式（批准时）与 requestId `plan-exec:<version>` 的执行输入（要求修改为 `plan-revise:<version>`，保持 plan 模式）在同一次 commit 里落盘（`PlanService.decideWith` + `conversation.admit(tx, …)`），提交失败则什么都不变；输入带 `InputData.planDecision`，投影为带 `planDecision` 的 `system` 项、不进输入历史与排队预览；`dispatched` 未置位的已结算决定只可能来自旧版本，启动时补发一次。
- 失效：`NekoSession.abort()`（归档经它）与离开 plan 模式把待批准计划置 `cancelled`，普通输入受理成功后、或 `submit_plan` 时 inbox 已有排队用户输入，计划置 `superseded`（保持 plan 模式）。重启不取消待批准计划。
- 只读三层：`tools.remove`；`neko-plan` 扩展的 `beforeTool`（edit/write/job 与不安全 bash）；`wrapTool(createBashTool())` 执行端复核。bash 判定是纯模块 `plan-bash.ts` 的 `isSafeCommand`（引号外切段、白名单正则 + 危险参数/内容拒绝，白名单外一律拒绝；是护栏不是沙箱）。`submit_plan` / `neko-plan` 属 `MAIN_ONLY_*`；`subagent` 工具在 plan 模式拒绝启动与继续 coder。
- 可选能力：`ChatView.plan`（`{ mode, revision, current }`，缺省 = 旧网关）、`SessionSummary.awaitingPlan`、方法 `planGet` / `planRespond` / `planMode`（不在 `configure` 的 change 里）；前端用 `planClient`（`client-session.ts`，`PLAN_UNSUPPORTED`）探测，不提升应用协议。Web 只用 `/plan` 切换并显示模式标识，TUI 用 `/plan`（有待批准时打开计划面板）与 `Shift+Tab`；新计划到达时与问题面板同规则自动打开（`PlanDock.autoOpen`，复用 `canAutoOpen`，每个版本只一次）；移动端只能查看与决定，不能进入 plan 模式。「取消并退出计划模式」不是新决定，只是对 `planMode("normal")`（`setPlanMode` → `PlanService.setMode` 把待批准计划置 `cancelled`）的快捷入口：Web 计划卡片、TUI 计划面板（`X` 键）、移动 `plan.exit`（只能退出，幂等）都复用它。计划的 `steps` / `note` 是 Markdown（Web `Markdown` 经 DOMPurify、Dart `NekoMarkdown`、TUI pi-tui `Markdown`，控制字符先剥离），`title` / `feedback` 仍按纯文本。限制集中在 `PLAN_LIMITS`（`interactions.ts`），改数值需同步 spec 与 Dart 契约。

## Codemode

- 模型写 JavaScript 脚本批量调用工具（基于 `@earendil-works/pi-codemode` 与 pi-durable 的 `codemode` 扩展，`packages/core/src/codemode.ts`、`codemode-mode.ts`）。三种模式：`off`（缺省）、`on`（普通工具之外再提供 `codemode`）、`only`（模型只见 `codemode` 加 todo / ask_user / subagent；edit/bash 规则照常）。扩展在注册表常驻安装；`off` 时会话的 agent 配置移除该扩展（工具与提示词节随之消失），`only` 再用 `modelTools` 收窄模型可见工具。
- 数据位置：全局设置是 `app.neko.codemode-settings` 文档（`{ mode | null }`，根会话，`null` = 回落配置文件 `codemode.mode`）；解析优先级 UI 保存值 > 配置文件 > `off`（`resolveCodemodeSettings`）。会话创建时的模式固化进 `app.neko.codemode` 文档（rewindable / `fork: "asOf"`），**只对新会话生效**，改设置不影响已有会话；子 agent 继承父会话模式。运行时 `codemodeSettings()` / `setCodemodeMode()` / `resetCodemodeMode()`。
- Agent 配置是 plan 模式与 codemode 的联合投影：纯函数 `agentChangeFor({ plan, codemode, role })`（`agent-change.ts`）产出唯一的 `tools` / `modelTools` / `callable` 配置，`agentSyncChange` 判断是否需要对账；运行时 `syncAgent` 在受理输入前与启动时幂等应用，plan 与 codemode 不得各自写配置。脚本内可调用的工具由 `callers` 决定（`subagent` 仅 `["model"]`，`job` 可从脚本调用）。Durable 的 `api()` 从 `agent.callable` 按需返回工具声明，既有查找全局继续可用。
- 嵌套改动记录：脚本里的 `edit` / `write` 不产生独立的 toolCall 条目，经 `nestedChangeWraps`（`nested-changes.ts`）把成功的嵌套调用记入 `app.neko.nested-changes` 文档，`ChangeTracker` 叠加到「本次改动」（`change-limits.ts` 集中上限）。
- 沙箱限额集中在 `CODEMODE_LIMITS`：worker 同时最多 2 个、每个 256 MiB，`WorkerLimiter` 排队等待上限 60 秒（超时 `SANDBOX_BUSY`）。改数值需同步 spec。
- 投影：`projection.ts` 的 `CodemodeView`（`calls` 最多 100 条、参数 / 错误各 200 字符、`omitted`、`fullOutputPath`）经 `ChatItem.codemode` / 流式 `call.codemode` 到各端；缺省 = 普通工具项或旧网关。Markdown / HTML / JSON 导出带脚本与调用列表。网关 `neko.codemode-settings` 契约（`{ effective: { mode }, source }`，`set` / `reset`）；应用协议 10。移动端只显示卡片，无设置入口，不提升移动 API 版本。
- 前端：Web `/settings/codemode` 与 `CodemodeCard`，TUI `/codemode` 面板与工具卡调用列表，Dart `CodemodeInfo`。`codemode` / `/codemode` 在 `protected-terms.json` 中受保护，三端文案必须保留。

## MCP

- 全局 MCP 服务器支持（基于 `@earendil-works/pi-mcp@1.10.0` 与 `@earendil-works/pi-durable/tool-search`），单一事实来源是 `~/.neko/mcp.json`（`{ "mcpServers": { ... } }`，只做全局、不做项目级；`packages/core/src/mcp-types.ts`、`mcp-result.ts`、`mcp-config.ts`、`json-config-file.ts`、`mcp-auth.ts`、`mcp-manager.ts`、`mcp-tools.ts`，其中 `mcp-result.ts` 直接复用上游 `createMcpResultSchema` / `toMcpModelContent` 与 `limitMcpContent`）。支持 `stdio` 与 Streamable HTTP（拒绝已废弃 `sse` 与 `"cimd"`），支持可选 `protocol`（`"auto"` / `"2026-07-28"`，默认 `"auto"` 自动兼容 MCP `2026-07-28` 无状态协议），运行时展开 `${NAME}` 环境变量而磁盘保留原始模板；目录级 `fs.watch` 250ms 防抖热重载（经 `json-config-file.ts` 提供独占锁、原子写盘、摘要自写抑制，顶层损坏保留上次有效配置）。
- OAuth 2.1 凭据存 `~/.neko/mcp-auth.json`（0600 权限，独占锁 + 原子写盘，按 `${mcpNamespace(name)}|${new URL(url).href}` 分键，进程内 `withRefreshLock` 串行刷新）；无静态 `Authorization` 头的 HTTP 服务器自动装配 `createMcpAuthProvider`，支持两段式登录（loopback 回调 + 粘贴重定向 URL 兜底，单活流 10 分钟 TTL），快照与网关返回零令牌泄露。
- 连接池（`McpManager`）：每个启用服务器单一共享 `McpClient`，非阻塞后台连接 + 1s–60s 指数退避重连 + 有状态服务器的 `notifications/tools/list_changed` 刷新（无状态 `2026-07-28` 服务器暂未接入 `subscriptions/listen`，工具变更需重连）+ `stderr` 尾部截取（`MCP_LIMITS`）；`runtime.close()` 优先优雅关闭所有连接与子进程。
- 与 `codemode` / `tool_search` / `plan` / 子 agent 联动：无已启用服务器时零开销（空 `tool-search` 扩展，无 `mcp_servers` 提示词段）；`codemode: off` 在启用 `exposure: "auto"` 服务器时提供 `tool_search` 与 `mcp_servers` 段，`"direct"` 工具直接声明。`codemode: on/only` 移除 `tool-search`，由 `neko-mcp` 注册 `ToolRegistration.namespace` 供 `api()` 查询，暂时无工具的服务器经原生 `Extension.namespaces` 保留命名空间，仅 `auth_required` 提示登录，`describeNamespace()` 也能查到。脚本侧走完整 `structuredOutputSchema`，模型侧走 20 KB 截断与落盘。`plan` 模式在 `beforeTool` 与执行端双层拦截未声明 `annotations.readOnlyHint === true` 的 MCP 工具，并在进出 plan 时保留 `tool_search` 已加载的 `mcp__*` 工具；子 agent 仅 `coder` 继承 MCP，`explore`/`plan` 剔除 `neko-mcp` 与 `tool-search`。
- 仅 `connecting` 的服务声明 `ToolNamespace.pending`，`McpManager` 的工具索引签名含状态，工具列表仍为空时也能刷新扩展。Codemode 发现查询立即返回；脚本启动时记录的 pending 命名空间允许提前调用未注册成员，由 Pi Durable 自首次等待起最多等待 60 秒（独立于 worker 排队限额），注册表变化时重新解析，沿用实际注册工具的审批、Plan 和子 agent 限制。断线退避、授权挑战和空列表发现完成均不保持 pending，脚本取消或到期不补发。
- 网关 `neko.mcp` 契约（Chord v2，应用协议 12，写操作 `env`/`headers` 采用封闭键值对数组）；Web `/settings/mcp`（状态卡片、工具折叠、表单 + 原始 `mcp.json` 双模式、敏感值遮罩、OAuth 登录/粘贴/登出），TUI `/mcp` 轻量面板与 `/mcp paste <url>`，三端工具卡统一格式化 `mcp__*` 与 `tool_search`；移动端不增配置 UI、不提升移动 API 版本。`MCP` / `OAuth` / `mcp.json` / `/mcp` / `tool_search` 列入 `protected-terms.json`。

## 网络代理

- 网关进程自己的全部出站请求（模型 SDK、联网搜索、技能市场、自定义服务探测、MCP HTTP / OAuth、网关内更新检查）都走全局 `fetch`，由 core 的 `RoutingDispatcher`（`network-dispatcher.ts`，继承 undici `Dispatcher`，内部一个直连 `Agent` 加至多两个 `ProxyAgent`，沿用 pi 的 `allowH2: false`、`proxyTunnel: true`、`autoSelectFamilyAttemptTimeout: 2000` 与空 `error` 监听）按目标路由；`undici` 在根与 `packages/core/package.json` 精确锁 8.12.4，`build-release.ts` 与桌面端 runtime 暂存把它当外置依赖，升级需读其更新日志。
- 路由的唯一事实来源是纯函数 `resolveProxyPlan` / `routeFor`（`network-proxy-plan.ts`），分发器、状态投影与连通性测试共用：来源优先级为环境变量（`HTTPS_PROXY` > `HTTP_PROXY`，仅 HTTPS 目标回落 `HTTP_PROXY`）> 系统代理 > 无；系统代理 macOS 读 `scutil --proxy`、Windows 读注册表（真机未验证），其他平台为无，`system` 模式下 15 秒轮询（`unref` 定时器，变化才重建计划）。直连名单解析在浏览器安全纯模块 `network-proxy-mode.ts`（子路径导出 `@neko-harness/core/network-proxy-mode`，前端共用）：用户来源严格校验（域及子域、`*.` 仅子域、`*`、IP、IPv4 CIDR、`:端口`），环境与系统来源宽容忽略无法识别的条目；回环（`localhost`、`*.localhost`、`127.0.0.0/8`、`::1`）内置直连不可覆盖。PAC / SOCKS 只检测提示不支持；进入状态 / 广播 / 错误前一律去掉代理地址的 userinfo。
- 全局安装只在网关进程入口（`packages/gateway/src/main.ts`，runtime 打开之前 `installNetworkDispatcher()`：`setGlobalDispatcher` + 仅一次 `undici.install()`，已被替换的 `fetch` 不覆盖）；`createGateway` 不调用，测试与嵌入不受影响。不改子进程环境（`bash` / `job` / stdio MCP 不感知代理）。`neko update`（`packages/cli/src/update.ts`）只在自己进程安装「跟随系统」计划（读不到网关 SQLite 里保存的设置）；桌面端 Electron 主进程的更新检查不经此分发器。代理环节错误记入 `lastProxyError`（类型、主机、时间，不含认证，每秒节流一次，成功经代理或计划变化时清除），不重试、不回退直连。
- 设置存 `app.neko.network-proxy` 文档（根会话，`checkpointWhen: () => false`，`{ mode: "system" | "direct" | "custom" | null, custom }`，`null` = 未保存按 `system`；切换模式保留自定义配置，「恢复默认」才整体清除），由 `network-proxy.ts` 的 `NetworkProxyService` 管理（`set` 密码三态 keep / set / clear、状态脱敏、`credentialsUnavailable` 时无认证照常经代理）；代理密码存 `~/.neko/credentials.json` 的保留 id `neko:network-proxy`（冒号使其不会与 provider id 碰撞，凭据枚举与清理逻辑忽略它），账号名存文档。
- 网关契约 `neko.network-proxy`（Chord v2，`snapshot` / `set` / `reset` / `test`，应用协议 16，升级后旧客户端与旧网关互相拒绝，发版说明提示重启网关）；连通性测试目标由网关决定（默认模型 provider 与更新源 origin），`GET` + `redirect: "manual"` + 5 秒超时、不带凭据头，错误枚举集中在 `network-proxy-error.ts`，单飞且设置变化作废结果。Web 设置页 `/settings/network`（菜单在 `permissions` 与 `appearance` 之间），TUI `/network`；`NO_PROXY` / `HTTPS_PROXY` / `HTTP_PROXY` / `CIDR` / `PAC` / `SOCKS` 与 `/network` 在 `protected-terms.json`；移动端无入口、不提升移动 API 版本。

## 通用工具权限与审批

- 统一覆盖主会话、Codemode 嵌套调用与 `coder`/`explore` 子 agent 的权限策略与持久审批引擎（`packages/core/src/permissions.ts` 浏览器安全纯模块导出 `@neko-harness/core/permissions`、`packages/core/src/shell-parse.ts` 共享 POSIX Shell 词法拆解器与双配置只读/高危分类器、`packages/core/src/tool-approvals.ts`）。`plan-bash.ts` 复用 `shell-parse.ts` 的 `"plan"` 配置，审批模式使用 `"approval"` 配置（移出 `curl`/`wget`，纳入只读静态检查与 `gh`/`docker`/`kubectl` 只读查询）。
- 三档权限模式：`yolo`（默认）/ `auto-edit` / `ask`。全局默认配置存 `app.neko.permission-settings` 文档（根会话，`checkpointWhen: () => false`，优先级 UI 保存 > 全局 `~/.neko/neko.config.json` 的 `permissions` > 默认 `yolo`；项目级 `neko.config.json` 中的 `permissions` 一律忽略，且 `permissions` 字段不经环境变量插值），会话级覆盖与临时允许规则存 `app.neko.session-permissions` 文档（`history: "rewindable"`, `fork: "asOf"`），支持会话内随时切换（切至 `yolo` 自动唤醒非 `deny` 待批）。
- 7 步确定性求值链：Plan 护栏（含 `explore` 在父会话 Plan 模式下全档位硬拦截非只读 bash）→ 全局显式 `deny`（**在含 `yolo` 的所有档位强制生效**；基于 shell 文本匹配的 `deny` 是尽力而为的护栏而非 OS 沙箱，`bash(...)` deny 同时作用于 `job`）→ `yolo` 放行 → 内置只读白名单（移出 `cargo check`/`mypy`，仅允许极窄展示类环境变量前缀，拒绝 `$'...'`/变量与花括号展开，线性校验 `sed -n` 脚本与解引号后的 token 危险参数）→ 全局/会话 `allow` 规则（拒绝写重定向、命令替换、分组、展开与非白名单 env 前缀，宽泛规则不覆盖高危/越界/受保护目标）→ `auto-edit` 工作区内非受保护 `edit`/`write` 放行（保护凭据文件与 `.git/**`、`.github/workflows/**`、`.husky/**`、`.vscode/{tasks,settings}.json`，同步上游 `@`/`file://`/Unicode 空格规范化并用 `lstat`+`readlink` 拦截悬空符号链接逃逸）→ 持久停放 `ApprovalSignal` + 执行端二次复核（`wrapTool` 覆盖 `bash`/`edit`/`write`，`JobManager` 覆盖 `job start`，`createMcpExtension` 覆盖 MCP 调用且透传 `destructive` 标注）。
- 4 项审批决定：`allow_once` / `allow_session` / `allow_always` / `deny`（支持可选 `reason`）。`allow_session`/`allow_always` 在同一次 commit 先读后 `Promise.all(tx.signal)` 级联唤醒同会话匹配待批（以完整命令重评）；高危项（`outside_workspace` / `protected_path` / `destructive_command` / `mcp_destructive`）不提供 `suggestedRule` 且禁止记住规则。
- 网关协议升级至 **应用协议 17**：新增 `neko.permissions` 契约，扩展 `ChatView`（`permissions` / `approvals`，已结算项压缩预览并限制保留条数）、`SessionSummary.awaitingApproval` 与 `NekoChat`（`setPermissionMode` / `clearSessionPermissionRules` / `decideApproval`）。Mobile API v1 保持向后兼容扩展可选字段（含 `awaitingApproval`、`toolName`、`preview`、`risk`、`suggestedRule`、`viaCodemode`、`scope: "once" | "session"` 拒绝 `always`）。Web（输入栏档位胶囊、`/settings/permissions` 位于 `mcp` 与 `network` 之间、多工具 `ApprovalCard`）与 TUI（`ApprovalDock` 支持 `1`–`4`/`↑↓` 选中 + `Enter` 确认与 `R` 拒绝附言、`StatusFooter` 非 `yolo` 档位徽标）统一使用完整斜杠命令 `/permission`（无 `/perm` 简写，列入 `protected-terms.json`）。
## 会话分叉与重命名

- 分叉点是条目锚点，判定是纯模块 `fork-anchor.ts` 的 `forkAnchorOf`（子路径 `@neko-harness/core/fork-anchor`，Web 与 TUI 共用）：用户消息（不含子 agent 轮次输入）→ `before`（新会话停在该输入之前，原文作为 `draft` 回填输入框、不自动发送，图片不恢复并返回 `imagesDropped`）；`stopReason === "stop"` 的助手最终回答 → `after`（保留该回答，无草稿）；其余条目没有锚点。服务端用 `fork-point.ts` 的 `resolveForkPoint` 在与复制同一事务的快照上重新判定，不信任客户端，非法锚点报 `FORK_POINT_INVALID:`。锚点分叉里分叉点之后的状态都不继承：模型与思考强度由 `forkConversation` 按分叉点取值（`forkAtPoint` 对 `at` 有值的分叉只设 `cwd`，只有末尾分叉与空副本取源会话当前值），子 agent 引用冻结在分叉点仍调用过的最后一轮末尾（`historyThrough` / `historyUsage` 取后续轮次的起点，不取子会话最新；输入从未写入的排队取消轮次不算后续轮次）。
- 只回退对话，不还原磁盘文件（文件级 checkpoint 是独立的后续变更）；Web 与 TUI 的入口文案固定带这句承诺，不要在文案里暗示能撤销文件改动。原会话保持不变，分叉得到平铺的新会话；`forkedFrom`（`{ sessionId, entryId }`）取自 `ConversationRecord.parent`，经 `NekoConversationInfo` 到 `SessionSummary`，各端只显示标记与「分叉自 <源名称>」（`session-display.ts` 的 `forkSource`），不展示内部会话 ID。新会话名称取源会话当前名称（含手动标题）并视为已命名，仅当保留历史含源会话的第一条用户消息时才继承，否则按空会话在首轮问答后命名。
- 手动重命名：`NekoRuntime.renameConversation` 写 `session-metadata.ts` 的 `titleLocked`。标题去控制字符、折叠空白，长度 1–`MANUAL_TITLE_MAX_CHARS`（80），违规报 `RENAME_INVALID:`；子 agent 与已归档会话拒绝，运行中可改，不写对话记录，不改 `lastMessageAt` 与排序，不支持清空以恢复自动命名。自动命名在 `generate` 阶段开始处与结果提交的同一事务里读 `titleLocked` 让位（飞行中的请求不中止，标题丢弃但 `namingUsage` 仍记录）。降级到不认 `titleLocked` 的旧版本后手动标题可能被自动命名覆盖，属已接受的回退代价。
- 网关 `neko.management` 新增 `forkAt({ sessionId, anchor, entryId }) → { session, draft?, imagesDropped }` 与 `rename({ sessionId, title }) → summary`，与创建、末尾 `fork` 串行，未知或已归档会话映射 `gone`；末尾 `fork` 不变。应用协议因此升到 19，新旧网关与客户端互相拒绝，发版说明要提示重启网关。入口：Web 消息与回答上的分叉按钮（`seedComposerDraft` 回填并聚焦，纯图片消息的空草稿也聚焦；无正文的最终回答仍有入口）与会话菜单「重命名」（对话框按 `session-display.ts` 的 `normalizeTitleInput` 计数与提交，它是服务端 `normalizeManualTitle` 的浏览器安全镜像，`rename.test.ts` 对拍）；TUI `/rewind`（`rewind-ui.ts`，预览经 `plainLine` 净化；`applyRewind` 在面板已被 Esc 关闭时不切换会话，开始切换后经 `PickerPanel.locked` 锁住面板（Esc / Ctrl+C 不再生效），切换失败时重新附着原会话并解锁）与 `/rename`（`rename-ui.ts`）。移动 API 不提供分叉与归档，重命名后的标题经会话目录自然同步。
- 错误文案：`FORK_POINT_INVALID` / `RENAME_INVALID` 的英文原文在 `core-ui-strings.json` 的 `webTuiErrors` 组（Web 与 TUI 映射，移动端不映射），`/rewind`、`/rename` 与这两个错误码在 `protected-terms.json`。

## 工作区登记与移除

- 工作区目录是 `app.neko.workspaces` 文档；移除用独立墓碑文档 `app.neko.workspaces-removed`（`{ paths }`），两者同一次提交修改。`registerWorkspace(path, explicit)`：隐式（启动扫描会话 cwd、`forkConversation`）遇到墓碑路径直接跳过，显式（`addWorkspace`、带 cwd 的 `createConversation`、启动时的 `defaultCwd`）会清除墓碑再登记。新增登记入口必须经它并选对 `explicit`。
- `NekoRuntime.removeWorkspace(path)` 只改登记，不删文件、不归档会话；校验顺序 `WORKSPACE_UNKNOWN:` → `WORKSPACE_LAST:`（至少保留一个）→ `WORKSPACE_BUSY:`（该目录非归档会话 `running` / `awaiting` / `awaitingPlan` / `awaitingApproval`）。`listConversations()` 跳过墓碑工作区下的会话（经已知 id 的 `getConversation` 仍可取），重新显式添加即恢复。错误文案常量在 `workspace.ts`，英文由 `core-ui-strings.json` 的 `webErrors` 钉住，只有 Web 映射（TUI / 移动端不提供移除入口）。
- 网关 `neko.workspaces` 契约 v2 新增 `remove`（经 `serialize` 与 `add` 串行），应用协议 9；不提供旧网关降级。Web：侧栏每个工作区面板的「…」菜单里有「移除工作区」（菜单按钮 hover / 聚焦显示，触屏常驻），确认框后调用 `GatewayConnection.removeWorkspace`；Web 启动目录（`webInfo.launchRoot`）和仅剩的一个工作区的移除项 `aria-disabled` 且在菜单内显示原因。移除当前工作区成功后切到目录里的下一个，失败不切换；别的客户端移除了当前工作区时（`#workspaceGone`）自动切到第一个。移动端沿用 `workspaces.changed` 回退逻辑，无需改动。

## 工作区浏览与改动

- 只读、会话级：`NekoChat.workspaceDir` / `workspaceFile` / `changesList` / `changeGet`（经 `NekoSession` 同名方法），工作区根取自会话 cwd，客户端只传相对路径。目录子项复用 `WorkspaceFiles` 的平铺枚举缓存（gitignore、不列 `.git`、符号链接不跟随、50k 条上限，截断即 `incomplete`），读取经 `relativeQuery` + `workspaceTarget`（realpath 越界检查），上限 `BROWSE_LIMITS`；`isProtectedPath` 命中的凭据文件（`.env*`、`*.pem`/`*.key`、私钥）只见不读，改动模式需同步 spec。
- 「本次改动」是 `ChangeTracker`（`file-changes.ts`）从会话条目（`edit`/`write` 的 toolCall 参数 + 成功的 toolResult）按 callId 配对派生的，含子 agent，增量扫描、不持久化；revision = 成功调用累计数。只反映 agent 的 edit/write，不含 bash 造成的改动；`write` 无旧内容，diff 是整文件新增。上限在 `CHANGE_LIMITS`，超限置 `truncated`。
- 可选能力：`ChatView.changes` 缺省 = 旧网关；Web 用 `workspaceClient`（`client-session.ts`，`WORKSPACE_UNSUPPORTED`）探测，不提升应用协议。

## Web 打开工作区

- 只在 Web 服务端实现（`packages/web/src/local-api.ts`、`open-target.ts`），不经 gateway、不提升应用协议：`GET /api/local/session` 发放 CSRF 并下发 `targets`（VS Code / 文件管理器及可用性），`POST /api/open` 在本机 `spawn`（不经 shell，路径只作参数）拉起；路径必须是已存在的绝对目录。
- 守卫与 `/api/mobile/*` 共用 `local-api.ts` 的 `checkLocalRequestOrigin` / `readGuardedRequestJson`（回环 peer → Host → Origin/Sec-Fetch-Site → CSRF/JSON/体上限；同一份实现同时服务回环 HTTP 与桌面 `neko-app://app` 特权源）；非本机访问得到 403，前端 `fetchOpenSession` 返回 `null` 即隐藏入口。改守卫需同时跑 `local-api.test.ts` 与 `mobile-admin.test.ts`。
- 平台命令集中在 `resolveLaunch`：WSL（linux + `WSL_DISTRO_NAME` 或 `/proc/version` 含 microsoft）按 Windows 处理，文件管理器为 `explorer.exe .`（cwd = 工作区），标签「资源管理器」；Windows 的 VS Code 由 `code.cmd` 位置推出 `Code.exe` 直接启动。每次打开前重新探测。
- 前端 `OpenWorkspaceMenu`（顶栏分体按钮）用 localStorage `neko.openTarget` 记住上次目标；工作区栏入口是 `panel-right` 图标加改动数角标（保留 `data-workspace-entry`）。无快捷键。

## Web 外观

- 主题（纸白 light 默认 / 樱花 sakura / 夜墨 dark）与聊天排版（字体、字号、字重、行高）只存浏览器 localStorage `neko.appearance`，不经 gateway、不提升应用协议、不影响 TUI/移动端。设置页 `/settings/appearance`，偏好权威是 `lib/appearance.ts`（取值列表、逐项回落、`storage` 事件跨标签页同步）。
- 生效方式是 `<html>` 上的 `data-theme` / `data-chat-font|size|weight|leading`（默认值省略属性）；`index.html` 首屏内联脚本只搬运匹配 `/^[a-z0-9-]{1,16}$/` 的字符串，样式表不认识的值等于默认。
- 三套主题共用 `styles.css` 的同一批 token 名，只换值：`[data-theme]` 块覆盖色阶（深色主题色阶反相）、派生 token（渐变、`--on-accent`、`--focus-ring`、diff 色、阴影等）。组件里不要写 `text-white`、`bg-white` 等字面量色（二维码除外），用 token。阴影 token 在每个主题块写字面量（`var()` 会在 `:root` 上提前解析）。默认主题 light 的色阶在 `@theme` 与 `:root, [data-theme="light"]` 各有一份，由 `theme-contrast.test.ts` 对拍；该测试同时按主题守护关键色对 WCAG 对比度，改色值时以它为准。
- 聊天排版只作用于 `.bubble-user` / `.bubble-assistant` / `.md` 正文 / `.composer-input`，经 `--chat-*` 变量；代码块、工具卡、侧栏不变。字体只用系统字体栈，不打包字体文件。

## Web 右侧面板宽度

- 工作区栏、后台任务（jobs）、子 agent 三个右侧面板互斥、占同一位置，**共用一个宽度**：`SIDE_PANEL_WIDTH`（`lib/layout.ts`，320–960、默认 560、步进 24），任何情况下 CSS 另有 `lg:max-w-[60vw]` 兜底。偏好只存浏览器 localStorage `neko.panelWidth`，不经 gateway、不提升应用协议、不影响 TUI/移动端。
- 权威是 `lib/panel-width.ts`（`parsePanelWidth` 逐项回落与夹取、`createPanelWidthStore`、`usePanelWidth`）：拖拽中 `set` 只改内存，结束才 `commit` 写盘（默认值删除存储项），`storage` 事件跨标签页同步，存储不可用时只在内存生效。
- 调整柄是共用的 `components/resize-handle.tsx`（ARIA separator，指针拖拽 / ←→ / Home·End / 双击恢复默认，拖拽期间给 `<body>` 加 `is-resizing-panel`）；面板根元素必须是 `lg:relative` 且贴右缘，柄只在 `lg` 以上显示，窄屏抽屉不使用该宽度。新增右侧面板时复用它，不要另写拖拽逻辑。

## Web 侧栏

- 左侧栏是工作区树（`components/session-list.tsx` 编排，`workspace-section.tsx` / `session-row.tsx` / `sidebar-menus.tsx` / `session-dialogs.tsx` 分担）：每个已登记工作区一个可折叠面板（`.ws-panel`），按最近活跃倒序，面板里是该工作区的会话（今天 / 近 7 天 / 更早）。没有工作区下拉；点任一工作区的会话直接打开，跨工作区时该工作区自动成为当前工作区（`GatewayConnection.openSession`，`attachTo` 仍只限当前工作区）。面板头由两个按钮加 `.ws-actions` 组成：左侧箭头（`.ws-disclose`，`aria-expanded` / `aria-controls` 在它上面）是独立的折叠按钮，任何工作区上都只折叠 / 展开、不切换工作区、不受网关忙影响，用来「只看不切」；名称区域（`.ws-toggle`）点非当前工作区就是 `selectWorkspace`：它成为当前工作区并打开其最近会话（没有会话则空态），不新建会话，面板随 `follow` 自动展开，点当前工作区则折叠 / 展开（网关忙或未就绪时点名称区域只折叠 / 展开）。新建会话入口是当前工作区展开面板体首行的扁平行（`.ws-new-row`，只在 `current` 面板渲染、搜索期间隐藏，`createSession(panel.path)`），不要给每个面板都加，列表会杂乱；面板头悬停的「+」（`.ws-new`）是折叠面板与非当前工作区的入口，与它同一动作；侧栏顶部没有新建按钮，`.sidebar-heading` 里是搜索框（非 macOS 桌面再加折叠按钮）。「工作区」标题行的添加入口用 `folder-plus` 图标，不要换回纯加号，以免与新建会话混淆。
- 展开状态只存浏览器 localStorage `neko.sidebarWorkspaces`（`lib/sidebar-state.ts`：逐项回落、最多 200 项、`storage` 事件同步），不经 gateway、不提升应用协议；未记录的工作区只有当前的默认展开，当前工作区变化时自动展开新的并固定离开的那个（`follow`），移除工作区成功后 `forget`。面板默认只列 `PANEL_PREVIEW`（6）条且必含当前会话，其余经「显示更多」展开；搜索跨所有工作区，搜索时命中的面板全部展开、无命中的隐藏。
- 面板头的操作（新建 / 更多）与会话行的「…」只在 `@media (hover: hover)` 下 hover / 聚焦时显示，`hover: none` 的触屏常驻；改这类显隐规则同步 `styles.css` 里两个媒体查询。桌面壳的收起按钮规则仍挂在 `[data-sidebar-chrome-bar]` 与 `.sidebar-heading` 上。
- 工作区筛选（标题行「+」左侧的漏斗）只存浏览器 localStorage `neko.workspaceFilter`（`lib/workspace-filter.ts`：`all` 缺省不落盘 / `recent` / `current`，未知值回落 `all`，`storage` 事件同步，首个订阅者补读一次），不经 gateway、不提升应用协议。`applyWorkspaceFilter` 是纯函数且发生在搜索之前：`recent` 取 `workspaceActivity`（与 `sortWorkspacesByRecency` 共用：未归档会话最新消息时间与添加时间取大）不早于 `weekStart(now)`（与「近 7 天」会话分组共用边界）的工作区，`current` 只留当前（当前未知时不筛），两者都始终保留当前工作区；有隐藏项时标题下的提示条给出「显示全部」。改「近 7 天」的边界或活跃时间的定义时，筛选、排序与分组要一起改。

## 界面语言

- Web / TUI / 移动端各自支持 `zh`（默认）与 `en`，偏好互相独立，不经 gateway、不提升应用协议、core 不感知语言。Web：localStorage `neko.language`（`lib/language.ts`），设置页 `/settings/language`；TUI：`~/.neko/tui.json`（`language-settings.ts`），优先级 `--lang` > `NEKO_LANG` > 已保存 > `zh`，`/language` 即时切换，`neko tui --help` 随语言输出；移动端：`PrefsStore` 持久化 + Flutter gen-l10n（`apps/mobile/lib/l10n/app_zh.arb` / `app_en.arb`，生成物提交入库），选择器与主题选择器同处。
- 文案是类型化字典（Web `lib/i18n/{zh,en}.ts`、TUI `src/i18n/{zh,en}.ts`、移动端 ARB），统一 `t(key, params)`；新增文案必须两种语言同时补，缺键由类型或测试拦截。英文风格：简短、首字母大写、句末不加句号，子 agent 统一写 `sub-agent`。日期 `zh-CN` / `en-GB` 格式化集中在各端 `format`。
- 受保护术语（`/plan`、`/skill:` 等命令、`pi.inbox`、provider 与工具名等不应翻译的词）列在 `packages/core/src/i18n/protected-terms.json`（`protected-terms.ts` 读取），三端字典测试对拍：中英文案都必须保留这些词。
- core / gateway 推送的英文文案（工具标题、状态、错误前缀等）在前端映射成当前语言（`core-text`），映射表由 `packages/core/test/fixtures/core-ui-strings.json` 与 `core-ui-strings.test.ts` 对账；core 改了推送文案，该测试失败即需同步各端映射。映射不到的原样显示。已知遗留：gateway 自己拼的中文错误在 `en` 下仍是中文。
- 防回退：Web、TUI 各有扫描 CJK 字面量的测试（Web `test/support/cjk-scan.ts`），只允许白名单内的条目（语言名本身、协议数据等），白名单要有理由；移动端同理扫描 `lib/` 下的 Dart 字面量。不要在组件里直接写中文或英文用户可见文案。

## Pi 1.10 使用要点（以已安装发布包的类型与行为为准）

- `Context` / `BACKGROUND_CONTEXT` / `withAbortSignal` 从子路径 `@earendil-works/chord/context` 导入（`@earendil-works/chord` 根入口不再导出）；durable 异步调用使用 `Context`（core 默认 `BACKGROUND_CONTEXT`）。远程 Chord 引用（`Reference`，1.7 已移除 `Held`）经 `wrapClientRef` 封装后普通调用可省略 `ctx`（自动 root），需要取消/组合时使用 `host.root((ctx) => ..., withAbortSignal(signal, BACKGROUND_CONTEXT))`（第 2 参数是 `Context`）；`ctx` 只能给创建它的 host 的引用用（否则 `invalid/foreign_ctx`）。
- Schema：一律用 `@earendil-works/pi-schema` 的构建器（`obj`/`str`/`int`/`opt`/`union`/`oneOf`…），仓库内不再有 TypeBox。Chord v2 方法入参的顶层对象必须是封闭 `obj(p)`，返回载荷与状态 schema 继续写 `obj(p, { open: true })` 以容忍字段演进；给模型的工具参数里的字符串枚举用 pi-ai 的 `StringEnum`（产出 `{ type: "string", enum }`，`subagent-schema.test.ts` 对拍 provider 收到的形状），其他地方用 `oneOf`。`opt` 只能作对象属性；pi-schema 的类型不暴露 `.properties`，需要展开时先把属性对象单独声明。运行时校验用 `compile(schema).check`（移动协议经 `checkSchema` 按 schema 缓存）。
- Chord v2（1.7 扁平契约）：宿主键与地址由 `GatewayKind = hostKind("neko")` 与 `GATEWAY_ADDRESS = GatewayKind()` 声明，契约直接平铺 `remote(name, { version, params, hostAddress: () => GATEWAY_ADDRESS, state?, methods? })`（1.7 已移除 `variants` 与 `ref.variant`，工厂直接返回成员对象）；`params` 只能是扁平必填原语属性映射（`NekoSubagent` 用 `{ sessionId, attachmentId, target }`）；`state`、`release`、`retry`、`granted` 为引用保留成员名，7 个状态契约统一用 `snapshot`、`NekoMobileAdmin` 用 `status`；无参方法声明为 `method()` / `method(undefined, result)`，调用时不传 `null`。服务端移除 `local` + `opaque()`，统一在单 `defineFacet` 内注册并经 `host.load([{ name, facet }], context)` 挂载，实例生命周期用 `self.open(acquire, release)`、可变源用 `self.writable(initial)`、派生状态用 `self.derive([src], fn)`；移动设备吊销通过 `HostOptions.principalKey` / `revokedBy` 与 `host.revoke({ kind: "device", deviceId })` 触发。客户端 `host.get(Contract, params, ctx)` 异步等首个快照，`host.hold(Contract, params, ctx)` 同步返回 `Reference`（引用自身状态由 `ref.state` `NativeWatchable<RefState>` 暴露，`waitForLive` 等待 `{ kind: "live" }`）；状态成员是 `@earendil-works/chord/watch` 的 `Watchable<T>`（无 `.subscribe`），统一经 `gateway/watch.ts` 的 `subscribeState` / `subscribeNative` / `safeValue` 消费；跨包判错用 `isChordError(err)`，且 `gone` 不带自定义 `reason` 字符串（业务细分码放 `details.reason`）；`HostError` 新增的正常心跳断链事件 `link_closed` 在 `gateway.ts` 的 `toHostError` 中忽略。
- 网关：宿主地址固定为 `GATEWAY_ADDRESS`（`neko`），`serverId` 由应用信息校验（`GatewayIdentityError` / `assertGatewayIdentity`），当前 `APPLICATION_PROTOCOL = 20`；客户端 host 一律用 `createClientHost(link)`（内部完成 `createHost` + 空 facet `host.load([], BACKGROUND_CONTEXT)` 启动链路泵），主体类型是 `GatewayPrincipal`。Chord v2 `Link` 直接收发二进制 `Uint8Array`（`unix-link.ts` 为 4 字节大端长度前缀帧，`link.ts` 的 `boundedWebSocketLink` 校验二进制帧并保留 `MAX_LINK_BYTES` 进出站字节守卫），链路协议版本 `PROTOCOL_VERSION = 5`，对端协议版本不同（含 Pi 1.8 的 protocol 4、Pi 1.7 的 protocol 2、Pi 1.6 的 protocol 1）或首包无法解码（如 Pi ≤ 1.5 的 JSON 握手）统一在握手期拒绝并由客户端报告为 `ApplicationProtocolError`（不可重试）。服务端 WebSocket 不接受压缩帧。
- 存储：`openNodeSqliteStorage(path)`（自动建父目录）或 `MemoryStorage`；一个存储同时只被一个 Harness 打开。1.4/1.5/1.6/1.7 的 SQLite 可原地打开并由 `pi-durable` 自动迁移至 schema v3（索引字符串列改存纯文本），既有会话、待办、计划、提问、停放等待与后台任务原样恢复；一经 1.8.0 迁移写入，不可回退至 1.7 及更早版本读取，属单向升级。Pi 1.9.1 将 `pi.live` 升为 v4，生成与压缩的旧重试记录迁移为 `from = at` 并保持原到期时间。写入 v4 后，回退至 Pi 1.8.0 须恢复升级前备份。Pi 1.10.0 由 Durable 迁移 `pi.tool` v4 → v5。Codemode 模块 v2 → v3 时旧脚本报错结束，关联审批取消，禁止改写日志版本强行恢复。回退见 `docs/dev/session-storage.md`。
- 文档定义：`defineDoc` / `defineDocFamily` 必须显式 `checkpointWhen`，本项目一律 `() => false`（改动只存增量，等价 1.3 缺省）；新增文档定义不能省略。
- 任务等待与持久停放：`TaskRuntime.sleep()` 已删除。按时钟跨阶段等待用 `runtime.sleepUntil(until, checkpoint, ctx)`（任务进入 `sleeping`，不占 invocation，重启后按 Harness 时钟继续，如会话命名的 `wait` 阶段）；阶段内短等待用 `runtime.setTimer` 加 `runtime.signal`（不落盘）。持久外部/跨任务等待一律走原生 Signals 与 `ToolPark`（`sleeping` / `waiting` 均不占活动 invocation，异常重开不计入 `restarts`；1.7 起 `ToolPark` 为扁平 tagged union `{ kind: "sleep" | "wait", ... }`，结果声明 `kind?: never`，`SignalState` 为 `{ kind: "value", value } | { kind: "expired" }`）：`ask_user` 落盘问题后返回 `{ kind: "sleep", signals }`（`app.neko.question-settled`）并由 `cancel` 钩子取消收敛；`neko-tool-approvals` 在 `ToolTask.beforeTool` 门禁仍返回 `{ sleep: { signals } }`（`app.neko.tool-approval-settled`，`beforeTool` 未改为 tagged）并在执行端复核参数与规范化 `cwd`；`subagent` 父工具返回 `{ kind: "wait", on: [runnerId], policy: "allSettled", checkpoint }`，`RoundTask` 经 `child.submit(..., { notify })` 睡眠等内置 `SubmissionSettled`（读信号判 `signaled?.kind === "value"`），并发配额满时登记 `SlotsDoc.waiters`（单调递增 `wakeSeq`）睡眠等 `app.neko.subagent-slot` 信号唤醒（无轮询）；`submit_plan` 保持 `{ control: { terminate: true } }` 空闲待批并在同一提交内根据 `InboxDoc` 排队用户输入直接落盘 `superseded`。注意 `tx.signal` 计为表写（触发 `ReadAfterWrite`），同一事务内所有 `tx.task` / `tx.entry` / `tx.submissionByRequest` 读取必须先于 `tx.signal`，且多信号投递须经 `Promise.all` 同步发起。穷举任务与工具槽状态的代码需同时处理 `sleeping` 与 `waiting`（`projection.ts` 统一归入 `"running"`，`nested-changes.ts` 按 `result.kind !== undefined` 对 `ToolPark` 原样透传）。
- 崩溃到限结束：同一任务被崩溃连续截断 `settings.restartLimit`（默认 5）次且未提交新状态即结束（不再停放，无 `retryTask`）：工具调用得到错误结果，模型生成使运行以 `pi.live.runFailure.reason = "restart_limit"` 结束（`onReport` 收到 `task_interrupted`），扩展任务以 `task_faulted` 结束；正常 `close()` 不计数。模型请求进行中宿主崩溃不再重发，按重试策略计为失败尝试，用尽后以 `interrupted` 结束。测试里模拟崩溃：关闭后用裸存储与 `commitWrites`（`pi-durable/testing`）把任务记录写成 `running` 加 `restarts`（见 `crash-loop.test.ts`）。
- 上下文设置：`context.compaction`/`context.pruning`（配置文件）与 UI 保存值（`app.neko.context-settings` 文档）按保存值 > 配置 > 默认解析（`packages/core/src/context-settings.ts`）；压缩通过 `Harness.open` 的 `settings.compaction` getter 即时生效，未设置的字段不传，保持原生策略。`triggerPercent` 变成覆盖整个模型目录的 `modelOverrides["provider/modelId"].reserveTokens`（`createCompactionPolicy` 按设置状态引用缓存），每个模型在自身窗口的该百分比处阻塞压缩；后台压缩仍在阻塞阈值前 32768 tokens 开始，所以小窗口模型几乎总是后台压缩。`enabled`、`keepRecentTokens` 仍是全局值。
- 请求身份：`Harness.open` 显式传 `identity: { userAgent: "detailed", attribution: PI_ATTRIBUTION }`，即与 Pi 完全一致的 UA（`pi/<版本> (...)`）和 provider 归属，因为部分模型厂商只认 Pi 的客户端。这与 Pi 当前默认相同；`request-identity.test.ts` 记录 provider 实际收到的 `options.identity`，升级 Pi 后该测试失败就要显式决定是否跟随新默认。
- 工具结果裁剪（`packages/core/src/context-pruning.ts`，默认关闭）：`ContextPruner` 监听提交，成功回答的占用 ≥ 阈值时写入 `app.neko.context-prune` 条目（`requestId = prune:<助手条目 id>`），其 `edits` 把旧大工具结果替换为占位；只改模型上下文，原条目、投影与统计不变（投影对该种类无分支）。
- 会话：`harness.root(context, { agent })` → `conversation.submit({ type: "input", content }, context)` → `submission.wait(context)`；同 `requestId` 重复提交幂等（含重开后）。
- 视图：`viewState()`、`watchEvents()`、`documentState()` 已删除。`Conversation.watch()` 的 `entries` 只是最新 50–100 条的窗口（head marker 留在原位），模型上下文用 `Conversation.context()`。需要完整 transcript 时用 core 的 `followConversation` / `NekoSession.follow()`（`conversation-follow.ts`：`ConversationTranscript` 先补齐窗口前的历史，再填每个缺口），gateway 的投影走它；`contextTokens` 以最新 `pi.compaction` / `pi.reset` 为界按完整历史计算。只需文档与 live 状态时直接用 `watch()`（如 `subagent-host`）。
- watch / observer 一律带 `kind` 标签：监听器收到 `call`（`call.kind === "value"` 才有 `value`/`ops`/`retired`），结束原因 `end.kind`（`stopped`/`aborted`/`ended`/`listener_error`/`failed`）；文档 retire 不再结束 watch，而是下一次回调带 `retired: true`。`harness.closed` 结果是 `{ kind: "closed" | "failed" }`。提交监听用 core 的 `onCommits(harness, listener)`（包装 `observeCommits`，返回取消函数），文档变化按 `change.kind === "change" | "retire"` 区分；部分回答与运行中输出是延迟落盘的（`persistWithinMs`，默认 1 秒），`observeCommits` 只在落盘后看到它们，实时进度请看 watch。`onReport` 收到单个 `Report`，runtime 转成 `onReport(error, report)`。`pi.live` 的压缩状态字段是 `trigger`，投影映射到 `ChatView.compaction.active[].reason`，并传递重试的 `from` 和 `at`。Pi 1.9.1 的 `pi.system` 按请求合并提示词段与工具声明的变动，压缩时重建完整基线。
- 运行失败与继续：`pi.live.runFailure`（`RunFailureReason`，下次运行开始才清除；判断空闲用 `run === undefined`，不要比较 `{}`）投影为可选的 `ChatView.runFailure`（`detail` 截断到 `RUN_FAILURE_DETAIL_CHARS`），新网关始终带 `continuable: true` 作能力标记。`NekoSession.continueRun()` 提交 `{ type: "continue" }`，忙碌抛 `CONTINUE_BUSY:`、无失败抛 `CONTINUE_UNAVAILABLE:`；gateway `continueRun`、前端 `continueClient`（`CONTINUE_UNSUPPORTED`）。原因清单在 `run-failure.ts` 的 `RUN_FAILURE_REASONS`，与 Pi 的类型做编译期对账，`core-ui-strings.json` 的 `runFailureReasons` 与三端字典对账；未知原因按代码原样显示。配置文件 `maxTurns` 写入新主会话的 `AgentState.maxTurns`，子 agent 沿用父会话的值，达到上限以 `turn_limit` 结束。
- 同一提交内受理：`conversation.admit(tx, draft)`（1.7 由 `submit(tx, draft)` 改名）必须在该提交的任何表写入之前调用（文档读写可前可后），`configure(tx, id, change)` 也可在同一提交里改 agent。计划决定经 `PlanService.decideWith` 把决定、离开 plan 模式的配置与执行输入一次提交（`dispatched` 同时置位，启动修复只处理旧版本遗留）；排队项改引导仍是撤回 + 重新受理（尚无事务内撤回）。
- 用量：`harness.snapshot(UsageDoc, conversationId, context)` 或 `harness.usage(context)`（Session 总量）。
- 会话目录：宿主侧无 `scanConversations`，用 `harness.commit(tx => tx.scanConversations({}, n, undefined), context)`；无删除 API（core 用 `app.neko.conversation` 文档做软删除）。
- 会话级配置：`conversation.configure({ model, thinkingLevel }, context)` 单次提交生效，从下一次请求起使用；`conversation.agent(context)` 返回解析后的生效值（thinkingLevel 一定有值）。
- 扩展热替换：`registry.install(同名扩展)` 原地替换；已开始执行的工具调用沿原实现跑完，下一个 task phase/请求/调用才解析新代码（会话只存扩展名，重启后装回同名扩展即恢复）。
- 工具结果使用 `output`（模型）、`structuredOutput`（程序）与 `details`（UI，随工具消息持久化）；消息自身仍用 `content`。输入的 `entry: { kind, data }` 与内容原子持久化，排队期间位于 InboxDoc。
- 存储致命错误终止 Harness，`closed` 与 watch 以 `kind: "failed"` 结束；独立无效读取 StorageRequestError 只失败该请求，在 commit 中仍终止运行时。不重试 StorageRejected。
- 原生 read 统一文字/图片，上游 `@earendil-works/pi-images`（`createNodePiImages()`）低内存 WASM 处理器负责工具读图（当前模型不支持图片时返回带 `details.imageUnsupportedByModel` 的提示文本，投影层保留其文本为 `detail`）；附件仍严格校验。`pi-tui` 1.6 起 `Component.render(width)` 返回 `readonly string[]`（内部可能复用缓存数组），包装层追加行前必须先浅拷贝。listFiles 来自 pi-env LocalExecutionEnv，共享按需 Connection，关闭时释放；@ 补全不依赖 fd，缓存与刷新边界见升级 design D11。
- 以已安装的 1.10.0 类型为准，reference main 可含未发布修复；升级设计见 `openspec/changes/archive/2026-10-24-upgrade-pi-sdk-1-4/design.md`、`openspec/changes/archive/2026-11-07-upgrade-pi-sdk-1-5/design.md`、`openspec/changes/archive/2026-11-24-upgrade-pi-sdk-1-6/design.md`、`openspec/changes/archive/2026-11-30-upgrade-pi-sdk-1-7/design.md` 与 `openspec/changes/archive/2026-12-06-upgrade-pi-sdk-1-8/design.md`。ConversationId 是数字 brand（ROOT = 1），未知 id 的 harness.conversation() 返回 undefined。

## 桌面端

- 独立 Electron 桌面端包 `apps/desktop`（产品名 `neko harness`、标识 `com.kirineko.neko-harness`，版本号以根 `package.json` 为单一事实来源，打包时经 `extraMetadata.version` 注入）；与 CLI 共用 `~/.neko` 数据目录，不提升网关 `APPLICATION_PROTOCOL`。
- 静态前端与本机接口通过特权协议 `neko-app://app` 在主进程内存托管（`packages/web` 抽离的 `local-api.ts` 与 `static-files.ts` 同时服务 HTTP 与桌面端），不占本地 HTTP 端口；固定源持久化 `localStorage` 偏好，窗口阻断外站导航并仅将 `http:`/`https:` 外链交系统浏览器打开。
- 运行时目录 `extraResources/runtime/` 由 `scripts/stage-desktop-runtime.ts` 组装（含 `gateway.js`、`gateway-main.js`、`skills/`、`client/`、`"type": "module"` 且 `name` 非 `neko-harness` 的 `package.json` 以及按 `pnpm-lock.yaml` hoisted 展开的无符号链接实体 `node_modules`，按平台裁剪 `sharp` 与 `pi-env` 二进制）。主进程用 `ELECTRON_RUN_AS_NODE=1` 拉起内置网关（仅传给子进程 `env`，不污染主进程），网关入口启动后立即删除 `process.env.ELECTRON_RUN_AS_NODE` 防止泄漏给 `bash` / `job` / MCP / 外部应用；遇到外部不兼容网关时仍打开窗口并由 `/api/info` 透传 `gatewayIncompatible`。
- 应用内更新走自研 `node:crypto` Ed25519 签名（`neko-harness-update-v1\n<version>\n<platform>\n<sha512>`），OSS 主渠道 + GitHub Release 备渠道双源回退；macOS 拦截 `/Volumes/` 只读卷，解压 `.app.tar.gz` 后先启动独立 `/bin/sh` 替换脚本、再停自管网关并退出，脚本等待 PID 退出后替换并 `open -n` 重启；Windows 优先走应用内流式解压 `.win.tar.gz`（`tar-archive.ts`）至同盘旁路暂存目录 + 拷贝到 `%TEMP%` 的原生 Win32 GUI 替换器（`apps/desktop/native/windows-updater.c`，`SUBSYSTEM:WINDOWS` 零黑框，内核等待旧 PID 退出后同盘原子重命名切换、失败自动回滚重开旧版并同步更新 HKCU 卸载版本号，新版启动后异步清理备份目录与已用替换器），不可写安装目录或旧清单自动回退为先停网关再直接 spawn NSIS GUI 安装器（`--updated /D=<installDir>`，配合 `apps/desktop/native/installer.nsh` 跳过向导直显进度条并自动拉起新版，无 `cmd.exe` 黑框）。前端经受限 preload `window.nekoDesktop` 订阅推送状态（含 `extracting` 阶段进度），桌面壳屏蔽 `neko update` 命令提示但保留 `incompatible` / `restart-service`；更新前草稿存于 `localStorage`（带短有效期、读后即清）。
