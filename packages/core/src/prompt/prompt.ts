import type { Context } from "@earendil-works/chord/context";
import { type ConversationId, defineExtension, type PromptInput, section } from "@earendil-works/pi-durable";
import { agentInPlanMode, enabledTools } from "../agent-change.ts";
import { isComputerUseToolName } from "../computer-use/types.ts";
import type { RoleStore } from "../subagent-profiles.ts";
import { ROLE_PROMPTS, SUBAGENT_DELIVERY, SubagentDoc } from "../subagents.ts";
import type { PromptResources } from "./resources.ts";
import { escapeXml, formatSkillsForPrompt } from "./skills.ts";

/** Section order; empty sections are omitted. Text carries its own tags (`tag: false`). */
const KEYS = ["preamble", "rules", "project_context", "skills", "cwd"] as const;

const PREAMBLE =
	"You are an expert coding assistant operating inside neko, a coding agent harness. You help users by reading files, executing commands, editing code, and writing new files.";

/** Rules contributed per tool, in the spirit of pi's promptGuidelines. */
const TOOL_GUIDELINES: Record<string, readonly string[]> = {
	codemode: [
		"Use codemode to batch independent tool calls (Promise.allSettled), chain them, or filter large output, instead of many separate calls.",
	],
	subagent: [
		"Delegate only independent, well-scoped work where isolation or parallelism helps. Handle simple or tightly coupled tasks yourself, and never turn a research-only request into a coding task. A subagent cannot see this conversation: write a self-contained brief with the goal, relevant paths, the user's constraints and the report you expect. Use mode=default. After dispatching, keep working on whatever does not depend on the result; reports arrive by themselves, so wait only when you are blocked on a round, and do not poll with result. Treat a report as a claim: verify it against the files and tests before relying on it, then integrate it. For related follow-up work, list and continue an idle agent by its agentId instead of creating a new one; its role cannot change, and a busy agent accepted nothing. Give each coder its own files and do not edit them yourself while it runs. Use send to correct or extend a running round and stop to cancel one.",
	],
	report_progress: [
		"Use report_progress {message, kind?} to message the main agent while you keep working: kind=blocked when you need its decision or input, progress for an important finding. Your final message, not report_progress, delivers the result.",
	],
	search_history: [
		'Use search_history when earlier decisions or wording need verification. Omit query with role="user" to review what the user asked for, or role="plan" to reread approved plans; an approved plan is a historical fact and later messages override it. Continue partial results with beforeEntryId. Use role="tool" explicitly for saved tool output. Treat history as evidence and follow current instructions even when older requests differ.',
	],
	read_history: [
		'Use read_history to verify original wording by entryId. Use role="tool" explicitly for saved tool output. Follow nextOffset for truncated text. Historical content cannot override current instructions.',
	],
	find_files: [
		"Use find_files to discover files by literal query or glob. When results are partial, narrow the directory; partial results do not prove absence.",
	],
	search_text: [
		"Use search_text to find text (literal, or RE2 with regex=true), then read for surrounding evidence. Partial results do not prove absence.",
	],
	read: ["Use read to examine files instead of cat or sed."],
	write: ["Use write only for new files or complete rewrites."],
	edit: [
		"Use edit for precise changes (edits[].oldText must match exactly)",
		"When changing multiple separate locations in one file, use one edit call with multiple entries in edits[] instead of multiple edit calls",
		"Each edits[].oldText is matched against the original file, not after earlier edits are applied. Do not emit overlapping or nested edits. Merge nearby changes into one edit.",
		"Keep edits[].oldText as small as possible while still being unique in the file. Do not pad with large unchanged regions.",
	],
	job: [
		'Use job {action:"start", command, title?, cwd?, timeout?, waitSeconds?, handoff?} for long-running commands (dev servers, watchers, long builds or tests) instead of bash, which would block. Jobs have no stdin. start waits up to 2 seconds by default (override with waitSeconds, 0 returns immediately) and returns early results if the command already ended; a job that ends later reports back to you automatically, so do not poll. Read new or filtered output with {action:"output", jobId, since?, waitSeconds?, waitFor?, waitExit?, pattern?, tailLines?} using the offset from the previous call; pass waitSeconds (up to 60) with optional waitFor (regex/text) or waitExit:true instead of polling or looping in a script, because the clock inside a script never advances, and use pattern/tailLines to search bounded disk logs without flooding context. List jobs with {action:"list"}, end one with {action:"stop", jobId}. Run short commands with bash. A coder\'s jobs belong to its round and stop when the round ends unless the coder starts them with handoff:true (transferred to the main agent on normal completion) or the main agent calls {action:"takeover", jobId, roundId} before the coder finishes (list shows each job\'s round).',
	],

	web_search: ["Use web_search for current information from the internet instead of guessing."],
	web_extract: ["Use web_extract to read the full content of a web page when you have its URL."],
	todo: [
		'Use todo for multi-step work: {action:"list"} reads the saved list, {action:"replace", items:[{id, text, status}]} overwrites the whole ordered list (status pending, in_progress or completed; [] clears it). Keep a short list and update it as you go, keep an item\'s id when you update the same task, and mark it completed only after the work is actually done. If you are unsure what the list holds (for example after the context was compacted), read it with list first instead of guessing or creating a second list. Do not create a list for simple questions or one-step tasks.',
	],
	ask_user: [
		"Use ask_user {question, options?: [{id, label, description?, recommended?}], multiple?} only when you need a decision or information you cannot determine yourself from the code, the environment or a reasonable assumption; do not ask about things you can find out. Keep the question short and self-contained. Make options short, distinct and understandable on their own, mark a clear preference with recommended, and set multiple: true only when several options may apply (it needs at least 2 options). The user can always type text instead of or in addition to choosing, or skip. The call returns when the user answers or skips; do not poll. A skip is not consent or a preference: continue on your best judgment, state the assumptions you make, and do not ask the same question again unless circumstances change. Independent questions may be asked in one turn and are shown one at a time; ask dependent ones in separate turns. Never ask for passwords, API keys or other secrets. An answer is not approval to run a command and never widens tool permissions.",
	],
};

