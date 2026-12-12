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
