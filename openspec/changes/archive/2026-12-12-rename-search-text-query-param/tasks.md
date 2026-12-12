# Tasks

## 1. `search_text` 参数改名

- [x] 1.1 在 `packages/core/src/agent-file-search.ts` 把 `SearchText` 的第一个参数由 `pattern` 改为 `query`（仍为 `str({ minLength: 1, maxLength: 4096 })` 必填且排在 schema 第一项），给它加说明（字面文本，`regex: true` 时按 RE2 逐行匹配），`regex` 的说明改为指向 `query`，`execute` 里 `RE2JS.compile` 与字面 `needle` 两处改读 `args.query`；同步把 `packages/core/test/agent-file-search.test.ts` 里全部 `SearchText.execute({ pattern: … })` 与 faux 工具调用改成 `query`，运行 `pnpm test packages/core/test/agent-file-search.test.ts` 通过
- [x] 1.2 在同一测试文件补两条用例：① 断言 `SearchText` 的 JSON schema 中 `query` 是必填且是第一个属性、不含 `pattern`；② 经真实运行时用 faux 提供者发出只带 `pattern` 的 `search_text` 工具调用，断言工具结果是指出缺少 `query` 的错误、结果里没有任何匹配内容，随后模型改用 `query` 的调用能搜到证据；运行 `pnpm test packages/core/test/agent-file-search.test.ts` 通过。若 ② 发现缺必填并没有被校验层拦住（直接调用 `execute` 会绕过校验，所以必须走运行时），先回到设计决定 1 重新评估，不要在 `execute` 里悄悄加别名

## 2. 工具卡摘要

- [x] 2.1 在 `packages/core/src/projection.ts` 的 `find_files` / `search_text` 摘要分支把取值顺序改为 `record.query ?? record.glob`（去掉 `pattern` 回退）；在 `packages/core/test/projection.test.ts`（紧邻现有 “shows glob in find_files summaries”）补用例：`summarizeToolCall("search_text", { path: "src", query: "needle" })` 的 `args` 是 `src needle`；运行 `pnpm test packages/core/test/projection.test.ts` 通过

## 3. 整体检查

- [x] 3.1 运行 `pnpm test packages/core` 与 `pnpm build && pnpm check`，确认测试、Biome 与类型检查全部通过且没有新增告警（仓库已有约 34 条 Biome 告警为既有基线）；`rg "pattern" packages/core/src/agent-file-search.ts` 只剩 glob 相关的无关用法，确认没有遗漏的 `args.pattern`

## Workflow follow-up

- 实现并验证后，用 `openspec archive` 归档该变更，使 `agent-file-search` 的「内容搜索工具」要求合入主 spec。
- 工具参数是模型可见接口，下个版本的发布说明（`docs/releases/vX.Y.Z.md`）里补一句 `search_text` 的 `pattern` 改名为 `query`。