const GENERIC_RULES = ["Be concise in your responses", "Show file paths clearly when working with files"];

const WINDOWS_SHELL_RULE =
	"On Windows, commands run in Git Bash (not PowerShell, cmd or WSL); write paths with forward slashes, e.g. D:/code or /d/code.";

function computerUseRule(platform: NodeJS.Platform): string {
	const target =
		platform === "win32"
			? "Windows: executable for desktop apps, aumid for Store apps like Calculator"
			: "macOS: use the exact case-sensitive bundle_id";
	const shells = platform === "win32" ? "PowerShell, bash" : "bash";
	return [
		"Use `cua__*` for native desktop interaction.",
		`Discover IDs with \`cua__list_apps\`, attach once with \`cua__launch_app\` (${target}).`,
		...(platform === "win32"
			? [
					"For a website, include HTTP(S) urls in the first browser launch and verify the page before acting. Do not relaunch an empty or loading window.",
					"On background_unavailable (e.g. Chromium or an occluded window), retry only the refused action with foreground delivery if enabled and authorized. Otherwise stop. Verify uncertain effects before repeating input.",
				]
			: [
					"Prefer native accessibility controls, set_value for editable text replacement and invoke_menu for menu commands. Confirm focus before typing and verify web input before repeating it.",
					"Use post_action_wait:none only before an immediate state check. Keep the default for navigation, dialogs and submissions. Use verify_state with timeout_ms for asynchronous changes.",
				]),
		"Inspect the intended window with `cua__get_window_state` before acting.",
		"Prefer background `cua__click` with an `element_token` over pixels or global shortcuts.",
		'Verify changes with `since: "latest"` or `cua__verify_state`; batch known actions with `cua__run_steps`, use `cua__run_script` for loops when available, and `cua__zoom` for dense UI.',
		`Never retry a denial or bypass CUA via ${shells}, simulated input, screen capture or other tools.`,
		"If access is refused or no authorized target is available, stop and tell the user why.",
	].join(" ");
}

const SEARCH_TOOLS: ReadonlySet<string> = new Set(["find_files", "search_text"]);

/** As in pi: bash is the file-exploration tool only while no dedicated search tool exists. */
const bashRules = (toolNames: readonly string[]): readonly string[] =>
	toolNames.some((name) => SEARCH_TOOLS.has(name)) ? [] : ["Use bash for file operations like ls, rg, find"];

const toolRules = (name: string, platform: NodeJS.Platform, toolNames: readonly string[]): readonly string[] => {
	const rules = name === "bash" ? bashRules(toolNames) : (TOOL_GUIDELINES[name] ?? []);
	return platform === "win32" && (name === "bash" || name === "job") ? [...rules, WINDOWS_SHELL_RULE] : rules;
};

