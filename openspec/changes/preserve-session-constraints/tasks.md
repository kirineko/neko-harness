# 会话要求实施清单

## 1. 启用判断

- [ ] 1.1 用评测确认恢复块启用后仍有要求丢失或误用的样本，记录样本；没有则关闭本变更，不做下列任务。
- [ ] 1.2 启用时按当时主规格补写 `codemode`、`prompt-context`、`session-fork` 的修改。

## 2. 实现

- [ ] 2.1 增加可回溯要求文档与主会话工具，测试引文定位与空白归一、多处匹配取最早、撤销时序、上限、回执重放、分叉和子 agent 隔离。
- [ ] 2.2 写入恢复块和子 agent 任务，测试来源未压缩时不重复、压缩后撤销不改写恢复块且委派不带、下次压缩移除、连续压缩与续接。

## 3. 验收

- [ ] 3.1 复跑评测对比记录前后的样本，更新 docs/dev/tools.md，运行 pnpm check、TMPDIR=/tmp pnpm test、openspec validate preserve-session-constraints --strict 与 git diff --check。
