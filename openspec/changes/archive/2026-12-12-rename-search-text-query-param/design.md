# Design

## Context

动机与行为要求见 `proposal.md` 与 `specs/agent-file-search/spec.md`。

现状（已读代码确认）：
- `SearchText`（`packages/core/src/agent-file-search.ts`）的参数是 `obj({ pattern: str({ minLength: 1, maxLength: 4096 }), regex, path, filePattern, glob, caseSensitive, contextLines, limit }, { open: true })`。`execute` 在两处读 `args.pattern`：`regex` 为真时的 `RE2JS.compile`，和字面匹配用的 `needle`。`pattern` 没有 `description`。
- `find_files.query` 有描述（字面路径子串）；`web_search` 也用 `query`。
- 工具实参在执行前由 pi-durable 的 `validate()`（`validateToolArguments`，针对工具自身 schema）校验，失败返回 `invalid_arguments`，不进入 `execute`。Codemode 里 `tools.search_text(...)` 的 TypeScript 声明也是由同一份 `inputSchema` 渲染，所以改 schema 即同步改动模型看到的声明与脚本类型。
- `projection.ts` 的 `summarizeToolCall` 对 `find_files` / `search_text` 共用一个分支：`record.pattern ?? record.query ?? record.glob`。

## Goals / Non-Goals

**Goals:**
- `search_text` 第一个参数名是 `query`，位置仍是 schema 的第一项，并带说明。
- 旧名 `pattern` 的调用得到明确的 `query` 缺失错误，而不是静默搜索。
- 工具卡摘要对新调用显示 `query`。

**Non-Goals:**
- 不保留 `pattern` 别名，也不为已保存的旧会话做任何兼容，包括执行与工具卡展示（产品尚无正式用户；用户决定）。
- 不清理或迁移本机已有的会话数据，只去掉代码里的旧会话兼容。
- 不改 `filePattern`、`glob`、`regex` 等其余参数名，不改 `find_files`。
- 不改匹配语义、预算与结果格式，不改 Codemode、gateway 与各端文案。

## Decisions

### 1. 直接改名，由 schema 的必填约束拒绝旧名

把 `pattern` 改为 `query`，保持 `str({ minLength: 1, maxLength: 4096 })` 必填。旧名调用因缺少必填 `query` 在 `validate()` 阶段被拒绝，`execute` 里不加别名分支也不加额外检查，错误由校验层给出，预期文案指出缺少的字段（由任务 1.2 的运行时测试实证）。

- **替代方案：`args.query ?? args.pattern` 兼容。** 会让模型继续写旧名，且 schema 要把 `query` 改成可选再手工校验，必填约束丢失；用户明确不要兼容。放弃。
- **替代方案：保留 `pattern` 并另加 `query` 别名。** 同样丢必填约束，两个同义字段还会让模型更困惑。放弃。
- 因为 `open: true`，未知键本身不会报错，旧名调用靠「缺必填」被拦住。这一点用真实运行时（faux 工具调用）而不是直接调用 `execute` 的测试来钉住，因为直接调用 `execute` 绕过校验。

### 2. 补参数说明，`regex` 的说明跟着改

`query` 增加 `description`（字面文本，`regex: true` 时按 RE2 逐行匹配）；`regex` 的说明由 “Match pattern as RE2…” 改为指向 `query`。说明会随 schema 同时出现在模型的工具声明和 Codemode 的类型声明里，不需要另写提示词；`prompt.ts` 里 `search_text` 的指引没有点名该参数，保持不变（近期刚精简过搜索工具提示词）。

### 3. 工具卡摘要只读 `query`，去掉对 `pattern` 的回退

摘要改为 `record.query ?? record.glob`，不再回退到 `pattern`。旧会话里已保存的 `search_text` 调用在工具卡上只显示路径，不显示搜索文本，完整参数仍在卡片详情的 JSON 里。产品尚无正式用户，不值得为旧会话的展示留一条只服务历史数据的分支。

- **替代方案：保留 `record.query ?? record.pattern ?? record.glob` 作展示回退。** 成本只有一个 `??`，但它只为旧数据服务，与「完全不兼容旧会话」的决定相悖。放弃。

## Risks / Trade-offs

- **[崩溃恢复重放旧调用]** `replay: "safe"` 的旧 `search_text` 调用若在恢复时被重放，会因缺 `query` 得到一条 `invalid_arguments` 错误结果。→ 用户已决定不兼容旧会话；该错误对模型可读，模型会改用新参数名重试，不会造成数据损坏。
- **[旧会话上下文里的示例误导模型]** 会话历史里已有的旧调用可能让模型模仿 `pattern`。→ 每次请求都带新 schema 与说明，且错误信息指明缺少 `query`，一次重试即可恢复；不为此在提示词里加额外说明。
- **[历史 Codemode 脚本]** 会话里已有的脚本若写了 `tools.search_text({ pattern })`，再次运行会失败。→ 脚本是模型在对话里按需写的一次性代码，失败后由模型按新声明重写，不为此保留别名。