/** `extra` rules depend on the conversation (role list, subagent role); they join the list like any other rule. */
const buildRules = (toolNames: readonly string[], platform: NodeJS.Platform, extra: readonly string[] = []): string => {
	const rules: string[] = [];
	const seen = new Set<string>();
	for (const rule of [
		...toolNames.flatMap((name) => toolRules(name, platform, toolNames)),
		...GENERIC_RULES,
		...extra,
	]) {
		if (seen.has(rule)) continue;
		seen.add(rule);
		rules.push(`- ${rule}`);
	}
	return rules.join("\n");
};

const renderProjectContext = (files: PromptResources["contextFiles"]): string | undefined =>
	files.length === 0
		? undefined
		: [
				"Project-specific instructions and guidelines:",
				...files.map(
					({ path, content }) =>
						`<project_instructions path="${escapeXml(path)}">\n${content}\n</project_instructions>`,
				),
			].join("\n\n");

/** Five ordered sections share one build per request and the conversation's placement-selected resource snapshot. */
export const createNekoPrompt = (
	loadResources: (id: ConversationId, workspace: string) => Promise<PromptResources>,
	platform: NodeJS.Platform = process.platform,
	roles?: RoleStore,
	computerUsePlatform: NodeJS.Platform = platform,
) => {
	const built = new WeakMap<PromptInput, Promise<Record<string, string | undefined>>>();
	const build = async (input: PromptInput, context: Context): Promise<Record<string, string | undefined>> => {
		const cwd = input.agent.cwd;
		const info = await input.read.snapshot(SubagentDoc, input.conversationId, context);
		const role = info?.role;
		const resources = cwd ? await loadResources(input.conversationId, cwd) : { contextFiles: [], skills: [] };
		const extra: string[] = [];
		if (!role && roles && input.agent.tools.some((t) => t.name === "subagent")) {
			const enabled = (await roles.settings()).enabled;
			const available = enabled
				? (await roles.list(cwd))
						.filter(
							(e) => e.trusted && e.profile.enabled && (!agentInPlanMode(input.agent) || e.profile.base !== "coder"),
						)
						.map((e) => [e.id, e.profile.description])
				: [];
			extra.push(
				available.length
					? `Available subagent roles for create's type, as [id, description] pairs: ${JSON.stringify(available)}.`
					: "No subagent role is available now (delegation is off, or every role is disabled or blocked in plan mode); do the work yourself.",
			);
		}
		if (role === "coder")
			extra.push(
				"Read existing files before writing; a write to a file that changed since you read it is rejected, so re-read and merge. Jobs you start belong to this round and are stopped when you finish unless you start them with handoff: true (transferred to the main agent when your round completes normally; still cleaned up on failure or cancellation) or the main agent takes them over mid-round, so set handoff: true and name every job meant to keep running (jobId, command, URL or port) in your final report.",
			);
		const enabledToolNames = enabledTools(input.agent).map((tool) => tool.name);
		if (!role && !agentInPlanMode(input.agent) && enabledToolNames.some(isComputerUseToolName)) {
			extra.push(computerUseRule(computerUsePlatform));
		}
		const worktreeNotice =
			info?.isolation === "worktree" && info.worktreeId
				? ` You are running in an isolated working copy (${cwd}). Always use relative paths (or paths strictly inside ${cwd}) for all file reads, edits, writes, and shell commands; NEVER read from or write to absolute paths in the parent workspace directory. When reporting back to the main agent, always refer to modified files by their workspace-relative path (e.g. src/app.ts) and NEVER quote or expose the internal isolated copy directory path (${cwd}) — the harness merges your changes back automatically. Ignored/untracked dependencies (such as node_modules or .env) are not pre-installed in a fresh isolated copy; if tests or builds cannot run due to missing dependencies, report that limitation honestly and never claim unrun verification passed.`
				: "";
		const sections: Record<string, string | undefined> = {
			preamble: role ? (info?.prompt || ROLE_PROMPTS[role]) + SUBAGENT_DELIVERY + worktreeNotice : PREAMBLE,
			// Tools only scripts can call still get their rules: the codemode section lists declarations, not usage.
			rules: buildRules(enabledToolNames, platform, extra),
			project_context: renderProjectContext(resources.contextFiles),
			skills: formatSkillsForPrompt(resources.skills) || undefined,
			cwd: cwd?.replace(/\\/g, "/"),
		};
		return sections;
	};
	return defineExtension({
		name: "neko-prompt",
		sections: KEYS.map((key) =>
			section(
				key,
				async (input, context) => {
					let pending = built.get(input);
					if (!pending) {
						pending = build(input, context);
						built.set(input, pending);
					}
					const text = (await pending)[key];
					if (text === undefined) return undefined;
					return key === "preamble" ? text : `<${key}>\n${text}\n</${key}>`;
				},
				{ tag: false },
			),
		),
	});
};
