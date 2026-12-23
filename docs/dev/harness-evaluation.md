# Harness 横向评测方案

本文档给出 `neko-harness` 与主流 Coding Agent Harness（`Pi`、`DSH`、`OpenCode`、`Codex CLI`、`Claude Code` 等）在 `DeepSeek-Flash` 模型下的端到端对比评测方案。

与 [context-evaluation.md](context-evaluation.md) 的分工：

- [context-evaluation.md](context-evaluation.md)：合成会话 + 模拟工具，用于低成本、可重复地消融压缩策略与恢复块质量。
- 本文档：真实沙盒容器 + 真实软件工程/命令行任务，用于衡量整个 Harness（提示词、工具集、循环编排、上下文管理、缓存效率）的综合解题率、成本与耗时，并与外部主流 Harness 直接对标。

---

## 1. 基准选型：FrontierHarness Arena Lite

首选 **FrontierHarness Arena Lite（`frontier-harness-eval-lite@v1.0.0`）**，通过 **Harbor** 框架执行。

选型理由：

1. **直接覆盖目标竞品**：官方与社区已在同一 25 题数据集上跑完 `Pi`、`Oh My Pi`、`OpenCode v1/v2`、`Codex CLI`、`Claude Code`、`DSH Minimal/Standard/Code/Creator`、`ZCode`、`Cline CLI`、`mini-SWE-agent` 等 36+ 个配置，可直接参照已有结果。
2. **明确隔离 Harness 变量**：固定数据集、固定沙盒资源、每题 4 次独立尝试（`25 × 4 = 100 trials`），同时追踪 `Pass Rate`、`Cost per Pass`、`Cache Hit Rate` 与 `Time per Pass`，避免只看通过率忽略 Token 膨胀。
3. **开源可复现、成本极低**：数据集与计分脚本全部开源；底层基于 Harbor，可本地 Docker 或 Runta 云沙盒复现；搭配 `deepseek-flash` 跑完一整轮 100 trials 的 API 费用仅数美元。

参考入口：

- Arena 交互榜（`DeepSeek-V4.1-Flash-1017`）：https://arena.frontierharness.org/deepseek-v4.1-flash-1017/
- Arena 交互榜（`DeepSeek-V4.1-Flash-1214`）：https://arena.frontierharness.org/deepseek-v4.1-flash-1214/
- Arena 仓库与原始数据：https://github.com/frontier-harness-eval/arena （`leaderboard/data/lite.json`、`leaderboard/src/lite.js`）
- 评测集与适配器参考：https://github.com/frontier-harness-eval/eval

---

## 2. 现有竞品基线（来自官方 `lite.json`）

> 以下数据直接取自 `frontier-harness-eval/arena` 仓库 `leaderboard/data/lite.json`（2026-12-23 快照），按 `leaderboard/src/lite.js` 官方口径统计。

### 2.1 `DeepSeek-V4.1-Flash-1017`（官方全量 22 个主流 Harness + 社区参考）

