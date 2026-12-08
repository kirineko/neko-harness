# Spec Delta

## ADDED Requirements

### Requirement: Web 自定义模型服务列表与预设入口

Web SHALL 在现有 `/settings`「模型服务」页通过顶部轻量分段切换提供「自定义服务」视图，不新增冗余侧栏菜单。自定义列表 SHALL 以简洁紧凑的卡片呈现每项的名称、协议标签、端点摘要、模型数量、启停开关、凭据状态徽章与编辑/删除操作；空状态 SHALL 直接提供常用预设快捷入口（Ollama、LM Studio、llama.cpp、vLLM、OpenAI 兼容、Anthropic 兼容、Gemini 兼容），点击即可带入默认参数进入创建。深链 `/settings#credential-<id>` 指向自定义服务时 SHALL 自动切至「自定义服务」视图并定位该项。

#### Scenario: 空状态快捷预设创建

- **WHEN** 尚未配置任何自定义服务，用户切换到「自定义服务」并点击「Ollama」预设
- **THEN** 打开创建表单并自动预填 `openai-completions` 协议、本地默认地址、无密钥模式与本地安全兼容项，无需手动查文档

#### Scenario: 列表卡片启停与删除确认

- **WHEN** 用户在自定义服务列表切换某项的启停开关，或点击删除并确认
- **THEN** 启停立即同步至网关并更新模型选择器；删除经二次确认后移除配置与对应已保存 Key，原列表平滑刷新

#### Scenario: 深链直达自定义服务

- **WHEN** 用户从聊天区缺 Key 或禁用提示点击 `/settings#credential-my-proxy`
- **THEN** 设置页自动切到「自定义服务」视图并定位高亮 `my-proxy`

### Requirement: Web 自定义模型服务表单与模型拉取

自定义服务新建与编辑界面 SHALL 采用渐进式简洁布局：主流程聚焦「服务标识/名称 + 端点与协议 + 鉴权与模型清单」，`headers`、`authHeader`、`apiKeyEnv` 与 `compat` 等高级项 MUST 默认折叠收纳，并支持切换至原始 `providers.json` 编辑模式。当鉴权为 `api-key` 时，表单 SHALL 支持原地直接输入并保存/移除密钥至安全凭据存储（不回填已有密钥，关闭或保存后清除输入）。表单 SHALL 提供一键「拉取模型」交互，展示加载态、连通错误或发现数量，并以可搜索多选清单供用户勾选导入模型，同时支持行内快速手动添加模型；每行模型默认仅展示 ID、名称、上下文窗口与思考/图片开关。

#### Scenario: 表单内一体配 Key 并拉取导入模型

- **WHEN** 用户新建一个需要 API Key 的自定义服务，在表单中填写地址与 Key 后点击「拉取模型」，搜索并勾选两个模型再保存
- **THEN** 探测请求携带本次临时 Key 返回候选模型，保存后结构配置写入 `providers.json`、Key 写入安全凭据存储，输入框清空且聊天区模型选择器立即可选这两个模型

#### Scenario: 无密钥本地服务简化表单

- **WHEN** 用户选择「无需密钥」鉴权模式
- **THEN** 密钥输入与环境变量配置隐藏以保持界面简洁，可直接拉取或添加本地模型并保存使用

#### Scenario: 高级选项与原始 JSON 双模式

- **WHEN** 用户展开「高级选项」配置自定义请求头，或切换到「原始 JSON」视图编辑并保存
- **THEN** 表单与原始 JSON 共享同一校验与错误反馈机制；语法或字段非法时原地提示且不覆盖有效配置，敏感请求头在只读展示中脱敏

#### Scenario: 响应式与键盘可访问性

- **WHEN** 在 1440、1024、768 或 375 像素宽度下使用自定义服务列表、表单与模型勾选清单
- **THEN** 无横向溢出或按钮遮挡，所有输入、开关、预设与弹窗具备可访问名称与可见焦点，Escape 可关闭弹层

## MODIFIED Requirements

### Requirement: 凭据设置页

Web 设置页 SHALL 以美观紧凑的「模型服务」页组织模型凭据配置，风格与全站统一的蓝粉白 design tokens 一致，侧栏菜单项名称为「模型服务」，路径保持 `/settings`。页面顶部 SHALL 提供轻量分段切换「内置服务」与「自定义服务」，默认展示「内置服务」。「内置服务」视图 SHALL 提供可键入搜索的 provider 下拉，覆盖内置 provider 目录，每项标注已启用/未启用与 Key 状态；选中某 provider 后页面只显示该 provider 的凭据卡，卡内提供启用勾选（DeepSeek 始终启用且不可取消）、生效来源、环境变量配置状态、密码输入、保存、移除保存值和对应的密钥申请链接，不要求先有 Key 才能启用。深链 `/settings#credential-<provider>` SHALL 自动选中对应视图并定位该内置或自定义 provider。页面 SHALL 保留返回入口和简短连接状态，不将 serverId、socket 路径等技术详情作为主要内容。已有 Key MUST NOT 回填，保存或离开页面后清除敏感输入。

#### Scenario: 保存和回退

- **WHEN** 用户在已有环境变量的情况下保存 Key，再移除保存值
- **THEN** 来源由环境变量变为保存值再回到环境变量，环境变量状态始终显示已配置；成功后密码框清空

