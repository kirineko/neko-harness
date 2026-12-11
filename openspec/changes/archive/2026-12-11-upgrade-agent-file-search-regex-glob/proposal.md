# Proposal

## Why

`find_files` 目前只支持字面路径子串，`search_text` 目前只支持字面正文与文件名子串，模型在需要正则或 glob 检索时仍会回退到 `bash` 中的 `rg` / `fd`，使只读 `explore` 子 agent 频繁触发命令审批。需要在不引入外部命令、且不削弱现有扫描预算与恢复语义的前提下补齐这两种检索能力。

## What Changes

- 为 `find_files` 增加可选 `glob` 参数，同时保留既有 `query` 字面路径子串行为。
- 为 `search_text` 增加可选 `regex` 与 `glob` 参数；`regex` 缺省为 `false`，既有 `pattern` 和 `filePattern` 的字面语义保持不变。
- 使用 `re2js` 提供线性时间的逐行正则匹配，使用 `minimatch` 提供 glob 匹配；非法表达式、互斥参数和超复杂度输入返回明确错误，不回退到 JavaScript `RegExp` 或外部命令。
- 沿用现有 `ExecutionEnv.listFiles`、UTF-8 解码、上下文行、结果限制、扫描预算、取消和 `complete` / `skipped` 反馈。
- 更新模型工具描述、提示规则、测试和发布验证，使主 agent 与具备工具的子 agent 能通过 `find_files` / `search_text` 完成正则与 glob 检索。
- 无破坏性行为变更：既有参数与默认值保持兼容，不提升应用协议，不提高 Node.js 版本下限。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-file-search`: 文件发现增加 glob；正文搜索增加 RE2 正则与 glob 筛选，并明确异常输入、资源边界和兼容语义。

## Impact

- 实现：`packages/core/src/agent-file-search.ts` 与 `packages/core/src/prompt/prompt.ts`。
- 依赖：根 `package.json`、`packages/core/package.json` 与 `pnpm-lock.yaml` 精确加入 `re2js` 和 `minimatch`。
- 规格：`openspec/specs/agent-file-search/spec.md`。
- 测试：`packages/core/test/agent-file-search.test.ts` 及必要的打包、桌面 runtime staging 回归。
- 分发：根发布包外置运行时依赖，桌面端沿生产依赖树暂存；无需应用协议或移动端契约变更。