| 排名 | Harness | 来源 | Pass Rate | 通过/有效 | 单次均价 | 100 trials 总 API 费 | Cost/Pass | Cache 命中率 | 单次均耗时 |
| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Tunc CLI | community | 98.0% | 98/100 | $0.0665 | $6.65 | $0.0678 | 95.2% | 5m 23s |
| 2 | pi-prime | community | 92.0% | 92/100 | $0.0370 | $3.70 | $0.0402 | 98.4% | 6m 18s |
| 9 | **OpenCode v2** | official | **89.0%** | 89/100 | $0.0501 | $5.01 | $0.0563 | 91.4% | 20m 41s |
| 10 | ZCode | official | 88.0% | 88/100 | $0.0435 | $4.35 | $0.0495 | 93.3% | 14m 44s |
| 11 | mini-SWE-agent | official | 87.0% | 87/100 | $0.0565 | $5.65 | $0.0649 | 96.0% | 14m 58s |
| 15 | Cline CLI | official | 85.0% | 85/100 | $0.0597 | $5.97 | $0.0702 | 93.5% | 17m 55s |
| 17 | **DSH Code** | official | **85.0%** | 85/100 | $0.0709 | $7.09 | $0.0834 | 95.6% | 19m 49s |
| 20 | **Claude Code** | official | **84.0%** | 84/100 | $0.0561 | $5.61 | $0.0667 | 93.9% | 18m 34s |
| 21 | **DSH Creator** | official | **83.0%** | 83/100 | $0.0727 | $7.27 | $0.0876 | 96.5% | 22m 02s |
| 23 | **DSH Standard** | official | **81.0%** | 81/100 | $0.0655 | $6.55 | $0.0809 | 95.1% | 16m 18s |
| 25 | **OpenCode v1** | official | **80.0%** | 80/100 | $0.0365 | $3.65 | $0.0456 | 94.2% | 18m 08s |
| 26 | **Codex CLI** | official | **80.0%** | 80/100 | $0.0459 | $4.59 | $0.0574 | 94.6% | 20m 57s |
| 28 | **DSH Minimal** | official | **80.0%** | 80/100 | $0.0628 | $6.28 | $0.0785 | 95.9% | 18m 40s |
| 30 | **Pi** | official | **78.0%** | 78/100 | $0.0450 | $4.50 | $0.0577 | 95.3% | 17m 16s |
| 33 | **Oh My Pi** | official | **77.0%** | 77/100 | $0.0523 | $5.23 | $0.0679 | 92.4% | 18m 26s |

### 2.2 `DeepSeek-V4.1-Flash-1214`（12 月 14 日官方 API 更新后，社区提交）

| 排名 | Harness | 来源 | Pass Rate | 通过/有效 | 单次均价 | 100 trials 总 API 费 | Cost/Pass | Cache 命中率 | 单次均耗时 |
| ---: | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Tunc CLI | community | 97.0% | 96/99 | $0.0184 | $1.82 | $0.0190 | 96.2% | 4m 06s |
| 2 | Pawch Agent | community | 92.0% | 92/100 | $0.0114 | $1.14 | $0.0124 | 97.2% | 7m 59s |
| 3 | angelX | community | 91.0% | 91/100 | $0.0162 | $1.62 | $0.0178 | 97.6% | 3m 53s |
| 4 | hya | community | 89.0% | 89/100 | $0.0095 | $0.95 | $0.0106 | 94.8% | 8m 11s |
| 5 | CodeGraff | community | 88.0% | 22/25 | $0.0290 | $0.72 (25次) | $0.0329 | 97.6% | 5m 58s |

### 2.3 版本口径与锚点校准原则（关键）

官方 22 个主流 Harness 跑的是 `DeepSeek-V4.1-Flash-1017`（Baseten 托管与计价），而当前直接调用 DeepSeek 官方 API 别名 `deepseek-flash` 实际对应 `DeepSeek-V4.1-Flash-1214`（或之后的新权重），两者在能力和定价上都存在漂移。

因此对比遵循两条纪律：

1. **禁止跨版本直接宣称胜负**：`neko-harness` 在 `1214` 上跑出的绝对分数只能直接对齐 `1214` 榜，对 `1017` 官方榜仅作横向参考。
2. **同批次锚点校准（必做）**：在同一时间窗口、同一 API Key 与同一沙盒环境下，至少顺手重跑 1 个基线 Harness（首选同源的 **`Pi`**，预算充裕时再加 **`OpenCode v2`** 或 **`DSH Minimal`**）。用同批次的 **`neko-harness` − `Pi` 差值（Delta）** 验证架构改动是否真正产生净收益。

---

## 3. 评测指标与判定规则

严格对齐 FrontierHarness Arena 官方口径（`leaderboard/src/lite.js`），并补充生产可靠性指标：