#### Scenario: 启用 provider

- **WHEN** 用户在模型服务页下拉选中 OpenRouter，勾选启用并保存其 Key
- **THEN** 聊天区模型选择器的 provider 下拉出现 OpenRouter 且模型可选；取消勾选后该项消失，已保存 Key 保留

#### Scenario: 默认与锁定

- **WHEN** 新用户首次打开模型服务页
- **THEN** 默认选中内置服务中的 DeepSeek，其勾选不可取消并说明原因；其余内置 provider 在下拉中标为未启用

#### Scenario: provider 下拉与搜索

- **WHEN** 用户打开内置服务 provider 下拉并输入 `open`
- **THEN** 列表只含名称、id 或环境变量名匹配的内置 provider（如 OpenRouter、OpenAI、OpenCode Go/Zen），选中其一后页面只显示该 provider 的凭据卡；Tavily 不出现在本页，而在联网搜索页管理

#### Scenario: 多 provider 展示

- **WHEN** 用户打开模型服务页且仅 DeepSeek 已启用
- **THEN** 内置服务视图只显示 DeepSeek 的凭据卡，其余内置 provider 在下拉中以同一格式列出为未启用且不要求配置 Key；不会同时堆叠多个内置 provider 的卡片

#### Scenario: 深链定位

- **WHEN** 用户从模型选择器、输入卡片或联网搜索页打开 `/settings#credential-openrouter`
- **THEN** 页面切到内置服务并选中 OpenRouter 显示其凭据卡且滚动到可见位置，无需手动查找

#### Scenario: 切换 provider 不泄露输入

- **WHEN** 用户在某 provider 的密码框输入内容后切换到另一 provider 或切换分段视图
- **THEN** 已输入的密钥被清除，不出现在另一 provider 的卡片或浏览器持久存储中

#### Scenario: 未配置与操作反馈

- **WHEN** 无 Key 时打开聊天或设置，或者保存期间请求失败
- **THEN** 用户可进入设置，发送前有配置引导；保存期间防止重复提交，失败显示可重试反馈而不宣称已保存或已验证

#### Scenario: 响应式与键盘操作

- **WHEN** 在 1440、1024、768 或 375 像素宽度下使用设置页
- **THEN** 分段切换、provider 下拉、凭据卡的勾选、输入和按钮无横向溢出，所有操作有可访问名称、可见焦点，下拉可仅用键盘打开、过滤、导航与选定

### Requirement: Web 模型选择器

Web SHALL 提供「provider 下拉 + 紧凑模型列表」的模型选择器，取代折叠分组与平铺的模型按钮列表。选择器 SHALL 列出所有已启用内置与自定义 provider 的模型，并以各自显示名称标注 provider；provider 下拉可键入过滤，每项显示模型数，默认选中当前会话模型所属 provider（不可用或已删除时选首个可选 provider）。模型列表每项 SHALL 为单行紧凑呈现，显示名称及上下文窗口、是否支持图片与思考能力，并可查看模型 id；当前模型在所选 provider 的列表中高亮并定位。搜索框 SHALL 按模型名、模型 id 与 provider 显示名/id 即时匹配：有查询词时跨 provider 显示命中模型，按 provider 小标题（不折叠）标注所属 provider，清空后恢复「下拉 + 列表」视图。已启用但缺少 Key 的 provider SHALL 在下拉与列表头标明未配置并提供前往模型服务设置的入口，其模型不可选；无密钥本地自定义 provider 的模型 SHALL 直接标为可选；当前会话模型所属自定义 provider 已被删除时 SHALL 显示明确提示并引导改选其他模型。

#### Scenario: 下拉切换与列表

- **WHEN** 用户启用多个内置与自定义 provider 后打开模型选择器，在下拉中选择某自定义 provider（如 Ollama）
- **THEN** 下拉与列表头展示其显示名称，只显示该 provider 的紧凑模型列表，无密钥本地模型直接可选且支持设为默认

#### Scenario: 分组与搜索

- **WHEN** 用户启用多个 provider 后打开模型选择器并输入 `qwen`
- **THEN** 仅显示名称或 id 含 qwen 的内置与自定义模型，跨 provider 显示并以小标题保留各自 provider 显示名；清空搜索恢复 provider 下拉与单 provider 列表

#### Scenario: 缺 Key 的 provider

- **WHEN** OpenRouter 或需密钥的自定义 provider 已启用但未配置 Key
- **THEN** 其下拉项与列表头显示未配置标记与直达配置入口，模型不可选；配置完成后无需刷新即变为可选

#### Scenario: 超大列表

- **WHEN** 单个 provider 含数百个模型
- **THEN** 列表在固定高度内滚动、操作不卡顿，无横向溢出；已选模型在所属列表中可见

#### Scenario: 键盘与小屏

- **WHEN** 用户仅使用键盘，或在 375 像素宽度下使用选择器
- **THEN** provider 下拉、搜索、模型选择与确认均可访问，焦点可见，Escape 取消并恢复焦点；面板无横向溢出

#### Scenario: 默认选中当前模型的 provider

- **WHEN** 当前会话使用 DeepSeek Flash 时打开选择器
- **THEN** 下拉选中 DeepSeek，列表中 Flash 高亮；若该 provider 已被取消启用或自定义 provider 已被删除，则改选首个可选 provider 并显示不可用提示
