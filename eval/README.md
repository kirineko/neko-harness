# Harness 端到端评测：实现记录

2026-12-23 首次本地测试用过的评测代码没有提交到 git，测试后已删除。本文保留实现要点，供需要时重建。指标定义、基线和测试结果见 [docs/dev/harness-evaluation.md](../docs/dev/harness-evaluation.md)。

## 依赖与数据

- Harbor：`uv tool install "harbor[runta]"`，验证过的版本是 0.31.0。
- 题目：`harbor download frontier-harness-eval/frontier-harness-eval-lite@v1.0.0 -o <目录>`。Harbor Hub 连接不稳定，需要循环重试。题目含答案和验证脚本，不能入库。
- 镜像：25 个 `alexgshaw/<题目>:<标签>`，标签见各题 `task.toml` 的 `docker_image`。用 `--platform linux/amd64` 拉取，多数没有 arm64 版本。
- 运行命令（`PYTHONPATH=eval`、`DOCKER_DEFAULT_PLATFORM=linux/amd64`）：

```bash
harbor run -p <题目目录> -e docker -a neko_agent:NekoAgent -m deepseek/deepseek-flash \
  --verifier neko_verifier:OfflineUvVerifier -k 1 -n 3 -o eval/jobs --job-name <名称>
```

- `caffe-cifar-10` 和 `rstan-to-pystan` 各限 8 GB，并发 3 在 48 GB 内存的机器上可以跑完。

## 组成

| 原文件 | 作用 |
| --- | --- |
| `run-lite.sh`、`run-full.sh` | 入口：预下载、构建镜像、打包、联网检查、启动 Harbor；每题 1 次或 4 次 |
| `run.ts` | 终端进度条，结束后写报告 |
| `run-task.ts` | 容器内的无头入口 |
| `build-payload.ts` | 把无头入口、linux-x64 依赖和 Node 打成一个包 |
| `neko_agent.py` | Harbor agent 适配器 |
| `neko_verifier.py` | 评分前传入预下载的依赖，切换 apt 镜像 |
| `prefetch-verifier.ts` | 预下载评分用的 `uv`、Python、wheel 和 MNIST |
| `prebuild-images.ts` | 构建预装依赖的题目镜像 |
| `preflight.mjs` | 在题目容器里检查外网访问 |
| `report.ts` | 按 Arena `lite.js` 口径汇总，扫描可疑命令，生成报告 |

## 无头运行

- 用 `createNekoRuntime`，`storage: "sqlite"`，存储、凭据、`promptHome`、worktree 目录都指向临时目录，不读取宿主的技能、MCP 和凭据。
- 权限 `yolo`，思考档位 `max`，单次运行最多 500 个工具轮次。
- 移除 `neko-questions`、`neko-plan`、`neko-web-search` 扩展。
- 包一层 provider 统计全部请求（含子代理、压缩、命名），结束后拒绝新请求。
- 主会话、子代理和排队输入都静默 10 秒才算完成；还有后台任务时最多再等 5 分钟。
- 输出 `result.json`（先写临时文件再改名）、`usage.json`（逐请求）和 `trajectory.json`。
- 读取 `DEEPSEEK_API_KEY` 后从 `process.env` 删除，避免模型执行的命令继承；写盘前替换掉输出里的 Key。
- 完成后进程继续存活，保住它启动的服务供验证脚本访问。
- 超时时适配器发 `SIGTERM`，先停下 agent 再评分。

## 打包

- rolldown 打包无头入口，条件名带 `neko-source`，根清单里的依赖保持外部引用。
- 在产物目录执行 `npm install --omit=dev --os=linux --cpu=x64 --libc=glibc`。
- Node linux-x64 包校验 SHA-256 后放入。
- 提交号写进产物；`packages` 或根 `package.json` 有改动时加 `+dirty`。续跑时提交号不同就拒绝，避免混版本。

## 评分依赖预下载

