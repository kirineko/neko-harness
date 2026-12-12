# Tasks

## 1. 同步 delta 到主 spec

按 design.md 决定 4 用一次性脚本读取 `specs/<capability>/spec.md`：替换 MODIFIED 块，并把 ADDED 块插到原要求之后。

- [x] 1.1 `cli-interface`：应用 delta（1 条 MODIFIED、1 条 ADDED），验证 `openspec validate cli-interface --type spec --strict` 通过
- [x] 1.2 `desktop-app`：应用 delta（2 条 MODIFIED、4 条 ADDED），验证 `openspec validate desktop-app --type spec --strict` 通过
- [x] 1.3 `mcp-servers`：应用 delta（2 条 MODIFIED、2 条 ADDED），验证 `openspec validate mcp-servers --type spec --strict` 通过
- [x] 1.4 `terminal-ui`：应用 delta（1 条 MODIFIED、2 条 ADDED），验证 `openspec validate terminal-ui --type spec --strict` 通过
- [x] 1.5 `web-ui`：应用 delta（3 条 MODIFIED、4 条 ADDED），并按 design.md 补全 Purpose（不少于 50 字符），验证 `openspec validate web-ui --type spec --strict` 通过

## 2. 无损核对

- [x] 2.1 对 5 个 spec 各跑一次脚本：同步前后的场景名集合，同步后等于同步前加上 delta 新增的场景；对 9 条被拆分的要求，保留部分与新增部分按原文顺序拼起来与原描述一致（design.md 决定 2 的三类改动除外）。验证脚本输出无差异
- [x] 2.2 用 `git diff` 检查 5 个 spec 的改动：只有 9 条被拆分的要求、13 条新增要求与 `web-ui` 的 Purpose，新要求都紧跟原要求

## 3. 最终校验

- [x] 3.1 验证 `openspec validate --specs --strict` 41 项全部通过，没有任何警告
- [x] 3.2 验证 `openspec validate split-long-spec-requirements --strict` 通过

## Workflow follow-up

- 用 `openspec archive split-long-spec-requirements --skip-specs` 归档（delta 已按任务 1 同步，避免重复应用 ADDED）。
- 本变更之外的未提交改动（上一个 Web 侧栏变更）与本变更都不要自动提交，由用户决定。
