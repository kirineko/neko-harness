# 历史检索扩展实施清单

## 1. 条目归类

- [x] 1.1 扩展历史归类：新增 `plan` 角色，把非空修改意见和已回答提问纳入用户角色并标明来源；`userInput()` 保持不变，回归分叉回填与排队撤回测试。
- [x] 1.2 覆盖默认角色、跳过与取消的提问、无意见的决定、缺详情的旧记录、分叉边界和子代理隔离，确认任何角色都不返回批准指令文本。

## 2. 工具参数与浏览

- [x] 2.1 `query` 改为可选并按角色校验，实现浏览摘录；测试多页、扫描预算、4000 字符上限、接近长度上限的提问与计划、续查边界推进和 Codemode 脚本调用。
- [x] 2.2 更新工具描述与 `search_history` 提示规则，说明浏览用法和计划结果只是历史事实；更新 docs/dev/tools.md。

## 3. 验收

- [x] 3.1 用两次压缩并重启的 SQLite 会话验证浏览、计划续读和提问答复检索，运行 pnpm check、TMPDIR=/tmp pnpm test packages/core、openspec validate extend-session-history --strict 与 git diff --check。
