# computer-use Specification

## Purpose

在 macOS 与 Windows 的桌面端和 Web 端提供默认关闭的实验性桌面控制能力：由系统托管私有的受限 Cua Driver 运行时，提供驱动下载更新与系统权限检测配置，让主 agent 在用户按应用明确授权的边界内使用完整的原生窗口观察、交互、批量编排、可选前景控制、剪贴板与录屏能力。

## Requirements

### Requirement: 实验性功能默认关闭与风险确认
桌面控制 SHALL 是默认关闭的实验性功能，入口与说明 MUST 标注「实验性」。首次开启 MUST 由用户明确确认风险说明，至少包含：模型能查看并操作已授权应用的窗口、窗口内容与截图会发给当前模型服务商、应用边界只约束桌面控制工具而不约束 `bash` 等其他工具、界面文字可能诱导模型。未确认风险的开启请求 MUST 被拒绝；关闭后桌面控制工具 SHALL 从会话移除且运行中的私有驱动进程 SHALL 停止。

#### Scenario: 默认关闭
- **WHEN** 用户从未开启桌面控制并新建会话
- **THEN** 会话不提供任何 `cua__*` 工具，系统不启动任何驱动进程

#### Scenario: 首次开启需要确认
- **WHEN** 客户端提交开启请求但未携带风险确认
- **THEN** 请求被拒绝并返回可识别的错误，开关保持关闭

#### Scenario: 关闭后立即失效
- **WHEN** 某会话正在控制桌面时用户关闭桌面控制
- **THEN** 私有驱动运行时立即停止，进行中的桌面控制调用以已关闭失败，后续输入受理后不再提供 `cua__*` 工具

### Requirement: 平台与客户端支持范围
桌面控制 SHALL 仅在 macOS 与 Windows 上受支持，且仅面向桌面端与 Web 端提供配置、授权与专用交互界面。在 Linux 及其他操作系统上，系统 MUST 报告 `unsupported_platform`，不启动驱动、不提供驱动下载且不执行任何桌面控制动作。移动端与 TUI MUST NOT 提供桌面控制的开启、驱动安装或应用授权入口。

#### Scenario: Linux 暂不支持
- **WHEN** 网关运行在 Linux 上，前端读取桌面控制状态或模型调用桌面控制工具
- **THEN** 状态固定为 `unsupported_platform`，下载、权限配置与桌面控制工具调用均返回当前平台暂不支持的错误

#### Scenario: macOS 与 Windows 可用
- **WHEN** 网关运行在 macOS 或 Windows 上且驱动版本、系统权限与边界自检均通过
- **THEN** 桌面端与 Web 端显示状态为 `ready`，主会话可使用桌面控制

### Requirement: 驱动发现、版本要求与健康状态
系统 SHALL 按全局配置指定路径、环境变量 `PATH` 与平台标准安装位置发现 Cua Driver（macOS 另须存在 `CuaDriver.app`），并忽略项目级配置中的驱动路径。系统 SHALL 报告驱动状态：`unsupported_platform`、`not_installed`、`unsupported_version`、`permissions_missing`、`boundary_check_failed` 或 `ready`；低于最低支持版本判为 `unsupported_version`，高于已验证上限仍可用但带未验证版本标注。状态非 `ready` 时所有 `cua__*` 工具调用 MUST 返回说明原因的错误。

#### Scenario: 版本过低与高于上限
- **WHEN** 检测到的驱动版本低于最低要求或高于已验证上限
- **THEN** 低于要求时状态为 `unsupported_version` 且不可用；高于上限且自检通过时状态为 `ready` 并标注未验证版本

#### Scenario: 项目配置不能覆盖驱动路径
- **WHEN** 工作区配置文件声明了驱动可执行文件路径
- **THEN** 系统忽略该工作区配置，仅使用全局配置与标准发现路径

### Requirement: macOS 与 Windows 驱动下载安装与升级
在 macOS 与 Windows 上，系统 SHALL 支持由用户显式触发驱动下载安装与版本升级，MUST NOT 在未经用户触发时后台自动下载安装。安装与升级过程 SHALL 复用系统当前的网络代理设置、禁止安装器修改其他 AI 工具的配置文件，并向前端实时发布安装中状态、进度或日志摘要与错误原因；升级前 SHALL 先停止由系统托管的私有驱动运行时，完成后自动重新检测状态。

