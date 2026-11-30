# Spec Delta

## MODIFIED Requirements

### Requirement: 内置技能清单

系统 SHALL 内置 `skill-creator`、`skill-finder` 与 `diagram-drawing` 三个技能。skill-creator SHALL 指导创建、评估与迭代 SKILL.md 技能，MUST NOT 包含特定第三方平台的专属操作指引。skill-finder SHALL 在用户表达"是否有某能力的技能"类需求时，引导发现 neko 技能市场中的候选并指引用户通过市场界面安装；skill-finder MUST NOT 让模型代替用户执行安装。diagram-drawing SHALL 在用户请求绘制架构图、流程图、神经网络拓扑或示意图时，按需指引模型在 `mermaid`、`svg` 与纯文本 ASCII 之间选型，并遵循 Web 内联渲染的安全与排版规范。内置技能名称 MUST NOT 与技能市场已上架技能同名，以保证用户可共存安装市场版本。

#### Scenario: 创建技能引导

- **WHEN** 用户要求创建一个新技能
- **THEN** skill-creator 的描述能匹配该意图，模型可按其指引产出 SKILL.md

#### Scenario: 发现技能引导

- **WHEN** 用户询问"有没有处理 X 的技能"
- **THEN** skill-finder 指引模型检索市场候选并建议用户在市场界面安装，模型不自行安装

#### Scenario: 绘图选型与规范引导

- **WHEN** 用户请求绘制架构图、流程图或神经网络连线示意图
- **THEN** diagram-drawing 的描述能匹配该意图，按需读取后指引模型按场景选用 ` ```mermaid ` 或纯矢量 ` ```svg ` 并给出可直接内联渲染的图表代码

#### Scenario: 与市场版共存

- **WHEN** 用户从市场安装名为 find-skills 的技能
- **THEN** 该安装不与任何内置技能同名冲突，两个技能同时可用
