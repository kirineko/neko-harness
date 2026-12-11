# Design

## Context

见 `proposal.md` 的 Why 与 `specs/agent-file-search/spec.md` 的行为契约。

`agent-file-search.ts` 已通过会话 `ExecutionEnv` 完成有界文件枚举和 UTF-8 内容读取，并具备取消、超时、部分结果与 Windows 路径处理。`find_files` 与 `search_text` 都是 `replay: "safe"` 的既有工具，参数默认值和旧调用必须可恢复。根发布包将运行时依赖外置，桌面 runtime 沿根生产依赖树暂存。

## Goals / Non-Goals

**Goals:**

- 以增量参数加入 RE2 正则和 glob，保留旧字面行为与输出结构。
- 避免原生 `RegExp` 的灾难性回溯，并让 glob 的展开与递归成本可验证地有界。
- 复用现有扫描、取消、字节预算和 `complete` 语义，不引入外部命令。
- 保持 Node.js `>=22.19` 与现有 npm / Electron 发布方式可用。

**Non-Goals:**

- 不支持多行正则、反向引用或 lookaround；不启用 RE2JS 的 lookbehind 扩展。
- 不支持 extglob、前导 `!` 排除或 `#` 注释语义；brace 候选仍在范围内。
- 不改变输出路径格式、上下文行格式或结果限制，不合并相邻上下文块。
- 不引入 `rg` / `fd`、原生 RE2、RE2 WASM、多工具并行扫描或新的网关能力。

## Decisions

### D1. 精确使用 `re2js@2.10.0` 与 `minimatch@11.0.12`

根 `package.json` 和 `packages/core/package.json` 同时声明这两个精确版本并更新 lockfile。RE2JS 提供线性时间的布尔逐行匹配，Minimatch v11 提供非递归 glob 匹配和 TypeScript 类型；两者均覆盖当前 Node 下限且无原生二进制。

不采用原生 `RegExp`，因为定时器无法中断同步灾难性回溯。不采用 `rg` / `fd`，避免多平台二进制、进程生命周期和远程执行环境适配。不采用 `re2` / RE2 WASM，避免 ABI、安装脚本和 WASM 实例内存管理成本。不采用 Picomatch，优先使用 Minimatch v11 的非递归实现，而不是 glob 转正则方案。

### D2. 参数只增量，不改变旧调用含义

`find_files` 新增 `glob?: string`，与既有 `query` 互斥；`search_text` 新增 `regex?: boolean` 与 `glob?: string`，其中 `regex` 缺省为 `false`，`glob` 与既有 `filePattern` 互斥。互斥组合在枚举前返回明确参数错误。

工具描述和 `prompt/prompt.ts` 只引导新参数：旧 `query` / `filePattern` 继续按字面子串工作，`pattern` 未启用 `regex` 时仍走现有 `includes` / 小写化路径。无需应用协议变更，既有持久调用可继续重放。

### D3. 集中构造并校验 glob 匹配器

在 `agent-file-search.ts` 内用一个辅助函数构造匹配器，供两个工具复用。输入先移除开头的 `./`；Windows 上的 `\` 按既有 Pi 惯例规范化为 `/`，候选路径继续使用 `listFiles` 返回的 `/` 分隔形式。

Minimatch 配置固定为：

- `dot: true`，与当前隐藏文件枚举一致。
- `matchBase: !pattern.includes("/")`，无 slash 时匹配 basename，有 slash 时相对搜索根锚定。
- `noext: true`、`nonegate: true`、`nocomment: true`，不支持 extglob、排除与注释魔法；brace 候选保持可用。
- `braceExpandMax: 1024`、`maxGlobstarRecursion: 32`，pattern 最长 1024 字符。

构造前拒绝超长和超过 32 个 globstar 段的输入；构造后若展开规模达到上限即按超复杂度拒绝，防止库静默丢弃展开后形成虚假完整结果。任何构造错误都在调用 `listFiles` 前返回。

### D4. 正则只编译一次，逐行做布尔匹配

启用 `regex` 时在枚举前调用 `RE2JS.compile(pattern)`；`caseSensitive === false` 时加入 `RE2JS.CASE_INSENSITIVE`，否则不加 flags。每行使用编译结果的 `test(value)`，不需要捕获组或替换，也不实例化逐行 `Matcher`。

编译异常直接作为明确工具错误返回，不回退到 JavaScript `RegExp`。既有 4096 字符 pattern 上限保留；`^`、`$`、`.` 和换行语义按当前逐行模型解释，不宣称支持跨行匹配。字面搜索继续使用原有路径，避免无意义的正则编译和 Unicode 行为变化。

### D5. 复用现有资源与结果管线

`listing()`、文件类型检查、`openBinaryReader({ noFollow: true })`、单文件 2 MiB、总扫描 32 MiB、结果条数、32 KiB 输出和 10 秒取消期限保持不变。glob 只减少需要打开的文件，不改变 `listFiles` 自身截断时的 `complete: false`。

复杂度或语法错误是调用失败，不折算为 `complete` 或 `skipped`。普通无匹配、目录枚举截断、二进制/不可读文件和输出预算耗尽继续沿用原结果。同步 RE2 匹配仍受逐行取消检查和单文件大小约束。

### D6. 通过真实分发产物验证依赖

`build-release.ts` 继续从根 dependencies 外置运行时包，桌面暂存继续沿生产依赖树收集，不新增专用打包分支。除 Core 单元与运行时测试外，运行 `pnpm build`、`pnpm check`、完整 `pnpm test`、`pnpm build:release`、`pnpm test:package` 和桌面 runtime staging 测试，确认 npm 安装与桌面内置 runtime 都能找到两个包的实际 JavaScript 入口。

## Risks / Trade-offs

- **RE2 与 JavaScript 正则不完整兼容** → 工具描述明确 RE2 方言；非法或不支持语法立即报错，不做静默回退。
- **Minimatch 与 `rg` / shell glob 存在边缘语义差异** → 只承诺文档化的单个包含型 glob，并对 basename、锚定、`./`、brace、Windows 和 dotfile 写契约测试。
- **库可能在复杂输入上静默降级** → 在匹配前检查长度、展开和递归边界；达到限制即失败，不把降级结果标为完整。
- **纯 JS 在超大仓库上慢于原生 ripgrep** → 保留枚举和扫描硬预算，提示缩小目录或 glob；后续若实测成为瓶颈再评估独立变更，不在本次引入原生进程。
- **新增生产依赖影响桌面与 npm 产物** → 用干净安装冒烟和桌面 runtime staging 验证实际入口，不只验证源码测试。

## Migration Plan

1. 先加入依赖和匹配器测试，再接入两个工具及提示规则，旧参数与默认值保持不变。
2. 完成源码回归后验证发布包和桌面 runtime；若失败，只回退本变更的代码与依赖，不涉及数据或协议回滚。
3. 已持久化的旧工具调用继续按原参数重放；新 `regex` / `glob` 调用只能在包含本变更的运行时上执行。
