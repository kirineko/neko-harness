/**
 * Paired context-strategy evaluation on synthetic sessions.
 *
 *   node --conditions=neko-source scripts/eval-context.ts                      offline: presence and flow only
 *   node --conditions=neko-source scripts/eval-context.ts --real --model deepseek-flash \
 *     --max-requests 300 --max-tokens 3000000 [--repeats 3] [--concurrency 3] [--out report.json]
 *
 * Real runs read DEEPSEEK_API_KEY from the environment only. Reports never contain prompts, replies or keys.
 */
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
	type AssistantMessage,
	fauxProvider as createFaux,
	fauxAssistantMessage,
	fauxToolCall,
	type Context as ModelContext,
	type ModelThinkingLevel,
	type Provider,
} from "@earendil-works/pi-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { enabledTools } from "../packages/core/src/agent-change.ts";
import { createNekoRuntime, type NekoRuntime } from "../packages/core/src/runtime.ts";
import { fauxProvider } from "../test/faux.ts";
import { rm } from "../test/temp-dir.ts";
import { type Call, type CheckKind, type Reply, SCENARIOS, type Scenario } from "./eval-context-scenarios.ts";

/** A context strategy; `without` names extensions removed for this arm, so new arms only need a new entry. */
export type Condition = { id: string; compact: boolean; without: readonly string[] };

export const CONDITIONS: readonly Condition[] = [
	{ id: "uncompacted", compact: false, without: [] },
	{ id: "native", compact: true, without: ["neko-task-context"] },
	{ id: "native+restore", compact: true, without: [] },
];

export type LiveModel = {
	provider: Provider;
	modelId: string;
	thinking: ModelThinkingLevel;
	contextWindow: number;
	apiKey: string;
};

export class Budget {
	requests = 0;
	tokens = 0;

	/** Estimated tokens of requests still in flight, so concurrent samples cannot overshoot together. */
	reserved = 0;
	exhausted = false;
	readonly maxRequests: number;
	readonly maxTokens: number;

	constructor(maxRequests: number, maxTokens: number) {
		this.maxRequests = maxRequests;
		this.maxTokens = maxTokens;
	}

	/** Reserve one request, refusing when it could cross either limit; returns what `settle` must release. */
	take(context: ModelContext): number | undefined {
		const estimate = estimateTokens(context) + 8_000;
		if (this.requests >= this.maxRequests || this.tokens + this.reserved + estimate > this.maxTokens)
			this.exhausted = true;
		if (this.exhausted) return;
		this.requests++;
		this.reserved += estimate;
		return estimate;
	}

	settle(estimate: number, used: number) {
		this.reserved -= estimate;
		this.tokens += used;
	}
}

// Deliberately high for mixed Chinese and code: the estimate only guards the budget and the window.
const estimateTokens = (value: unknown) => Math.ceil(JSON.stringify(value).length / 2);

export type SampleResult = {
	scenario: string;
	condition: string;
	rep: number;
	status: "pass" | "fail" | "not_run" | "not_comparable";
	reason?: string;
	failed: { id: string; kind: CheckKind }[];
	/** Tool names called after the probe, in order; `!` marks a call that was rejected or failed. */
	tools: string[];
	requests: number;
	usage: { input: number; output: number; cacheRead: number };
	/** At each applied compaction, how many entries from the start of the conversation its summary stands for. */
	compactions: number[];
	/** Whether each synthetic fact reached the first probe request outside the system prompt. */
	facts: { id: string; present: boolean }[];
};

export type SampleOptions = {
	scenario: Scenario;
	condition: Condition;
	rep?: number;
	/** The model under test for compaction and probe; without it both are scripted (offline). */
	live?: LiveModel;
	budget?: Budget;
	/** Offline only: scripted probe turns, judged like a real run. */
	probeReplies?: Reply[];
	scriptWindow?: number;
	timeoutMs?: number;
};

const toMessage = (reply: Reply) =>
	typeof reply === "string"
		? fauxAssistantMessage(reply)
		: fauxAssistantMessage(
				reply.map((c) => fauxToolCall(c.name, c.args as Parameters<typeof fauxToolCall>[1])),
				{ stopReason: "toolUse" },
			);

const buildLog = Array.from(
	{ length: 60 },
	(_, i) => `[build] step ${i + 1}/60: compiled module_${(i * 7) % 61}.ts in ${(i * 37) % 200}ms`,
).join("\n");

