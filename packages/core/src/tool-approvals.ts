import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readlink, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
	type ConversationId,
	configure,
	defineDoc,
	defineExtension,
	defineSignal,
	type Harness,
	hook,
	type TaskId,
	type ToolExecutionApi,
	type ToolRegistration,
	ToolTask,
	type Tx,
	type Wrap,
	wrapTool,
} from "@earendil-works/pi-durable";
import { createBashTool, createEditTool, createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { obj, oneOf } from "@earendil-works/pi-schema";
import { enabledTools } from "./agent-change.ts";
import type { AppSecurityClass } from "./computer-use/apps.ts";
import type { ComputerUseController } from "./computer-use/control.ts";
import { resolveComputerUsePlatform } from "./computer-use/driver.ts";
import {
	applyAlwaysAllowedAppToDoc,
	ComputerUseSessionDoc,
	ComputerUseSettingsDoc,
	upsertAllowedApp,
} from "./computer-use/settings.ts";
import { COMPUTER_USE_LIMITS, cuaRegisteredToolName, extractLaunchAppRawId } from "./computer-use/types.ts";
import { resolveJobCwd } from "./jobs.ts";
import type { McpManager } from "./mcp-manager.ts";
import {
	type ApprovalDecision,
	type ApprovalPreview,
	type ApprovalRisk,
	allowedDecisionsForApproval,
	clipApprovalText,
	emptySavedPermissionSettings,
	isBroadRule,
	matchMcpRule,
	matchPathRule,
	normalizeRuleList,
	PERMISSION_LIMITS,
	type PermissionMode,
	type PermissionRuleListKind,
	type PermissionSettings,
	type PermissionSettingsState,
	parsePermissionMode,
	parsePermissionRule,
	resolvePermissionSettings,
	type SavedPermissionSettings,
	type SessionPermissionView,
} from "./permissions.ts";
import { PlanDoc } from "./plan-doc.ts";
import {
	analyzeShellCommand,
	isReadOnlyShellCommand,
	isSegmentReadOnly,
	matchShellAnalysisForDeny,
	matchShellPattern,
	suggestShellRule,
} from "./shell-parse.ts";
import { activeRound, DelegationsDoc, SubagentDoc, type SubagentRole, SubagentsDoc } from "./subagents.ts";
import { isProtectedPath } from "./workspace-files.ts";

export const ROOT_CONVERSATION_ID = 1 as ConversationId;
export const APPROVAL_EXTENSION_NAME = "neko-tool-approvals";

export type ToolApprovalScope = "main" | "subagent";
export type ToolApprovalDecisionScope = "once" | "session" | "always";

export type ToolApproval = {
	id: number;
	version: string;
	/** 0 for main-session approvals; child conversation id for subagent approvals. */
	childId: number;
	/** 0 for main-session approvals; active delegation task id for subagent approvals. */
	delegationTaskId: number;
	callId: string;
	/** Full command for bash/job; human-readable target summary for edit/write/mcp (legacy-compatible). */
	command: string;
	cwd: string;
	timeout: number | null;
	status: "pending" | "allowed" | "denied" | "cancelled";
	createdAt: number;
	decidedAt: number | null;
	// Generalized fields (optional on legacy persisted records, always populated via `normalizeApproval`)
	scope?: ToolApprovalScope;
	subagentRole?: SubagentRole | null;
	subagentTitle?: string | null;
	viaCodemode?: boolean;
	toolName?: string;
	targetSummary?: string;
	preview?: ApprovalPreview;
	canonicalDigest?: string;
	risk?: ApprovalRisk[];
	suggestedRule?: string | null;
	decisionScope?: ToolApprovalDecisionScope | null;
	decisionRule?: string | null;
	reason?: string | null;
};

export type NormalizedToolApproval = Required<ToolApproval>;

export type ApprovalDecisionResult = {
	readonly status: ToolApproval["status"];
	readonly cascadedCount: number;
	readonly appliedRule: string | null;
};

export const PermissionSettingsDoc = defineDoc<SavedPermissionSettings>({
	kind: "app.neko.permission-settings",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => emptySavedPermissionSettings(),
});

export type SessionPermissionsState = {
	mode: PermissionMode | null;
	allow: string[];
};

export const SessionPermissionsDoc = defineDoc<SessionPermissionsState>({
	kind: "app.neko.session-permissions",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "rewindable",
	fork: "asOf",
	initial: () => ({ mode: null, allow: [] }),
});

export const ApprovalsDoc = defineDoc<{ items: ToolApproval[] }>({
	kind: "app.neko.approvals",
	checkpointWhen: () => false,
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
});

export const ApprovalSignal = defineSignal({
	name: "app.neko.tool-approval-settled",
	version: 1,
	schema: obj({
		status: oneOf(["allowed", "denied", "cancelled"]),
	}),
});

export function normalizeApproval(item: ToolApproval): NormalizedToolApproval {
	const scope: ToolApprovalScope = item.scope ?? (item.childId > 0 ? "subagent" : "main");
	const toolName = item.toolName ?? "bash";
	const targetSummary = item.targetSummary ?? clipApprovalText(item.command, PERMISSION_LIMITS.maxSummaryChars).text;
	const preview: ApprovalPreview = item.preview ?? {
		kind: "bash",
		command: item.command,
		cwd: item.cwd,
		timeout: item.timeout,
	};
	return {
		...item,
		scope,
		subagentRole: item.subagentRole ?? (scope === "subagent" ? "explore" : null),
		subagentTitle: item.subagentTitle ?? null,
		viaCodemode: item.viaCodemode ?? false,
		toolName,
		targetSummary,
		preview,
		canonicalDigest: item.canonicalDigest ?? digestValues([toolName, item.command, item.cwd, item.timeout]),
		risk: item.risk ? [...item.risk] : [],
		suggestedRule: item.suggestedRule ?? null,
		decisionScope: item.decisionScope ?? null,
		decisionRule: item.decisionRule ?? null,
		reason: item.reason ?? null,
	};
}

function digestValues(parts: readonly unknown[]): string {
	return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

async function live(tx: Tx, id: number): Promise<boolean> {
	if (id <= 0) return true;
	let task = await tx.task(id as TaskId);
	if (task?.state.status === "terminal") {
		const round = (await tx.doc(DelegationsDoc, task.conversationId)).items.find(
			(r) => r.taskId === id && r.background,
		);
		if (round?.runnerId) task = await tx.task(round.runnerId as TaskId);
	}
	return !!task && !task.abortRequested && task.state.status !== "terminal" && task.state.status !== "completing";
}

export async function cancelRoundApprovals(tx: Tx, parent: ConversationId, delegationTaskId: number): Promise<void> {
	const doc = await tx.doc(ApprovalsDoc, parent);
	const now = Date.now();
	for (const item of doc.items) {
		if (item.delegationTaskId === delegationTaskId && item.status === "pending") {
			item.status = "cancelled";
			item.decidedAt = now;
		}
	}
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const MAX_SYMLINK_HOPS = 40;

/** Mirror upstream `pi-durable` `resolveToolPath` + `NodeExecutionEnv.resolvePath` normalization. */
function normalizeIncomingToolPath(rawPath: string, cwd: string): { normalizedRaw: string; resolvedTarget: string } {
	const stripped = rawPath.replace(UNICODE_SPACES, " ");
	const normalizedRaw = stripped.startsWith("@") ? stripped.slice(1) : stripped;
	let expanded = normalizedRaw;
	if (expanded === "~") {
		expanded = homedir();
	} else if (expanded.startsWith("~/") || (process.platform === "win32" && expanded.startsWith("~\\"))) {
		expanded = join(homedir(), expanded.slice(2));
	} else if (expanded.startsWith("file://")) {
		try {
			expanded = fileURLToPath(expanded);
		} catch {
			// Match upstream non-throwing contract on malformed file:// URLs.
		}
	}
	const resolvedTarget = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
	return { normalizedRaw, resolvedTarget };
}

/** Sensitive repository/VCS/CI/hook/editor-task files that must never be silently modified under `auto-edit` or broad rules. */
function isApprovalProtectedPath(rawPath: string, relativePath: string | null, canonicalTarget: string): boolean {
	if (isProtectedPath(rawPath) || isProtectedPath(canonicalTarget)) return true;
	const checkSegments = (p: string): boolean => {
		const parts = p
			.replace(/\\/g, "/")
			.split("/")
			.filter(Boolean)
			.map((s) => s.toLowerCase());
		if (parts.includes(".git") || parts.includes(".husky")) return true;
		for (let i = 0; i < parts.length - 1; i++) {
			if (parts[i] === ".github" && parts[i + 1] === "workflows") return true;
			if (parts[i] === ".vscode" && (parts[i + 1] === "tasks.json" || parts[i + 1] === "settings.json")) return true;
		}
		return false;
	};
	return checkSegments(canonicalTarget) || (relativePath !== null && checkSegments(relativePath));
}

async function canonicalizeTargetPath(rawPath: string, cwd: string, workspaceCwd: string) {
	const { normalizedRaw, resolvedTarget } = normalizeIncomingToolPath(rawPath, cwd);
	const workspaceReal = await realpath(workspaceCwd).catch(() => resolve(workspaceCwd));
	let probe = resolvedTarget;
	const missing: string[] = [];
	let hops = 0;

	for (;;) {
		try {
			const real = await realpath(probe);
			const canonicalTarget = missing.length > 0 ? join(real, ...missing.reverse()) : real;
			const rel = relative(workspaceReal, canonicalTarget);
			const insideWorkspace = rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
			const relativePath = insideWorkspace ? rel.split(sep).join("/") : null;
			const protectedFile = isApprovalProtectedPath(normalizedRaw, relativePath, canonicalTarget);
			return {
				rawTarget: resolvedTarget,
				canonicalTarget,
				workspaceReal,
				relativePath,
				insideWorkspace,
				protectedFile,
			};
		} catch {
			// Distinguish dangling symlinks (whose target does not exist yet) from genuinely missing paths.
			const linkStat = await lstat(probe).catch(() => null);
			if (linkStat?.isSymbolicLink()) {
				hops++;
				if (hops > MAX_SYMLINK_HOPS) {
					// Fail closed on symlink loops.
					return {
						rawTarget: resolvedTarget,
						canonicalTarget: resolvedTarget,
						workspaceReal,
						relativePath: null,
						insideWorkspace: false,
						protectedFile: isApprovalProtectedPath(normalizedRaw, null, resolvedTarget),
					};
				}
				const targetLink = await readlink(probe).catch(() => null);
				if (targetLink !== null) {
					probe = isAbsolute(targetLink) ? resolve(targetLink) : resolve(dirname(probe), targetLink);
					continue;
				}
			}
			const parent = dirname(probe);
			if (parent === probe) {
				const canonicalTarget = missing.length > 0 ? join(probe, ...missing.reverse()) : probe;
				const rel = relative(workspaceReal, canonicalTarget);
				const insideWorkspace = rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
				const relativePath = insideWorkspace ? rel.split(sep).join("/") : null;
				return {
					rawTarget: resolvedTarget,
					canonicalTarget,
					workspaceReal,
					relativePath,
					insideWorkspace,
					protectedFile: isApprovalProtectedPath(normalizedRaw, relativePath, canonicalTarget),
				};
			}
			missing.push(probe.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
			probe = parent;
		}
	}
}

function normalizeEditItems(args: Record<string, unknown>): Array<{ oldText: string; newText: string }> {
	const out: Array<{ oldText: string; newText: string }> = [];
	const pushOne = (entry: unknown) => {
		if (!entry || typeof entry !== "object") return;
		const rec = entry as { oldText?: unknown; newText?: unknown };
		if (typeof rec.oldText === "string" || typeof rec.newText === "string") {
			out.push({
				oldText: typeof rec.oldText === "string" ? rec.oldText : "",
				newText: typeof rec.newText === "string" ? rec.newText : "",
			});
		}
	};
	let rawEdits = args.edits;
	if (typeof rawEdits === "string") {
		try {
			rawEdits = JSON.parse(rawEdits);
		} catch {}
	}
	if (Array.isArray(rawEdits)) {
		for (const item of rawEdits) pushOne(item);
	} else {
		pushOne(rawEdits);
	}
	if (typeof args.oldText === "string" || typeof args.newText === "string") {
		pushOne({ oldText: args.oldText, newText: args.newText });
	}
	return out;
}

function buildEditDiffPreview(edits: readonly { oldText: string; newText: string }[]): {
	diff: string;
	truncated: boolean;
} {
	if (edits.length === 0) return { diff: "", truncated: false };
	const chunks: string[] = [];
	for (const entry of edits) {
		if (chunks.length > 0) chunks.push("@@ ... @@");
		for (const line of entry.oldText.split("\n")) chunks.push(`-${line}`);
		for (const line of entry.newText.split("\n")) chunks.push(`+${line}`);
	}
	const clipped = clipApprovalText(chunks.join("\n"), PERMISSION_LIMITS.maxPreviewChars);
	return { diff: clipped.text, truncated: clipped.truncated };
}

const SETTLED_PREVIEW_CHARS = 512;

/** Shrink large preview payloads on settled approvals so `ChatView.approvals` stays bounded in bytes. */
export function compactSettledApproval(item: NormalizedToolApproval): NormalizedToolApproval {
	if (item.status === "pending") return item;
	const p = item.preview;
	let compactPreview: ApprovalPreview = p;
	if (p.kind === "bash") {
		const clipped = clipApprovalText(p.command, SETTLED_PREVIEW_CHARS);
		compactPreview = { ...p, command: clipped.text };
	} else if (p.kind === "job") {
		const clipped = clipApprovalText(p.command, SETTLED_PREVIEW_CHARS);
		compactPreview = { ...p, command: clipped.text };
	} else if (p.kind === "edit") {
		const clipped = clipApprovalText(p.diff, SETTLED_PREVIEW_CHARS);
		compactPreview = { ...p, diff: clipped.text, truncated: p.truncated || clipped.truncated };
	} else if (p.kind === "write") {
		const clipped = clipApprovalText(p.contentPreview, SETTLED_PREVIEW_CHARS);
		compactPreview = { ...p, contentPreview: clipped.text, truncated: p.truncated || clipped.truncated };
	} else if (p.kind === "mcp") {
		const clipped = clipApprovalText(p.argsJson, SETTLED_PREVIEW_CHARS);
		compactPreview = { ...p, argsJson: clipped.text, truncated: p.truncated || clipped.truncated };
	}
	return {
		...item,
		command: clipApprovalText(item.command, SETTLED_PREVIEW_CHARS).text,
		preview: compactPreview,
	};
}

function pruneSettledApprovals(doc: { items: ToolApproval[] }): void {
	const settled = doc.items
		.filter((item) => item.status !== "pending")
		.sort((a, b) => (a.decidedAt ?? a.createdAt) - (b.decidedAt ?? b.createdAt) || a.id - b.id);
	const excess = settled.length - PERMISSION_LIMITS.maxRecentSettled;
	if (excess <= 0) return;
	const dropIds = new Set(settled.slice(0, excess).map((item) => item.id));
	doc.items = doc.items.filter((item) => !dropIds.has(item.id));
}

type EvaluatedDescriptor =
	| {
			readonly kind: "bash" | "job";
			readonly toolName: "bash" | "job";
			readonly command: string;
			readonly cwd: string;
			readonly timeout: number | null;
			readonly title: string | null;
			readonly risks: ApprovalRisk[];
			readonly suggestedRule: string | null;
			readonly targetSummary: string;
			readonly preview: ApprovalPreview;
			readonly canonicalDigest: string;
	  }
	| {
			readonly kind: "edit" | "write";
			readonly toolName: "edit" | "write";
			readonly path: string;
			readonly canonicalTarget: string;
			readonly relativePath: string | null;
			readonly insideWorkspace: boolean;
			readonly protectedFile: boolean;
			readonly cwd: string;
			readonly risks: ApprovalRisk[];
			readonly suggestedRule: string | null;
			readonly targetSummary: string;
			readonly preview: ApprovalPreview;
			readonly canonicalDigest: string;
	  }
	| {
			readonly kind: "mcp";
			readonly toolName: string;
			readonly server: string;
			readonly mcpTool: string;
			readonly readOnly: boolean;
			readonly destructive: boolean;
			readonly cwd: string;
			readonly risks: ApprovalRisk[];
			readonly suggestedRule: string | null;
			readonly targetSummary: string;
			readonly preview: ApprovalPreview;
			readonly canonicalDigest: string;
	  }
	| {
			readonly kind: "computer_app";
			readonly toolName: string;
			readonly appId: string;
			readonly displayId: string;
			readonly appName: string;
			readonly securityClass: AppSecurityClass;
			readonly cwd: string;
			readonly risks: ApprovalRisk[];
			readonly suggestedRule: null;
			readonly targetSummary: string;
			readonly preview: Extract<ApprovalPreview, { kind: "computer_app" }>;
			readonly canonicalDigest: string;
	  };

type PolicySnapshot = {
	readonly mode: PermissionMode;
	readonly parentPlanMode: "normal" | "plan";
	readonly subagentRole: SubagentRole | null;
	readonly globalAllow: readonly string[];
	readonly globalDeny: readonly string[];
	readonly sessionAllow: readonly string[];
	readonly computerAuthorizedApps?: ReadonlySet<string>;
	readonly computerDeniedInRun?: ReadonlySet<string>;
};

type PolicyVerdict =
	{ readonly outcome: "allow" } | { readonly outcome: "deny"; readonly message: string } | { readonly outcome: "ask" };

function matchShellRuleList(
	rules: readonly string[],
	tool: "bash" | "job",
	command: string,
	options: { readonly forDeny: boolean },
): string | null {
	const analysis = analyzeShellCommand(command);
	const relevant = rules
		.map((raw) => {
			try {
				return parsePermissionRule(raw);
			} catch {
				return null;
			}
		})
		.filter(
			(r): r is Extract<ReturnType<typeof parsePermissionRule>, { tool: "bash" | "job" }> =>
				r !== null && (r.tool === tool || (options.forDeny && tool === "job" && r.tool === "bash")),
		);
	if (relevant.length === 0) return null;

	if (options.forDeny) {
		if (!analysis.parseOk) {
			// Still inspect any extracted command substitutions even when outer quoting is unclosed.
			for (const rule of relevant) {
				if (matchShellAnalysisForDeny(rule.pattern, analysis)) return rule.raw;
				const trimmed = rule.pattern.endsWith(" *") ? rule.pattern.slice(0, -2) : rule.pattern;
				if (command.trim().startsWith(trimmed)) return rule.raw;
			}
			return null;
		}
		for (const rule of relevant) {
			if (matchShellAnalysisForDeny(rule.pattern, analysis)) return rule.raw;
		}
		return null;
	}

	// For allow rules: unparseable, substitution, background, grouping, expansion, or write-redirect commands cannot be auto-allowed.
	if (
		!analysis.parseOk ||
		analysis.hasSubstitution ||
		analysis.hasBackground ||
		analysis.hasGrouping ||
		analysis.hasExpansion ||
		analysis.hasWriteRedirect
	) {
		return null;
	}
	const nonReadOnly = analysis.segments.filter((seg) => !isSegmentReadOnly(seg, "approval"));
	if (nonReadOnly.length === 0) return null;

	let matchedRule: string | null = null;
	for (const seg of nonReadOnly) {
		const segDestructive = analyzeShellCommand(seg.raw).destructive;
		const hit = relevant.find((rule) => {
			if (segDestructive && isBroadRule(rule)) return false;
			return matchShellPattern(rule.pattern, seg, { forDeny: false });
		});
		if (!hit) return null;
		matchedRule ??= hit.raw;
	}
	return matchedRule;
}

function matchPathRuleList(
	rules: readonly string[],
	tool: "edit" | "write",
	target: {
		readonly relativePath: string | null;
		readonly canonicalTarget: string;
		readonly insideWorkspace: boolean;
		readonly protectedFile: boolean;
	},
	options: { readonly forDeny: boolean },
): string | null {
	for (const raw of rules) {
		let parsed: ReturnType<typeof parsePermissionRule>;
		try {
			parsed = parsePermissionRule(raw);
		} catch {
			continue;
		}
		if (parsed.tool !== tool) continue;
		if (!options.forDeny && (target.protectedFile || !target.insideWorkspace) && isBroadRule(parsed)) {
			continue;
		}
		if (
			matchPathRule(
				parsed.scope,
				{
					relativePath: target.relativePath,
					resolvedPath: target.canonicalTarget,
					insideWorkspace: target.insideWorkspace,
				},
				{ isProtected: target.protectedFile, forDeny: options.forDeny },
			)
		) {
			return parsed.raw;
		}
	}
	return null;
}

function matchMcpRuleList(
	rules: readonly string[],
	server: string,
	tool: string,
	options: { readonly isDestructive: boolean; readonly forDeny: boolean },
): string | null {
	for (const raw of rules) {
		let parsed: ReturnType<typeof parsePermissionRule>;
		try {
			parsed = parsePermissionRule(raw);
		} catch {
			continue;
		}
		if (parsed.tool !== "mcp") continue;
		if (matchMcpRule(parsed, server, tool, options)) return parsed.raw;
	}
	return null;
}

function evaluateDescriptor(desc: EvaluatedDescriptor, policy: PolicySnapshot): PolicyVerdict {
	// 1. Plan mode & subagent guardrails
	if (desc.kind === "computer_app") {
		if (policy.subagentRole !== null) {
			return { outcome: "deny", message: "Computer Use tools are only available to the main agent." };
		}
		if (policy.parentPlanMode === "plan") {
			return { outcome: "deny", message: `Plan mode is read-only; ${desc.toolName} is unavailable.` };
		}
		// 1b. Desktop control app authorization guardrail: runs BEFORE global deny and BEFORE yolo.
		// Never falls through to permission modes or allow/deny rules.
		if (desc.securityClass === "forbidden") {
			return {
				outcome: "deny",
				message: `Application "${desc.displayId}" cannot be controlled by Neko Computer Use.`,
			};
		}
		if (policy.computerAuthorizedApps?.has(desc.appId)) {
			return { outcome: "allow" };
		}
		if (policy.computerDeniedInRun?.has(desc.appId)) {
			return {
				outcome: "deny",
				message: `User already denied access to "${desc.displayId}" during this run. Do not retry or bypass via bash.`,
			};
		}
		return { outcome: "ask" };
	}

	if (policy.subagentRole === "explore" && policy.parentPlanMode === "plan") {
		if (desc.kind === "bash" && !isReadOnlyShellCommand(desc.command, "plan")) {
			return {
				outcome: "deny",
				message: "Plan mode is read-only; explore subagent cannot execute non-read-only bash commands.",
			};
		}
	}

	// 2. Global explicit deny rules apply in ALL modes (including yolo)
	if (desc.kind === "bash" || desc.kind === "job") {
		const denied = matchShellRuleList(policy.globalDeny, desc.kind, desc.command, { forDeny: true });
		if (denied) return { outcome: "deny", message: `Blocked by permission deny rule: ${denied}` };
	} else if (desc.kind === "edit" || desc.kind === "write") {
		const denied = matchPathRuleList(policy.globalDeny, desc.kind, desc, { forDeny: true });
		if (denied) return { outcome: "deny", message: `Blocked by permission deny rule: ${denied}` };
	} else if (desc.kind === "mcp") {
		const denied = matchMcpRuleList(policy.globalDeny, desc.server, desc.mcpTool, {
			isDestructive: desc.destructive,
			forDeny: true,
		});
		if (denied) return { outcome: "deny", message: `Blocked by permission deny rule: ${denied}` };
	}

	// 3. yolo mode allows everything that survived Plan guard & deny rules
	if (policy.mode === "yolo") return { outcome: "allow" };

	// 4. Inherent read-only allowlist
	if (desc.kind === "bash" || desc.kind === "job") {
		if (isReadOnlyShellCommand(desc.command, "approval")) return { outcome: "allow" };
	} else if (desc.kind === "mcp") {
		if (desc.readOnly) return { outcome: "allow" };
	}

	// 5. Global allow + Session allow rules
	const allowRules = [...policy.globalAllow, ...policy.sessionAllow];
	if (desc.kind === "bash" || desc.kind === "job") {
		if (matchShellRuleList(allowRules, desc.kind, desc.command, { forDeny: false })) return { outcome: "allow" };
	} else if (desc.kind === "edit" || desc.kind === "write") {
		if (matchPathRuleList(allowRules, desc.kind, desc, { forDeny: false })) return { outcome: "allow" };
	} else if (desc.kind === "mcp") {
		if (matchMcpRuleList(allowRules, desc.server, desc.mcpTool, { isDestructive: desc.destructive, forDeny: false })) {
			return { outcome: "allow" };
		}
	}

	// 6. auto-edit allows workspace-internal, non-protected edits and writes
	if (policy.mode === "auto-edit" && (desc.kind === "edit" || desc.kind === "write")) {
		if (desc.insideWorkspace && !desc.protectedFile) return { outcome: "allow" };
	}

	// 7. Ask user
	return { outcome: "ask" };
}

function evaluateStoredApproval(item: NormalizedToolApproval, policy: PolicySnapshot): PolicyVerdict {
	const preview = item.preview;
	if (preview.kind === "bash" || preview.kind === "job") {
		return evaluateDescriptor(
			{
				kind: preview.kind,
				toolName: preview.kind,
				// Always re-evaluate against the full untruncated `item.command`, never the clipped `preview.command`.
				command: item.command,
				cwd: preview.cwd,
				timeout: preview.timeout,
				title: preview.kind === "job" ? preview.title : null,
				risks: [...item.risk],
				suggestedRule: item.suggestedRule,
				targetSummary: item.targetSummary,
				preview,
				canonicalDigest: item.canonicalDigest,
			},
			policy,
		);
	}
	if (preview.kind === "edit" || preview.kind === "write") {
		const insideWorkspace = !item.risk.includes("outside_workspace");
		const protectedFile = item.risk.includes("protected_path");
		const rel = insideWorkspace ? preview.path.replace(/\\/g, "/") : null;
		return evaluateDescriptor(
			{
				kind: preview.kind,
				toolName: preview.kind,
				path: preview.path,
				canonicalTarget: preview.resolvedPath,
				relativePath: rel,
				insideWorkspace,
				protectedFile,
				cwd: item.cwd,
				risks: [...item.risk],
				suggestedRule: item.suggestedRule,
				targetSummary: item.targetSummary,
				preview,
				canonicalDigest: item.canonicalDigest,
			},
			policy,
		);
	}
	if (preview.kind === "computer_app") {
		return evaluateDescriptor(
			{
				kind: "computer_app",
				toolName: item.toolName,
				appId: preview.appId,
				displayId: preview.displayId,
				appName: preview.appName,
				securityClass: preview.sensitive || item.risk.includes("sensitive_app") ? "sensitive" : "normal",
				cwd: item.cwd,
				risks: [...item.risk],
				suggestedRule: null,
				targetSummary: item.targetSummary,
				preview,
				canonicalDigest: item.canonicalDigest,
			},
			policy,
		);
	}
	return evaluateDescriptor(
		{
			kind: "mcp",
			toolName: item.toolName,
			server: preview.server,
			mcpTool: preview.tool,
			readOnly: false,
			destructive: item.risk.includes("mcp_destructive"),
			cwd: item.cwd,
			risks: [...item.risk],
			suggestedRule: item.suggestedRule,
			targetSummary: item.targetSummary,
			preview,
			canonicalDigest: item.canonicalDigest,
		},
		policy,
	);
}

export type ToolApprovalsOptions = {
	readonly config?: PermissionSettings;
	readonly mcp?: McpManager;
	readonly computerUse?: ComputerUseController;
	readonly context?: Context;
};

export class ToolApprovals {
	readonly harness: Harness;
	readonly #context: Context;
	readonly #config: PermissionSettings | undefined;
	readonly #mcp: McpManager | undefined;
	readonly #computerUse: ComputerUseController | undefined;
	#rootId: ConversationId = ROOT_CONVERSATION_ID;
	#parents = new Set<ConversationId>();

	constructor(harness: Harness, contextOrOptions: Context | ToolApprovalsOptions = BACKGROUND_CONTEXT) {
		this.harness = harness;
		if (typeof contextOrOptions === "object" && contextOrOptions !== null && !("abortSignal" in contextOrOptions)) {
			const opts = contextOrOptions as ToolApprovalsOptions;
			this.#context = opts.context ?? BACKGROUND_CONTEXT;
			this.#config = opts.config;
			this.#mcp = opts.mcp;
			this.#computerUse = opts.computerUse;
		} else {
			this.#context = contextOrOptions as Context;
			this.#config = undefined;
			this.#mcp = undefined;
			this.#computerUse = undefined;
		}
	}

	setRoot(id: ConversationId): void {
		this.#rootId = id;
	}

	track(...ids: ConversationId[]): void {
		for (const id of ids) this.#parents.add(id);
	}

	async settings(context: Context = this.#context): Promise<PermissionSettingsState> {
		const saved = await this.harness.snapshot(PermissionSettingsDoc, this.#rootId, context);
		return resolvePermissionSettings(saved, this.#config);
	}

	async setDefaultMode(mode: PermissionMode, context: Context = this.#context): Promise<PermissionSettingsState> {
		const validated = parsePermissionMode(mode);
		return this.harness.commit(async (tx) => {
			const doc = await tx.doc(PermissionSettingsDoc, this.#rootId);
			doc.defaultMode = validated;
			return resolvePermissionSettings(doc, this.#config);
		}, context);
	}

	async addRule(
		list: PermissionRuleListKind,
		rule: string,
		context: Context = this.#context,
	): Promise<PermissionSettingsState> {
		const normalized = parsePermissionRule(rule).raw;
		return this.harness.commit(async (tx) => {
			const doc = await tx.doc(PermissionSettingsDoc, this.#rootId);
			const base = resolvePermissionSettings(doc, this.#config).effective[list];
			const next = normalizeRuleList([...base, normalized], PERMISSION_LIMITS.maxGlobalRulesPerList);
			if (list === "allow") doc.allow = next;
			else doc.deny = next;
			return resolvePermissionSettings(doc, this.#config);
		}, context);
	}

	async removeRule(
		list: PermissionRuleListKind,
		rule: string,
		context: Context = this.#context,
	): Promise<PermissionSettingsState> {
		const normalized = parsePermissionRule(rule).raw;
		return this.harness.commit(async (tx) => {
			const doc = await tx.doc(PermissionSettingsDoc, this.#rootId);
			const base = resolvePermissionSettings(doc, this.#config).effective[list];
			const next = base.filter((item) => item !== normalized);
			if (list === "allow") doc.allow = next;
			else doc.deny = next;
			return resolvePermissionSettings(doc, this.#config);
		}, context);
	}

	async resetSettings(context: Context = this.#context): Promise<PermissionSettingsState> {
		return this.harness.commit(async (tx) => {
			const doc = await tx.doc(PermissionSettingsDoc, this.#rootId);
			doc.defaultMode = null;
			doc.allow = null;
			doc.deny = null;
			return resolvePermissionSettings(doc, this.#config);
		}, context);
	}

	async sessionPermissions(parent: ConversationId, context: Context = this.#context): Promise<SessionPermissionView> {
		const [globalState, sessionDoc] = await Promise.all([
			this.settings(context),
			this.harness.snapshot(SessionPermissionsDoc, parent, context),
		]);
		const mode = sessionDoc?.mode ?? globalState.effective.defaultMode;
		const source = sessionDoc?.mode ? "session" : globalState.source;
		return { mode, source, sessionRules: [...(sessionDoc?.allow ?? [])] };
	}

	async setSessionMode(
		parent: ConversationId,
		mode: PermissionMode,
		context: Context = this.#context,
	): Promise<{ readonly view: SessionPermissionView; readonly cascadedCount: number }> {
		const validated = parsePermissionMode(mode);
		this.#parents.add(parent);
		return this.harness.commit(async (tx) => {
			// Read all documents & pending task liveness BEFORE any tx.signal (pi-durable ReadAfterWrite rule)
			const globalDoc = await tx.doc(PermissionSettingsDoc, this.#rootId);
			const sessionDoc = await tx.doc(SessionPermissionsDoc, parent);
			const planDoc = await tx.doc(PlanDoc, parent);
			const approvalsDoc = await tx.doc(ApprovalsDoc, parent);
			const globalState = resolvePermissionSettings(globalDoc, this.#config);
			const pendingItems = approvalsDoc.items.filter((a) => a.status === "pending");
			const liveMap = new Map<number, boolean>();
			for (const item of pendingItems) {
				const ok = (await live(tx, item.id)) && (item.delegationTaskId <= 0 || (await live(tx, item.delegationTaskId)));
				liveMap.set(item.id, ok);
			}

			sessionDoc.mode = validated;
			const now = Date.now();
			const toWake: { id: number; version: string }[] = [];
			for (const item of pendingItems) {
				if (!liveMap.get(item.id)) {
					item.status = "cancelled";
					item.decidedAt = now;
					continue;
				}
				const normalized = normalizeApproval(item);
				const verdict = evaluateStoredApproval(normalized, {
					mode: validated,
					parentPlanMode: planDoc.mode,
					subagentRole: normalized.subagentRole,
					globalAllow: globalState.effective.allow,
					globalDeny: globalState.effective.deny,
					sessionAllow: sessionDoc.allow,
				});
				if (verdict.outcome === "allow") {
					item.status = "allowed";
					item.decidedAt = now;
					item.decisionScope = "once";
					toWake.push({ id: item.id, version: item.version });
				}
			}
			if (toWake.length > 0) {
				await Promise.all(
					toWake.map((entry) => tx.signal(entry.id as TaskId, ApprovalSignal, entry.version, { status: "allowed" })),
				);
			}
			return {
				view: { mode: validated, source: "session" as const, sessionRules: [...sessionDoc.allow] },
				cascadedCount: toWake.length,
			};
		}, context);
	}

	async clearSessionRules(parent: ConversationId, context: Context = this.#context): Promise<SessionPermissionView> {
		return this.harness.commit(async (tx) => {
			const globalDoc = await tx.doc(PermissionSettingsDoc, this.#rootId);
			const sessionDoc = await tx.doc(SessionPermissionsDoc, parent);
			sessionDoc.allow = [];
			const globalState = resolvePermissionSettings(globalDoc, this.#config);
			const mode = sessionDoc.mode ?? globalState.effective.defaultMode;
			const source = sessionDoc.mode ? "session" : globalState.source;
			return { mode, source, sessionRules: [] };
		}, context);
	}

	async reconcile(parent: ConversationId, context: Context): Promise<void> {
		this.#parents.add(parent);
		const snap = await this.harness.snapshot(ApprovalsDoc, parent, context);
		if (!snap?.items.some((a) => a.status === "pending")) return;
		await this.harness.commit(async (tx) => {
			const doc = await tx.doc(ApprovalsDoc, parent);
			const now = Date.now();
			for (const item of doc.items) {
				if (
					item.status === "pending" &&
					(!(await live(tx, item.id)) || (item.delegationTaskId > 0 && !(await live(tx, item.delegationTaskId))))
				) {
					item.status = "cancelled";
					item.decidedAt = now;
				}
			}
		}, context);
	}

	async reconcileAll(): Promise<void> {
		for (const parent of this.#parents) await this.reconcile(parent, this.#context);
	}

	async cancelTask(parent: ConversationId, id: number, context: Context): Promise<void> {
		const snap = await this.harness.snapshot(ApprovalsDoc, parent, context);
		if (!snap?.items.some((a) => a.id === id && a.status === "pending")) return;
		await this.harness.commit(async (tx) => {
			const item = (await tx.doc(ApprovalsDoc, parent)).items.find((a) => a.id === id);
			if (item?.status === "pending") {
				item.status = "cancelled";
				item.decidedAt = Date.now();
			}
		}, context);
	}

	canPromptComputerApp(): boolean {
		return this.#computerUse?.canPromptApproval() ?? true;
	}

	async list(parent: ConversationId, context: Context): Promise<NormalizedToolApproval[]> {
		this.#parents.add(parent);
		const items = await this.harness.commit(async (tx) => {
			const doc = await tx.doc(ApprovalsDoc, parent);
			for (const item of doc.items) {
				if (
					item.status === "pending" &&
					(!(await live(tx, item.id)) || (item.delegationTaskId > 0 && !(await live(tx, item.delegationTaskId))))
				) {
					item.status = "cancelled";
					item.decidedAt = Date.now();
				}
			}
			return JSON.parse(JSON.stringify(doc.items)) as ToolApproval[];
		}, context);
		return items.map(normalizeApproval);
	}

	async decideApproval(
		parent: ConversationId,
		input: {
			readonly id: number;
			readonly version: string;
			readonly decision: ApprovalDecision;
			readonly reason?: string | null;
			readonly delegationTaskId?: number;
		},
		context: Context = this.#context,
	): Promise<ApprovalDecisionResult> {
		const trimmedReason =
			typeof input.reason === "string" && input.reason.trim()
				? clipApprovalText(input.reason.trim(), PERMISSION_LIMITS.maxReasonChars).text
				: null;

		return this.harness.commit(async (tx) => {
			// 1. Read all docs and task liveness BEFORE any tx.signal()
			const doc = await tx.doc(ApprovalsDoc, parent);
			const item = doc.items.find((a) => a.id === input.id);
			if (!item || item.version !== input.version) {
				throw new Error("Approval does not belong to this session or has changed");
			}
			if (input.delegationTaskId !== undefined && input.delegationTaskId > 0) {
				const delegation = (await tx.doc(DelegationsDoc, parent)).items.find(
					(d) => d.taskId === input.delegationTaskId,
				);
				if (
					!delegation ||
					delegation.historyThrough !== undefined ||
					item.delegationTaskId !== input.delegationTaskId ||
					item.childId !== delegation.childId
				) {
					throw new Error("Approval does not belong to this task or has changed");
				}
			}
			if (item.status !== "pending") {
				return { status: item.status, cascadedCount: 0, appliedRule: item.decisionRule ?? null };
			}
			const normalizedTarget = normalizeApproval(item);
			const targetActive =
				(await live(tx, item.id)) && (item.delegationTaskId <= 0 || (await live(tx, item.delegationTaskId)));

			const isComputerApp = normalizedTarget.preview.kind === "computer_app";
			const allowedDecisions = allowedDecisionsForApproval(
				normalizedTarget.preview,
				normalizedTarget.risk,
				normalizedTarget.suggestedRule,
			);
			let appliedRule: string | null = null;
			if (targetActive && !allowedDecisions.includes(input.decision)) {
				throw new Error(
					isComputerApp
						? "Sensitive applications cannot be granted permanent access."
						: "This approval does not support remembering a broad rule.",
				);
			}
			if (!isComputerApp && targetActive && (input.decision === "allow_session" || input.decision === "allow_always")) {
				appliedRule = parsePermissionRule(normalizedTarget.suggestedRule!).raw;
			}

			const globalDoc = await tx.doc(PermissionSettingsDoc, this.#rootId);
			const sessionDoc = await tx.doc(SessionPermissionsDoc, parent);
			const planDoc = await tx.doc(PlanDoc, parent);
			const cuaGlobalDoc = isComputerApp ? await tx.doc(ComputerUseSettingsDoc, this.#rootId) : null;
			const cuaSessionDoc = isComputerApp ? await tx.doc(ComputerUseSessionDoc, parent) : null;

			const shouldCascade =
				Boolean(appliedRule) ||
				(isComputerApp && (input.decision === "allow_session" || input.decision === "allow_always"));
			const otherPending = shouldCascade ? doc.items.filter((a) => a.status === "pending" && a.id !== item.id) : [];
			const otherLive = new Map<number, boolean>();
			for (const other of otherPending) {
				const ok =
					(await live(tx, other.id)) && (other.delegationTaskId <= 0 || (await live(tx, other.delegationTaskId)));
				otherLive.set(other.id, ok);
			}

			// 2. Apply writes
			const now = Date.now();
			if (!targetActive) {
				item.status = "cancelled";
				item.decidedAt = now;
				return { status: "cancelled" as const, cascadedCount: 0, appliedRule: null };
			}

			const finalStatus: "allowed" | "denied" = input.decision === "deny" ? "denied" : "allowed";
			item.status = finalStatus;
			item.decidedAt = now;
			item.decisionScope =
				input.decision === "allow_once"
					? "once"
					: input.decision === "allow_session"
						? "session"
						: input.decision === "allow_always"
							? "always"
							: null;
			item.decisionRule = appliedRule;
			item.reason = input.decision === "deny" ? trimmedReason : null;

			if (isComputerApp) {
				const appPreview = normalizedTarget.preview as Extract<ApprovalPreview, { kind: "computer_app" }>;
				if (input.decision === "deny") {
					this.#computerUse?.denyAppOnce(parent, appPreview.appId);
				} else if (input.decision === "allow_once") {
					this.#computerUse?.allowAppOnce(parent, appPreview.appId, appPreview.appName, appPreview.displayId);
				} else if (input.decision === "allow_session" && cuaSessionDoc) {
					cuaSessionDoc.allowedApps = upsertAllowedApp(cuaSessionDoc.allowedApps ?? [], {
						id: appPreview.appId,
						displayId: appPreview.displayId,
						name: appPreview.appName,
						now,
					});
				} else if (input.decision === "allow_always" && cuaGlobalDoc) {
					const nextGlobal = applyAlwaysAllowedAppToDoc(cuaGlobalDoc, {
						id: appPreview.appId,
						displayId: appPreview.displayId,
						name: appPreview.appName,
						now,
					});
					this.#computerUse?.syncSavedSettingsFromTx(nextGlobal);
				}
			} else if (appliedRule) {
				if (input.decision === "allow_session") {
					sessionDoc.allow = normalizeRuleList([...sessionDoc.allow, appliedRule], PERMISSION_LIMITS.maxSessionRules);
				} else if (input.decision === "allow_always") {
					const base = resolvePermissionSettings(globalDoc, this.#config).effective.allow;
					globalDoc.allow = normalizeRuleList([...base, appliedRule], PERMISSION_LIMITS.maxGlobalRulesPerList);
				}
			}

			const signals: Array<{ id: number; version: string; status: "allowed" | "denied" }> = [
				{ id: item.id, version: item.version, status: finalStatus },
			];

			let cascadedCount = 0;
			if (shouldCascade) {
				const globalState = resolvePermissionSettings(globalDoc, this.#config);
				const effectiveMode = sessionDoc.mode ?? globalState.effective.defaultMode;
				const computerAuthorizedApps = new Set<string>();
				if (isComputerApp) {
					for (const a of cuaGlobalDoc?.allowedApps ?? []) computerAuthorizedApps.add(a.id);
					for (const a of cuaSessionDoc?.allowedApps ?? []) computerAuthorizedApps.add(a.id);
				}
				for (const other of otherPending) {
					if (!otherLive.get(other.id)) {
						other.status = "cancelled";
						other.decidedAt = now;
						continue;
					}
					const norm = normalizeApproval(other);
					const verdict = evaluateStoredApproval(norm, {
						mode: effectiveMode,
						parentPlanMode: planDoc.mode,
						subagentRole: norm.subagentRole,
						globalAllow: globalState.effective.allow,
						globalDeny: globalState.effective.deny,
						sessionAllow: sessionDoc.allow,
						...(isComputerApp ? { computerAuthorizedApps } : {}),
					});
					if (verdict.outcome === "allow") {
						other.status = "allowed";
						other.decidedAt = now;
						other.decisionScope = input.decision === "allow_always" ? "always" : "session";
						other.decisionRule = appliedRule;
						signals.push({ id: other.id, version: other.version, status: "allowed" });
						cascadedCount++;
					}
				}
			}

			// 3. Prune excess settled history and deliver all signals synchronously in parallel (after all reads)
			pruneSettledApprovals(doc);
			await Promise.all(
				signals.map((sig) => tx.signal(sig.id as TaskId, ApprovalSignal, sig.version, { status: sig.status })),
			);
			return { status: finalStatus, cascadedCount, appliedRule };
		}, context);
	}

	/** Backward-compatible single decision helper (maps `"allowed"` -> `"allow_once"`, `"denied"` -> `"deny"`). */
	async decide(
		parent: ConversationId,
		delegationTaskId: number,
		id: number,
		version: string,
		decision: "allowed" | "denied",
		context: Context,
	): Promise<ToolApproval["status"]> {
		const res = await this.decideApproval(
			parent,
			{
				id,
				version,
				decision: decision === "allowed" ? "allow_once" : "deny",
				...(delegationTaskId > 0 ? { delegationTaskId } : {}),
			},
			context,
		);
		return res.status;
	}

	async ensure(
		parent: ConversationId,
		candidate: Omit<
			NormalizedToolApproval,
			"version" | "status" | "createdAt" | "decidedAt" | "decisionScope" | "decisionRule" | "reason"
		>,
		context: Context,
	): Promise<NormalizedToolApproval> {
		this.#parents.add(parent);
		return this.harness.commit(async (tx) => {
			if (
				!(await live(tx, candidate.id)) ||
				(candidate.delegationTaskId > 0 && !(await live(tx, candidate.delegationTaskId)))
			) {
				throw new Error("Task stopped");
			}
			const doc = await tx.doc(ApprovalsDoc, parent);
			const existing = doc.items.find((a) => a.id === candidate.id);
			if (existing) {
				const norm = normalizeApproval(existing);
				if (
					norm.canonicalDigest !== candidate.canonicalDigest ||
					norm.cwd !== candidate.cwd ||
					norm.childId !== candidate.childId
				) {
					throw new Error("Approval operation changed; a new call is required");
				}
				return norm;
			}
			const created: NormalizedToolApproval = {
				...candidate,
				version: randomUUID(),
				status: "pending",
				createdAt: Date.now(),
				decidedAt: null,
				decisionScope: null,
				decisionRule: null,
				reason: null,
			};
			doc.items.push(created);
			pruneSettledApprovals(doc);
			return { ...created };
		}, context);
	}

	async buildDescriptor(
		toolName: string,
		args: Record<string, unknown>,
		cwd: string,
		workspaceCwd: string,
	): Promise<EvaluatedDescriptor | null> {
		if (toolName === "bash") {
			const command = String(args.command ?? "");
			const timeout = typeof args.timeout === "number" ? args.timeout : null;
			const analysis = analyzeShellCommand(command);
			const risks: ApprovalRisk[] = analysis.destructive ? ["destructive_command"] : [];
			const suggestedRule = risks.length > 0 ? null : suggestShellRule("bash", command);
			const clippedCmd = clipApprovalText(command, PERMISSION_LIMITS.maxCommandChars).text;
			const targetSummary = clipApprovalText(
				command.replace(/\s+/g, " ").trim(),
				PERMISSION_LIMITS.maxSummaryChars,
			).text;
			return {
				kind: "bash",
				toolName: "bash",
				command,
				cwd,
				timeout,
				title: null,
				risks,
				suggestedRule,
				targetSummary,
				preview: { kind: "bash", command: clippedCmd, cwd, timeout },
				canonicalDigest: digestValues(["bash", command, cwd, timeout]),
			};
		}
		if (toolName === "job") {
			if (args.action !== "start") return null;
			const command = String(args.command ?? "");
			const timeout = typeof args.timeout === "number" ? args.timeout : null;
			const title = typeof args.title === "string" && args.title.trim() ? args.title.trim() : null;
			const analysis = analyzeShellCommand(command);
			const risks: ApprovalRisk[] = analysis.destructive ? ["destructive_command"] : [];
			let effectiveCwd = cwd;
			if (args.cwd !== undefined) {
				try {
					const resolved = resolveJobCwd(args.cwd, cwd);
					const pathInfo = await canonicalizeTargetPath(resolved, cwd, workspaceCwd);
					effectiveCwd = pathInfo.canonicalTarget;
					if (!pathInfo.insideWorkspace) risks.push("outside_workspace");
				} catch {
					// Invalid cwd values are rejected by the job tool before spawning.
				}
			}
			const suggestedRule = risks.length > 0 ? null : suggestShellRule("job", command);
			const clippedCmd = clipApprovalText(command, PERMISSION_LIMITS.maxCommandChars).text;
			const targetSummary = clipApprovalText(
				`job start: ${command.replace(/\s+/g, " ").trim()}`,
				PERMISSION_LIMITS.maxSummaryChars,
			).text;
			return {
				kind: "job",
				toolName: "job",
				command,
				cwd: effectiveCwd,
				timeout,
				title,
				risks,
				suggestedRule,
				targetSummary,
				preview: { kind: "job", command: clippedCmd, cwd: effectiveCwd, title, timeout },
				canonicalDigest: digestValues(["job", "start", command, effectiveCwd, timeout]),
			};
		}
		if (toolName === "edit") {
			const rawPath = String(args.path ?? "");
			const pathInfo = await canonicalizeTargetPath(rawPath, cwd, workspaceCwd);
			const risks: ApprovalRisk[] = [];
			if (!pathInfo.insideWorkspace) risks.push("outside_workspace");
			if (pathInfo.protectedFile) risks.push("protected_path");
			const suggestedRule = risks.length > 0 ? null : "edit(workspace)";
			const displayPath = pathInfo.relativePath ?? pathInfo.canonicalTarget;
			const normalizedEdits = normalizeEditItems(args);
			const { diff, truncated } = buildEditDiffPreview(normalizedEdits);
			return {
				kind: "edit",
				toolName: "edit",
				path: displayPath,
				canonicalTarget: pathInfo.canonicalTarget,
				relativePath: pathInfo.relativePath,
				insideWorkspace: pathInfo.insideWorkspace,
				protectedFile: pathInfo.protectedFile,
				cwd,
				risks,
				suggestedRule,
				targetSummary: clipApprovalText(`edit ${displayPath}`, PERMISSION_LIMITS.maxSummaryChars).text,
				preview: { kind: "edit", path: displayPath, resolvedPath: pathInfo.canonicalTarget, diff, truncated },
				canonicalDigest: digestValues(["edit", pathInfo.canonicalTarget, normalizedEdits]),
			};
		}
		if (toolName === "write") {
			const rawPath = String(args.path ?? "");
			const content = String(args.content ?? "");
			const pathInfo = await canonicalizeTargetPath(rawPath, cwd, workspaceCwd);
			const risks: ApprovalRisk[] = [];
			if (!pathInfo.insideWorkspace) risks.push("outside_workspace");
			if (pathInfo.protectedFile) risks.push("protected_path");
			const suggestedRule = risks.length > 0 ? null : "write(workspace)";
			const displayPath = pathInfo.relativePath ?? pathInfo.canonicalTarget;
			const bytes = Buffer.byteLength(content, "utf8");
			const lines = content.length === 0 ? 0 : content.split("\n").length;
			const overwrite = existsSync(pathInfo.canonicalTarget);
			const clipped = clipApprovalText(content, PERMISSION_LIMITS.maxPreviewChars);
			return {
				kind: "write",
				toolName: "write",
				path: displayPath,
				canonicalTarget: pathInfo.canonicalTarget,
				relativePath: pathInfo.relativePath,
				insideWorkspace: pathInfo.insideWorkspace,
				protectedFile: pathInfo.protectedFile,
				cwd,
				risks,
				suggestedRule,
				targetSummary: clipApprovalText(`write ${displayPath}`, PERMISSION_LIMITS.maxSummaryChars).text,
				preview: {
					kind: "write",
					path: displayPath,
					resolvedPath: pathInfo.canonicalTarget,
					contentPreview: clipped.text,
					bytes,
					lines,
					overwrite,
					truncated: clipped.truncated,
				},
				canonicalDigest: digestValues([
					"write",
					pathInfo.canonicalTarget,
					createHash("sha256").update(content).digest("hex"),
				]),
			};
		}
		if (toolName.startsWith("mcp__")) {
			const meta = this.#mcp?.toolMetadata(toolName);
			const server = meta?.server ?? toolName.split("__")[1] ?? "mcp";
			const mcpTool = meta?.tool ?? toolName.split("__").slice(2).join("__") ?? toolName;
			const readOnly = meta?.readOnly ?? false;
			const destructive = meta?.destructive ?? false;
			const risks: ApprovalRisk[] = destructive ? ["mcp_destructive"] : [];
			const suggestedRule = risks.length > 0 ? null : `mcp(${server}:${mcpTool})`;
			let serialized = "{}";
			try {
				serialized = JSON.stringify(args ?? {}, null, 2);
			} catch {
				serialized = String(args);
			}
			const clipped = clipApprovalText(serialized, PERMISSION_LIMITS.maxPreviewChars);
			return {
				kind: "mcp",
				toolName,
				server,
				mcpTool,
				readOnly,
				destructive,
				cwd,
				risks,
				suggestedRule,
				targetSummary: clipApprovalText(`${server}:${mcpTool}`, PERMISSION_LIMITS.maxSummaryChars).text,
				preview: { kind: "mcp", server, tool: mcpTool, argsJson: clipped.text, truncated: clipped.truncated },
				canonicalDigest: digestValues(["mcp", toolName, serialized]),
			};
		}
		if (toolName === cuaRegisteredToolName("launch_app")) {
			if (!this.#computerUse || !this.#computerUse.isToolNamespaceEnabled) return null;
			const platform = resolveComputerUsePlatform(this.#computerUse.hostPlatform);
			if (platform === "unsupported") return null;
			const rawId = extractLaunchAppRawId(platform, args);
			if (!rawId || rawId.length > COMPUTER_USE_LIMITS.maxAppIdChars) return null;
			const suppliedName =
				typeof args.app_name === "string" ? args.app_name.trim().slice(0, COMPUTER_USE_LIMITS.maxAppNameChars) : "";
			const { normalizedId, securityClass } = this.#computerUse.classifyApp(rawId, suppliedName || undefined);
			// Prefer the catalog / saved app name over the model-supplied name to prevent approval card spoofing.
			const appName = this.#computerUse.lookupKnownAppName(normalizedId) || suppliedName || rawId;
			const risks: ApprovalRisk[] = securityClass === "sensitive" ? ["sensitive_app"] : [];
			const targetSummary = clipApprovalText(`computer: ${appName} (${rawId})`, PERMISSION_LIMITS.maxSummaryChars).text;
			return {
				kind: "computer_app",
				toolName,
				appId: normalizedId,
				displayId: rawId,
				appName,
				securityClass,
				cwd,
				risks,
				suggestedRule: null,
				targetSummary,
				preview: {
					kind: "computer_app",
					appId: normalizedId,
					displayId: rawId,
					appName,
					sensitive: securityClass === "sensitive",
				},
				canonicalDigest: digestValues(["computer_app", normalizedId]),
			};
		}
		return null;
	}

	async resolveOwner(
		conversationId: ConversationId,
		context: Context,
	): Promise<{
		readonly parentId: ConversationId;
		readonly scope: ToolApprovalScope;
		readonly subagentRole: SubagentRole | null;
		readonly subagentTitle: string | null;
		readonly delegationTaskId: number;
		readonly workspaceCwd: string;
	}> {
		const roleDoc = await this.harness.snapshot(SubagentDoc, conversationId, context);
		const isSub = !!roleDoc?.role && roleDoc.parentId !== null;
		const parentId = (isSub ? roleDoc.parentId : conversationId) as ConversationId;
		const conv = await this.harness.conversation(conversationId, context);
		const agent = conv ? await conv.agent(context) : undefined;
		const parentConv = isSub ? await this.harness.conversation(parentId, context) : conv;
		const parentAgent = parentConv ? await parentConv.agent(context) : agent;
		// Isolated subagents (e.g. Git worktree copies) must enforce workspace boundaries against their own `agent.cwd`
		// rather than the parent's `cwd`, so in-copy edits follow normal rules while writes to the parent are `outside_workspace`.
		const workspaceCwd = agent?.cwd || parentAgent?.cwd || "";

		if (!isSub) {
			return {
				parentId,
				scope: "main",
				subagentRole: null,
				subagentTitle: null,
				delegationTaskId: 0,
				workspaceCwd,
			};
		}

		const identity = (await this.harness.snapshot(SubagentsDoc, parentId, context))?.items.find(
			(a) => a.childId === conversationId,
		);
		const delegation = (await this.harness.snapshot(DelegationsDoc, parentId, context))?.items.find(
			(d) => d.childId === conversationId && d.historyThrough === undefined && d.taskId === identity?.activeRoundId,
		);
		return {
			parentId,
			scope: "subagent",
			subagentRole: roleDoc.role,
			subagentTitle: identity?.title ?? delegation?.title ?? null,
			delegationTaskId: delegation?.taskId ?? -1,
			workspaceCwd,
		};
	}

	async readPolicy(
		parentId: ConversationId,
		subagentRole: SubagentRole | null,
		context: Context,
	): Promise<PolicySnapshot> {
		const [globalState, sessionDoc, planDoc, computerAuthorizedMap] = await Promise.all([
			this.settings(context),
			this.harness.snapshot(SessionPermissionsDoc, parentId, context),
			this.harness.snapshot(PlanDoc, parentId, context),
			this.#computerUse
				? this.#computerUse.effectiveAuthorizedApps(parentId, context)
				: Promise.resolve(new Map<string, string>()),
		]);
		return {
			mode: sessionDoc?.mode ?? globalState.effective.defaultMode,
			parentPlanMode: planDoc?.mode ?? "normal",
			subagentRole,
			globalAllow: globalState.effective.allow,
			globalDeny: globalState.effective.deny,
			sessionAllow: sessionDoc?.allow ?? [],
			computerAuthorizedApps: new Set(computerAuthorizedMap.keys()),
			computerDeniedInRun: this.#computerUse ? this.#computerUse.deniedAppsInRun(parentId) : new Set(),
		};
	}

	/** Execution-side second-layer verification (guards against argument tampering or race conditions). */
	async assertAuthorized(
		toolName: string,
		args: Record<string, unknown>,
		api: ToolExecutionApi,
		context: Context,
	): Promise<void> {
		const owner = await this.resolveOwner(api.conversationId, context);
		const canonicalEnvCwd = api.env ? await api.env.canonicalPath(api.env.cwd, context) : undefined;
		const cwd = canonicalEnvCwd?.ok ? canonicalEnvCwd.value : owner.workspaceCwd;
		const desc = await this.buildDescriptor(toolName, args, cwd, owner.workspaceCwd || cwd);
		if (!desc) return;

		const policy = await this.readPolicy(owner.parentId, owner.subagentRole, context);
		const verdict = evaluateDescriptor(desc, policy);
		if (verdict.outcome === "deny") throw new Error(verdict.message);
		if (verdict.outcome === "allow") return;

		const item = (await api.snapshot(ApprovalsDoc, owner.parentId, context))?.items.find((a) => a.id === api.taskId);
		const norm = item ? normalizeApproval(item) : undefined;
		if (!norm || norm.status !== "allowed" || norm.canonicalDigest !== desc.canonicalDigest || norm.cwd !== cwd) {
			throw new Error(`Tool "${toolName}" approval missing or operation changed`);
		}
	}
}

function isControlledTool(name: string, args?: Record<string, unknown>): boolean {
	if (name === "bash" || name === "edit" || name === "write" || name.startsWith("mcp__")) return true;
	if (name === cuaRegisteredToolName("launch_app")) return true;
	if (name === "job") return !args || args.action === "start";
	return false;
}

/** Files up to this size get a content hash as their baseline; larger ones are told apart by size and mtime. */
const BASELINE_HASH_LIMIT = 4 * 1024 * 1024;

/** What a caller recorded after reading a path that did not exist; a hash or `stat:` string never equals it. */
const MISSING_BASELINE = "missing";

export function createApprovalExtension(service: () => ToolApprovals) {
	const baselines = new Map<string, string>();
	const locks = new Map<string, Promise<void>>();
	async function locked<T>(path: string, execute: () => Promise<T>) {
		const previous = locks.get(path);
		const { promise, resolve } = Promise.withResolvers<void>();
		locks.set(path, promise);
		try {
			await previous;
			return await execute();
		} finally {
			resolve();
			if (locks.get(path) === promise) locks.delete(path);
		}
	}

	return defineExtension({
		name: APPROVAL_EXTENSION_NAME,
		hooks: [
			hook(ToolTask, {
				beforeTool: async (call, api, context) => {
					if (!isControlledTool(call.name, call.arguments as Record<string, unknown> | undefined)) return undefined;
					const approvals = service();
					const owner = await approvals.resolveOwner(api.conversationId, context);
					if (owner.scope === "subagent" && owner.delegationTaskId < 0) {
						return { block: "Missing delegation" };
					}
					const conv = await approvals.harness.conversation(api.conversationId, context);
					if (!conv) return { block: "Missing conversation" };
					const agent = await conv.agent(context);
					if (!agent.cwd) return { block: "Missing working directory" };
					const cwd = await realpath(agent.cwd).catch(() => resolve(agent.cwd!));
					const workspaceCwd = owner.workspaceCwd
						? await realpath(owner.workspaceCwd).catch(() => resolve(owner.workspaceCwd))
						: cwd;

					const desc = await approvals.buildDescriptor(
						call.name,
						(call.arguments ?? {}) as Record<string, unknown>,
						cwd,
						workspaceCwd,
					);
					if (!desc) return undefined;

					// Check if an earlier pass already recorded a denial/cancellation for this exact task
					const existing = (await api.snapshot(ApprovalsDoc, owner.parentId, context))?.items.find(
						(a) => a.id === api.taskId,
					);
					if (existing?.status === "denied" || existing?.status === "cancelled") {
						const suffix = existing.reason ? ` Reason: ${existing.reason}` : "";
						return {
							block: `Tool "${call.name}" denied or cancelled by user.${suffix} Use another approach or report the limitation.`,
						};
					}

					const policy = await approvals.readPolicy(owner.parentId, owner.subagentRole, context);
					const verdict = evaluateDescriptor(desc, policy);
					if (verdict.outcome === "deny") return { block: verdict.message };
					if (verdict.outcome === "allow") return undefined;

					if (desc.kind === "computer_app" && !approvals.canPromptComputerApp()) {
						return {
							block:
								"Computer Use application authorization requires an active Web or Desktop UI client. Open Neko Web or Desktop to approve this application.",
						};
					}

					const item = await approvals.ensure(
						owner.parentId,
						{
							id: api.taskId,
							childId: owner.scope === "subagent" ? api.conversationId : 0,
							delegationTaskId: owner.delegationTaskId,
							callId: call.id,
							command: desc.kind === "bash" || desc.kind === "job" ? desc.command : desc.targetSummary,
							cwd: desc.kind === "bash" || desc.kind === "job" ? desc.cwd : cwd,
							timeout: desc.kind === "bash" || desc.kind === "job" ? desc.timeout : null,
							scope: owner.scope,
							subagentRole: owner.subagentRole,
							subagentTitle: owner.subagentTitle,
							viaCodemode: call.parent !== undefined,
							toolName: desc.toolName,
							targetSummary: desc.targetSummary,
							preview: desc.preview,
							canonicalDigest: desc.canonicalDigest,
							risk: desc.risks,
							suggestedRule: desc.suggestedRule,
						},
						context,
					);
					if (item.status === "pending") {
						return { sleep: { signals: [ApprovalSignal.key(item.version)] } };
					}
					if (item.status === "allowed") return undefined;
					const suffix = item.reason ? ` Reason: ${item.reason}` : "";
					return {
						block: `Tool "${call.name}" denied or cancelled by user.${suffix} Use another approach or report the limitation.`,
					};
				},
				afterTool: async (call, _result, api, context) => {
					if (!isControlledTool(call.name)) return undefined;
					const approvals = service();
					const owner = await approvals.resolveOwner(api.conversationId, context);
					await approvals.cancelTask(owner.parentId, api.taskId, context);
					return undefined;
				},
			}),
		],
		wraps: (
			[
				[createBashTool(), "bash"],
				[createReadTool(), "read"],
				[createEditTool(), "edit"],
				[createWriteTool(), "write"],
			] as readonly [ToolRegistration, "bash" | "edit" | "write" | "read"][]
		).map(
			([reference, toolName]): Wrap =>
				wrapTool(reference, (inner) => ({
					...inner,
					execute: async (args, api, context) => {
						if (toolName !== "read")
							await service().assertAuthorized(toolName, args as Record<string, unknown>, api, context);
						const path = (args as { path?: string }).path;
						const env = api.env;
						if (!path || !env || toolName === "bash") return inner.execute(args, api, context);
						const cwd = (await api.agent(context)).cwd ?? process.cwd();
						const { canonicalTarget: target } = await canonicalizeTargetPath(path, cwd, cwd);
						const key = `${api.conversationId}:${target}`;
						const version = async () => {
							// Hash in chunks so a partial read of a large file never buffers it in full.
							const opened = await env.openBinaryReader(target, undefined, context);
							if (!opened.ok) return opened.error.code === "not_found" ? null : undefined;
							const reader = opened.value;
							try {
								const info = await reader.info(context);
								if (!info.ok || info.value.kind !== "file") return undefined;
								// A file this large is rarely edited and a read is paged, so size and mtime stand in for a hash.
								if (info.value.size > BASELINE_HASH_LIMIT) return `stat:${info.value.size}:${info.value.mtimeMs}`;
								const digest = createHash("sha256");
								for (let offset = 0; offset < info.value.size; ) {
									const chunk = await reader.read(offset, Math.min(65536, info.value.size - offset), context);
									if (!chunk.ok || !chunk.value.length) return undefined;
									digest.update(chunk.value);
									offset += chunk.value.length;
								}
								return digest.digest("hex");
							} finally {
								await reader.close(context);
							}
						};
						const remember = (value: string) => {
							if (baselines.size >= 4096) baselines.delete(baselines.keys().next().value!);
							baselines.set(key, value);
						};
						return locked(target, async () => {
							context.abortSignal?.throwIfAborted();
							const before = await version();
							const expected = baselines.get(key);
							// Reading a path that is not there is a baseline too: a file created afterwards must be read first.
							if (toolName === "read" && before === null) remember(MISSING_BASELINE);
							if (toolName !== "read") {
								const parent =
									(await api.snapshot(SubagentDoc, api.conversationId, context))?.parentId ?? api.conversationId;
								const parallel = (await api.snapshot(DelegationsDoc, parent as ConversationId, context))?.items.some(
									(r) => r.role === "coder" && r.historyThrough === undefined && activeRound(r),
								);
								if (parallel || expected !== undefined) {
									const current =
										before === null
											? expected === undefined || expected === MISSING_BASELINE
											: before !== undefined && before === expected;
									if (!current) throw new Error(`File conflict: read ${path} again before writing.`);
								}
							}
							const result = await inner.execute(args, api, context);
							if (result.kind === undefined && !result.isError) {
								const after = await version();
								if (after && (toolName !== "read" || before === after)) remember(after);
								else baselines.delete(key);
							}
							return result;
						});
					},
				})),
		),
	});
}

export async function prepareApprovalConversations(
	harness: Harness,
	ids: ConversationId[],
	extension: ReturnType<typeof createApprovalExtension>,
	context: Context,
) {
	for (const id of ids) {
		const role = (await harness.snapshot(SubagentDoc, id, context))?.role;
		if (role === "plan") continue;
		const conv = await harness.conversation(id, context);
		if (!conv) continue;
		const agent = await conv.agent(context);
		const hasExt = agent.extensions.some((e) => e.name === APPROVAL_EXTENSION_NAME);
		const needsBash =
			role === "explore" &&
			!(await harness.snapshot(SubagentDoc, id, context))?.allowed &&
			!enabledTools(agent).some((t) => t.name === "bash");
		if (hasExt && !needsBash) continue;
		await harness.commit(
			(tx) =>
				configure(tx, id, {
					...(needsBash ? { tools: [...enabledTools(agent).filter((t) => t.name !== "bash"), createBashTool()] } : {}),
					extensions: { add: [extension] },
				}),
			context,
		);
	}
}