#### Scenario: 未安装时一键下载安装
- **WHEN** macOS 或 Windows 上状态为 `not_installed`，用户在设置页触发安装驱动
- **THEN** 系统执行对应平台的官方安装流程并禁用外部工具配置注入，状态依次更新为安装中与最新检测结果

#### Scenario: 已有驱动检查并执行升级
- **WHEN** 系统检测到存在较新的稳定版驱动且用户触发升级
- **THEN** 系统先停止托管的私有驱动进程，完成升级后重新检测版本与状态并广播给已连接前端

#### Scenario: 安装失败可诊断
- **WHEN** 网络故障或校验失败导致驱动安装或升级退出非零
- **THEN** 安装状态恢复为空闲并保留可读错误摘要，不影响网关其他功能

### Requirement: 系统权限检测与交互式配置引导
被动状态检测 MUST 只读查询系统权限与运行环境，不得自行弹出操作系统授权框。在 macOS 上，系统 SHALL 检测 `CuaDriver.app` 的辅助功能与屏幕录制权限，并在用户显式点击配置动作时支持启动驱动官方权限引导、打开系统设置「辅助功能」面板、打开「屏幕录制」面板以及在 Finder 中显示驱动应用。在 Windows 上，系统 SHALL 检测驱动健康状态、交互式桌面会话与当前进程完整性级别（提示管理员窗口的 UIPI 限制），并支持在资源管理器中定位驱动目录。

#### Scenario: macOS 权限缺失与一键跳转配置
- **WHEN** macOS 上检测出缺少辅助功能或屏幕录制权限，用户在设置页点击对应权限配置操作后再点击重新检测
- **THEN** 检测阶段不自发弹窗，点击配置操作后打开对应系统设置面板或官方授权向导；用户授权并重新检测后状态变为 `ready`

#### Scenario: Windows 交互桌面与提权状态检测
- **WHEN** Windows 上驱动已安装在交互式用户桌面会话中运行检测
- **THEN** 无需额外系统授权即可进入 `ready`，同时返回当前是否为管理员完整性级别以提示高权限目标窗口限制

### Requirement: 受管 cua 工具命名空间与丰富动作集合
桌面控制开启时，系统 SHALL 通过内部受管连接向主 agent 提供 `cua` 工具命名空间（`cua__<tool>`），常规模式下通过 `tool_search` 按需加载工具声明，MUST NOT 写入用户的 `mcp.json` 或出现在 MCP 服务列表中。默认开放工具 SHALL 覆盖应用与窗口发现（`list_apps`、`launch_app`、`list_windows`、`get_guide`）、观察与断言（`get_window_state`、`zoom`、`verify_state`）、全套窗口交互与几何（单/双/右击、悬停、拖拽、滚轮、键入、`set_value`、按键、`hotkey`、`invoke_menu`、`set_window_frame`）及批量与沙箱脚本（`run_steps`、`run_script`）；MUST NOT 开放 `get_desktop_state`、`kill_app`、桌面全局坐标或 `browser_*`。

#### Scenario: 按需搜索加载原生能力且不污染 MCP 配置
- **WHEN** 桌面控制已开启，模型通过 `tool_search` 搜索菜单、局部放大或脚本编排工具
- **THEN** 模型可加载并调用 `cua__invoke_menu`、`cua__zoom`、`cua__run_steps`、`cua__run_script` 等工具，而用户的 MCP 设置中没有任何新增服务条目

#### Scenario: 未开放的驱动工具不可调用
- **WHEN** 模型尝试调用 `get_desktop_state`、`kill_app` 或 `browser_prepare`
- **THEN** 该工具未注册且在到达驱动前即被拒绝

### Requirement: 可选子能力（前景控制、剪贴板、会话录屏）
系统 SHALL 为桌面控制提供三项可独立开关的子能力：前景控制（默认开启，允许 `cua__bring_to_front`、输入动作的 `delivery_mode: "foreground"` 与 `run_steps` 的 `foreground_fallback`）、系统剪贴板读写（默认关闭，开启后提供 `cua__clipboard_read` 与 `cua__clipboard_write`）以及会话轨迹与视频录屏（默认关闭，开启后提供 `cua__start_recording`、`cua__stop_recording` 与 `cua__get_recording_state`）。关闭前景控制时系统 MUST 强制仅允许后台投递并禁用 `cua__run_script`；开启录屏时系统 MUST 将输出目录固定分配在受管存储目录下，忽略或拒绝模型传入的任意宿主路径，并在录屏开启期间禁用 `cua__run_script` 以防桌面坐标越界输入。