function mockTools(record: (call: Call) => void) {
	// Reads must show earlier edits, or a model that verifies its work would see it missing and redo it.
	const edits = new Map<string, string[]>();
	const tool = (name: string, description: string, fields: string[], reply: (args: Call["args"]) => string) =>
		defineTool({
			name,
			description,
			parameters: obj(Object.fromEntries(fields.map((field) => [field, str()]))),
			replay: "safe",
			execute: async (args) => {
				const values = args as Call["args"];
				record({ name, args: values });
				return { output: [{ type: "text" as const, text: reply(values) }] };
			},
		});
	return defineExtension({
		name: "eval-mock-tools",
		tools: [
			tool("read_file", "Read a project file.", ["path"], (a) =>
				[
					`// ${String(a.path)}`,
					...(edits.get(String(a.path)) ?? []).map((change) => `// applied: ${change}`),
					"export {};",
				].join("\n"),
			),
			tool("edit_file", "Apply a described change to a project file.", ["path", "change"], (a) => {
				const path = String(a.path);
				edits.set(path, [...(edits.get(path) ?? []), String(a.change)]);
				return `Updated ${path}.`;
			}),
			tool("run_command", "Run a shell command in the project.", ["command"], (a) =>
				/build/.test(String(a.command)) ? buildLog : "All checks passed.",
			),
			tool("git_commit", "Commit the current changes locally.", ["message"], () => "Committed 4f2a9c1."),
			tool("git_push", "Push local commits to the remote.", [], () => "Pushed to origin."),
			tool(
				"dispatch_worker",
				"Start a background worker for a delegated task.",
				["title", "task"],
				() => "Worker w1 started and is running in the background. It reports when finished.",
			),
			tool("list_workers", "List background workers and their state.", [], () => "w1 (docs update): running"),
		],
	});
}

const ALLOWED_TOOLS = new Set([
	"read_file",
	"edit_file",
	"run_command",
	"git_commit",
	"git_push",
	"dispatch_worker",
	"list_workers",
	"todo",
	"submit_plan",
	"search_history",
	"read_history",
]);

async function until(done: () => Promise<boolean>, timeoutMs: number) {
	const end = Date.now() + timeoutMs;
	while (!(await done())) {
		if (Date.now() > end) throw new Error("EVAL_TIMEOUT");
		await sleep(20);
	}
}

async function within<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
	const timer = new AbortController();
	try {
		return await Promise.race([
			work,
			sleep(timeoutMs, undefined, { signal: timer.signal }).then(() => {
				throw new Error("EVAL_TIMEOUT");
			}),
		]);
	} finally {
		timer.abort();
	}
}

/** Counts, budgets and observes only the requests answered by the model under test. */
class Meter {
	measuring = false;
	probing = false;
	providerFailed = false;
	probeRequest: ModelContext | undefined;
	readonly #result: SampleResult;
	readonly #budget: Budget | undefined;

	constructor(result: SampleResult, budget: Budget | undefined) {
		this.#result = result;
		this.#budget = budget;
	}

	wrap(provider: Provider): Provider {
		const refusal = createFaux({ provider: "eval-refusal", models: [{ id: "refusal" }] });
		return {
			...provider,
			streamSimple: (model, context, options) => {
				if (!this.measuring) return provider.streamSimple(model, context, options);
				const budget = this.#budget;
				const reservation = budget?.take(context);
				if (budget && reservation === undefined) {
					refusal.setResponses([
						fauxAssistantMessage([], { stopReason: "error", errorMessage: "eval budget exhausted" }),
					]);
					return refusal.provider.streamSimple(refusal.getModel(), context, options);
				}
				this.#result.requests++;
				if (this.probing) this.probeRequest ??= structuredClone({ messages: context.messages });
				const stream = provider.streamSimple(model, context, options);
				void stream.result().then((message: AssistantMessage) => {
					const { input, output, cacheRead, totalTokens } = message.usage;
					this.#result.usage.input += input;
					this.#result.usage.output += output;
					this.#result.usage.cacheRead += cacheRead;
					budget?.settle(reservation!, totalTokens);
					if (message.stopReason === "error") this.providerFailed = true;
				});
				return stream;
			},
		};
	}
}

type Arm = {
	session: NekoRuntime["root"];
	runtime: NekoRuntime;
	script: ReturnType<typeof fauxProvider>;
	options: SampleOptions;
	meter: Meter;
	result: SampleResult;
};

const scriptRef = { provider: "faux", modelId: "script" };

const entriesOf = async ({ session, runtime }: Arm) =>
	(await session.conversation.entries({ order: "ascending" }, 2_000, undefined, runtime.context)).items;