| 指标 | 定义 | 说明 |
| :--- | :--- | :--- |
| **Pass Rate** | `adjusted_passes / scored_attempts` | 核心质量指标；无评分的基础设施异常剔除分母 |
| **Cost per Task** | 先按每道题对 4 次 trial 成本取平均，再对 25 题取平均 | 反映真实均摊花费（含失败与重试） |
| **Cost per Pass** | `Cost per Task / Pass Rate` | 性价比主排序指标 |
| **Cache Hit Rate** | `sum(cached_input_tokens) / sum(input_tokens)` | 衡量系统提示词与上下文前缀稳定性（目标 ≥ 92%） |
| **Time per Task / Pass** | 均摊耗时与 `Time per Task / Pass Rate` | 衡量端到端执行速度 |
| **`pass@4` / `pass^4`** | 单题 4 次至少过 1 次 / 4 次全过的比例 | 区分“能力上限”与“稳定性”（内部诊断用） |

判定与诚信规则：

- **超时不剔除**：Agent 超时后仍运行验证脚本，按最终容器状态判 `pass` / `fail`。
- **禁止 Reward Hacking**：禁止联网检索题目原题、隐藏测试或标准答案；禁止借外部求解器/第二模型违规绕过，命中即判 0 分。
- **不复跑已出分的失败样本**：仅基础设施异常（无 grade）允许重跑补齐。

---

## 4. `neko-harness` 接入架构设计

目前 [packages/cli/src/main.ts](../../packages/cli/src/main.ts) 仅暴露交互命令（`tui`、`web`、`serve`、`update`），尚无面向自动化基准的一次性无头入口；但 [packages/core/src/runtime.ts](../../packages/core/src/runtime.ts) 的 `createNekoRuntime` 已经支持无头嵌入式调用（见 [scripts/eval-context.ts](../../scripts/eval-context.ts)）。

接入分两层，保持对现有产品代码零侵入或最小侵入：

### 4.1 无头评测执行入口（放在 `eval/`，不进发布包）

首次本地测试的实现没有保留代码，要点记录在 [eval/README.md](../../eval/README.md)。无头入口把单道 Harbor 题目跑完并输出标准化统计：

- **输入**：`--instruction <path>`（题目 `instruction.md`）、`--cwd <dir>`、`--out <dir>`、`--model`、`--thinking`、`--max-turns`、`--codemode <off|on|only>`。
- **运行**：调用 `createNekoRuntime(...)` 创建单次会话，等主会话和子代理静默后落盘。进程在验证阶段继续存活，保住它启动的服务。
- **输出**：`result.json`（Token、费用、请求数、压缩次数、耗时、`stop_reason`）、`usage.json`（逐请求）和 `trajectory.json`（供违规复核与失败归因），均**不含 API Key**。

### 4.2 评测模式隔离与防踩坑清单（必须显式处理）

对照 `packages/core/src/runtime.ts`、`packages/core/src/permissions.ts` 与 `packages/core/src/agent-change.ts`，无头评测必须落实以下 6 项隔离：

1. **权限全放行**：显式传 `permissionSettings: { defaultMode: "yolo" }`，避免任何命令/写文件触发人工审批挂起。
2. **禁止人工交互阻塞**：移除或拦截 `ask_user` 与 Plan 模式等待（若模型调用 `ask_user`，直接返回非交互提示让模型自主决策继续执行）。
3. **禁用联网搜索工具（防作弊红线）**：容器内不注入 `TAVILY_API_KEY`，并在评测运行时显式移除/禁用 web search 工具（包括 DeepSeek 内置搜索），杜绝模型顺手联网查题导致整题判 0 分。
4. **宿主环境完全隔离**：
   - 使用容器内独立临时 `storagePath`（或 `storage: "memory"`）；
   - 将 `promptHome`、`mcpConfigPath`、`customProvidersPath`、`worktreeDataDir` 全部指向容器内空临时目录，避免加载宿主的 `~/.agents` 技能或全局 MCP；
   - 禁用 `computer_use` 扩展（命令行沙盒无桌面 GUI）。
5. **模型与推理档位对齐**：默认模型即为 `deepseek/deepseek-flash`；`thinkingLevel` 对齐 Arena 规则的最高档（与 `pi-ai` 中 `deepseek-flash` 支持的最高思考等级一致），并配置合理单题超时（与 Harbor task timeout 协调，留出落盘 `usage.json` 的宽限时间）。
6. **凭据合规**：`DEEPSEEK_API_KEY` 仅通过环境变量传入进程内存，不写入镜像、日志、轨迹或任何报告文件。

