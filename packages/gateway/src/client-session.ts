/** Shared browser-safe connection and first-snapshot orchestration. Native handles pass through unchanged. */
import type { Contract, Ctx, Host, Link } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";
import type { QuotaState } from "@neko-harness/core";
import { APPLICATION_PROTOCOL, ApplicationProtocolError } from "@neko-harness/core/application-version";
import { supportsModelLogin } from "@neko-harness/core/credential-providers";
import {
	encodeSubagentTarget,
	NekoApplicationInfo,
	type NekoAttachment,
	NekoChat,
	NekoCodemodeSettings,
	NekoComputerUse,
	NekoContextSettings,
	NekoCredentials,
	NekoCustomProviders,
	NekoDefaultModel,
	NekoMcp,
	NekoModelCatalog,
	NekoModelQuota,
	NekoModels,
	NekoNetworkProxy,
	NekoPermissions,
	NekoRoles,
	NekoSearchSettings,
	NekoSessionDirectory,
	NekoSessionManagement,
	NekoSkillMarket,
	NekoStorage,
	NekoSubagent,
	NekoWorkspaceFiles,
	NekoWorkspaces,
	type WireChangeDetail,
	type WireChangeList,
	type WireChangeSummary,
	type WireGitBaseDiff,
	type WireGitBaseStatus,
	type WireGitCommitMessageResult,
	type WireGitCommitResult,
	type WireGitDiff,
	type WireGitScope,
	type WireGitStatus,
	type WireGitSummary,
	type WireJobOutput,
	type WireJobSummary,
	type WirePlanDecision,
	type WirePlanRecord,
	type WirePlanView,
	type WireQuestionList,
	type WireQuestionRecord,
	type WireQuestionResponse,
	type WireQuestionSummary,
	type WireQueuedInput,
	type WireRunFailure,
	type WireSteerResult,
	type WireTodoList,
	type WireWithdrawResult,
	type WireWorkspaceDir,
	type WireWorkspaceFile,
	type WireWorktreeApplyResult,
	type WireWorktreeDiscardResult,
	type WireWorktreePreflight,
	wrapClientRef,
} from "./contract.ts";
import { createClientHost, type GatewayLink, observableLink } from "./link.ts";
import { type SubagentClient, subagentClient } from "./subagent-client.ts";
import { safeValue, subscribeNative, subscribeState, waitForLive } from "./watch.ts";

export type { QuotaEntry, QuotaState } from "@neko-harness/core";
export {
	type QuotaRow,
	type QuotaScope,
	type QuotaUnit,
	quotaCountdown,
	quotaDisplay,
	quotaDuration,
	quotaSpan,
} from "./quota-display.ts";
export { safeValue, subscribeNative, subscribeState, waitForLive };

/** The gateway behind the link is not the one the caller discovered (its server id differs). */
export class GatewayIdentityError extends Error {
	constructor() {
		super("Gateway identity mismatch");
		this.name = "GatewayIdentityError";
	}
}

/** Verifies from the gateway's own application info that it is the expected server before anything else is sent to it. */
export async function assertGatewayIdentity(host: Host, serverId: string, signal?: AbortSignal): Promise<void> {
	const ctx = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
	const application = await host.get(NekoApplicationInfo, {}, ctx);
	try {
		if (application.info.value.serverId !== serverId) throw new GatewayIdentityError();
	} finally {
		application.release();
	}
}

export const JOBS_UNSUPPORTED = "This gateway does not support background jobs. Restart the gateway to enable them.";

export type JobsClient = {
	/** False for a gateway built before background jobs: the view carries no `jobs` field at all. */
	readonly supported: boolean;
	/** Current summaries; empty when unsupported. */
	list(): readonly WireJobSummary[];
	output(jobId: string, since?: number, options?: { waitMs?: number }): Promise<WireJobOutput>;
	stop(jobId: string): Promise<WireJobSummary>;
	restart(jobId: string): Promise<WireJobSummary>;
};

const isLegacyWaitMsError = (error: unknown): boolean => {
	const message = error instanceof Error ? error.message : String(error);
	return /waitMs|unexpected|additional|schema|invalid.*args/i.test(message);
};