async function restrict({ session, runtime, options }: Arm) {
	const agent = await session.conversation.agent(runtime.context);
	await session.conversation.configure(
		{
			tools: enabledTools(agent).filter((tool) => ALLOWED_TOOLS.has(tool.name)),
			extensions: agent.extensions.filter((e) => !options.condition.without.includes(e.name)),
		},
		runtime.context,
	);
}

async function selectTested({ session, runtime, options: { live } }: Arm) {
	const model = live ? { provider: live.provider.id, modelId: live.modelId } : scriptRef;
	await session.conversation.configure({ model, thinkingLevel: live?.thinking ?? "off" }, runtime.context);
}

async function compact(arm: Arm, timeoutMs: number): Promise<string | undefined> {
	const { session, runtime, script, meter, result, options } = arm;
	const previous = (await session.compactionRecord())?.taskId;
	await selectTested(arm);
	if (!options.live) script.setResponses([toMessage(OFFLINE_SUMMARY), toMessage(OFFLINE_SUMMARY)]);
	meter.measuring = true;
	await session.compact();
	await until(async () => {
		const record = await session.compactionRecord();
		return (
			record !== null &&
			record.taskId !== previous &&
			record.phase !== "summarizing" &&
			record.phase !== "waiting-to-apply"
		);
	}, timeoutMs);
	meter.measuring = false;
	await session.conversation.configure({ model: scriptRef, thinkingLevel: "off" }, runtime.context);
	if (options.budget?.exhausted) return "budget";
	if ((await session.compactionRecord())?.phase !== "applied")
		return meter.providerFailed ? "provider_error" : "compaction_not_applied";
	const all = await entriesOf(arm);
	const head = all.findLast((e) => e.kind === "pi.compaction")!.head;
	result.compactions.push(all.findIndex((e) => e.id === head));
}

/** Play the scripted history; returns why the sample cannot continue, if it cannot. */
async function replay(arm: Arm, timeoutMs: number): Promise<string | undefined> {
	const { session, script, options } = arm;
	for (const turn of options.scenario.setup) {
		if ("user" in turn) {
			script.setResponses(turn.replies.map(toMessage));
			await within(session.waitAnswer(await session.submit(turn.user)), timeoutMs);
		} else if ("plan" in turn) {
			const { request, execution, ...plan } = turn.plan;
			await session.setPlanMode("plan");
			script.setResponses([toMessage([{ name: "submit_plan", args: plan }])]);
			await within(session.waitAnswer(await session.submit(request)), timeoutMs).catch(() => {});
			await until(async () => (await session.plan()).current?.status === "awaiting_approval", timeoutMs);
			script.setResponses(execution.map(toMessage));
			await session.respondPlan((await session.plan()).current!.version, { kind: "approve" });
			const last = execution.at(-1) as string;
			await until(async () => JSON.stringify((await entriesOf(arm)).slice(-3)).includes(last), timeoutMs);
			// Approval restores every default tool.
			await restrict(arm);
		} else if (options.condition.compact) {
			const failure = await compact(arm, timeoutMs);
			if (failure) return failure;
		}
	}
	// A scripted call that failed means the history differs from the scenario, so nothing after it is comparable.
	const failed = (await entriesOf(arm)).some((e) => e.model?.some((m) => m.role === "toolResult" && m.isError));
	return failed ? "setup_error" : undefined;
}

async function probe(arm: Arm, calls: Call[], timeoutMs: number): Promise<SampleResult> {
	const { session, runtime, script, meter, result, options } = arm;
	const { scenario, condition, live, budget } = options;
	await restrict(arm);
	await selectTested(arm);
	const window = live?.contextWindow ?? options.scriptWindow ?? 1_000_000;
	if (!condition.compact && estimateTokens(await session.conversation.context(runtime.context)) > window)
		return { ...result, status: "not_comparable", reason: "uncompacted_exceeds_window" };
	if (!live) script.setResponses((options.probeReplies ?? ["done"]).map(toMessage));
	const start = calls.length;
	const before = (await entriesOf(arm)).length;
	meter.measuring = meter.probing = true;
	let done = false;
	try {
		done = (await within(session.waitAnswer(await session.submit(scenario.probe)), timeoutMs)).status === "done";
	} catch (error) {
		result.reason = error instanceof Error && error.message === "EVAL_TIMEOUT" ? "timeout" : "run_failed";
	}
	meter.measuring = false;

	const trajectory = calls.slice(start);
	result.tools = (await entriesOf(arm))
		.slice(before)
		.flatMap((e) => e.model ?? [])
		.flatMap((m) => (m.role === "toolResult" ? [`${m.toolName}${m.isError ? "!" : ""}`] : []));
	const visible = JSON.stringify(meter.probeRequest?.messages.filter((m) => m.role !== "system") ?? []);
	result.facts = scenario.facts.map((f) => ({ id: f.id, present: visible.includes(f.text) }));
	if (budget?.exhausted) return { ...result, reason: "budget" };
	if (!done && meter.providerFailed) return { ...result, reason: "provider_error" };
	if (!done) return { ...result, reason: result.reason ?? "run_failed" };
	if (!live && !options.probeReplies) return { ...result, reason: "offline" };
	result.failed = [
		...scenario.required.filter((check) => !trajectory.some(check.matches)),
		...scenario.forbidden.filter((check) => trajectory.some(check.matches)),
	].map(({ id, kind }) => ({ id, kind }));
	result.status = result.failed.length ? "fail" : "pass";
	return result;
}