#### Scenario: 前景控制解决后台输入受限应用
- **WHEN** 前景控制子开关开启，目标已授权窗口拒绝后台像素输入，模型以 `delivery_mode: "foreground"` 重试或调用 `cua__bring_to_front`
- **THEN** 动作在该已授权窗口上以前景方式执行；若用户关闭前景控制子开关，前景参数与 `cua__bring_to_front` 均被拒绝

#### Scenario: 剪贴板与录屏子开关控制
- **WHEN** 剪贴板与录屏子开关处于默认关闭状态，随后用户在设置页开启录屏并由模型调用 `cua__start_recording`
- **THEN** 关闭期间相关工具不提供且被驱动清单拒绝；开启后录屏文件仅写入系统分配的受管子目录并返回可打开的录制记录标识

### Requirement: 应用列表与窗口枚举边界
`cua__list_apps` SHALL 返回本机应用的名称、标识、运行状态与在当前会话中的授权状态（已授权、需询问、敏感、不可授权），支持关键字过滤与条数上限，MUST NOT 返回窗口标题、内容或截图，且无需应用授权即可调用。`cua__list_windows` MUST 仅允许查询当前会话已授权应用的窗口（含弹窗与模态面板），未授权应用直接拒绝。

#### Scenario: 列出本机应用与枚举已授权窗口
- **WHEN** 模型先调用 `cua__list_apps` 查找目标标识，在获得应用授权后调用 `cua__list_windows`
- **THEN** `cua__list_apps` 仅返回应用级元数据与授权状态；`cua__list_windows` 返回该已授权应用当前的全部窗口标识与标题

### Requirement: 按应用授权且独立于权限档位
模型 SHALL 只能在已授权的应用内观察与操作。`cua__launch_app` 指向未授权应用时，系统 MUST 在驱动启动或附着该应用前暂停询问用户，展示应用名称与标识，提供仅本次运行允许、本会话允许、始终允许或拒绝；该询问在 `ask`、`auto-edit` 与 `yolo` 三档下均 MUST 生效，切至 `yolo` 不自动放行。已授权应用内的后续观察、交互、批量与脚本调用不再逐次询问；其他工具指向未授权窗口或应用时 MUST 直接失败并提示先调用 `cua__launch_app`，不触发询问。会话分叉不继承会话级授权。

#### Scenario: yolo 下首次打开应用仍须授权且授权后免批
- **WHEN** 会话处于 `yolo` 档位，模型对未授权应用调用 `cua__launch_app` 并在用户选择本会话允许后连续执行 `cua__get_window_state` 与 `cua__run_steps`
- **THEN** `cua__launch_app` 先暂停等待用户允许，允许后后台启动或附着应用；随后的窗口读取与批量操作直接执行不再询问

#### Scenario: 拒绝与未授权窗口直拒
- **WHEN** 用户拒绝某应用授权后模型在同一运行内再次请求该应用，或直接对未授权窗口调用 `cua__click`
- **THEN** 两者均在到达驱动前直接失败，不弹出重复询问，应用不被启动或操作

### Requirement: 敏感应用与不可授权应用
系统 SHALL 将终端、IDE、文件管理器、密码管理器、浏览器与系统设置类应用识别为敏感应用：授权询问 MUST 显示高风险提示，且 MUST NOT 提供或接受始终允许。neko 桌面应用自身与 Cua Driver 自身 MUST 不可授权，对其调用 `cua__launch_app` 直接失败且不产生询问。

#### Scenario: 敏感应用不可永久允许且自身不可控
- **WHEN** 模型请求打开终端应用，或请求打开 neko 桌面端自身
- **THEN** 终端应用询问带高风险提示且拒绝始终允许决定；neko 自身直接返回不可授权错误且不弹询问

