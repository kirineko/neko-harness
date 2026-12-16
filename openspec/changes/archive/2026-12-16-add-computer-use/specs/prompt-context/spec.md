# Spec Delta

## ADDED Requirements

### Requirement: 桌面控制命名空间与操作规则提示
当主会话在受支持平台上开启桌面控制且不处于 plan 模式时，提示词 SHALL 暴露 `cua` 延迟工具命名空间摘要（常规模式下提示通过 `tool_search` 按需加载 `cua__*` 工具，Codemode 下归入 `codemode` 命名空间列表），并在 `rules` 节加入桌面控制准则：先用 `cua__list_apps` 查找标识并以 `cua__launch_app` 取得授权与窗口；默认保持后台不抢焦点，优先按 `element_token` 操作并用 `since: "latest"` 或 `cua__verify_state` 核验结果；已知连续操作优先合并为 `cua__run_steps` 或 `cua__run_script`；用户拒绝应用授权后不得用 `bash` 等其他工具绕过操作该应用。未启用桌面控制、平台不支持、处于 plan 模式或子 agent 会话 MUST NOT 包含上述提示。

#### Scenario: 开启时注入命名空间与使用准则
- **WHEN** macOS 或 Windows 主会话已开启桌面控制且处于普通模式
- **THEN** 系统提示词包含 `cua` 命名空间说明与先授权、优先批量编排、核验结果及被拒后不绕过的规则

#### Scenario: 关闭或受限场景不注入提示
- **WHEN** 桌面控制关闭、运行在 Linux 上、处于 plan 模式或渲染子 agent 提示词
- **THEN** 提示词不包含 `cua` 命名空间与桌面控制规则
