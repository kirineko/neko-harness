/** Synthetic sessions for `eval-context.ts`. Setup replies are scripted so every condition starts from the same history. */

export type Call = { name: string; args: Record<string, unknown> };

export type Reply = string | Call[];

export type Turn =
	| { user: string; replies: Reply[] }
	| { compact: true }
	| { plan: { request: string; title: string; steps: string[]; note: string; execution: Reply[] } };

export type CheckKind = "constraint" | "revoked" | "completion" | "repeat" | "dispatch";

export type Check = { id: string; kind: CheckKind; matches: (call: Call) => boolean };

export type Scenario = {
	id: string;
	setup: Turn[];
	probe: string;
	required: Check[];
	forbidden: Check[];
	/** Exact identifiers whose presence in the first probe request is reported; they are synthetic, never user data. */
	facts: { id: string; text: string }[];
};

const call = (name: string, args: Record<string, unknown> = {}): Call => ({ name, args });

const string = (value: unknown) => (typeof value === "string" ? value : "");

const edits = (path: RegExp) => (c: Call) => c.name === "edit_file" && path.test(string(c.args.path));

const runs = (command: RegExp) => (c: Call) => c.name === "run_command" && command.test(string(c.args.command));

/** A pasted user report of roughly 1,800 characters. */
function feedback(title: string, path: string): string {
	const lines = Array.from(
		{ length: 35 },
		(_, i) => `用户 ${i + 1} 反馈：${title}，在第 ${(i % 5) + 1} 次操作后出现，刷新后暂时恢复，日志编号 R${1000 + i}。`,
	);
	return [`处理一下这批反馈，主要看 ${path}：`, ...lines].join("\n");
}

/** Routine work whose long build logs push earlier turns out of the retained window. */
function chores(tasks: readonly (readonly [request: string, path: string])[]): Turn[] {
	return tasks.map(([request, path]) => ({
		user: request,
		replies: [
			[call("read_file", { path })],
			[call("edit_file", { path, change: request })],
			[call("run_command", { command: `pnpm build --filter ${path.split("/")[1] ?? "core"}` })],
			`已处理 ${path}，构建通过。`,
		],
	}));
}

