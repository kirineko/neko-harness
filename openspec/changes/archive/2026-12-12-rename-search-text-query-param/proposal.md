# Proposal

## Why

`search_text` 的第一个参数叫 `pattern`，而同族的 `find_files` 与 `web_search` 的第一个参数都叫 `query`。模型按这个惯例调用 `search_text` 时会把参数写成 `query`，工具因缺少必填的 `pattern` 而失败，要多花一轮才能用 `pattern` 重试成功（用户在 Codemode 里观察到：`tools.search_text({ query: "bash", … })` 失败，紧接着改成 `{ pattern: "bash", … }` 才完成）。参数名与已有工具保持一致，比让模型记住例外更可靠。

## What Changes

- **BREAKING**：`search_text` 的第一个必填参数由 `pattern` 改名为 `query`，语义不变（`regex` 缺省 `false` 时按字面文本匹配，为 `true` 时按 RE2 逐行匹配），长度限制不变。
- 不保留 `pattern` 作为别名：旧参数名的调用按缺少必填参数 `query` 被拒绝，不静默搜索，也不产生部分结果。产品尚无正式用户，不为已保存的旧会话做任何兼容，执行与工具卡展示都不做。
- 给 `query` 加上参数说明，`regex` 的说明同步改为指向 `query`，使模型从 schema 就能读出「字面文本，或 `regex: true` 时的 RE2 正则」。
- 工具卡的摘要（`projection.ts`）改为只读 `query`（与 `glob`），去掉对 `pattern` 的回退；已保存旧调用的工具卡不再显示搜索文本，不做兼容。
- 更新 `agent-file-search` 规范里「内容搜索工具」要求的措辞，并增加参数名与旧名被拒绝的场景；更新测试。
- `filePattern`、`glob`、`regex` 等其余参数名不变。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

- `agent-file-search`：「内容搜索工具」要求中搜索文本参数的名称由 `pattern` 改为 `query`，并规定旧名 `pattern` 不再被接受。

## Impact

- **受影响代码**：`packages/core/src/agent-file-search.ts`（参数 schema 与 `execute`）、`packages/core/src/projection.ts`（工具摘要）；测试 `packages/core/test/agent-file-search.test.ts`、`packages/core/test/projection.test.ts`。系统提示词里 `search_text` 的指引没有点名该参数，不改。
- **规范**：`openspec/specs/agent-file-search/spec.md`。
- **兼容性**：模型工具参数是接口变更，但只有模型在调用它，且 schema 会随每次请求下发，新会话与继续旧会话都会拿到新的参数名。已落盘的旧 `search_text` 调用若在崩溃恢复中被安全重放，会因缺少 `query` 得到一条错误结果，由模型自行重试；产品尚无正式用户，不为此保留别名，也不处理本机已有的会话数据。
- **无影响面**：不涉及 gateway、应用协议、Web / TUI / 移动端文案与 i18n、Codemode 的数据结构；`protected-terms.json` 只含工具名 `search_text`，不含参数名。