- 22 道题的评分脚本会从 astral.sh 装 `uv 0.9.5`，再用 `uvx -p 3.13` 拉 Python 和测试包。预下载这三样（约 500 MB），agent 结束后传进容器，设置 `UV_OFFLINE=1`、`UV_FIND_LINKS`、`UV_DOWNLOAD_URL`。
- wheel 要在题目同款容器里用 `pip download` 解析，保证平台和 Python 版本一致。
- `pytorch-model-cli` 的测试现场下载 MNIST 且没有超时（经代理实测只有 1 KB/s），也要预下载到它的 `./data`。
- 题目脚本和断言不改。间接依赖的版本固定在下载当天。

## 预装镜像

在题目镜像上构建 `neko-eval/<题目>:prebuilt`，并生成只改了 `docker_image` 的题目副本。25 个镜像首次构建约 3 分钟。

- 所有题：apt 和 pip 默认源换成清华镜像。
- 直接预装（装它不是考核内容）：`pytorch-model-cli`（torch 2.7.1、numpy 2.3.1、pillow、build-essential）、`chess-best-move`（numpy、python-chess）、`dna-insert`（emboss、primer3）、`pypi-server`（build、twine）、`sqlite-with-gcov`（gcc、make、tclsh、jimsh）、`rstan-to-pystan`（build-essential）。
- 只下载不安装（题目要求 agent 自己装）：`nginx-request-logging`（nginx）、`kv-store-grpc`（grpcio 1.73.0）、`caffe-cifar-10`（编译依赖）、`rstan-to-pystan`（PyStan 3.10.0 等）。下载 apt 包前要删掉 `/etc/apt/apt.conf.d/docker-clean`，否则缓存会被清掉。
- 不装 stockfish：用象棋引擎按 Arena 规则记 0 分。

预装镜像改变了做题环境，成绩不能和公榜直接比。

## 网络

本机需要代理时保持开启，OrbStack 会让容器跟随系统代理。运行时需要访问 DeepSeek API、清华镜像、PyPI（3 道用 `pip` 评分的题）和 huggingface.co（`hf-model-inference`）。开跑前在题目容器里检查一遍，验证脚本联网失败会被记成假的 0 分。

## 报告与违规扫描

- 评分脚本装依赖失败、测试没执行时，Harbor 仍记 0 分；按 `ungraded` 处理，不计入分母。
- 只扫描模型发出的工具调用，匹配象棋引擎、查题解和调用其他模型接口。命中只表示需要人工复核。
- `terminal-?bench|tbench` 这类匹配会命中题目自带内容，首次测试的 3 条命中都是误报。

## 踩过的坑

- 用 `setsid nohup … &` 启动 agent 时，不能让整条 `&&` 链进后台，否则 `$!` 是子 shell，`SIGTERM` 到不了 agent。
- macOS 打包要设 `COPYFILE_DISABLE=1`，否则容器里解压会刷扩展属性警告。
- Apple Silicon 上经 amd64 模拟运行，耗时不能和公榜比，计算量大的题更容易超时。
- `deepseek-flash` 是别名，版本随官方更新，记录结果时写明日期。
- 费用按 DeepSeek 公开价估算，不识别中国法定节假日的低峰价。

## 提交公榜前还缺

- 用原始题目镜像和官方评分器。原入口固定传了自定义评分器，关掉预装镜像也不会去掉它。
- 按 Arena 规则把单次最大输出限为 131,072 token。
- 轨迹导出为 ATIF 格式，原实现是自定义 JSON。
- 评测对应的代码要先推送并打 tag 或发版。
- 每题 4 次，共 100 trials；公开结果前检查日志里有无私人信息。
- 提交入口：[frontier-harness-eval/arena](https://github.com/frontier-harness-eval/arena) 的 issue 模板或 `submissions/` PR，附公开结果链接（`harbor upload <job> --public`）。
- Harbor 内置 `-e runta`（需 `RUNTA_TOKEN`）可在云端跑；本项目没有实测过。