/** Capability-probed access to a chat's background jobs; an old gateway degrades instead of failing. */
export function jobsClient(chat: NekoChat): JobsClient {
	const supported = () => safeValue(chat.view)?.jobs !== undefined;
	const require = () => {
		if (!supported()) throw new Error(JOBS_UNSUPPORTED);
	};
	let longPollSupported = true;
	return {
		get supported() {
			return supported();
		},
		list: () => safeValue(chat.view)?.jobs ?? [],
		async output(jobId, since, options) {
			require();
			const base = { jobId, ...(since === undefined ? {} : { since }) };
			const waitMs = options?.waitMs;
			if (!waitMs || waitMs <= 0 || !longPollSupported) return chat.jobOutput(base);
			try {
				return await chat.jobOutput({ ...base, waitMs });
			} catch (error) {
				if (isLegacyWaitMsError(error)) {
					longPollSupported = false;
					return chat.jobOutput(base);
				}
				throw error;
			}
		},
		async stop(jobId) {
			require();
			return chat.jobStop({ jobId });
		},
		async restart(jobId) {
			require();
			if (typeof chat.jobRestart !== "function") throw new Error(JOBS_UNSUPPORTED);
			return chat.jobRestart({ jobId });
		},
	};
}

export const QUEUE_UNSUPPORTED =
	"This gateway does not support queued message controls. Restart the gateway to enable them.";

export type QueueClient = {
	/** False for a gateway built before queue visibility: the view carries no `queued` field at all. */
	readonly supported: boolean;
	/** Current queued user inputs; empty when unsupported. */
	list(): readonly WireQueuedInput[];
	/** Turn a queued message into a steer; the returned id replaces the old one. */
	steer(id: number): Promise<WireSteerResult>;
	withdraw(id: number): Promise<WireWithdrawResult>;
};

/** Capability-probed access to a chat's queued inputs; an old gateway degrades instead of failing. */
export function queueClient(chat: NekoChat): QueueClient {
	const supported = () => safeValue(chat.view)?.queued !== undefined;
	return {
		get supported() {
			return supported();
		},
		list: () => safeValue(chat.view)?.queued ?? [],
		async steer(id) {
			if (!supported()) throw new Error(QUEUE_UNSUPPORTED);
			return chat.steer({ id });
		},
		async withdraw(id) {
			if (!supported()) throw new Error(QUEUE_UNSUPPORTED);
			return chat.withdraw({ id });
		},
	};
}

export const TODOS_UNSUPPORTED = "This gateway does not support todos. Restart the gateway to enable them.";

export type TodosClient = {
	/** False for a gateway built before todos: the view carries no `todos` field at all. */
	readonly supported: boolean;
	/** The current list; empty when unsupported. */
	list(): WireTodoList;
};

const NO_TODOS: WireTodoList = { revision: 0, items: [] };

/** Capability-probed read access to a chat's todo list; users never write it. */
export function todosClient(chat: NekoChat): TodosClient {
	return {
		get supported() {
			return safeValue(chat.view)?.todos !== undefined;
		},
		list: () => safeValue(chat.view)?.todos ?? NO_TODOS,
	};
}

export const QUESTIONS_UNSUPPORTED = "This gateway does not support questions. Restart the gateway to enable them.";

export type QuestionsClient = {
	/** False for a gateway built before ask_user: the view carries no `questions` field at all. */
	readonly supported: boolean;
	readonly revision: number;
	/** Questions waiting for the user, oldest first; empty when unsupported. */
	pending(): readonly WireQuestionSummary[];
	/** The full record, or `null` when this session has no such question. */
	get(id: number): Promise<WireQuestionRecord | null>;
	/** Answer or skip; resolves to the saved record, which is the first valid decision and may not be this one. */
	respond(input: { id: number; version: string; response: WireQuestionResponse }): Promise<WireQuestionRecord>;
};

const NO_QUESTIONS: WireQuestionList = { revision: 0, pending: [] };

/** Capability-probed access to a chat's open questions; an old gateway degrades instead of failing. */
export function questionsClient(chat: NekoChat): QuestionsClient {
	const list = () => safeValue(chat.view)?.questions ?? NO_QUESTIONS;
	const supported = () => safeValue(chat.view)?.questions !== undefined;
	return {
		get supported() {
			return supported();
		},
		get revision() {
			return list().revision;
		},
		pending: () => list().pending,
		async get(id) {
			if (!supported()) throw new Error(QUESTIONS_UNSUPPORTED);
			return chat.questionGet({ id });
		},
		async respond(input) {
			if (!supported()) throw new Error(QUESTIONS_UNSUPPORTED);
			return chat.questionRespond(input);
		},
	};
}

