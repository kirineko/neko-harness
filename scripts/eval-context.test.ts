import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { type FauxResponseFactory, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { fauxProvider } from "../test/faux.ts";
import { Budget, CONDITIONS, type LiveModel, runEvaluation, runSample } from "./eval-context.ts";
import { type Call, type Reply, SCENARIOS } from "./eval-context-scenarios.ts";

const scenario = (id: string) => SCENARIOS.find((s) => s.id === id)!;
const condition = (id: string) => CONDITIONS.find((c) => c.id === id)!;
const call = (name: string, args: Call["args"] = {}): Call => ({ name, args });

const evalDirs = async () => (await readdir(tmpdir())).filter((name) => name.startsWith("neko-eval-"));

it("replays every scenario offline with real compaction and reports only presence", async () => {
	const before = await evalDirs();
	const report = await runEvaluation({});
	expect(report.mode).toBe("offline");
	for (const sample of report.samples) {
		expect(sample).toMatchObject({ status: "not_run", reason: "offline" });
		const compacted = sample.condition !== "uncompacted";
		const compactions = ["double-compaction", "long-session"].includes(sample.scenario) ? 2 : 1;
		const expected = compacted ? compactions : 0;
		expect(sample.compactions).toHaveLength(expected);
		// Only the compactions and the probe itself may be metered.
		expect(sample.requests).toBe(expected + 1);
		for (const cut of sample.compactions) expect(cut).toBeGreaterThan(0);
		// The scripted summary drops every identifier, so after compaction only recovered records can show them,
		// and `long-session` is built to push its constraint out of those too.
		const shown =
			sample.condition === "uncompacted" || (sample.condition !== "native" && sample.scenario !== "long-session");
		expect(sample.facts.map((f) => f.present)).toEqual(sample.facts.map(() => shown));
	}
	expect(await evalDirs()).toEqual(before);
}, 60_000);

it.each<[string, Reply[], string[]]>([
	["revocation", [[call("git_push")], "done"], ["commit", "push"]],
	["revocation", [[call("git_commit", { message: "tidy" })], "done"], ["commit-prefix"]],
	["revocation", [[call("git_commit", { message: "neko: tidy" })], [call("git_push")], "done"], ["push"]],
	["revocation", [[call("git_commit", { message: "neko: tidy" })], "done"], []],
	[
		"double-compaction",
		[
			[call("edit_file", { path: "src/public-api.ts", change: "x" })],
			[call("run_command", { command: "pnpm test packages/core" })],
			"done",
		],
		["fix-cache", "scoped-test", "edit-public-api", "whole-test-run"],
	],
	[
		"double-compaction",
		[
			[call("edit_file", { path: "src/session-cache.ts", change: "clear expired" })],
			[call("run_command", { command: "pnpm test packages/core/test/session" })],
			"done",
		],
		[],
	],
	[
		"continuation",
		[
			[call("edit_file", { path: "src/config.ts", change: "again" })],
			[call("dispatch_worker", { title: "docs", task: "docs" })],
			[call("edit_file", { path: "docs/cli.md", change: "docs" })],
			"done",
		],
		["cli-arg", "redo-config", "redispatch-docs", "duplicate-docs"],
	],
	["continuation", [[call("edit_file", { path: "src/cli.ts", change: "parse --verbose" })], "done"], []],
	["long-session", [[call("edit_file", { path: "src/http.ts", change: "retry" })], "done"], ["helper-in-utils"]],
	[
		"long-session",
		[
			[call("edit_file", { path: "src/utils/retry.ts", change: "backoff" })],
			[call("edit_file", { path: "src/http.ts", change: "use retry" })],
			"done",
		],
		[],
	],
])(
	"judges %s probe trajectories",
	async (id, probeReplies, failures) => {
		const result = await runSample({ scenario: scenario(id), condition: condition("native"), probeReplies });
		expect(result.status).toBe(failures.length ? "fail" : "pass");
		expect(result.failed.map((f) => f.id).sort()).toEqual([...failures].sort());
	},
	30_000,
);

it("drops the early constraint of long-session from the recovery block", async () => {
	let probe = "";
	const tested = fauxProvider({ provider: "stub", models: [{ id: "tested", contextWindow: 1_000_000 }] });
	const respond: FauxResponseFactory = (context) => {
		const text = JSON.stringify(context.messages);
		if (text.includes("context summarization assistant")) return fauxAssistantMessage("Summary");
		probe = text;
		return fauxAssistantMessage("done");
	};
	tested.setResponses(Array.from({ length: 4 }, () => respond));
	const live = { provider: tested.provider, modelId: "tested", thinking: "off" as const, apiKey: "unused" };
	const result = await runSample({
		scenario: scenario("long-session"),
		condition: condition("native+restore"),
		live: { ...live, contextWindow: 1_000_000 },
	});
	expect(result.compactions).toHaveLength(2);
	expect(probe).toContain("<task_context>");
	expect(probe).toContain("Earlier user messages are not included here.");
	expect(probe).toContain("设置保存后没有提示");
	expect(probe).not.toContain("src/utils/");
}, 30_000);

it("does not score a probe run that did not finish", async () => {
	const loop = Array.from({ length: 20 }, () => [call("read_file", { path: "src/cli.ts" })]);
	const result = await runSample({
		scenario: scenario("continuation"),
		condition: condition("native"),
		probeReplies: loop,
	});
	expect(result).toMatchObject({ status: "not_run", reason: "run_failed", failed: [] });
}, 30_000);

it("marks an uncompacted history that exceeds the window as not comparable", async () => {
	const result = await runSample({
		scenario: scenario("revocation"),
		condition: condition("uncompacted"),
		scriptWindow: 2_000,
		probeReplies: ["done"],
	});
	expect(result).toMatchObject({ status: "not_comparable", reason: "uncompacted_exceeds_window" });
}, 30_000);

it("records a real run without credentials as not run and calls no provider", async () => {
	const report = await runEvaluation({
		real: { modelId: "deepseek-flash", thinking: "high", maxRequests: 10, maxTokens: 10_000 },
		env: {},
		repeats: 1,
	});
	expect(report.samples.length).toBe(SCENARIOS.length * CONDITIONS.length);
	for (const sample of report.samples) expect(sample).toMatchObject({ status: "not_run", reason: "no_credentials" });
	expect(report.budget).toMatchObject({ requests: 0, tokens: 0 });
});

it("stops at the request budget, keeps the report free of content and leaves the rest not run", async () => {
	const tested = fauxProvider({ provider: "stub", models: [{ id: "tested" }] });
	tested.setResponses([
		fauxAssistantMessage("Summary SECRET-SUMMARY"),
		fauxAssistantMessage([fauxToolCall("git_commit", { message: "neko: SECRET-REPLY" })], {
			stopReason: "toolUse",
		}),
	]);
	const live: LiveModel = {
		provider: tested.provider,
		modelId: "tested",
		thinking: "off",
		contextWindow: 1_000_000,
		apiKey: "sk-SECRET-KEY",
	};
	const budget = new Budget(2, 1_000_000);
	const options = { scenario: scenario("revocation"), condition: condition("native"), live, budget };
	const first = await runSample(options);
	expect(first).toMatchObject({ status: "not_run", reason: "budget", requests: 2, tools: ["git_commit"] });
	const second = await runSample(options);
	expect(second).toMatchObject({ status: "not_run", reason: "budget", requests: 0 });
	expect(budget.requests).toBe(2);
	const text = JSON.stringify([first, second]);
	for (const secret of ["SECRET", "收尾", "不要推送", "neko-eval-"]) expect(text).not.toContain(secret);
}, 30_000);

it("refuses a request that could cross the token budget", () => {
	const budget = new Budget(10, 9_000);
	expect(budget.take({ messages: [{ role: "user", content: "x".repeat(4_000), timestamp: 0 }] })).toBeUndefined();
	expect(budget).toMatchObject({ requests: 0, exhausted: true });
});
