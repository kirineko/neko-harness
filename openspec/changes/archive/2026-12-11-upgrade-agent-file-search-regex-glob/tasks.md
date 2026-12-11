# Tasks

## 1. 依赖与 glob 匹配器

- [x] 1.1 在根 `package.json` 与 `packages/core/package.json` 精确加入 `re2js@2.10.0`、`minimatch@11.0.12` 并刷新 lockfile；运行 `pnpm install --frozen-lockfile`，确认当前 Node 下类型与运行时入口可加载。
- [x] 1.2 在 `agent-file-search.ts` 实现共享 glob 构造与复杂度校验（`dot`、basename/相对锚定、`./`、Windows 分隔符、brace、长度/展开/globstar 限制）；在 `agent-file-search.test.ts` 覆盖这些语义、互斥前错误及超复杂度拒绝，运行该测试文件通过。

## 2. `find_files` 接入 glob

- [x] 2.1 为 `find_files` 增加可选 `glob` 并保持 `query` 字面子串兼容，互斥组合在枚举前失败；测试 `*.ts`、`src/**/*.ts`、`./src/*.{ts,tsx}`、隐藏文件、中文/空格、忽略规则、结果限制与 `complete`，运行 `pnpm test packages/core/test/agent-file-search.test.ts` 通过。
- [x] 2.2 更新 `find_files` 工具描述以说明 glob 与旧 `query` 的边界；用模拟模型验证只提供旧参数和只提供 `glob` 的调用均不经过 bash，相关测试通过。

## 3. `search_text` 接入 RE2 与 glob

- [x] 3.1 为 `search_text` 增加 `regex`，在枚举前编译一次 RE2 并逐行 `test()`，保留默认字面路径和大小写选项；测试 alternation、字符类、行锚点、大小写、CRLF、非法/不支持语法、典型 ReDoS 输入及不修改文件，运行 `pnpm test packages/core/test/agent-file-search.test.ts` 通过。
- [x] 3.2 为 `search_text` 增加 `glob` 并保持 `filePattern` 兼容，复用共享匹配器且互斥组合在扫描前失败；测试只读取匹配文件、无匹配/截断/读取失败的 `complete` 与 `skipped`、上下文行、输出预算和取消，相关测试通过。
- [x] 3.3 更新 `search_text` 工具描述以说明 RE2 逐行方言、glob 和旧参数边界；测试未启用 `regex` 时特殊字符仍按字面处理，且非法正则不产生部分结果，相关测试通过。

## 4. 提示与端到端闭环

- [x] 4.1 更新 `packages/core/src/prompt/prompt.ts` 中两个工具的检索指引，运行 prompt 相关测试，确认主 agent、plan 与 explore 的工具名称和只读语义不变。
- [x] 4.2 扩展 `agent-file-search.test.ts` 的真实运行时闭环：模型通过 `find_files(glob) -> search_text(regex, glob) -> read` 找到证据，断言没有 bash 调用且文件未修改；同时验证旧 `query` / `filePattern` 调用可继续重放。
- [x] 4.3 实现完成后将 `docs/ROADMAP.md` 第 5 项的两个检查框标记完成，核对描述与实际支持的 RE2/glob 边界一致；同步检查本变更 delta spec 无遗漏。

## 5. 集成与分发验证

- [x] 5.1 依次运行 `pnpm build`、`pnpm check` 和完整 `pnpm test`，全部通过；检查没有意外生成物或协议版本变化。
- [x] 5.2 运行 `pnpm build:release`、`pnpm test:package` 与桌面 runtime staging 相关测试，确认干净 npm 安装和桌面内置 runtime 均能加载 `re2js` 与 `minimatch` 的实际 JavaScript 入口。