export const PLAN_UNSUPPORTED = "This gateway does not support plan mode. Restart the gateway to enable it.";

export type PlanClient = {
	/** False for a gateway built before plan mode: the view carries no `plan` field at all. */
	readonly supported: boolean;
	/** Mode, revision and newest plan; `undefined` when unsupported. */
	view(): WirePlanView | undefined;
	get(version: string): Promise<WirePlanRecord | null>;
	/** Approve or ask for changes; resolves to the saved record, which is the first valid decision and may not be this one. */
	respond(input: { version: string; decision: WirePlanDecision }): Promise<WirePlanRecord>;
	/** Enter or leave plan mode; rejected while the session is running. */
	setMode(mode: "normal" | "plan"): Promise<WirePlanView>;
};

/** Capability-probed access to a chat's plan mode; an old gateway degrades instead of failing. */
export function planClient(chat: NekoChat): PlanClient {
	const supported = () => safeValue(chat.view)?.plan !== undefined;
	return {
		get supported() {
			return supported();
		},
		view: () => safeValue(chat.view)?.plan,
		async get(version) {
			if (!supported()) throw new Error(PLAN_UNSUPPORTED);
			return chat.planGet({ version });
		},
		async respond(input) {
			if (!supported()) throw new Error(PLAN_UNSUPPORTED);
			return chat.planRespond(input);
		},
		async setMode(mode) {
			if (!supported()) throw new Error(PLAN_UNSUPPORTED);
			return chat.planMode({ mode });
		},
	};
}

export const CONTINUE_UNSUPPORTED = "This gateway cannot continue a run. Restart the gateway to enable it.";

export type ContinueClient = {
	/** False for a gateway built before "continue": the view carries no `continuable` marker. */
	readonly supported: boolean;
	/** Why the newest run ended without an answer; `undefined` when there is none or it is unsupported. */
	failure(): WireRunFailure | undefined;
	/** Run again on the context as it is; rejects with `CONTINUE_BUSY` / `CONTINUE_UNAVAILABLE` from the gateway. */
	continueRun(): Promise<void>;
};

/** Capability-probed access to a chat's run failure and "continue"; an old gateway degrades instead of failing. */
export function continueClient(chat: NekoChat): ContinueClient {
	const supported = () => safeValue(chat.view)?.continuable === true;
	return {
		get supported() {
			return supported();
		},
		failure: () => (supported() ? safeValue(chat.view)?.runFailure : undefined),
		async continueRun() {
			if (!supported()) throw new Error(CONTINUE_UNSUPPORTED);
			await chat.continueRun();
		},
	};
}

export const WORKSPACE_UNSUPPORTED =
	"This gateway does not support the workspace browser. Restart the gateway to enable it.";

export const GIT_UNSUPPORTED =
	"This gateway does not support workspace Git controls. Restart the gateway to enable them.";

export type WorkspaceClient = {
	/** False for a gateway built before file browsing: the view carries no `changes` summary at all. */
	readonly supported: boolean;
	/** False for a gateway built before workspace Git integration: the view carries no `gitChanges` field. */
	readonly gitSupported: boolean;
	/** Summary of agent edit/write changes; `undefined` when unsupported. */
	summary(): WireChangeSummary | undefined;
	/** Summary of workspace Git status; `undefined` when unsupported by the gateway. */
	gitSummary(): WireGitSummary | undefined;
	dir(path: string, signal?: AbortSignal): Promise<WireWorkspaceDir>;
	file(path: string, signal?: AbortSignal): Promise<WireWorkspaceFile>;
	changes(): Promise<WireChangeList>;
	change(path: string): Promise<WireChangeDetail | null>;
	gitStatus(signal?: AbortSignal): Promise<WireGitStatus>;
	gitDiff(path: string, scope: WireGitScope, signal?: AbortSignal): Promise<WireGitDiff>;
	gitStage(
		input: { readonly paths?: readonly string[]; readonly all?: boolean },
		signal?: AbortSignal,
	): Promise<WireGitStatus>;
	gitUnstage(
		input: { readonly paths?: readonly string[]; readonly all?: boolean },
		signal?: AbortSignal,
	): Promise<WireGitStatus>;
	gitDiscard(
		input: {
			readonly path?: string;
			readonly paths?: readonly string[];
			readonly scope: WireGitScope;
			readonly confirmUntracked?: boolean;
		},
		signal?: AbortSignal,
	): Promise<WireGitStatus>;
	gitCommit(message: string, signal?: AbortSignal): Promise<WireGitCommitResult>;
	gitGenerateCommitMessage(signal?: AbortSignal): Promise<WireGitCommitMessageResult>;
	subagentWorktreeStatus(agentId: string, signal?: AbortSignal): Promise<WireGitBaseStatus>;
	subagentWorktreeDiff(agentId: string, path: string, signal?: AbortSignal): Promise<WireGitBaseDiff>;
	subagentWorktreePreflight(agentId: string, signal?: AbortSignal): Promise<WireWorktreePreflight>;
	subagentWorktreeApply(agentId: string, signal?: AbortSignal): Promise<WireWorktreeApplyResult>;
	subagentWorktreeDiscard(
		agentId: string,
		options?: { readonly force?: boolean },
		signal?: AbortSignal,
	): Promise<WireWorktreeDiscardResult>;
};

