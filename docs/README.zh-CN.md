# neko-harness

[English](../README.md) | **简体中文** | [官网](https://kirineko.github.io/neko-harness/)

在桌面、终端、浏览器和手机中使用的本地 AI 编程助手：读写项目文件、执行命令、接受图片、联网搜索、调用技能、委派子 agent。会话自动保存。

项目官网与桌面端下载：[https://kirineko.github.io/neko-harness/](https://kirineko.github.io/neko-harness/)

> 本页是母版。若与英文版 [README.md](../README.md) 不一致，以本页为准。

## 目录

- [环境要求](#环境要求)
- [快速开始](#快速开始)
- [首次使用](#首次使用)
- [功能](#功能)
- [规划模式](#规划模式)
- [配置](#配置)
- [安全](#安全)
- [升级](#升级)
- [开发](#开发)
- [更多文档](#更多文档)
- [许可证](#许可证)

## 环境要求

- **Node.js 22.19 及以上**（推荐 24）与 npm，见 [Node.js 下载页](https://nodejs.org/zh-cn/download)。找不到 `neko` 命令时，将 npm 的全局 bin 目录加入 `PATH`（`npm prefix -g` 输出前缀目录，命令位于其中的 `bin` 目录，Windows 上就在前缀目录）。
- macOS、Linux 或 Windows。**Windows 还需要 [Git for Windows](https://git-scm.com/download/win)**：bash 工具、后台任务与子 agent 经 Git Bash 运行，neko 会自动查找（可用 `shell.path` 覆盖）。
- 模型 API Key 或受支持的模型登录。默认 DeepSeek 开箱可用，另有 33 个支持 API Key 的服务可启用。

## 快速开始

```bash
npm install -g neko-harness

cd /path/to/your/project
neko tui   # 终端界面
neko web   # 浏览器界面
```

`neko` 启动所请求的界面，并在没有网关时拉起一个网关——会话、工具与手机入口都由它持有。

| 命令 | 启动内容 |
| --- | --- |
| `neko tui` | 终端界面，按需拉起网关。POSIX 上 TUI 经 Unix socket 连接网关，Windows 走本机 WebSocket。 |
| `neko web` | Web 界面（`http://127.0.0.1:8322`）与网关 WebSocket（`127.0.0.1:8321`）；已有网关时直接复用，默认自动打开浏览器（`--no-open` 关闭）。 |
| `neko serve` | 仅网关：WebSocket `127.0.0.1:8321`，POSIX 另有 Unix socket。不启动界面也能让会话、后台任务与手机入口保持可用。 |

两种界面可同时使用，共享一个网关。拉起网关的进程退出时会一并关停它，需要网关长期运行时改用 `neko serve`——例如关闭网页后仍希望手机保持连接。

## 首次使用

TUI 输入 `/login`，或打开 Web「设置 → 模型服务」，填入 [DeepSeek API Key](https://platform.deepseek.com/api_keys) 并保存。默认模型为 `deepseek/deepseek-flash`（DeepSeek V4.1 Flash）；在模型选择器中切换模型，TUI 用 `/think` 调整思考强度。

也可用环境变量提供 Key（`DEEPSEEK_API_KEY`、`OPENROUTER_API_KEY`、`OPENCODE_API_KEY`、`TAVILY_API_KEY` 等）。界面保存的 Key 优先于环境变量，且仅保存在本机。

**其他模型服务。** 除 DeepSeek 外有 33 个支持 API Key 的服务（OpenRouter、OpenCode Go / Zen、OpenAI、Google、Groq、Mistral、xAI、Together 等）。在 `/login`（空格勾选）或「设置 → 模型服务」中启用，再保存其 Key 或提供对应环境变量——Web 配置页的服务卡片会显示准确的变量名。启用后模型出现在 `/model` 与输入框的模型选择器里。取消启用不会删除已保存的 Key，但使用该服务的会话将无法发送新消息，直到重新启用或把会话切到其他模型。`--model` 的格式为 `provider/modelId`，例如 `openrouter/anthropic/claude-haiku-4.5`。

**模型登录。** 在「模型服务」启用 OpenAI（ChatGPT）、OpenRouter（PKCE）或 Kimi Code（设备码），选择「登录并使用 OAuth」。终端在 `/login` 选中服务按 Enter，Ctrl+O 登录，Ctrl+Y 复制完整链接，也可用 ↑/↓ 滚动查看。在浏览器完成授权，或按提示粘贴回调地址，Esc 取消。Ctrl+T 切换方式，Ctrl+X 退出本机登录。Anthropic 直连仅接受保存的 Key 或 `ANTHROPIC_API_KEY`。

每家服务可同时保留一份授权和一份 API Key，所有工作区共享。登录成功会选择 OAuth，保存 Key 不切换。退出登录或额度耗尽后需手动切换才会使用 API Key 计费。OpenRouter 登录获得长期密钥，使用时可能产生费用。订阅资格与限额以服务商为准。

**内置模型更新。** 网关默认为已启用且当前认证方式已配置的内置服务检查聊天模型。检查成功后四小时内跳过自动请求，重启网关也一样。请求遵循网关代理设置，向 pi.dev 提供服务标识和 Pi 版本，不发送模型凭据或对话内容。可在 Web 或桌面端的模型服务详情点击「刷新模型列表」提前检查。列出模型不代表账号已有调用权限。

启动网关前设置 `NEKO_MODEL_CATALOG_OFFLINE=1` 可停止目录联网，继续使用有效缓存。若要回退到随包模型，停止网关，移走 `~/.neko/models-store.json`，再带上述变量启动。若原模型不再可用，请手动切换。

**自定义与本地模型。** 除了内置服务，还可在 Web「设置 → 模型服务 → 自定义服务」或 `~/.neko/providers.json` 中接入自定义代理与本地 HTTP 模型（Ollama、LM Studio、llama.cpp、vLLM 等），支持 OpenAI Completions / Responses、Anthropic Messages 与 Google Generative AI 四种协议，以及本地无密钥模式和一键拉取模型。配置后自动热重载，并在 TUI `/login` 中启停或配置密钥、在 `/model` 与 Web 模型选择器中选用。

**默认模型。** 在模型选择器里把某个模型「设为默认」：Web 用行内操作，TUI 在 `/model` 列表按 `d`（再按一次取消）。优先级：`--model` > 保存的默认模型 > 配置文件 `defaultModel` > 内置 DeepSeek Flash。只影响之后新建的会话。

## 功能

### 工作区与文件

- 工作区是启动目录（`--cwd` 可指定）。助手不受工作区限制，它不是访问沙箱。
- Web 侧栏可添加、切换、移除项目，浏览文件树，查看本次会话产生的改动（含 diff），并在本机用 VS Code 或文件管理器打开文件夹——后两项仅在运行 Web 服务的机器上可用。
- 移除项目只是把它和它的会话从列表里隐藏：不删除任何文件，重新添加同一目录即可恢复。Web 服务的启动目录、最后一个项目，以及有运行中会话（或正等待回答、计划决定）的项目不能移除。
- 输入 `@` 引用文件或目录，选中后插入普通路径（不带 `@`）。图片：TUI 用 `Ctrl+V`（Windows 与 WSL 为 `Alt+V`，那里粘贴由终端处理）；Web 支持粘贴、拖放与选择。识图能力取决于所选模型。
- 会话：TUI 用 `/new`、`/sessions`，Web 用侧栏；TUI 另有 `/fork` 与 `/archive`，Web 侧栏可归档。
- 分叉与回退：可从任一条你发出的消息或已完成的回答处分叉——Web 用消息或回答上的分叉按钮，TUI 用 `/rewind`。从你的消息处分叉时，新会话停在该消息之前，并把消息原文放回输入框、不自动发送（图片不恢复）；从回答处分叉则保留该回答。原会话不受影响，分叉出的会话在列表里带分叉标记。这只回退对话，不还原磁盘文件。该功能改变了网关协议，升级后请重启正在运行的网关（`neko serve`）。
- 重命名：TUI 用 `/rename <标题>`，Web 用会话菜单里的「重命名」。手动标题会被保留——自动命名不会再覆盖它——列表顺序也不变。

### 对话与排队

- 助手运行中发送的消息会进入排队，而不是打断当前工作。排队条（Web 在输入区上方，TUI 用 `Alt+↑`）列出等待项，每项可**引导**（当前工具轮结束后加入进行中的工作）或**撤回**回到输入框。
- TUI 排队按键：`Alt+↑` 选中，`↑`/`↓` 移动，`Enter` 引导选中项，`Esc` 只撤回选中项、不停止运行。
- 运行中按 `Esc` 停止当前任务。

### 上下文与导出

- `/compact` 整理较长对话，可附加要求。自动压缩沿用 pi-durable 的原生策略：接近模型窗口上限才触发；可在 TUI `/context`、Web「设置 → 上下文」或配置文件 `context.compaction` 调整触发百分比、保留量与开关。界面保存的值优先于配置文件。
- 助手可用 `search_history` 和 `read_history` 核对当前会话中已压缩的早期消息。分叉只继承分叉点以内的历史。助手每次查询或读取已保存的工具输出都需指定 `role: "tool"`。检索片段会发给当前模型，保存前已截掉的内容无法恢复。
- 压缩后，主会话的每次请求还会附带保留原文之前你最近的原话、已批准的计划和未完成待办，内容取自保存的记录而非摘要，最多 16000 字符且不超过模型窗口的 10%。
- 工具结果裁剪默认关闭。启用 `context.pruning` 后，上下文占用超过阈值时较旧的工具结果在模型上下文中替换为占位；界面、投影与导出仍是原始结果。阈值与保留量在 `/context` 与设置页修改。
- 复制与导出：Web 在消息下方复制回答（不含思考过程），顶栏「导出」可选 Markdown、HTML、JSON 及是否包含思考过程。TUI 用 `/copy` 与 `/export [path] [--thinking]`；省略路径时写入工作区，且不覆盖已有文件。

### 扩展能力

- **技能。** 输入 `/skill:` 补全已安装技能；在 Web 侧栏「技能市场」或 TUI `/skills` 浏览与安装。提示词只带技能列表，正文在被调用时才读取。
- **子 agent。** 助手会把探索、规划或编码工作委派出去，等待结果后整合。Web 用委派卡片与侧栏，TUI 用 `/agents`；可只停止当前轮、保留该 agent 的上下文。探索子 agent 的 Bash 命令需逐次批准。
- **后台任务。** `job` 工具把长命令（`npm run dev`、`uv run` 等）转入后台，同时最多 4 个。任务结束时助手收到回报并继续处理；实时输出与手动停止在 Web 顶栏「任务」、TUI `/jobs`。网关重启时仍在运行的任务标记为已丢失，不会自动重跑。
- **待办。** 多步骤任务中助手维护一份有序、只读的待办：Web 顶栏「待办 n/m」、TUI `/todos`、手机聊天页进度入口查看。随会话保存，重启与压缩后仍在，子 agent 不能使用。
- **向你提问。** 缺少必要决策时，助手用 `ask_user` 提问：可单选或多选（带「推荐」提示但不预选），可附加文字，也可跳过。Web 在输入区上方、TUI 按 `Ctrl+O` 或 `/question`、手机在聊天页回答；选择需提交（TUI 按 `Enter`）才生效，等待期间助手暂停、期间发送的消息排到回答之后。问题与选项按纯文本显示。
- **Codemode。** 不必每步一次工具调用：助手可以写一小段 JavaScript 脚本，一次调用 `read`、`grep`、`edit`、`bash` 等工具。三种模式：`off`（默认）、`on`（普通工具之外再提供脚本工具）、`only`（模型只看到脚本工具以及待办、提问、子 agent）。在 TUI `/codemode`、Web「设置 → Codemode」或配置文件 `codemode.mode` 选择；界面保存的值优先于配置文件，只对新会话生效。嵌套调用在工具卡片里列出，脚本里的编辑与其他编辑一样出现在工作区「本次改动」。脚本在 worker 中运行（同时最多 2 个、每个 256 MiB）。新脚本最多等 60 秒空闲名额；等待审批的脚本不占名额，批准后排队续跑，不设上限，可随时停止。审批与 plan 模式对嵌套调用照常生效。
- **MCP 服务器。** 经全局 `~/.neko/mcp.json` 接入本地 `stdio` 或远程 Streamable HTTP MCP 工具服务（含 OAuth 2.1 登录与静默刷新），支持文件热重载。在 Web「设置 → MCP」以表单或原始 `mcp.json` 管理，或在 TUI `/mcp` 查看状态、启停、重连与完成 OAuth 登录。默认按需发现（`codemode: off` 经 `tool_search`，`codemode: on/only` 经 `mcp__<server>` 命名空间直接供脚本调用），也可将单个服务器设为 `direct` 直接暴露；`plan` 模式下自动拦截未声明只读的 MCP 工具，子 agent 中仅 `coder` 继承 MCP 工具。
- **工具权限与审批。** 统一覆盖主会话、Codemode 嵌套调用与子 agent 的权限策略（`yolo` 默认、`auto-edit`、`ask`）。可在 Web 输入栏档位胶囊或 Web/TUI 的 `/permission [ask|auto-edit|yolo]` 随时切换当前会话档位，并在 Web「设置 → 工具权限」（`/settings/permissions`）或 TUI `/permission` 管理全局默认档位与 `allow`/`deny` 规则。全局 `deny` 规则在包括 `yolo` 在内的所有档位强制拦截，Plan 模式只读护栏同样不受 `yolo` 绕过；审批卡片支持多工具预览（命令、diff、写入预览、MCP 参数）、高危警示、可选拒绝附言与会话/全局规则记忆级联放行。
- **桌面控制（实验性，macOS / Windows，默认关闭）。** 在 Web 或桌面端通过私有 `bounded` 模式 `cua-driver` 守护进程操作本机桌面应用（最多 27 个精选 `cua__*` 工具，按需经 `tool_search` 或 Codemode `tools.cua.*` 调用）。在 Web「设置 → 桌面控制」（`/settings/computer-use`）管理驱动下载/更新、macOS 与 Windows 权限引导及自检、子能力开关（前景控制、剪贴板、操作/视频录制）与应用白名单；即便在 `yolo` 档位下也需逐应用批准，运行期间可通过输入区上方状态条一键停止控制并终止私有驱动。
- **联网搜索。** 默认 Tavily（无 Key 时为有限流的 keyless 模式），也可改用 DeepSeek 搜索与抓取并复用 DeepSeek Key。在 Web「设置 → 联网搜索」、TUI `/search` 或配置文件 `webSearch.provider` 选择。DeepSeek 搜索按成功请求计费（5 元 / 千次）。

### 多端

**Web**：聊天、工作区侧栏（文件、改动、在本机打开）、技能市场，以及设置页：`/settings` 模型服务、`/settings/search` 联网搜索、`/settings/context` 上下文、`/settings/codemode` Codemode、`/settings/mcp` MCP 服务器、`/settings/permissions` 工具权限、`/settings/computer-use` 桌面控制（实验性）、`/settings/network` 网络、`/settings/appearance` 外观、`/settings/language` 语言、`/settings/mobile` 手机配对、`/about` 关于与更新。工作区、任务、子 agent 三个右侧面板共用同一个宽度：拖拽边缘（或用 ←/→、Home/End，双击恢复默认）调整，宽度记在浏览器里。

Web 界面有中文（默认）与 English 两种语言，在「设置 → 语言」切换；「设置 → 外观」可选主题（樱花、纸白、夜墨）和聊天排版（字体、字号、字重、行高）。两者只保存在当前浏览器，不影响 TUI 与手机端。

**TUI**：`/` 补全命令、`@` 补全文件、`/skill:` 补全技能；`/help` 列出全部快捷键与命令。

| 命令 | 用途 |
| --- | --- |
| `/login`、`/model`、`/think` | 模型服务与 Key、模型、思考强度 |
| `/new`、`/sessions`、`/fork`、`/archive` | 会话 |
| `/rewind` | 从你的某条消息或回答处分叉（只回退对话，不还原磁盘文件） |
| `/rename <标题>` | 设置手动会话标题 |
| `/compact`、`/context` | 压缩、裁剪及其设置 |
| `/continue` | 一轮运行未得到回答就结束后，在原上下文上继续（Web 显示「继续」按钮） |
| `/codemode` | 新会话的 codemode 模式（off、on、only） |
| `/mcp` | 查看与控制全局 MCP 服务器（`/mcp paste <url>` 提交 OAuth 回调） |
| `/permission` | 切换当前会话权限档位（`/permission ask\|auto-edit\|yolo`）或管理全局放行/拒绝规则 |
| `/copy`、`/export` | 复制上一条回答、导出会话 |
| `/agents`、`/jobs`、`/todos`、`/question`、`/plan` | 委派、后台任务、待办、提问、规划模式 |
| `/search`、`/skills`、`/theme`、`/language`、`/version`、`/help` | 搜索服务、技能市场、主题、界面语言、版本与更新、快捷键 |

终端主题可用 `--theme light|dark|auto`（默认 `auto`）、环境变量 `NEKO_THEME` 或 `/theme` 切换。

界面语言（默认 `zh`，可选 `en`）可用 `--lang zh|en`、环境变量 `NEKO_LANG` 或 `/language` 切换，选择会被保存。Web 与移动端各自有独立的语言设置。

**桌面端（`neko harness`）**：独立安装的 Electron 桌面应用（内置 Node 运行时，无需系统预装 Node / npm），可在[项目官网](https://kirineko.github.io/neko-harness/)一键下载（阿里云 OSS 高速通道，GitHub Releases 备用），并在 [GitHub Releases](https://github.com/kirineko/neko-harness/releases) 提供 macOS Apple Silicon（`neko-harness_<版本>_arm64.dmg`）、Windows x64（`neko-harness_<版本>_x64-setup.exe`）与 Windows ARM64（`neko-harness_<版本>_arm64-setup.exe`）安装包。界面与功能与 Web 端完全一致，与本机 CLI 共用 `~/.neko` 数据目录并优先复用已有兼容网关；后台自动检查经 Ed25519 签名的更新清单并在应用内一键下载、验签与重启升级。macOS 首次打开未公证 `.dmg` 若遇系统提示，先将 `neko harness.app` 拖入「应用程序」，在「系统设置 → 隐私与安全性」中点击「仍要打开」放行一次，后续应用内更新即可直接原地完成。

**手机（测试版）**：Android 应用（[Flutter](../apps/mobile/README.md)），通过局域网控制电脑上的助手。Web「设置 → 手机配对」展示二维码，用应用扫码连接；手机需与电脑同一网络，系统防火墙放行所选端口（WSL 默认 NAT 会自动经 `powershell.exe` 转发）。应用只信任配对时取得的证书指纹，撤销设备、重新生成证书都在同一页完成。APK 附在 [GitHub Releases](https://github.com/kirineko/neko-harness/releases)（`NekoAI-v<版本>-<abi>.apk`，arm64-v8a / armeabi-v7a / x86_64）。测试版使用 debug 签名：升级需卸载重装并重新扫码配对，也没有应用内升级。

## 规划模式

只读调研加一步显式批准。

- **进入与退出。** TUI 用 `/plan` 或 `Shift+Tab`（仅空闲会话）；Web 在输入框输入 `/plan`。模式开启时输入区显示「规划模式（只读）」标识。
- **助手能做什么。** 读文件、搜索代码、联网、维护待办、提问，以及只读 bash（列目录、搜索、`git log`/`diff`/`status`、版本查询）。`edit`、`write`、`job` 与任何改文件、装依赖或启动进程的命令都会被拒绝：工具从 agent 配置中移除，`beforeTool` 再拦一层，bash 执行时第三次复核（是护栏，不是沙箱）。允许探索与规划子 agent，不允许编码子 agent。
- **提交计划。** 理解任务后，助手单独调用一次 `submit_plan`（标题、有序步骤、可选说明：风险、假设、验证方式），本轮随即结束，会话空闲等待决定。
- **做决定。** Web 的计划卡片在输入区上方，TUI 的计划面板会自动打开。「批准并执行」退出规划模式，并把计划作为下一条输入提交，立即开始执行；「要求修改」填写意见、保持规划模式，助手修订后重新提交；「取消并退出计划模式」把待批准计划置为已取消（Web 按钮、TUI `X`）。TUI 按键：`↑`/`↓` 选择、`A` 批准、`R` 写修改意见、`X` 取消并退出、`Esc` 只关面板不做决定。
- **边界情况。** 计划待批准时发送普通消息会取代该计划；停止会话或退出规划模式会取消它，重启则保留。模式与最近 5 条计划随会话保存，分叉会话一并继承。
- **手机。** 已配对手机可查看计划并批准、要求修改或取消并退出，但不能进入规划模式。模式切换与决定只在会话空闲时受理。

## 配置

### 命令行

优先级：命令行 > 配置文件 > 内置默认。`neko tui --help`、`neko web --help`、`neko serve --help` 列出全部选项。

| 选项 | 适用 | 说明 |
| --- | --- | --- |
| `--cwd <dir>` | tui、web、serve | 会话工具的工作目录（默认启动目录）。不是访问沙箱 |
| `--model <ref>` | tui、web、serve | `provider/modelId`，覆盖本次启动的默认模型 |
| `--storage <path>` | tui、web、serve | SQLite 文件（默认 `~/.neko/neko.sqlite`） |
| `--port <n>` | web、serve | Web 界面端口（默认 8322）或网关 WebSocket 端口（默认 8321，Windows 随机） |
| `--gateway-port <n>` | web | Web 拉起网关时使用的 WebSocket 端口 |
| `--host <ip>` | web、serve | Web 服务地址，或网关 WebSocket 地址（默认 `127.0.0.1`） |
| `--no-open` | web | 启动后不自动打开浏览器 |
| `--socket-path <path>` | tui、web、serve | Unix socket 路径（仅 POSIX） |
| `--no-socket` | serve | 禁用 Unix socket 传输 |
| `--theme <mode>` | tui | `light`、`dark`、`auto`（默认） |
| `--lang <lang>` | tui | `zh`（默认）或 `en`；优先于 `NEKO_LANG` 与已保存的选择 |
| `--credentials <path>` | serve | 凭据文件（默认 `~/.neko/credentials.json`） |
| `--config <dir>` | serve | 配置文件查找起点 |

### 配置文件

`neko.config.json` 从工作目录向上查找到根目录；都没有则使用 `~/.neko/neko.config.json`。文件是一个 JSON 对象；字符串里的 `$NAME` 与 `${NAME}` 会从环境变量替换，引用未设置的变量视为错误。

```json
{
	"defaultModel": { "provider": "deepseek", "modelId": "deepseek-flash" },
	"thinkingLevel": "high",
	"webSearch": { "provider": "tavily" },
	"codemode": { "mode": "off" },
	"context": {
		"compaction": { "enabled": true, "triggerPercent": 80, "keepRecentTokens": 20000 },
		"pruning": { "enabled": false, "triggerPercent": 35, "keepRecent": 10 }
	}
}
```

| 键 | 说明 |
| --- | --- |
| `defaultModel` | 新会话的 `{ provider, modelId }`，优先级低于 `--model` 与界面保存的默认模型 |
| `thinkingLevel` | 新会话的思考强度（默认 `high`，会按模型支持的范围调整） |
| `storagePath` | SQLite 文件，等同 `--storage` |
| `gateway.host`、`gateway.port`、`gateway.socketPath` | 网关监听地址、WebSocket 端口与 Unix socket 路径（`socketPath: null` 表示禁用 Unix 传输） |
| `skills.marketUrl` | 技能市场地址（默认 `https://skill.kirineko.tech`） |
| `webSearch.provider` | 初始搜索服务：`tavily` 或 `deepseek`；界面保存的选择优先 |
| `context.compaction` | `enabled`、`triggerPercent`（1–99）、`keepRecentTokens`；未设置的字段保持原生策略 |
| `context.pruning` | `enabled`、`triggerPercent`（1–99）、`keepRecent`、`minChars`、`minSavePercent`；默认关闭 |
| `codemode.mode` | `off`（默认）、`on` 或 `only`；只对新会话生效，界面保存的选择优先 |
| `maxTurns` | 新会话及其子 agent 单次运行的工具轮次上限（≥ 1 的整数，未设置不限制）；达到上限的运行会停下，可用「继续」接着运行 |
| `shell.path` | Windows 上的 Git Bash `bash.exe`（会拒绝 WSL 的 `bash.exe`） |

### MCP 服务器配置（`~/.neko/mcp.json`）

全局 MCP 服务器配置存放在 `~/.neko/mcp.json`（所有工作区共用，修改后自动热重载，也可在 Web `/settings/mcp` 中直接编辑）。支持 `stdio` 与 Streamable HTTP（不支持旧版 `sse`），字符串值中的 `${ENV_VAR}` 在运行时从环境变量展开而磁盘保留原模板。每个条目支持可选的 `protocol`（默认 `"auto"`，或显式指定 `"2026-07-28"` 走无状态 MCP 协议；仅支持无状态协议且拒绝 `initialize` 后会退出的 `stdio` 服务器需显式配置 `"protocol": "2026-07-28"`）：

```json
{
	"mcpServers": {
		"filesystem": {
			"command": "npx",
			"args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/docs"],
			"description": "Local documentation server",
			"exposure": "auto"
		},
		"remote-docs": {
			"url": "https://mcp.example.com/mcp",
			"headers": {
				"Authorization": "Bearer ${MCP_DOCS_TOKEN}"
			},
			"timeout": 60,
			"exposure": "auto"
		}
	}
}
```

对于需要 OAuth 2.1 认证的远程 HTTP MCP 服务器，省略静态 `Authorization` 头即可自动进入 OAuth 流程（可在 `oauth` 对象中选填 `clientId`、`scope`、`callbackPort` 等字段），在 Web `/settings/mcp` 或 TUI `/mcp` 中完成登录与登出。

### 自定义模型服务（`~/.neko/providers.json`）

所有 Pi 内置 ID（含未开放服务）与 `tavily` 均已保留。自定义服务可用 `anthropic-proxy` 等别名，冲突项会被跳过，不自动迁移。

自定义代理与本地模型服务配置存放在全局 `~/.neko/providers.json`（修改后自动热重载，也可在 Web `/settings` 的「自定义服务」中以表单或原始 JSON 管理）。支持 `openai-completions`、`openai-responses`、`anthropic-messages` 与 `google-generative-ai` 四种协议；本地服务支持 `http://` 与 `auth: "none"` 无密钥模式。为防止密钥泄露，`providers.json` 禁止明文 `apiKey` 字段，密钥统一保存在 `~/.neko/credentials.json`（`0600` 权限）或经 `apiKeyEnv` 从环境变量读取（请求头中的 `${ENV_VAR}` 在运行时展开，磁盘保留模板）：

```json
{
	"providers": {
		"ollama": {
			"name": "Local Ollama",
			"api": "openai-completions",
			"baseUrl": "http://127.0.0.1:11434/v1",
			"auth": "none",
			"models": [
				{
					"id": "qwen2.5-coder:32b",
					"name": "Qwen 2.5 Coder 32B",
					"contextWindow": 32768,
					"maxTokens": 8192
				}
			]
		},
		"my-proxy": {
			"name": "My Proxy",
			"api": "anthropic-messages",
			"baseUrl": "https://proxy.example.com",
			"auth": "api-key",
			"apiKeyEnv": "MY_PROXY_API_KEY",
			"models": [
				{
					"id": "claude-sonnet-4-5",
					"name": "Claude Sonnet 4.5",
					"reasoning": true,
					"input": ["text", "image"],
					"contextWindow": 200000,
					"maxTokens": 16384
				}
			]
		}
	}
}
```

### 网络代理

网关自己发出的所有请求（模型服务、联网搜索、技能市场、自定义服务探测、HTTP MCP 服务器与更新检查）都经同一个路由分发器。模式在 Web `/settings/network` 或 TUI `/network` 命令里管理，各端共享同一份状态：

- **跟随系统**（默认）：优先取网关进程环境里的 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`；否则读操作系统代理（macOS 经 `scutil --proxy`，Windows 读注册表——尚未在真机验证；Linux 只读环境变量）。HTTPS 目标回落 `HTTP_PROXY`，HTTP 目标不回落 `HTTPS_PROXY`。
- **直连**：不使用任何代理。
- **自定义**：一个 `http(s)://` 代理地址，可带账号与密码，外加直连名单。密码保存在 `~/.neko/credentials.json`，不进会话数据库，也不会回显到界面。

修改对新请求立即生效，无需重启。进行中的请求按旧路由走完；代理故障绝不静默回退直连，状态卡会显示最近的代理错误。

直连名单条目用逗号、空白或换行分隔：域名（`example.com` 含其子域）、`*.example.com`（仅子域）、`*`（全部）、IP 地址、IPv4 CIDR（`10.0.0.0/8`）与 `:端口`。回环目标（`localhost`、`*.localhost`、`127.0.0.0/8`、`::1`）永远直连。PAC 与 SOCKS 代理会被检测并提示不支持。

只有网关自己的请求走代理：助手运行的命令（`bash`、后台任务、stdio MCP 服务器）不继承代理。`neko update` 在独立进程里运行，只跟随环境变量与系统代理，不读已保存的自定义设置；桌面端内置的更新检查也不走代理。

> 行为变化：之前的版本忽略 `HTTPS_PROXY` 与系统代理，升级后在默认的「跟随系统」模式下开始生效；如需保持旧行为请选择「直连」。

### 数据与环境变量

- `~/.neko/neko.sqlite`：会话、消息、文档与设置，包括各界面保存的值（默认模型、已启用的服务、上下文设置、codemode 模式、搜索服务）。
- `~/.neko/credentials.json`：界面保存的 Key（含内置与自定义模型服务）与网络代理密码，以 `0600` 权限存给当前用户。要重置某个服务的 Key，从界面或该文件删除即可。
- `~/.neko/providers.json`：全局自定义与本地模型服务配置（不含密钥），修改后热重载。
- `~/.neko/mcp.json` 与 `~/.neko/mcp-auth.json`：全局 MCP 服务器配置与 OAuth 2.1 令牌存储（`0600` 权限）。
- `~/.neko/gateway-server-id` 与 socket / 端口文件：界面用于发现网关，可自动重建；`~/.neko/update-check.json` 缓存上次更新检查。
- 环境变量：每个服务一个（`DEEPSEEK_API_KEY`、`OPENROUTER_API_KEY`、`OPENCODE_API_KEY` 等）、`TAVILY_API_KEY` 用于联网搜索、`NEKO_THEME` 控制 TUI 主题、`NEKO_LANG` 控制 TUI 语言。

### 会话与存储

在 Web 打开**设置 → 会话与存储**，点击工作区可检索、排序、恢复归档或预览永久删除。已移除的工作区也会列出。历史大小按序列化记录估算，共享历史只计一次。数据库文件还包含索引、全局设置和可复用的空闲页。

删除前建议关闭所有网关进程，备份当前数据库及相关日志文件。**永久删除不可撤销**。请核对预览中的会话和分叉，须明确选齐依赖的分叉才能删除来源。清理保留项目文件和全局设置。恢复归档不会重新登记已移除的工作区。

请等所有会话和后台任务结束后再维护，期间客户端会短暂断开。删除后的空间可供数据库复用。需要缩小文件时单独选择**压缩数据库**，请预留约两倍数据库大小的临时空间。

## 安全

助手会执行命令和修改文件：请在可信项目中使用，并记住工作区不限制它的文件访问范围。Web 界面与网关默认只监听回环地址；手机配对、在本机打开工作区与手机 API 只接受本机访问，远程请求一律拒绝。Key 只会发往对应的服务。导出与备份可能包含代码、提示词与 Key——复制 `~/.neko/` 前先退出所有 neko 进程，并把副本视为敏感数据。

## 升级

先完成任务，退出所有 neko 界面与服务，执行 `neko update`，完成后重新启动。Windows 上 `neko update` 会显示手动升级指引：先退出 neko，再运行 `npm install -g neko-harness@latest`。`neko update` 只升级 npm 全局安装；当前用户对 npm 全局目录没有写权限时会停止并给出手动命令。

0.5.0 把应用协议升到 9（项目移除）。旧版本的界面或网关会被新版本以协议提示拒绝，所以升级后请重启所有 neko 进程。

TUI 输入 `/version`，或打开 Web「设置 → 关于与更新」，可查看版本、检查更新并按提示重启或刷新。若当前版本没有 `neko update` 命令，可重新运行 `npm install -g neko-harness`。

### 从 Bun 安装迁移

0.5.4 及更早版本用 Bun 安装并运行在 Bun 上；从 0.5.5 起运行在 Node.js 上，不再支持 Bun 全局安装：没有 Node.js 的机器上无法启动，`neko update` 也会拒绝升级它。迁移步骤：

1. 退出所有 neko 界面与服务。
2. 安装 Node.js 22.19 及以上。
3. 卸载旧安装：`bun remove --global neko-harness`。
4. 用 npm 安装：`npm install -g neko-harness`。

会话、设置与密钥仍在 `~/.neko/`，原样沿用。

## 开发

源码开发使用 Node.js 22.19 及以上（推荐 24，见 `.node-version`）与 pnpm（版本固定在 `packageManager`，`corepack enable` 即可获得）；Windows 还需要 Git for Windows。

```bash
pnpm install --frozen-lockfile
pnpm neko tui        # 从源码启动 TUI（自动拉起网关）
pnpm neko web        # 从源码启动 Web UI
pnpm neko serve      # 仅启动网关
```

| 命令 | 说明 |
| --- | --- |
| `pnpm build` | tsc 构建全部 workspace 包（web 另含 vite build） |
| `pnpm test` | 在 Node.js 上运行 vitest，测试文件间并行：完整套件在笔记本上约 15 秒；`pnpm test packages/core` 只跑一个包 |
| `pnpm test:serial` | 同样的测试文件逐个顺序执行（约 2 分钟），用来区分真实失败与时序问题 |
| `pnpm check` | biome check + 根/Web 客户端类型检查 |
| `pnpm check:write` | biome 修复 + 根/Web 客户端类型检查 |
| `pnpm build:release` | 以发布标记构建 `dist/` 可执行包 |
| `pnpm test:package` | 打包到 `artifacts/`，用 npm 安装到临时目录并在 Node.js 上冒烟验证 |

目录结构：

- `packages/core`：会话运行时、系统提示词、工具与 provider 目录
- `packages/gateway`：Chord / WebSocket 网关与手机 API
- `packages/tui`、`packages/web`、`packages/cli`：两个前端与 `neko` 命令入口
- `apps/desktop`：Electron 桌面应用（`neko harness`）
- `apps/mobile`：Flutter 手机端（测试版）
- `openspec/` 变更与规格、`docs/` 协议文档、`scripts/` 构建与发布脚本

约定：Biome（tab 缩进、双引号、120 列）；相对导入带 `.ts` 扩展名；TypeScript strict + `noUncheckedIndexedAccess` + `erasableSyntaxOnly` + `verbatimModuleSyntax`。`reference/` 只读；`dist/`、`artifacts/` 不提交；行为改动走 `openspec/` 变更。提交前运行 `pnpm check` 与 `pnpm test`。发版通过推送 `vX.Y.Z` tag 触发（见 [docs/dev/releasing.md](dev/releasing.md)），普通 push 不跑 CI。

## 更多文档

- [docs/README.md](README.md)：文档索引
- [AGENTS.md](../AGENTS.md)：开发命令、改动约束与专题导航
- [README.md](../README.md)：英文版文档
- [docs/mobile/api-v1.md](mobile/api-v1.md)：手机端 JSON-RPC 协议
- [apps/mobile/README.md](../apps/mobile/README.md)：Flutter 测试版的开发与发版
- [docs/dev/releasing.md](dev/releasing.md)：发布流程
- [openspec/](../openspec)：变更提案与规格

## 许可证

[MIT](../LICENSE)。基于 [Pi](https://github.com/earendil-works/pi) 生态构建。
