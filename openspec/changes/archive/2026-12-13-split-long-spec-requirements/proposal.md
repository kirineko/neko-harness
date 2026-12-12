# Proposal

## Why

`openspec validate --specs` 目前对 5 个主 spec 报出 9 条「要求描述超过 500 字符」警告，另有 `web-ui` 的 Purpose 短于 50 字符。这些要求把多个行为塞进一段话，难读、难测、难维护；`openspec validate --strict` 也因此无法作为常规校验使用。现在处理，可以让以后新增的超长要求被 `--strict` 直接拦住。

## What Changes

- 把 9 条超长要求各拆成「一个要求一个行为」：原要求保留原名与全部原有场景（MODIFIED），描述缩短到 500 字符以内；被移出的行为各成为新的 ADDED 要求，并带自己的场景。
- 补全 `web-ui` 的 Purpose，使其不少于 50 字符（Purpose 不能写在 delta 里，实施时直接改主 spec）。
- 不改行为：每句规范性语句（`SHALL` / `MUST`）的措辞与含义原样迁移，只换落脚的要求。不改代码、测试、协议与文档。

被拆分的要求（括号内为当前描述长度）：

| spec | 要求 | 拆分后 |
|---|---|---|
| `cli-interface` | 帮助输出覆盖环境变量与凭据配置（508） | 保留原名；`--model` 帮助拆出 1 条 |
| `desktop-app` | 应用层非对称验签与原地安装重启（579） | 保留原名；拆出 2 条（NSIS 回退直启、Windows 原地覆盖且无命令行窗口） |
| `desktop-app` | 跨端发布构建与双通道分发门禁（654） | 保留原名；拆出 2 条（打包产物运行时完整性与网关冒烟门禁、正式发版双通道分发与手动演练） |
| `mcp-servers` | 全局 mcp.json 配置格式与单一真相（634） | 保留原名；拆出 1 条（条目通用选项与 `protocol`） |
| `mcp-servers` | MCP 与 codemode 及 tool_search 的联动暴露（542） | 保留原名；拆出 1 条（连接中服务的 pending 声明） |
| `terminal-ui` | 登录配置（859） | 保留原名；拆出 2 条（DeepSeek 双分组与启用切换、密钥输入与保存） |
| `web-ui` | Web 工作区面板展开与折叠（600） | 保留原名；拆出 2 条（展开状态记忆与跟随、会话预览） |
| `web-ui` | 响应式导航与可访问操作（584） | 保留原名；拆出 1 条（侧栏布局与新建会话入口） |
| `web-ui` | Web 模型选择器（530） | 保留原名；拆出 1 条（provider 可用性提示） |

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `cli-interface`: 拆分「帮助输出覆盖环境变量与凭据配置」
- `desktop-app`: 拆分「应用层非对称验签与原地安装重启」「跨端发布构建与双通道分发门禁」
- `mcp-servers`: 拆分「全局 mcp.json 配置格式与单一真相」「MCP 与 codemode 及 tool_search 的联动暴露」
- `terminal-ui`: 拆分「登录配置」
- `web-ui`: 拆分「Web 工作区面板展开与折叠」「响应式导航与可访问操作」「Web 模型选择器」

## Impact

- 只改 `openspec/specs/{cli-interface,desktop-app,mcp-servers,terminal-ui,web-ui}/spec.md` 的文字，以及 `web-ui` 的 Purpose；运行时行为、代码、测试、网关协议与用户文档都不变。
- 原要求名称不变，新增 13 条要求。新增的要求在实施时紧跟原要求放置，而不是堆在文件末尾。
- 验收：`openspec validate --specs --strict` 全部通过，不再有长度类警告。