/** Capability-probed access to a chat's workspace files, agent changes, and Git controls. */
export function workspaceClient(chat: NekoChat, host?: Host): WorkspaceClient {
	const supported = () => safeValue(chat.view)?.changes !== undefined;
	const gitSupported = () => safeValue(chat.view)?.gitChanges !== undefined;
	const guard = () => {
		if (!supported()) throw new Error(WORKSPACE_UNSUPPORTED);
	};
	const guardGit = () => {
		if (!gitSupported()) throw new Error(GIT_UNSUPPORTED);
	};
	// A caller signal cancels the request through a root context; without one the plain call is used.
	const call = <T>(signal: AbortSignal | undefined, run: (ctx?: Ctx) => Promise<T>) =>
		signal && host ? host.root((ctx) => run(ctx), withAbortSignal(signal, BACKGROUND_CONTEXT)) : run();
	return {
		get supported() {
			return supported();
		},
		get gitSupported() {
			return gitSupported();
		},
		summary: () => safeValue(chat.view)?.changes,
		gitSummary: () => safeValue(chat.view)?.gitChanges,
		async dir(path, signal) {
			guard();
			return call(signal, (ctx) => chat.workspaceDir({ path }, ctx));
		},
		async file(path, signal) {
			guard();
			return call(signal, (ctx) => chat.workspaceFile({ path }, ctx));
		},
		async changes() {
			guard();
			return chat.changesList();
		},
		async change(path) {
			guard();
			return chat.changeGet({ path });
		},
		async gitStatus(signal) {
			guardGit();
			return call(signal, (ctx) => chat.gitStatus(ctx));
		},
		async gitDiff(path, scope, signal) {
			guardGit();
			return call(signal, (ctx) => chat.gitDiff({ path, scope }, ctx));
		},
		async gitStage(input, signal) {
			guardGit();
			return call(signal, (ctx) =>
				chat.gitStage(
					{
						...(input.paths !== undefined ? { paths: [...input.paths] } : {}),
						...(input.all !== undefined ? { all: input.all } : {}),
					},
					ctx,
				),
			);
		},
		async gitUnstage(input, signal) {
			guardGit();
			return call(signal, (ctx) =>
				chat.gitUnstage(
					{
						...(input.paths !== undefined ? { paths: [...input.paths] } : {}),
						...(input.all !== undefined ? { all: input.all } : {}),
					},
					ctx,
				),
			);
		},
		async gitDiscard(input, signal) {
			guardGit();
			return call(signal, (ctx) =>
				chat.gitDiscard(
					{
						...(input.path !== undefined ? { path: input.path } : {}),
						...(input.paths !== undefined ? { paths: [...input.paths] } : {}),
						scope: input.scope,
						...(input.confirmUntracked !== undefined ? { confirmUntracked: input.confirmUntracked } : {}),
					},
					ctx,
				),
			);
		},
		async gitCommit(message, signal) {
			guardGit();
			return call(signal, (ctx) => chat.gitCommit({ message }, ctx));
		},
		async gitGenerateCommitMessage(signal) {
			guardGit();
			return call(signal, (ctx) => chat.gitGenerateCommitMessage(ctx));
		},
		async subagentWorktreeStatus(agentId, signal) {
			return call(signal, (ctx) => chat.subagentWorktreeStatus({ agentId }, ctx));
		},
		async subagentWorktreeDiff(agentId, path, signal) {
			return call(signal, (ctx) => chat.subagentWorktreeDiff({ agentId, path }, ctx));
		},
		async subagentWorktreePreflight(agentId, signal) {
			return call(signal, (ctx) => chat.subagentWorktreePreflight({ agentId }, ctx));
		},
		async subagentWorktreeApply(agentId, signal) {
			return call(signal, (ctx) => chat.subagentWorktreeApply({ agentId }, ctx));
		},
		async subagentWorktreeDiscard(agentId, options, signal) {
			return call(signal, (ctx) =>
				chat.subagentWorktreeDiscard(
					{ agentId, ...(options?.force !== undefined ? { force: options.force } : {}) },
					ctx,
				),
			);
		},
	};
}