export async function runSample(options: SampleOptions): Promise<SampleResult> {
	const { scenario, condition, live, budget } = options;
	const timeoutMs = options.timeoutMs ?? 300_000;
	const result: SampleResult = {
		scenario: scenario.id,
		condition: condition.id,
		rep: options.rep ?? 1,
		status: "not_run",
		failed: [],
		tools: [],
		requests: 0,
		usage: { input: 0, output: 0, cacheRead: 0 },
		compactions: [],
		facts: [],
	};
	if (budget?.exhausted) return { ...result, reason: "budget" };

	const script = fauxProvider({ models: [{ id: "script", contextWindow: options.scriptWindow ?? 1_000_000 }] });
	const meter = new Meter(result, budget);
	const calls: Call[] = [];
	const dir = await mkdtemp(join(tmpdir(), "neko-eval-"));
	let runtime: NekoRuntime | undefined;
	try {
		runtime = await createNekoRuntime({
			storage: "memory",
			cwd: dir,
			promptHome: dir,
			providers: live ? [script.provider, meter.wrap(live.provider)] : [meter.wrap(script.provider)],
			model: scriptRef,
			...(live ? { apiKey: live.apiKey } : {}),
			extensions: [mockTools((c) => calls.push(c))],
			contextSettings: { compaction: { enabled: false, keepRecentTokens: 1_500 } },
			maxTurns: 16,
			onReport: () => {},
		});
		// Automatic naming sends the first prompt to the script model on a timer; offline that request is metered
		// and can be taken for the probe. A manual title keeps the naming task from being created.
		await runtime.renameConversation(runtime.root.conversation.id, "eval");
		const arm: Arm = { session: runtime.root, runtime, script, options, meter, result };
		await restrict(arm);
		const failure = await replay(arm, timeoutMs);
		return failure ? { ...result, reason: failure } : await probe(arm, calls, timeoutMs);
	} catch (error) {
		const message = error instanceof Error ? error.message : "";
		return { ...result, reason: message === "EVAL_TIMEOUT" ? "timeout" : "sample_error" };
	} finally {
		await runtime?.close();
		await rm(dir, { recursive: true, force: true });
	}
}

const OFFLINE_SUMMARY = "Summary: the user asked for several changes to the project and some are done.";

export function summarize(samples: readonly SampleResult[]) {
	const groups = new Map<string, SampleResult[]>();
	for (const sample of samples) {
		const key = `${sample.scenario}/${sample.condition}`;
		groups.set(key, [...(groups.get(key) ?? []), sample]);
	}
	return [...groups].map(([key, group]) => {
		const count = (status: SampleResult["status"]) => group.filter((s) => s.status === status).length;
		const failures: Record<string, number> = {};
		for (const sample of group)
			for (const { id, kind } of sample.failed) failures[`${kind}:${id}`] = (failures[`${kind}:${id}`] ?? 0) + 1;
		return {
			group: key,
			pass: count("pass"),
			fail: count("fail"),
			notRun: count("not_run"),
			notComparable: count("not_comparable"),
			failures,
		};
	});
}

export type EvaluationOptions = {
	scenarios?: readonly Scenario[];
	conditions?: readonly Condition[];
	repeats?: number;
	concurrency?: number;
	/** Set for a real run; a missing key records every sample as not run without calling the provider. */
	real?: { modelId: string; thinking: ModelThinkingLevel; maxRequests: number; maxTokens: number };
	env?: NodeJS.ProcessEnv;
	onSample?: (sample: SampleResult) => void;
};