### Requirement: 驱动侧强制应用边界与启动自检
系统 SHALL 以受限（`bounded`）模式启动私有驱动守护进程，按当前持有控制的会话的已授权应用集合与已启用子能力生成能力清单，并通过 `--embedded` 持久连接访问，禁止回退或自动拉起不受限的共享守护进程。每次控制运行时启动后、对模型可用前 MUST 执行越界自检（调用清单外工具与启动清单外应用均须被驱动以越界拒绝）；任一自检不符 MUST 立即停止运行时并置为 `boundary_check_failed`。`cua__run_steps` 与 `cua__run_script` 的内部步骤同样受该驱动能力清单约束。

#### Scenario: 越界请求与脚本内部越界均被驱动拦截
- **WHEN** 拦截层被绕过或模型在 `cua__run_script` 脚本内尝试启动清单外应用
- **THEN** 驱动以超出能力清单为由拒绝该调用，不泄露窗口内容也不发送输入

#### Scenario: 自检不通过时失败关闭
- **WHEN** 控制运行时启动后的越界自检未被驱动拒绝
- **THEN** 系统立即终止该驱动进程，状态置为 `boundary_check_failed`，所有 `cua__*` 调用返回不可用

### Requirement: 窗口观察、局部放大与上下文截图上限
当会话当前模型支持图片输入时，`cua__get_window_state` SHALL 默认返回无障碍树与压缩后的目标窗口截图（支持 `include_screenshot: false` 仅读树、`include_accessibility_tree: false` 仅看图、`since: "latest"` 差异重读及 `query` 过滤），`cua__zoom` SHALL 返回目标窗口指定区域的局部放大图；纯文本模型 MUST 强制省略截图只返回文本。发给模型的上下文中桌面控制截图总数 MUST 不超过固定上限，超出时成批将较早截图替换为文字占位，会话记录与界面展示保留全部原图。

#### Scenario: 多模态局部放大与超限裁剪
- **WHEN** 支持图片的模型连续调用多次窗口读取与 `cua__zoom` 超过上下文截图上限
- **THEN** 模型可结合局部放大图执行 `from_zoom` 精确定位；后续模型请求仅保留最近若干张截图，界面仍可查看全部历史截图

#### Scenario: 纯文本模型不采集图片
- **WHEN** 当前模型不支持图片输入，模型调用 `cua__get_window_state`
- **THEN** 系统向驱动强制关闭截图返回，只返回无障碍树且不保存图片块

### Requirement: 默认后台投递与效果如实报告
未显式请求前景投递时，所有窗口输入动作 SHALL 默认以不抢夺前台焦点、不移动用户真实鼠标指针的后台方式投递（驱动自身的虚拟光标叠加层可展示动作轨迹）。工具结果 MUST 如实保留驱动关于动作已确认生效、效果未验证（`unverifiable`）或疑似无效果（`suspected_noop`）的区分及下一步建议，不得将未验证效果改写为已确认成功。

#### Scenario: 后台操作不抢焦点且如实反馈未验证状态
- **WHEN** 用户在前台使用其他应用，模型在后台点击已授权应用按钮且驱动返回 `effect: "unverifiable"`
- **THEN** 用户前台应用与真实指针不被打断，工具结果明确提示效果待通过差异重读或 `cua__verify_state` 确认

### Requirement: 单一控制方与可见可停止
同一时间网关内 MUST 只有一个主会话持有桌面控制权：会话在一次运行中首次成功执行 `cua__launch_app`（或首次启动控制运行时）取得控制，运行结束、被停止或会话归档时释放；其他会话在控制被占用期间调用需控制运行时的工具 MUST 立即失败并说明原因，不排队等待。持有期间系统 SHALL 向桌面端与 Web 端实时广播控制状态与当前应用名称；用户停止运行、点击立即停止或关闭总开关后，系统 MUST 立即终止私有控制守护进程，确保后续批量或脚本步骤不再发送任何输入。

#### Scenario: 互斥控制与立即停止
- **WHEN** 会话 A 正在执行多步 `cua__run_steps` 或 `cua__run_script`，会话 B 尝试调用 `cua__launch_app`，随后用户点击立即停止
- **THEN** 会话 B 立即收到另一会话正在控制桌面的错误；用户点击立即停止后私有驱动守护进程终止，会话 A 剩余步骤不再送达任何输入且控制权释放