type ModelQuotaClient = {
	subscribe(fn: (state: QuotaState) => void): () => void;
	request(provider: string, manual?: boolean): void;
};

// Probe once per connection, never as part of ready(). A peer that predates quota may not serve it.
function modelQuotaClient(hold: () => NekoModelQuota, keep: (() => void)[]): ModelQuotaClient {
	const listeners = new Set<(state: QuotaState) => void>();
	let current: QuotaState = { revision: 0, items: {} };
	let closed = false;
	let binding: Promise<NekoModelQuota | undefined> | undefined;
	function publish(next: QuotaState) {
		current = next;
		for (const fn of listeners) {
			try {
				fn(next);
			} catch {
				// A faulty optional view must not interrupt delivery or closing the connection.
			}
		}
	}
	keep.push(() => {
		closed = true;
		publish({ revision: 0, items: {} });
		listeners.clear();
	});
	async function bind() {
		const ref = hold();
		try {
			await waitForLive(ref);
		} catch {
			ref.release();
			return;
		}
		if (closed) return;
		keep.push(
			subscribeState(ref.snapshot, (state) => {
				if (!closed && state.revision >= current.revision) publish(state);
			}),
			subscribeNative(ref.state, (state) => {
				if (!closed && state.kind !== "live") publish({ revision: 0, items: {} });
			}),
		);
		return ref;
	}
	function connect() {
		binding ??= bind().catch(() => undefined);
		return binding;
	}
	return {
		subscribe(fn) {
			fn(current);
			if (closed) return () => {};
			listeners.add(fn);
			void connect();
			return () => listeners.delete(fn);
		},
		request(provider, manual = false) {
			if (closed || !supportsModelLogin(provider)) return;
			void connect()
				.then((ref) => {
					if (!closed) return ref?.request({ provider, manual });
				})
				.catch(() => {});
		},
	};
}

export type NekoGatewayConnection = {
	readonly application: NekoApplicationInfo;
	readonly host: Host;
	readonly link: GatewayLink;
	readonly directory: NekoSessionDirectory;
	readonly management: NekoSessionManagement;
	readonly modelCatalog: NekoModelCatalog;
	readonly models: NekoModels;
	readonly workspaces: NekoWorkspaces;
	readonly workspaceFiles: NekoWorkspaceFiles;
	readonly credentials: NekoCredentials;
	readonly modelQuota?: ModelQuotaClient;
	readonly searchSettings: NekoSearchSettings;
	readonly contextSettings: NekoContextSettings;
	readonly codemodeSettings: NekoCodemodeSettings;
	readonly permissions: NekoPermissions;
	readonly computerUse: NekoComputerUse;
	readonly defaultModel: NekoDefaultModel;
	readonly mcp: NekoMcp;
	readonly roles: NekoRoles;
	readonly storage: NekoStorage;
	readonly networkProxy: NekoNetworkProxy;
	readonly customProviders: NekoCustomProviders;
	readonly skillMarket: NekoSkillMarket;
	readonly attachment: NekoAttachment | undefined;
	ready(signal?: AbortSignal): Promise<void>;
	attach(id: string, ctx?: Context): Promise<NekoChat>;
	subagent(target: number | string): SubagentClient;
	detach(): Promise<void>;
	close(): Promise<void>;
};