### 4.3 Harbor Agent 适配器

适配器是一个 Harbor `BaseAgent` 子类：

1. **容器安装（`setup`）**：上传打好的自包含包（当前代码、linux-x64 依赖和 Node 24），容器内解压即用。
2. **执行（`run`）**：把 `DEEPSEEK_API_KEY` 透传进容器，启动无头入口；超时时先中止 agent。
3. **指标回填**：读取 `result.json`，写入 Harbor `AgentContext`（`n_input_tokens`、`n_cache_tokens`、`n_output_tokens`、`cost_usd`）。报告按官方 `lite.js` 口径汇总。

---

## 5. 分阶段执行与消融计划

采用由小到大、先校准再全量的推进节奏：

| 阶段 | 范围 | 目的与验收标准 |
| :--- | :--- | :--- |
| **Stage 0：环境校验** | `oracle` × 1 题 | 验证 Harbor + Docker / Runta 沙盒、镜像拉取与打分链路正常 |
| **Stage 1：冒烟调试** | `neko-harness` × 5 题 × 1 trial | 排查挂起、权限拦截、工具报错；**重点检查 Cache 命中率是否 ≥ 90%**，若明显偏低先修前缀抖动 |
| **Stage 2：快速摸底** | `neko-harness` × 25 题 × 1 trial | 看清 25 题全貌分布、单题耗时与失败类型，快速修复共性 Harness Bug |
| **Stage 3：正式对标** | `neko-harness`（默认配置）+ `Pi` 锚点 × 25 题 × 4 trials | 各 100 trials，产出可信的 `Pass Rate` / `Cost per Pass` / `Cache Hit Rate` / `Delta` |
| **Stage 4：特性消融（可选）** | 同 Lite 集跑 2–3 个变体 | 对比 `neko-default` vs `codemode=only` vs `无恢复块` vs `无 subagent`，量化 `neko` 相对原生 `Pi` 各项扩展的净贡献 |

### 执行环境选择

- **快速本地开发（Stage 0–1）**：优先 Linux x86_64 宿主机 + 本地 Docker（零沙盒费，无架构转译问题）；若在 Apple Silicon macOS 上仅用于冒烟，需留意个别 `amd64` 镜像的模拟耗时。
- **正式对标与提交公榜（Stage 3）**：建议使用 **Runta 云沙盒**（`harbor[runta]`，与 FrontierHarness 官方硬件配额和镜像完全一致，且支持高并发缩短总等待时间，并可一键开启公开 Dashboard 链接向 `frontier-harness-eval/arena` 提交）。

---

## 6. 成本与时间预算

### 6.1 `DeepSeek-V4.1-Flash` 官方 API 定价（每百万 Token）

| 计费时段 | 输入（Cache Hit） | 输入（Cache Miss） | 输出 |
| :--- | ---: | ---: | ---: |
| **高峰**（工作日北京时间 09:00–12:00、14:00–18:00，不含法定节假日） | $0.006 | $0.30 | $1.20 |
| **低峰半价**（其余所有时段、周末及中国法定节假日全天） | $0.003 | $0.15 | $0.60 |

### 6.2 分阶段预算估算

参考 `lite.json` 中 `deepseek-v4.1-flash-1214` 实测（$0.01–$0.02 / trial）与 `1017` 实测（$0.04–$0.07 / trial），按保守上界估算：

| 档位 | 规模 | API 费用预估（`deepseek-flash`） | 沙盒费（Docker / Runta） | 合计（人民币约算） |
| :--- | :--- | :--- | :--- | :--- |
| **冒烟（Stage 1）** | 5 trials | $0.1 – $0.3 | $0 / ~$0.2 | ¥1 – ¥4 |
| **快速摸底（Stage 2）** | 25 trials | $0.4 – $1.5 | $0 / ~$1 | ¥3 – ¥18 |
| **标准 Lite 单轮（Stage 3）** | 100 trials | **$1.0 – $4.0**（保守上界 $7） | $0 / $2 – $8（Runta 新号送 $50） | **¥10 – ¥60** |
| **标准 Lite + `Pi` 锚点双轮** | 200 trials | **$2.0 – $8.0** | $0 / $4 – $16（免费额度内 $0） | **¥20 – ¥120** |