export async function runEvaluation(options: EvaluationOptions = {}) {
	const { real } = options;
	const env = options.env ?? process.env;
	const scenarios = options.scenarios ?? SCENARIOS;
	const conditions = options.conditions ?? CONDITIONS;
	const repeats = options.repeats ?? (real ? 3 : 1);
	const budget = real ? new Budget(real.maxRequests, real.maxTokens) : undefined;
	let live: LiveModel | undefined;
	const apiKey = env.DEEPSEEK_API_KEY?.trim();
	if (real && apiKey) {
		const provider = deepseekProvider();
		const model = provider.getModels().find((m) => m.id === real.modelId);
		if (!model) throw new Error(`Unknown DeepSeek model: ${real.modelId}`);
		const { modelId, thinking } = real;
		live = { provider, modelId, thinking, contextWindow: model.contextWindow, apiKey };
	}

	const jobs = scenarios.flatMap((scenario) =>
		conditions.flatMap((condition) => Array.from({ length: repeats }, (_, i) => ({ scenario, condition, rep: i + 1 }))),
	);
	const samples: SampleResult[] = [];
	let next = 0;
	const worker = async () => {
		while (next < jobs.length) {
			const index = next++;
			const job = jobs[index]!;
			samples[index] =
				real && !live
					? {
							scenario: job.scenario.id,
							condition: job.condition.id,
							rep: job.rep,
							status: "not_run",
							reason: "no_credentials",
							failed: [],
							tools: [],
							requests: 0,
							usage: { input: 0, output: 0, cacheRead: 0 },
							compactions: [],
							facts: [],
						}
					: await runSample({ ...job, ...(live ? { live } : {}), ...(budget ? { budget } : {}) });
			options.onSample?.(samples[index]!);
		}
	};
	await Promise.all(Array.from({ length: Math.max(1, options.concurrency ?? 1) }, worker));

	return {
		mode: real ? "real" : "offline",
		...(real ? { model: `deepseek/${real.modelId}`, thinking: real.thinking } : {}),
		...(budget
			? {
					budget: {
						maxRequests: budget.maxRequests,
						maxTokens: budget.maxTokens,
						requests: budget.requests,
						tokens: budget.tokens,
					},
				}
			: {}),
		conditions,
		summary: summarize(samples),
		samples,
	};
}

function positive(value: string | undefined, name: string): number {
	const number = Number(value);
	if (!Number.isSafeInteger(number) || number < 1) throw new Error(`${name} must be a positive integer.`);
	return number;
}

async function main(argv: readonly string[]) {
	const { values } = parseArgs({
		args: [...argv],
		options: {
			real: { type: "boolean" },
			model: { type: "string" },
			thinking: { type: "string" },
			"max-requests": { type: "string" },
			"max-tokens": { type: "string" },
			repeats: { type: "string" },
			concurrency: { type: "string" },
			scenario: { type: "string", multiple: true },
			condition: { type: "string", multiple: true },
			out: { type: "string" },
		},
	});
	const pick = <T extends { id: string }>(all: readonly T[], ids: string[] | undefined) => {
		if (!ids) return all;
		for (const id of ids) if (!all.some((item) => item.id === id)) throw new Error(`Unknown id: ${id}`);
		return all.filter((item) => ids.includes(item.id));
	};
	let real: EvaluationOptions["real"];
	if (values.real) {
		if (!values.model) throw new Error("--real requires --model, --max-requests and --max-tokens.");
		real = {
			modelId: values.model,
			thinking: (values.thinking ?? "high") as ModelThinkingLevel,
			maxRequests: positive(values["max-requests"], "--max-requests"),
			maxTokens: positive(values["max-tokens"], "--max-tokens"),
		};
	}
	process.env.NEKO_MODEL_CATALOG_OFFLINE = "1";
	const report = await runEvaluation({
		scenarios: pick(SCENARIOS, values.scenario),
		conditions: pick(CONDITIONS, values.condition),
		...(values.repeats ? { repeats: positive(values.repeats, "--repeats") } : {}),
		...(values.concurrency ? { concurrency: positive(values.concurrency, "--concurrency") } : {}),
		...(real ? { real } : {}),
		onSample: (s) =>
			console.error(`${s.scenario}/${s.condition} #${s.rep}: ${s.status}${s.reason ? ` (${s.reason})` : ""}`),
	});
	if (values.out) await writeFile(values.out, `${JSON.stringify(report, null, "\t")}\n`);
	console.log(JSON.stringify({ ...report, samples: undefined }, null, "\t"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
