# Spec Delta

## MODIFIED Requirements

### Requirement: 移动 codemode 调用数据

移动 API 的工具项 SHALL 以可选字段提供 codemode 调用的嵌套调用列表（含文件类调用的可选文件路径）与完整输出文件路径，除文件路径外内容与上限同桌面会话视图一致。文件路径按调用顺序附带，MUST NOT 使单个工具项超过单页条目预算（80 KiB）；放不下的调用省略路径，MUST NOT 因此丢弃调用。该字段为新增字段，MUST NOT 提高移动 API 版本；缺少该字段时 App SHALL 按普通工具项显示。移动 API MUST NOT 因此获得修改 codemode 设置的能力。

#### Scenario: 新 App 连接旧电脑
- **WHEN** App 连接不提供该字段的电脑
- **THEN** codemode 调用按普通工具项显示，连接与其他功能正常

#### Scenario: 运行中的脚本
- **WHEN** 手机打开的会话里有正在运行的 codemode 脚本
- **THEN** 工具项随嵌套调用的开始和结束更新，与电脑端看到的一致

#### Scenario: 文件路径字段缺省
- **WHEN** App 连接不提供文件路径字段的电脑，或嵌套调用不涉及文件
- **THEN** 调用按工具名与参数预览显示，不报错

#### Scenario: 大量长路径

- **WHEN** 一个脚本有上百个文件类调用，且路径很长并含多字节字符
- **THEN** 全部调用仍然列出，超出预算的调用不带路径，历史分页与增量推送照常送达

## ADDED Requirements

### Requirement: 移动停止返回撤回的排队输入

`chat.abort` 的结果 SHALL 以可选字段返回本次停止撤回的用户排队输入（按受理顺序的原文与图片数量），MUST 只返回给调用设备，且 MUST NOT 提高移动 API 版本。结果超出单条消息载荷上限时 SHALL 按顺序返回能完整放下的项并给出未返回条数，MUST NOT 截断单条原文。字段缺省时 App 按停止已受理处理。

#### Scenario: 手机停止取回原文

- **WHEN** 手机停止一个有两条排队消息的会话
- **THEN** 结果表明已受理并带回两条原文，系统回报不在其中

#### Scenario: 超出载荷上限

- **WHEN** 撤回原文总量超过单条消息载荷上限
- **THEN** 返回完整放得下的项和未返回条数，运行照常停止

#### Scenario: 旧版 App

- **WHEN** 不识别新字段的旧版 App 调用停止
- **THEN** 停止照常成功，App 忽略该字段