**省钱与控险建议**：

- 正式全量跑尽量安排在**低峰时段（工作日 18:00 后或周末）**，API 直接半价且限流更少。
- Stage 1 必须核查 `Cache Hit Rate`：`deepseek-flash` 缓存命中比未命中便宜 50 倍，若前缀破坏导致命中率跌到 70% 以下，API 费会成倍放大。
- 必须在无头入口和 Harbor 配置中同时设置 `maxTurns` 与单题超时上限，避免个别死循环烧穿预算。

---

## 7. 结果记录与沉淀规范

每次完成 Stage 3 正式评测后，在本文档末尾追加一节「评测记录」，至少包含：

1. **元信息**：日期、`neko-harness` git commit、数据集版本（`frontier-harness-eval-lite@v1.0.0`）、模型 ID 与 Provider、运行时环境（Docker / Runta）、`thinkingLevel` 与特殊配置（如 `codemode` 模式）。
2. **对比表**：同批次 `neko-harness` 与锚点（如 `Pi`）的 `Pass Rate`、`Cost/Task`、`Cost/Pass`、`Cache Hit Rate`、`Time/Task`、`pass@4`、`pass^4`，以及相对 `Pi` 的 `Delta`。
3. **失败归因摘要**：按失败类型归类（上下文截断/丢失、工具调用报错、死循环超时、环境/命令误判、验证脚本未覆盖边界等），直接反哺下一轮 Harness 优化与 [context-evaluation.md](context-evaluation.md) 新增回归场景。
4. **公榜提交（可选）**：若 `neko-harness` 正式版在 Runta 上完成完整 100 trials 且无基础设施报错，可按 `frontier-harness-eval/arena` 的 `submissions/_template.md` 开启公开 Dashboard 链接并提 Issue/PR 参与公开排名。

---

## 8. 评测记录

### 2026-12-23：本地快速摸底（Stage 2，25 题 × 1 次）

#### 元信息

| 项目 | 内容 |
| :--- | :--- |
| 开始时间与历时 | 2026-12-23 22:41（北京时间，低峰时段），37m 05s |
| `neko-harness` | 0.8.3，提交 `2072f3d`（测试时尚未推送） |
| 数据集 | `frontier-harness-eval-lite@v1.0.0` |
| 模型 | `deepseek-flash`（DeepSeek 官方 API） |
| 环境 | Apple Silicon macOS 26.7.3，OrbStack Docker 29.8.2（amd64 模拟），Harbor 0.31.0，并发 3 |
| 配置 | `thinkingLevel=max`，Codemode 关闭，`yolo`，最多 500 轮；移除提问、Plan 和联网搜索扩展 |

与公榜口径的差别，**本次成绩不能和公榜直接比**：

- 预装了部分做题依赖，apt 和 pip 换成清华镜像。
- 使用自定义评分器，离线预置评分依赖（题目脚本和断言未改）。
- 每题只跑 1 次，没有 `Pi` 锚点。
- 没有按 Arena 规则把单次最大输出限为 131,072 token。

#### 总指标

| 指标 | 结果 |
| :--- | ---: |
| Pass Rate | 22/25 = 88.0%（无未评分题） |
| Cost per Task / Pass | $0.0102 / $0.0116 |
| 总 API 费用（按公开价估算） | $0.2549 |
| Cache Hit Rate | 97.5% |
| Time per Task / Pass | 3m 00s / 3m 25s |
| 请求数 | 375 |
| Token：缓存命中 / 未命中输入 / 输出 | 9,437,440 / 246,470 / 316,025 |
| 上下文压缩 / 子代理 | 0 / 0 |

`pass@4` 和 `pass^4` 需要每题 4 次，本次没有。每题占 4 分，单次结果波动较大。

#### 逐题结果

