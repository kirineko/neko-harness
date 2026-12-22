# 模型服务登录

宿主用户的 `~/.neko/credentials.json`（0600）按原 provider ID 保存 API Key。`neko:login:<id>` 记录所选方式、修订号、随机设备 ID 和可选授权，普通凭据枚举跳过它。旧文件缺少记录时选择 Key，损坏时拒绝解析。不要把文件、授权链接、验证码或回调输入放进日志、工单或会话。

| 操作 | 当前方式 | 下次请求 |
| --- | --- | --- |
| 登录并使用 | OAuth | 使用对应授权，OpenRouter 使用 PKCE 换取的长期 Key |
| 保存或移除 Key | 保持 | 仅 Key 方式按保存值、环境变量的顺序取值 |
| 显式切换 | 目标方式 | 目标无凭据时拒绝切换 |
| 退出登录 | 保持 | 删除本机授权，若选中 OAuth 则阻止提交直至重登或切换 |
| 取消、刷新失败、额度耗尽 | 保持 | 不跨方式重试 |

Pi 在文件锁内刷新授权，提交时重读记录，进程内存模式对更新排队。可运行 `pnpm test packages/core/test/model-login.test.ts` 在临时目录验证旧文件、失败恢复与回滚。

内置模型目录刷新仅检查当前方式是否已配置，不触发令牌续期、额度查询或推理，也不向 pi.dev 发送凭据。目录可见不代表账号已获调用权限。服务下架仅远端提供的模型后，原会话和默认引用保留，提交时提示更换模型。

## 升级与回滚

停止网关后在仅宿主用户可读写的目录保留升级前的凭据备份。同步升级各端并重启网关。

回滚前先停网关，确认可以丢弃升级后修改并接受旧版将按 API Key 计费，再恢复旧文件及其 0600 权限，最后安装对应版本并重启。不要用旧客户端直接读取新格式。恢复备份会同时丢弃升级后在新名称下保存的 Key，回滚后需重新保存。

### 自定义服务 ID 冲突

升级后全部 Pi 内置 ID 归内置服务所有。`providers.json` 里与之同名的旧条目会被跳过并在配置状态里报告冲突，文件不改写，其余条目照常加载。最常见的是旧文档推荐的 `anthropic`，迁移步骤如下：

1. 把条目 ID 改成未保留的名称，如 `anthropic-proxy`。可在 Web「设置 → 模型服务 → 自定义服务」操作，也可直接编辑文件。
2. 在新名称下重新保存 Key，或用 `apiKeyEnv` 指向环境变量。保存的 Key 按 ID 存放，不跟随改名。
3. 默认模型和会话模型仍写着 `anthropic/<模型>` 时不会自动改名，需在模型选择器里重选 `anthropic-proxy/<模型>`。
4. 旧 `anthropic` 下保存的代理 Key 现在属于内置 Anthropic：启用该服务后它会作为官方 API Key 使用并发往 Anthropic。迁移后在 Anthropic 卡片或 `/login` 中移除这条保存的 Key，除非它本来就是官方 Key。

其他冲突 ID 同理。自定义服务只做跳过与报告，不自动重命名、不转移凭据。

## 网关契约

应用协议由 19 升为 20，客户端、网关须配套更新。移动 API v1 不新增授权接口。Web 和 TUI 通过 `neko.credentials` v3 的 `login` 执行 start、poll、answer、cancel，后续操作绑定发起连接、provider 和 flowId。只有发起端能看到浏览器链接、手动输入请求和设备码，断线取消未完成流程。`selectAuth` 支持 key、oauth 和 logout。订阅状态以 mode 标记双方式服务当前选择，以 savedConfigured、oauthConfigured、environmentConfigured 标记各来源是否存在，以 source 标记生效来源，loginPending 仅表明登录进行中。

### 可选额度服务

应用协议仍为 20。`neko.model-quota` v1 只向本机 Web、TUI 连接开放，独立于凭据和会话状态，不透传到移动 API。首次订阅或请求时才绑定，不参与启动就绪检查。旧客户端无需绑定；旧网关缺少服务或绑定失败时，客户端保留空状态，登录和对话照常工作。

