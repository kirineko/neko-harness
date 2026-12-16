# Spec Delta

## ADDED Requirements

### Requirement: 规划模式不提供桌面控制
plan 模式下系统 SHALL 不向模型暴露或执行 `cua` 命名空间的任何桌面控制工具（含 `cua__list_apps` 与 `cua__get_window_state`），执行前复核 MUST 直接拒绝并返回当前处于只读规划模式的错误结果，不得启动私有驱动运行时或产生应用授权询问。退出 plan 模式后，若桌面控制仍处于开启状态，系统 SHALL 恢复 `cua` 命名空间及此前经 `tool_search` 已加载的 `cua__*` 工具声明。

#### Scenario: 规划时调用被拒绝
- **WHEN** plan 模式下模型调用任一 `cua__*` 工具
- **THEN** 调用不到达驱动、不产生应用授权询问，模型收到只读规划模式的错误结果

#### Scenario: 退出后恢复已加载工具
- **WHEN** 会话在已通过 `tool_search` 加载若干 `cua__*` 工具后进入 plan 模式并再次退出
- **THEN** 退出后 `cua` 命名空间与此前已加载的 `cua__*` 工具恢复可用