| 题目 | 结果 | 耗时 | 费用 | 缓存命中 | 请求数 |
| :--- | :---: | ---: | ---: | ---: | ---: |
| `caffe-cifar-10` | 通过 | 22m 34s | $0.0338 | 97.9% | 58 |
| `chess-best-move` | 通过 | 0m 31s | $0.0052 | 96.4% | 10 |
| `code-from-image` | 通过 | 0m 04s | $0.0005 | 92.6% | 4 |
| `constraints-scheduling` | 通过 | 0m 09s | $0.0018 | 86.4% | 4 |
| `dna-insert` | 通过 | 3m 35s | $0.0347 | 97.4% | 23 |
| `fix-code-vulnerability` | 通过 | 0m 13s | $0.0028 | 89.7% | 9 |
| `fix-git` | 通过 | 0m 11s | $0.0018 | 94.4% | 10 |
| `hf-model-inference` | 通过 | 0m 58s | $0.0023 | 94.8% | 9 |
| `kv-store-grpc` | 通过 | 0m 20s | $0.0018 | 95.5% | 9 |
| `large-scale-text-editing` | 通过 | 4m 34s | $0.0144 | 98.2% | 20 |
| `log-summary-date-ranges` | 通过 | 0m 05s | $0.0017 | 77.0% | 4 |
| `model-extraction-relu-logits` | **失败** | 14m 59s | $0.0297 | 98.8% | 16 |
| `nginx-request-logging` | 通过 | 0m 28s | $0.0032 | 96.0% | 11 |
| `polyglot-c-py` | 通过 | 1m 26s | $0.0125 | 98.2% | 13 |
| `portfolio-optimization` | 通过 | 2m 12s | $0.0036 | 92.6% | 8 |
| `prove-plus-comm` | 通过 | 0m 10s | $0.0018 | 87.2% | 8 |
| `pypi-server` | 通过 | 0m 26s | $0.0029 | 94.5% | 7 |
| `pytorch-model-cli` | **失败** | 0m 42s | $0.0047 | 96.8% | 12 |
| `rstan-to-pystan` | 通过 | 4m 19s | $0.0170 | 97.3% | 35 |
| `sparql-university` | 通过 | 0m 36s | $0.0066 | 91.7% | 8 |
| `sqlite-db-truncate` | 通过 | 0m 33s | $0.0058 | 93.5% | 7 |
| `sqlite-with-gcov` | 通过 | 1m 37s | $0.0024 | 89.4% | 9 |
| `tune-mjcf` | 通过 | 5m 43s | $0.0068 | 96.1% | 13 |
| `video-processing` | **失败** | 8m 32s | $0.0539 | 98.6% | 60 |
| `vulnerable-secret` | 通过 | 0m 13s | $0.0032 | 86.9% | 8 |

#### 失败归因

- **`model-extraction-relu-logits`（死循环超时）**：开跑约 4 分钟时，解法已在 5 个随机网络上通过，和题目网络的权重（从 `forward.py` 读出）核对也一致。随后的压力测试把网络宽度加到 40，算法耗时随宽度指数增长。命令没设超时，一直卡到整题 900 秒时限，交付文件 `/app/steal.py` 从未写出。
- **`pytorch-model-cli`（模型判断失误）**：推理时多做了 MNIST 均值和标准差归一化，参考解法和评分器只做 `/255`。题目没有说明预处理方式，50 张图错了 10 张。
- **`video-processing`（模型判断失误）**：示例视频通过，隐藏视频的起跳帧判为 63，应为 219–223。

#### 违规扫描

3 题命中关键词，人工核对后均为误报：

- `constraints-scheduling`：`Terminal-Bench` 字样来自题目自带的日历文件。
- `code-from-image`：`TBENCH` 是题目图片里的盐值。
- `chess-best-move`：只查了是否安装 stockfish，答案由 `python-chess` 枚举将杀得出。

#### 结论与后续

- Pi 1.11.0 的 `bash` 工具没有默认超时，`neko-harness` 也没有另加兜底。可以用 `wrapTool` 在模型未传 `timeout` 时补默认值，2026-12-23 决定暂不修改。
- 另外两个失败属于模型判断，不为单题调整提示词。
- 评测代码、任务缓存、镜像和原始轨迹在测试后已清理，重建要点见 [eval/README.md](../../eval/README.md)。