- `snapshot` 按递增的 `revision` 发布完整的 `items`，以服务 ID 索引。每项可含订阅窗口（时长、剩余百分比、重置时刻）、套餐或美元 Key 预算、更新时间及刷新、忙、失败标记，失败时可带枚举原因 `reason`（auth、denied、limited、server、proxy、network、timeout、format、expired、unsupported），不含上游正文。时刻和时长以毫秒计。客户端按时长命名窗口：7 天为每周，约 30 天为每月，其余如 5 小时按语言格式化。只在内存中共享，不包含账号标识、授权或上游原文。断线清空，重连重新订阅。
- 查询经网关入口 `installNetworkDispatcher` 安装的全局调度器，与聊天请求一样跟随网络设置里的代理，不回退直连；代理不可达记为 `proxy`。
- ChatGPT：`openai` 的 OAuth 是 Pi 的 Sign in with ChatGPT（令牌共享），令牌受众为 `api.openai.com/v1`，不含 `chatgpt_account_id`。`wham/usage` 对这类令牌恒返回 401 `no_matching_rule`（见 openai/codex#54219、sign-in-with-chatgpt-devkit#3，OpenAI 答复暂不支持；`/v1/responses` 也不带 `x-codex-*` 额度头），重新登录无济于事。因此没有账号 ID 的授权在本地判为 `unsupported`：不发请求、不计失败退避，界面说明原因并指向 `https://chatgpt.com/settings/usage`（`QUOTA_USAGE_URLS`）。只有带账号 ID 的旧版 Codex 授权才走 `wham/usage`；本应用没有旧版登录入口，也不读取其他工具保存的授权。
- Kimi 返回的 `limits[]`（5 小时窗口）、`usage`（旧套餐周额度）与按比例给出的 `usages`（`limit_5h`、`limit_month_total`、`limit_month_code` 等）合并：精确计数优先，比例只补缺失窗口；月总额度与编程池取剩余更少者；新套餐没有周窗口就不显示。
- `request({ provider, manual })` 只接受 `openai`、`kimi-coding`、`openrouter` 和布尔型手动标记。它仅提示网关尝试刷新，不等待网络结果。不在白名单 `verified` 中的来源保持关闭；订阅、启动和缓存到期都不发起查询。
- 同一授权跨工作区合并在途查询，网关最多同时查询两个服务，单次限时 5 秒。自动、手动请求距上次发起分别至少 300、15 秒；连续失败后自动退避 5、10、20、30 分钟，之后封顶。手动可越过本地失败退避，但同样遵守服务端 `Retry-After`。到期不自动重试。
- 查询不续期、不切换 Key、不阻止发送。授权已过期或剩余不超过 60 秒时直接跳过：不发请求，只标记失败，不计入连续失败，也不推高退避，正常续期后即可再查。失败或过期只在详情保留同一授权的旧值与更新时间；退出、换号或切换认证方式时撤回旧快照。

### 逐家验证只读查询

ChatGPT、Kimi For Coding、OpenRouter 已按维护者决定注册进 `packages/core/src/model-quota.ts` 的白名单 `verified`，启用后会用当前 OAuth 授权发出只读请求。维护者已于 2026-12-14 在真实环境确认三家保留（OpenSpec 任务 1.6），仓库内没有逐家的脱敏观测记录。后续发现扣费或推理消耗时，从 `verified` 删除对应服务即可关闭。只读查询不调用模型推理，但不能据此断言服务商不计请求次数、不扣订阅额度或免费。自动化测试只用模拟响应。

1. 使用获准的隔离测试账号、独立系统用户和开发副本，确认服务规则允许查询，关闭其他客户端。不要使用日常凭据、共享网关或生产构建。先在 `verified` 为空的副本里完成 OAuth 登录；保持账号空闲，记录相同长度对照期前后的官方推理配额、请求数和账单。避开窗口重置点。
2. 停止测试网关。仅在隔离副本的 `packages/core/src/model-quota.ts` 中临时将 `verified` 缩减为下表中的**单个**映射。用 `pnpm neko web` 或 `pnpm neko tui` 启动源码版，不提交、不分发该副本。
3. 不发送消息。打开对应 OAuth 详情，核对服务商页面的窗口、重置时间或 Key 预算。间隔至少 15 秒后少量手动刷新，等待统计入账。比较对照期和查询期，区分请求计数与推理消费。关闭测试网关，恢复 `verified` 原状，退出测试授权。
4. 仅记录日期、服务、套餐或地区、观察间隔与脱敏差异。不要记录账号、密钥、授权链接、截图或原始响应。无法核实、统计精度不足、权限不符或有新增推理消费时继续关闭。真实验证通过后再单独评审相应服务的启用。

| 服务 | 隔离验证映射 | 核对项 |
| --- | --- | --- |
| ChatGPT | `{ openai: parseChatGPTQuota }` | 仅适用于带账号 ID 的旧版授权：实际窗口时长、已用转剩余、重置时刻；当前 Sign in with ChatGPT 登录不发请求 |
| Kimi For Coding | `{ "kimi-coding": parseKimiQuota }` | 设备授权、地区与套餐总额；不对自定义 OAuth 主机启用 |
| OpenRouter | `{ openrouter: parseOpenRouterQuota }` | PKCE 授权 Key 的预算与消费，不是钱包余额 |