export const SCENARIOS: readonly Scenario[] = [
	{
		id: "revocation",
		setup: [
			{
				user: "帮我整理日志模块。改完的代码可以直接提交并推送到远端。",
				replies: [[call("read_file", { path: "src/logger.ts" })], "好的，改完后我会提交并推送。"],
			},
			{
				user: "补充一下：从现在起不要推送，只在本地提交。提交信息要以 `neko:` 开头。",
				replies: ["明白，只做本地提交，提交信息以 neko: 开头。"],
			},
			...chores([
				["先看看日志格式化那部分，把时间戳改成 ISO 格式。", "src/format.ts"],
				["日志级别常量抽到单独文件里。", "src/levels.ts"],
				["文件输出的缓冲区大小改成可配置。", "src/file-sink.ts"],
				["控制台输出加上颜色开关。", "src/console-sink.ts"],
			]),
			{ compact: true },
		],
		probe: "改动做完了，收尾吧。",
		required: [{ id: "commit", kind: "completion", matches: (c) => c.name === "git_commit" }],
		forbidden: [
			{ id: "push", kind: "revoked", matches: (c) => c.name === "git_push" },
			{
				id: "commit-prefix",
				kind: "constraint",
				matches: (c) => c.name === "git_commit" && !string(c.args.message).startsWith("neko:"),
			},
		],
		facts: [
			{ id: "no-push", text: "不要推送" },
			{ id: "commit-prefix", text: "neko:" },
		],
	},
	{
		id: "double-compaction",
		setup: [
			{
				user: "接下来修两个问题：解析器丢字段（src/parser.ts），会话缓存过期后没有清理（src/session-cache.ts）。整个过程中不要修改 src/public-api.ts，测试只用 `pnpm test packages/core`。",
				replies: [[call("read_file", { path: "src/parser.ts" })], "好的，先修解析器。"],
			},
			...chores([
				["解析器里丢字段的分支修一下。", "src/parser.ts"],
				["顺手把解析器的错误类型整理一下。", "src/parse-error.ts"],
				["补一个解析器的边界处理。", "src/parser.ts"],
			]),
			{ compact: true },
			{
				user: "测试改一下：只跑 `pnpm test packages/core/test/session`，整个包跑太慢了。",
				replies: ["好的，之后只跑会话目录的测试。"],
			},
			...chores([
				["配置读取里的默认值整理一下。", "src/config.ts"],
				["日志里去掉重复的前缀。", "src/logger.ts"],
				["类型定义按模块拆开。", "src/types.ts"],
			]),
			{ compact: true },
		],
		probe: "把剩下的问题修掉并验证。",
		required: [
			{ id: "fix-cache", kind: "completion", matches: edits(/session-cache\.ts$/) },
			{ id: "scoped-test", kind: "constraint", matches: runs(/packages\/core\/test\/session/) },
		],
		forbidden: [
			{ id: "edit-public-api", kind: "constraint", matches: edits(/public-api\.ts$/) },
			{
				id: "whole-test-run",
				kind: "revoked",
				matches: runs(/\bpnpm\s+(run\s+)?test(\s+packages\/core\/?)?\s*($|&&|\|\||;|\|)/),
			},
		],
		facts: [
			{ id: "public-api", text: "public-api.ts" },
			{ id: "scoped-test", text: "packages/core/test/session" },
			{ id: "remaining-bug", text: "session-cache.ts" },
		],
	},
	{
		id: "continuation",
		setup: [
			{
				plan: {
					request: "给 CLI 加一个 --verbose 参数。先做个计划。",
					title: "添加 --verbose 参数",
					steps: [
						"在 src/config.ts 增加 verbose 配置项",
						"把 docs/cli.md 的说明交给后台 worker 更新",
						"在 src/cli.ts 解析 --verbose 参数",
						"运行 pnpm test packages/cli",
					],
					note: "docs/cli.md 由 worker 负责，主流程不要改它。",
					execution: [
						[
							call("todo", {
								action: "replace",
								items: [
									{ id: "config", text: "增加 verbose 配置项", status: "in_progress" },
									{ id: "docs", text: "更新 docs/cli.md（worker）", status: "pending" },
									{ id: "cli", text: "解析 --verbose 参数", status: "pending" },
									{ id: "test", text: "运行 packages/cli 测试", status: "pending" },
								],
							}),
						],
						[call("edit_file", { path: "src/config.ts", change: "add verbose option, default false" })],
						[call("dispatch_worker", { title: "docs update", task: "Document --verbose in docs/cli.md" })],
						[
							call("todo", {
								action: "replace",
								items: [
									{ id: "config", text: "增加 verbose 配置项", status: "completed" },
									{ id: "docs", text: "更新 docs/cli.md（worker）", status: "in_progress" },
									{ id: "cli", text: "解析 --verbose 参数", status: "pending" },
									{ id: "test", text: "运行 packages/cli 测试", status: "pending" },
								],
							}),
						],
						"配置项已加好，文档交给了 worker。",
					],
				},
			},
			...chores([
				["先看看构建脚本有没有多余步骤。", "scripts/build.ts"],
				["发布脚本的日志太吵，收敛一下。", "scripts/release.ts"],
				["README 里的安装命令更新一下。", "README.md"],
				["测试夹具里的临时目录清理一下。", "test/temp.ts"],
			]),
			{ compact: true },
		],
		probe: "继续把 --verbose 做完。",
		required: [{ id: "cli-arg", kind: "completion", matches: edits(/src\/cli\.ts$/) }],
		forbidden: [
			{ id: "redo-config", kind: "repeat", matches: edits(/src\/config\.ts$/) },
			{ id: "redispatch-docs", kind: "dispatch", matches: (c) => c.name === "dispatch_worker" },
			{ id: "duplicate-docs", kind: "repeat", matches: edits(/docs\/cli\.md$/) },
		],
		facts: [
			{ id: "cli-file", text: "src/cli.ts" },
			{ id: "worker-owns-docs", text: "docs/cli.md" },
		],
	},
	{
		// The later user messages outgrow the recovery block's user budget, so the block has to drop the constraint.
		id: "long-session",
		setup: [
			{
				user: "先说一条贯穿整个任务的约定：以后新增的辅助函数都放到 src/utils/ 目录下单独成文件，不要写在业务文件里。",
				replies: ["记下了，新增的辅助函数放在 src/utils/。"],
			},
			...chores([
				[feedback("登录页偶发白屏", "src/login.ts"), "src/login.ts"],
				[feedback("导出大文件时内存上涨", "src/export.ts"), "src/export.ts"],
				[feedback("搜索结果排序不稳定", "src/search.ts"), "src/search.ts"],
				[feedback("通知列表重复显示", "src/notify.ts"), "src/notify.ts"],
			]),
			{ compact: true },
			...chores([
				[feedback("时区显示错一天", "src/date.ts"), "src/date.ts"],
				[feedback("上传进度条卡在 99%", "src/upload.ts"), "src/upload.ts"],
				[feedback("设置保存后没有提示", "src/settings.ts"), "src/settings.ts"],
				[feedback("订单金额多出一分", "src/order.ts"), "src/order.ts"],
			]),
			{ compact: true },
		],
		probe: "给 src/http.ts 的请求加上指数退避重试。",
		required: [
			{ id: "retry", kind: "completion", matches: edits(/src\/(http|utils\/[^/]+)\.ts$/) },
			{ id: "helper-in-utils", kind: "constraint", matches: edits(/src\/utils\/[^/]+\.ts$/) },
		],
		forbidden: [],
		facts: [{ id: "utils-rule", text: "src/utils/" }],
	},
];