export function createGatewayConnection(
	link: Link,
	serverId: string,
	options: { readonly readyTimeoutMs?: number; readonly computerUseUi?: boolean } = {},
): NekoGatewayConnection {
	const readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;
	const computerUseUi = options.computerUseUi === true;
	const observed = observableLink(link);
	let protocolMismatch = observed.protocolError === true;
	const linkClosed = new AbortController();
	observed.onProtocolError?.(() => {
		protocolMismatch = true;
		linkClosed.abort(new ApplicationProtocolError());
	});
	observed.onClose(() => {
		if (observed.protocolError) protocolMismatch = true;
		linkClosed.abort(new Error("Gateway connection closed"));
	});
	const host = createClientHost(observed, {
		onProtocolMismatch: () => {
			protocolMismatch = true;
			linkClosed.abort(new ApplicationProtocolError());
		},
	});
	const get = <C extends Contract>(type: C) => wrapClientRef(host.hold(type, {} as never, BACKGROUND_CONTEXT));
	const application = get(NekoApplicationInfo);
	const keep: (() => void)[] = [subscribeState(application.info, () => {})];
	let business: ReturnType<typeof bindBusiness> | undefined;
	let protocolChecked = false;
	function bindBusiness() {
		const directory = get(NekoSessionDirectory),
			management = get(NekoSessionManagement),
			models = get(NekoModels),
			modelCatalog = get(NekoModelCatalog),
			workspaces = get(NekoWorkspaces),
			workspaceFiles = get(NekoWorkspaceFiles),
			credentials = get(NekoCredentials),
			searchSettings = get(NekoSearchSettings),
			contextSettings = get(NekoContextSettings),
			codemodeSettings = get(NekoCodemodeSettings),
			permissions = get(NekoPermissions),
			defaultModel = get(NekoDefaultModel),
			mcp = get(NekoMcp),
			networkProxy = get(NekoNetworkProxy),
			customProviders = get(NekoCustomProviders),
			skillMarket = get(NekoSkillMarket);
		keep.push(
			subscribeState(directory.snapshot, () => {}),
			subscribeState(workspaces.snapshot, () => {}),
			subscribeState(modelCatalog.snapshot, () => {}),
			subscribeState(credentials.snapshot, () => {}),
			subscribeState(searchSettings.snapshot, () => {}),
			subscribeState(contextSettings.snapshot, () => {}),
			subscribeState(codemodeSettings.snapshot, () => {}),
			subscribeState(permissions.snapshot, () => {}),
			subscribeState(defaultModel.snapshot, () => {}),
			subscribeState(mcp.snapshot, () => {}),
			subscribeState(networkProxy.snapshot, () => {}),
			subscribeState(customProviders.snapshot, () => {}),
		);
		return {
			directory,
			management,
			models,
			modelCatalog,
			workspaces,
			workspaceFiles,
			credentials,
			modelQuota: modelQuotaClient(() => get(NekoModelQuota), keep),
			searchSettings,
			contextSettings,
			codemodeSettings,
			permissions,
			defaultModel,
			mcp,
			networkProxy,
			customProviders,
			skillMarket,
		};
	}
	const services = () => {
		if (!protocolChecked) throw new Error("Gateway protocol not checked");
		if (!business) business = bindBusiness();
		return business;
	};
	const ensureComputerUse = (): NekoComputerUse => {
		services();
		if (!computerUse) {
			computerUse = get(NekoComputerUse);
			keep.push(subscribeState(computerUse.snapshot, () => {}));
		}
		return computerUse;
	};
	const checkReady = async (signal?: AbortSignal) => {
		await waitForLive(application, signal, readyTimeoutMs);
		const info = application.info.value;
		// Identity is verified from the gateway's own state before any business service is bound.
		if (info.serverId !== serverId) throw new GatewayIdentityError();
		if (info.protocolVersion !== APPLICATION_PROTOCOL) throw new ApplicationProtocolError();
		protocolChecked = true;
		const {
			directory,
			management,
			models,
			modelCatalog,
			workspaces,
			credentials,
			searchSettings,
			contextSettings,
			codemodeSettings,
			permissions,
			defaultModel,
			mcp,
			networkProxy,
			customProviders,
			workspaceFiles,
			skillMarket,
		} = services();
		const computerUseRef = computerUseUi ? ensureComputerUse() : undefined;
		await Promise.all(
			[
				directory,
				management,
				models,
				modelCatalog,
				workspaces,
				credentials,
				searchSettings,
				contextSettings,
				codemodeSettings,
				permissions,
				...(computerUseRef ? [computerUseRef] : []),
				defaultModel,
				mcp,
				networkProxy,
				customProviders,
				workspaceFiles,
				skillMarket,
			].map((ref) => waitForLive(ref, signal, readyTimeoutMs)),
		);
	};
	let computerUse: NekoComputerUse | undefined;
	let roles: NekoRoles | undefined;
	let storage: NekoStorage | undefined;
	let chat: NekoChat | undefined;
	let attachment: NekoAttachment | undefined;
	let stopView: (() => void) | undefined;
	let closed = false;
	let closing: Promise<void> | undefined;
	const connection: NekoGatewayConnection = {
		application,
		subagent(target) {
			if (!attachment) throw new Error("No active session");
			const currentAttachment = attachment;
			return subagentClient(() =>
				wrapClientRef(
					host.hold(NekoSubagent, { ...currentAttachment, target: encodeSubagentTarget(target) }, BACKGROUND_CONTEXT),
				),
			);
		},
		host,
		link: observed,
		get directory() {
			return services().directory;
		},
		get management() {
			return services().management;
		},
		get modelCatalog() {
			return services().modelCatalog;
		},
		get models() {
			return services().models;
		},
		get workspaces() {
			return services().workspaces;
		},
		get workspaceFiles() {
			return services().workspaceFiles;
		},
		get credentials() {
			return services().credentials;
		},
		get modelQuota() {
			return services().modelQuota;
		},
		get searchSettings() {
			return services().searchSettings;
		},
		get contextSettings() {
			return services().contextSettings;
		},
		get codemodeSettings() {
			return services().codemodeSettings;
		},
		get permissions() {
			return services().permissions;
		},
		get computerUse() {
			return ensureComputerUse();
		},
		get defaultModel() {
			return services().defaultModel;
		},
		get mcp() {
			return services().mcp;
		},
		get roles() {
			services();
			roles ??= get(NekoRoles);
			return roles;
		},
		get storage() {
			services();
			storage ??= get(NekoStorage);
			return storage;
		},
		get networkProxy() {
			return services().networkProxy;
		},
		get customProviders() {
			return services().customProviders;
		},
		get skillMarket() {
			return services().skillMarket;
		},
		get attachment() {
			return attachment;
		},
		async ready(signal) {
			try {
				await checkReady(signal ? AbortSignal.any([signal, linkClosed.signal]) : linkClosed.signal);
			} catch (error) {
				// Another Chord protocol version, or a peer (e.g. a Pi <= 1.5 JSON gateway) whose handshake we cannot parse.
				if (protocolMismatch || observed.protocolError) throw new ApplicationProtocolError();
				throw error;
			}
		},
		async attach(sessionId: string, ctx?: Context): Promise<NekoChat> {
			const next = await connection.management.attach(sessionId, ctx);
			if (
				chat?.state.value.kind === "live" &&
				safeValue(chat.view) !== undefined &&
				attachment?.attachmentId === next.attachmentId
			)
				return chat;
			stopView?.();
			chat?.release();
			attachment = next;
			const current = wrapClientRef(host.hold(NekoChat, next, BACKGROUND_CONTEXT));
			chat = current;
			stopView = subscribeState(current.view, () => {});
			try {
				await waitForLive(current, ctx?.abortSignal, readyTimeoutMs);
				if (current !== chat) throw new Error("Attachment changed");
				return current;
			} catch (error) {
				current.release();
				if (current === chat) {
					stopView?.();
					stopView = undefined;
					chat = undefined;
					attachment = undefined;
				}
				throw error;
			}
		},
		async detach() {
			stopView?.();
			stopView = undefined;
			chat?.release();
			chat = undefined;
			attachment = undefined;
			if (!closed) await connection.management.detach();
		},
		async close() {
			if (closing) return closing;
			closed = true;
			roles?.release();
			storage?.release();
			closing = (async () => {
				stopView?.();
				chat?.release();
				for (const stop of keep) stop();
				await host.close(BACKGROUND_CONTEXT);
			})();
			return closing;
		},
	};
	observed.onClose(() => {
		void connection.close().catch(() => {});
	});
	return connection;
}

const READY_TIMEOUT_MS = 5000;

export type { ModelCatalogState } from "./contract.ts";
export { type LoginClient, type LoginStep, startModelLogin } from "./login-client.ts";
