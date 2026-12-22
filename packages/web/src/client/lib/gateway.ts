import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type {
	ChatView,
	NekoConversationChange,
	NekoModelRef,
	NekoSelectableModel,
	NekoSkillInfo,
} from "@neko-harness/core";
import { ApplicationProtocolError, type UpdateState } from "@neko-harness/core/application-version";
import type { ComputerUsePermissionAction } from "@neko-harness/core/computer-use";
import type { ForkAnchor } from "@neko-harness/core/fork-anchor";
import { downloadImage, type ImageFile, uploadImage } from "@neko-harness/core/image-transfer";
import type { ApprovalDecision, PermissionMode, PermissionRuleListKind } from "@neko-harness/core/permissions";
import type { SearchProviderId } from "@neko-harness/core/search-providers";
import { byMessage, byVisited } from "@neko-harness/core/session-display";
import {
	continueClient,
	createGatewayConnection,
	jobsClient,
	type ModelCatalogState,
	type NekoGatewayConnection,
	planClient,
	type QuotaState,
	questionsClient,
	queueClient,
	safeValue,
	subscribeState,
	workspaceClient,
} from "@neko-harness/gateway/client-session";
import { boundedWebSocketLink } from "@neko-harness/gateway/link";
import type {
	NekoBrowseOptions,
	NekoChat,
	NekoCodemodeSettings,
	NekoCodemodeSettingsState,
	NekoComputerUse,
	NekoComputerUseState,
	NekoComputerUseStopResult,
	NekoContextSettings,
	NekoContextSettingsPatch,
	NekoContextSettingsState,
	NekoCredentialState,
	NekoCredentials,
	NekoCustomProviderConfigInput,
	NekoCustomProviders,
	NekoCustomProvidersState,
	NekoDefaultModel,
	NekoDefaultModelState,
	NekoDirectoryPage,
	NekoDirectoryState,
	NekoDiscoverModelsInput,
	NekoDiscoverModelsResult,
	NekoMarketInstallResult,
	NekoMarketPreview,
	NekoMarketSkill,
	NekoMcp,
	NekoMcpBeginSignInResult,
	NekoMcpServerConfigInput,
	NekoMcpState,
	NekoModels,
	NekoNetworkProxy,
	NekoNetworkProxyInput,
	NekoNetworkProxyState,
	NekoPermissionSettingsState,
	NekoPermissions,
	NekoSearchSettings,
	NekoSearchSettingsState,
	NekoSessionManagement,
	NekoSessionSummary,
	NekoShellStatus,
	NekoSkillMarket,
	NekoWithdrawnInputs,
	NekoWorkspaceFiles,
	NekoWorkspaceState,
	NekoWorkspaces,
	WireApprovalDecisionResult,
	WireComputerUsePermissionActionResult,
	WirePlanDecision,
	WirePlanRecord,
	WirePlanView,
	WireQuestionRecord,
	WireQuestionResponse,
	WireSessionPermissionView,
	WireSteerResult,
	WireWithdrawResult,
} from "./contract.ts";
import { getT } from "./i18n/index.ts";
import { workspaceActivity } from "./workspace-filter.ts";

export type ConnPhase = "connecting" | "ready" | "reconnecting" | "error";

export type GatewayEvents = {
	onPhase(phase: ConnPhase): void;
	onUpdates?(state: UpdateState | null): void;
	onShell?(shell: NekoShellStatus | null): void;
	onCatalog?(state: ModelCatalogState | null): void;
	onQuota?(state: QuotaState | null): void;
	onCredentials?(state: NekoCredentialState | null): void;
	onSearchSettings?(state: NekoSearchSettingsState | null): void;
	onContextSettings?(state: NekoContextSettingsState | null): void;
	onCodemodeSettings?(state: NekoCodemodeSettingsState | null): void;
	onPermissions?(state: NekoPermissionSettingsState | null): void;
	onComputerUse?(state: NekoComputerUseState | null): void;
	onMcp?(state: NekoMcpState | null): void;
	onNetworkProxy?(state: NekoNetworkProxyState | null): void;
	onCustomProviders?(state: NekoCustomProvidersState | null): void;
	onDefaultModel?(state: NekoDefaultModelState | null): void;
	onError(text: string): void;
	onDirectory(state: NekoDirectoryState): void;
	onWorkspaces(state: NekoWorkspaceState): void;
	onWorkspace(path: string): void;
	onOperation(busy: boolean): void;
	onModels(models: readonly NekoSelectableModel[]): void;
	onSessionChange(sessionId: string | null): void;
	onView(view: ChatView | null): void;
	/** Text a fork gives back for editing; called before the fork is attached so its composer starts with it. */
	onDraft?(sessionId: string, text: string): void;
};

export type GatewayConnectionOptions = {
	readonly url: string;
	readonly serverId: string;
	readonly workspaceRoot: string;
	readonly events: GatewayEvents;
	readonly discover?: () => Promise<{ gatewayWs: string; serverId: string }>;
	readonly preferredSession?: string;
	readonly retryBaseMs?: number;
	readonly retryMaxMs?: number;
};

export function workspaceSessions(sessions: readonly NekoSessionSummary[], path: string): NekoSessionSummary[] {
	return sessions.filter((s) => s.workspaceRoot === path).sort(byMessage);
}

/** 按工作区最近活跃时间倒序（最新未归档会话消息时间与工作区添加时间取较大值）。 */
export function sortWorkspacesByRecency<T extends { readonly path: string; readonly createdAt: number }>(
	workspaces: readonly T[],
	sessions: readonly NekoSessionSummary[],
): T[] {
	const activity = workspaceActivity(workspaces, sessions);
	const at = (w: T): number => activity.get(w.path) ?? 0;
	return [...workspaces].sort((a, b) => at(b) - at(a) || b.createdAt - a.createdAt || a.path.localeCompare(b.path));
}

/** Single attachment, serialized navigation, and generation-guarded snapshots. */
export class GatewayConnection {
	subagent(taskId: number | string) {
		if (!this.ready || !this.#client) throw new Error(getT()("gw.sessionNotReady"));
		return this.#client.subagent(taskId);
	}

	readonly #options: GatewayConnectionOptions;
	#client: NekoGatewayConnection | undefined;
	#management: NekoSessionManagement | undefined;
	#workspaces: NekoWorkspaces | undefined;
	#workspaceFiles: NekoWorkspaceFiles | undefined;
	#models: NekoModels | undefined;
	#credentials: NekoCredentials | undefined;
	#searchSettings: NekoSearchSettings | undefined;
	#contextSettings: NekoContextSettings | undefined;
	#codemodeSettings: NekoCodemodeSettings | undefined;
	#permissions: NekoPermissions | undefined;
	#computerUse: NekoComputerUse | undefined;
	#mcp: NekoMcp | undefined;
	#networkProxy: NekoNetworkProxy | undefined;
	#customProviders: NekoCustomProviders | undefined;
	#defaultModel: NekoDefaultModel | undefined;
	#skillMarket: NekoSkillMarket | undefined;
	#chat: NekoChat | undefined;
	#sessions: readonly NekoSessionSummary[] = [];
	#workspace: string;
	#currentSessionId: string | undefined;
	#unsub: (() => void)[] = [];
	#unsubView: (() => void) | undefined;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#attempt = 0;
	#epoch = 0;
	#viewEpoch = 0;
	#disposed = false;
	#connected = false;
	#incompatible = false;
	#operating = false;

	/** The current workspace was in the last workspace list seen; a later list without it means it was removed. */
	#workspaceListed = false;
	#workspaceGone = false;
	#initialized = false;

	constructor(options: GatewayConnectionOptions) {
		this.#options = options;
		this.#workspace = options.workspaceRoot;
		this.#currentSessionId = options.preferredSession;
	}

	get currentSessionId() {
		return this.#currentSessionId;
	}

	get workspaceRoot() {
		return this.#workspace;
	}

	get ready() {
		return this.#connected && !this.#operating && this.#chat !== undefined;
	}

	get managementReady() {
		return this.#connected && !this.#operating;
	}

	async refreshCatalog(provider: string) {
		if (!this.#client || !this.#connected) throw new Error(getT()("gw.notConnected"));
		await this.#client.modelCatalog.refresh({ provider });
	}

	requestQuota(provider: string, manual = false) {
		if (this.#connected) this.#client?.modelQuota?.request(provider, manual);
	}

	modelLoginClient() {
		if (!this.#connected || !this.#credentials) throw new Error(getT()("gw.notConnected"));
		return this.#credentials;
	}

	async saveCredential(provider: string, key: string): Promise<void> {
		if (!this.#connected || !this.#credentials) throw new Error(getT()("gw.notConnected"));
		await this.#credentials.save({ provider, key });
	}

	async removeCredential(provider: string): Promise<void> {
		if (!this.#connected || !this.#credentials) throw new Error(getT()("gw.notConnected"));
		await this.#credentials.remove({ provider });
	}

	async setProviderEnabled(provider: string, enabled: boolean): Promise<void> {
		if (!this.#connected || !this.#credentials) throw new Error(getT()("gw.notConnected"));
		await this.#credentials.setEnabled({ provider, enabled });
	}

	async setSearchProvider(provider: SearchProviderId): Promise<void> {
		if (!this.#connected || !this.#searchSettings) throw new Error(getT()("gw.notConnected"));
		await this.#searchSettings.set({ provider });
	}

	async setContextSettings(patch: NekoContextSettingsPatch): Promise<void> {
		if (!this.#connected || !this.#contextSettings) throw new Error(getT()("gw.notConnected"));
		await this.#contextSettings.set(patch);
	}

	async setCodemodeMode(mode: NekoCodemodeSettingsState["effective"]["mode"]): Promise<void> {
		if (!this.#connected || !this.#codemodeSettings) throw new Error(getT()("gw.notConnected"));
		await this.#codemodeSettings.set({ mode });
	}

	async resetCodemodeMode(): Promise<void> {
		if (!this.#connected || !this.#codemodeSettings) throw new Error(getT()("gw.notConnected"));
		await this.#codemodeSettings.reset({});
	}

	async setPermissionDefaultMode(mode: PermissionMode): Promise<void> {
		if (!this.#connected || !this.#permissions) throw new Error(getT()("gw.notConnected"));
		await this.#permissions.setDefaultMode({ mode });
	}

	async addPermissionRule(list: PermissionRuleListKind, rule: string): Promise<void> {
		if (!this.#connected || !this.#permissions) throw new Error(getT()("gw.notConnected"));
		await this.#permissions.addRule({ list, rule });
	}

	async removePermissionRule(list: PermissionRuleListKind, rule: string): Promise<void> {
		if (!this.#connected || !this.#permissions) throw new Error(getT()("gw.notConnected"));
		await this.#permissions.removeRule({ list, rule });
	}

	async resetPermissionSettings(): Promise<void> {
		if (!this.#connected || !this.#permissions) throw new Error(getT()("gw.notConnected"));
		await this.#permissions.reset({});
	}

	async setComputerUseEnabled(enabled: boolean, acknowledgeRisk?: boolean): Promise<NekoComputerUseState> {
		if (!this.#connected || !this.#computerUse) throw new Error(getT()("gw.notConnected"));
		return this.#computerUse.setEnabled({
			enabled,
			...(acknowledgeRisk !== undefined ? { acknowledgeRisk } : {}),
		});
	}

	async setComputerUseCapabilities(patch: {
		allowForeground?: boolean;
		allowClipboard?: boolean;
		allowRecording?: boolean;
	}): Promise<NekoComputerUseState> {
		if (!this.#connected || !this.#computerUse) throw new Error(getT()("gw.notConnected"));
		return this.#computerUse.setCapabilities(patch);
	}

	async recheckComputerUse(checkUpdates?: boolean): Promise<NekoComputerUseState> {
		if (!this.#connected || !this.#computerUse) throw new Error(getT()("gw.notConnected"));
		return this.#computerUse.recheck({ ...(checkUpdates !== undefined ? { checkUpdates } : {}) });
	}

	async installComputerUseDriver(): Promise<NekoComputerUseState> {
		if (!this.#connected || !this.#computerUse) throw new Error(getT()("gw.notConnected"));
		return this.#computerUse.installDriver({});
	}

	async configureComputerUsePermissions(
		action: ComputerUsePermissionAction,
	): Promise<WireComputerUsePermissionActionResult> {
		if (!this.#connected || !this.#computerUse) throw new Error(getT()("gw.notConnected"));
		return this.#computerUse.configurePermissions({ action });
	}

	async removeComputerUseApp(id: string): Promise<NekoComputerUseState> {
		if (!this.#connected || !this.#computerUse) throw new Error(getT()("gw.notConnected"));
		return this.#computerUse.removeApp({ id });
	}

	async stopComputerUseControl(): Promise<NekoComputerUseStopResult> {
		if (!this.#connected || !this.#computerUse) throw new Error(getT()("gw.notConnected"));
		return this.#computerUse.stopControl({});
	}

	storage() {
		if (!this.#connected || !this.#client) throw Error("STORAGE_UNSUPPORTED");
		return this.#client.storage;
	}

	async setNetworkProxy(input: NekoNetworkProxyInput): Promise<void> {
		if (!this.#connected || !this.#networkProxy) throw new Error(getT()("gw.notConnected"));
		await this.#networkProxy.set(input);
	}

	async resetNetworkProxy(): Promise<void> {
		if (!this.#connected || !this.#networkProxy) throw new Error(getT()("gw.notConnected"));
		await this.#networkProxy.reset({});
	}

	async testNetworkProxy(): Promise<void> {
		if (!this.#connected || !this.#networkProxy) throw new Error(getT()("gw.notConnected"));
		await this.#networkProxy.test({});
	}

	async upsertMcpServer(name: string, config: NekoMcpServerConfigInput): Promise<NekoMcpState> {
		if (!this.#connected || !this.#mcp) throw new Error(getT()("gw.notConnected"));
		return this.#mcp.upsertServer({ name, config });
	}

	async removeMcpServer(name: string): Promise<NekoMcpState> {
		if (!this.#connected || !this.#mcp) throw new Error(getT()("gw.notConnected"));
		return this.#mcp.removeServer({ name });
	}

	async setMcpServerEnabled(name: string, enabled: boolean): Promise<NekoMcpState> {
		if (!this.#connected || !this.#mcp) throw new Error(getT()("gw.notConnected"));
		return this.#mcp.setEnabled({ name, enabled });
	}

	async saveMcpRawConfig(rawJson: string): Promise<NekoMcpState> {
		if (!this.#connected || !this.#mcp) throw new Error(getT()("gw.notConnected"));
		return this.#mcp.saveRawConfig({ rawJson });
	}

	async reconnectMcpServer(name: string): Promise<NekoMcpState> {
		if (!this.#connected || !this.#mcp) throw new Error(getT()("gw.notConnected"));
		return this.#mcp.reconnect({ name });
	}

	async beginMcpSignIn(server: string): Promise<NekoMcpBeginSignInResult> {
		if (!this.#connected || !this.#mcp) throw new Error(getT()("gw.notConnected"));
		return this.#mcp.beginSignIn({ server });
	}

	async pasteMcpSignIn(id: string, redirectUrl: string): Promise<NekoMcpState> {
		if (!this.#connected || !this.#mcp) throw new Error(getT()("gw.notConnected"));
		return this.#mcp.pasteSignIn({ id, redirectUrl });
	}

	async cancelMcpSignIn(id: string): Promise<NekoMcpState> {
		if (!this.#connected || !this.#mcp) throw new Error(getT()("gw.notConnected"));
		return this.#mcp.cancelSignIn({ id });
	}

	async signOutMcpServer(server: string): Promise<NekoMcpState> {
		if (!this.#connected || !this.#mcp) throw new Error(getT()("gw.notConnected"));
		return this.#mcp.signOut({ server });
	}

	async upsertCustomProvider(input: {
		id: string;
		config: NekoCustomProviderConfigInput;
		apiKey?: string;
		removeApiKey?: boolean;
		createOnly?: boolean;
	}): Promise<NekoCustomProvidersState> {
		if (!this.#connected || !this.#customProviders) throw new Error(getT()("gw.notConnected"));
		return this.#customProviders.upsertProvider(input);
	}

	async removeCustomProvider(id: string): Promise<NekoCustomProvidersState> {
		if (!this.#connected || !this.#customProviders) throw new Error(getT()("gw.notConnected"));
		return this.#customProviders.removeProvider({ id });
	}

	async setCustomProviderEnabled(id: string, enabled: boolean): Promise<NekoCustomProvidersState> {
		if (!this.#connected || !this.#customProviders) throw new Error(getT()("gw.notConnected"));
		return this.#customProviders.setEnabled({ id, enabled });
	}

	async saveCustomProvidersRawConfig(rawJson: string): Promise<NekoCustomProvidersState> {
		if (!this.#connected || !this.#customProviders) throw new Error(getT()("gw.notConnected"));
		return this.#customProviders.saveRawConfig({ rawJson });
	}

	async discoverCustomProviderModels(input: NekoDiscoverModelsInput): Promise<NekoDiscoverModelsResult> {
		if (!this.#connected || !this.#customProviders) throw new Error(getT()("gw.notConnected"));
		return this.#customProviders.discoverModels(input);
	}

	async resetContextSettings(): Promise<void> {
		if (!this.#connected || !this.#contextSettings) throw new Error(getT()("gw.notConnected"));
		await this.#contextSettings.reset({});
	}

	async setDefaultModel(model: NekoModelRef): Promise<void> {
		if (!this.#connected || !this.#defaultModel) throw new Error(getT()("gw.notConnected"));
		await this.#defaultModel.set(model);
	}

	async clearDefaultModel(): Promise<void> {
		if (!this.#connected || !this.#defaultModel) throw new Error(getT()("gw.notConnected"));
		await this.#defaultModel.clear();
	}

	async start(): Promise<void> {
		this.#options.events.onPhase("connecting");
		this.#options.events.onWorkspace(this.#workspace);
		try {
			await this.#connect();
		} catch (error) {
			this.#error(error);
			if (error instanceof ApplicationProtocolError) {
				this.#incompatible = true;
				this.#options.events.onPhase("error");
				await this.#teardown();
			} else this.#scheduleReconnect();
		}
	}

	#error(error: unknown) {
		this.#options.events.onError(
			error instanceof ApplicationProtocolError
				? getT()("gw.incompatible")
				: error instanceof Error
					? error.message
					: String(error),
		);
	}

	#assert(epoch: number) {
		if (this.#disposed || epoch !== this.#epoch) throw new Error(getT()("gw.connectionChanged"));
	}

	async #operate(operation: (epoch: number) => Promise<void>): Promise<void> {
		if (!this.managementReady) throw new Error(getT()("gw.busy"));
		this.#operating = true;
		this.#options.events.onOperation(true);
		const epoch = this.#epoch;
		try {
			await operation(epoch);
		} finally {
			this.#operating = false;
			this.#options.events.onOperation(false);
			if (epoch === this.#epoch) this.#reconcile();
		}
	}

	async selectWorkspace(path: string): Promise<void> {
		await this.#operate(async (epoch) => {
			if (!this.#workspaces || !safeValue(this.#workspaces.snapshot)?.workspaces.some((w) => w.path === path))
				throw new Error(getT()("gw.workspaceMissing"));
			await this.#select(path, undefined, epoch);
		});
	}

	async addWorkspace(path: string): Promise<void> {
		await this.#operate(async (epoch) => {
			const item = await this.#workspaces!.add({ path });
			this.#assert(epoch);
			await this.#select(item.path, undefined, epoch);
		});
	}

	/** Removing the current workspace moves to the next one only after the server accepted; a rejection changes nothing. */
	async removeWorkspace(path: string): Promise<void> {
		await this.#operate(async (epoch) => {
			const next = safeValue(this.#workspaces!.snapshot)?.workspaces.find((w) => w.path !== path);
			await this.#workspaces!.remove({ path });
			this.#assert(epoch);
			if (path !== this.#workspace) return;
			this.#workspaceGone = false;
			if (next) await this.#select(next.path, undefined, epoch);
		});
	}

	async browse(options: NekoBrowseOptions): Promise<NekoDirectoryPage> {
		if (!this.#connected || !this.#workspaces) throw new Error(getT()("gw.notConnected"));
		return this.#workspaces.browse(options);
	}

	async attachTo(id: string): Promise<void> {
		await this.#operate(async (epoch) => {
			const entry = this.#sessions.find((s) => s.id === id && s.workspaceRoot === this.#workspace);
			if (!entry) throw new Error(getT()("gw.sessionNotInWorkspace"));
			await this.#attach(id, epoch);
		});
	}

	/**
	 * Open a session of any registered workspace; another workspace becomes the current one together with it.
	 * Nothing changes unless the session is still in the directory.
	 */
	async openSession(id: string): Promise<void> {
		await this.#operate(async (epoch) => {
			const entry = this.#sessions.find((s) => s.id === id);
			if (!entry) throw new Error(getT()("gw.sessionUnavailable"));
			if (entry.workspaceRoot === this.#workspace) return this.#attach(id, epoch);
			if (!this.#workspaceRegistered(entry.workspaceRoot)) throw new Error(getT()("gw.workspaceMissing"));
			await this.#select(entry.workspaceRoot, id, epoch);
		});
	}

	/** Creates in `path` (default: the current workspace); another workspace becomes the current one with it. */
	async createSession(path: string = this.#workspace): Promise<void> {
		await this.#operate(async (epoch) => {
			if (path !== this.#workspace && !this.#workspaceRegistered(path)) throw new Error(getT()("gw.workspaceMissing"));
			const created = await this.#management!.create({ cwd: path });
			this.#assert(epoch);
			await this.#attach(created.id, epoch);
			if (path !== this.#workspace) this.#enterWorkspace(path);
		});
	}

	#workspaceRegistered(path: string): boolean {
		return this.#workspaces
			? (safeValue(this.#workspaces.snapshot)?.workspaces.some((w) => w.path === path) ?? false)
			: false;
	}

	#enterWorkspace(path: string): void {
		this.#workspace = path;
		this.#workspaceListed = this.#workspaceRegistered(path);
		this.#options.events.onWorkspace(path);
	}

	/**
	 * Fork the open session at an anchor and move to the fork. Nothing changes unless the server accepted; the original
	 * session stays as it was and is the one left open when attaching the fork fails.
	 */
	async forkSessionAt(sessionId: string, anchor: ForkAnchor): Promise<{ imagesDropped: number }> {
		let imagesDropped = 0;
		await this.#operate(async (epoch) => {
			if (sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChanged"));
			const forked = await this.#management!.forkAt({ sessionId, anchor: anchor.kind, entryId: anchor.entryId });
			this.#assert(epoch);
			// An empty draft (an image-only message) still asks the composer to take focus.
			if (forked.draft !== undefined) this.#options.events.onDraft?.(forked.session.id, forked.draft);
			imagesDropped = forked.imagesDropped;
			try {
				await this.#attach(forked.session.id, epoch);
			} catch (error) {
				await this.#attach(sessionId, epoch).catch(() => {});
				throw error;
			}
		});
		return { imagesDropped };
	}

	/** Rename leaves the open session, the draft and the order alone; the directory update carries the new title. */
	async renameSession(id: string, title: string): Promise<void> {
		await this.#operate(async (epoch) => {
			await this.#management!.rename({ sessionId: id, title });
			this.#assert(epoch);
		});
	}

	async archiveSession(id: string): Promise<void> {
		await this.#operate(async (epoch) => {
			await this.#management!.archive(id);
			this.#assert(epoch);
			this.#sessions = this.#sessions.filter((s) => s.id !== id);
			if (this.#currentSessionId === id) await this.#select(this.#workspace, undefined, epoch);
		});
	}

	async #select(path: string, preferred: string | undefined, epoch: number): Promise<void> {
		const sessions = workspaceSessions(this.#sessions, path).sort(byVisited);
		const target = sessions.find((s) => s.id === preferred) ?? sessions[0];
		try {
			if (target) await this.#attach(target.id, epoch);
			else await this.#clear(epoch);
			this.#assert(epoch);
			this.#enterWorkspace(path);
		} catch (error) {
			// A failed attach cannot leave an old chat eligible for submissions.
			if (epoch === this.#epoch) {
				this.#dropView();
				this.#currentSessionId = undefined;
				this.#options.events.onSessionChange(null);
			}
			throw error;
		}
	}

	async #attach(id: string, epoch: number): Promise<void> {
		if (this.#currentSessionId === id && this.#chat) return;
		const client = this.#client!;
		this.#dropView();
		const generation = this.#viewEpoch;
		this.#currentSessionId = undefined;
		this.#options.events.onSessionChange(null);
		const chat = await client.attach(id);
		this.#assert(epoch);

		this.#chat = chat;
		this.#currentSessionId = id;
		this.#options.events.onSessionChange(id);
		const publish = (view: ChatView | undefined) => {
			if (!view) return;
			if (epoch === this.#epoch && generation === this.#viewEpoch) this.#options.events.onView(view);
		};
		this.#unsubView = subscribeState(chat.view, publish);
	}

	async #clear(epoch: number): Promise<void> {
		this.#dropView();
		this.#currentSessionId = undefined;
		this.#options.events.onSessionChange(null);
		await this.#client!.detach();
		this.#assert(epoch);
	}

	#reconcile(): void {
		if (!this.managementReady) return;
		if (this.#workspaceGone) {
			const listed = (this.#workspaces ? safeValue(this.#workspaces.snapshot)?.workspaces : undefined) ?? [];
			const next = listed[0];
			if (listed.some((w) => w.path === this.#workspace)) this.#workspaceGone = false;
			else if (next) {
				this.#workspaceGone = false;
				void this.#operate((epoch) => this.#select(next.path, undefined, epoch)).catch((e) => this.#error(e));
				return;
			}
		}
		if (!this.#currentSessionId || this.#sessions.some((s) => s.id === this.#currentSessionId)) return;
		void this.#operate((epoch) => this.#select(this.#workspace, undefined, epoch)).catch((e) => this.#error(e));
	}

	async configure(change: NekoConversationChange): Promise<void> {
		if (!this.ready) throw new Error(getT()("gw.sessionNotReady"));
		await this.#chat!.configure(change);
	}

	async submit(
		content: string,
		files: ImageFile[] = [],
		requestId: string = crypto.randomUUID(),
		sessionId?: string,
	): Promise<void> {
		if (sessionId !== undefined && sessionId !== this.#currentSessionId)
			throw new Error(getT()("gw.sessionChangedDraft"));
		if (!this.ready) throw new Error(getT()("gw.sessionNotReady"));
		const chat = this.#chat!;
		const ids: string[] = [];
		try {
			for (const file of files)
				ids.push(
					await uploadImage(file, {
						begin: (i) => chat.beginImage(i),
						append: (i) => chat.appendImage(i),
						finish: (id) => chat.finishImage(id),
						release: (id) => chat.releaseImage(id),
					}),
				);
			await chat.submit({ content, requestId, images: ids });
		} finally {
			for (const id of ids) await chat.releaseImage(id).catch(() => {});
		}
	}

	async searchFiles(query: string, workspaceRoot: string, signal: AbortSignal) {
		if (!this.managementReady || !this.#workspaceFiles || workspaceRoot !== this.#workspace)
			throw new Error(getT()("gw.workspaceNotReady"));
		return this.#client!.host.root(
			(ctx) => this.#workspaceFiles!.search({ workspaceRoot, query }, ctx),
			withAbortSignal(signal, BACKGROUND_CONTEXT),
		);
	}

	async workspaceImage(path: string, sessionId: string, signal: AbortSignal): Promise<ImageFile> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedDraft"));
		const chat = this.#chat!;
		return this.#client!.host.root(
			async (ctx) => {
				const image = await chat.importImage(path, ctx);
				try {
					const file = await downloadImage((offset) => chat.draftImage({ id: image.id, offset }, ctx));
					return { ...file, name: image.name };
				} finally {
					await chat.releaseImage(image.id).catch(() => {});
				}
			},
			withAbortSignal(signal, BACKGROUND_CONTEXT),
		);
	}

	async compact(instructions: string, sessionId?: string): Promise<void> {
		if (sessionId !== undefined && sessionId !== this.#currentSessionId)
			throw new Error(getT()("gw.sessionChangedDraft"));
		if (!this.ready) throw new Error(getT()("gw.sessionNotReady"));
		await this.#chat!.compact({ instructions });
	}

	/** Background job calls are bound to the session the panel was opened for. */
	#jobs(sessionId: string) {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChanged"));
		return jobsClient(this.#chat!);
	}

	/** Queued-input calls are bound to the session the queue bar shows. */
	async steer(sessionId: string, id: number): Promise<WireSteerResult> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChanged"));
		return queueClient(this.#chat!).steer(id);
	}

	async withdraw(sessionId: string, id: number): Promise<WireWithdrawResult> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChanged"));
		return queueClient(this.#chat!).withdraw(id);
	}

	/** Question calls are bound to the session the card shows; answering is never a chat submit. */
	async questionGet(sessionId: string, id: number): Promise<WireQuestionRecord | null> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedOrNotReady"));
		return questionsClient(this.#chat!).get(id);
	}

	async questionRespond(
		sessionId: string,
		input: { id: number; version: string; response: WireQuestionResponse },
	): Promise<WireQuestionRecord> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedAnswerDraft"));
		return questionsClient(this.#chat!).respond(input);
	}

	/** Plan calls are bound to the session the card or composer shows; deciding is never a chat submit. */
	async planMode(sessionId: string, mode: "normal" | "plan"): Promise<WirePlanView> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedOrNotReady"));
		return planClient(this.#chat!).setMode(mode);
	}

	async planGet(sessionId: string, version: string): Promise<WirePlanRecord | null> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedOrNotReady"));
		return planClient(this.#chat!).get(version);
	}

	async planRespond(
		sessionId: string,
		input: { version: string; decision: WirePlanDecision },
	): Promise<WirePlanRecord> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedFeedbackDraft"));
		return planClient(this.#chat!).respond(input);
	}

	async setSessionPermissionMode(
		sessionId: string,
		mode: PermissionMode,
	): Promise<{ view: WireSessionPermissionView; cascadedCount: number }> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedOrNotReady"));
		return this.#chat!.setPermissionMode({ mode });
	}

	async clearSessionPermissionRules(sessionId: string): Promise<WireSessionPermissionView> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedOrNotReady"));
		return this.#chat!.clearSessionPermissionRules();
	}

	async decideApproval(
		sessionId: string,
		input: { id: number; version: string; decision: ApprovalDecision; reason?: string },
	): Promise<WireApprovalDecisionResult> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedOrNotReady"));
		return this.#chat!.decideApproval(input);
	}

	/** Run again on the context as it is after a run that ended without an answer. */
	async continueRun(sessionId: string): Promise<void> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedOrNotReady"));
		await continueClient(this.#chat!).continueRun();
	}

	/** Workspace browsing is bound to the session the sidebar was opened for; the host makes signals cancel requests. */
	workspace(sessionId: string) {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionChangedOrNotReady"));
		return workspaceClient(this.#chat!, this.#client!.host);
	}

	async jobOutput(sessionId: string, jobId: string, since?: number, options?: { waitMs?: number }) {
		return this.#jobs(sessionId).output(jobId, since, options);
	}

	roles() {
		return this.#client?.roles;
	}

	async roundAction(sessionId: string, roundId: number, action: { message: string; key: string } | { jobId: string }) {
		if (!this.ready || sessionId !== this.#currentSessionId || !this.#chat)
			throw new Error(getT()("gw.sessionChangedDraft"));
		return "message" in action
			? this.#chat.sendRound({ roundId, ...action })
			: this.#chat.takeOverJob({ roundId, ...action });
	}

	async jobStop(sessionId: string, jobId: string) {
		return this.#jobs(sessionId).stop(jobId);
	}

	async jobRestart(sessionId: string, jobId: string) {
		return this.#jobs(sessionId).restart(jobId);
	}

	async image(entryId: number, contentIndex: number, sessionId?: string): Promise<ImageFile> {
		if (sessionId !== undefined && sessionId !== this.#currentSessionId)
			throw new Error(getT()("gw.sessionChangedDraft"));
		if (!this.ready) throw new Error(getT()("gw.sessionNotReady"));
		const chat = this.#chat!;
		return downloadImage((offset) => chat.getImage({ entryId, contentIndex, offset }));
	}

	/** Resolves with the queued messages the stop withdrew; `undefined` when nothing was stopped. */
	async abort(): Promise<NekoWithdrawnInputs | undefined> {
		if (!this.ready) return undefined;
		return this.#chat!.abort().catch((e: unknown) => {
			this.#error(e);
			return undefined;
		});
	}

	async listSkills(sessionId: string, signal: AbortSignal): Promise<readonly NekoSkillInfo[]> {
		if (!this.ready || sessionId !== this.#currentSessionId) throw new Error(getT()("gw.sessionNotReady"));
		return this.#client!.host.root((ctx) => this.#chat!.skills(ctx), withAbortSignal(signal, BACKGROUND_CONTEXT));
	}

	async listModels(): Promise<readonly NekoSelectableModel[]> {
		return this.#models?.list() ?? [];
	}

	/** 技能市场：读操作直发；工作区缺省用当前工作区（项目级状态判定的依据）。 */
	marketList(query?: string): Promise<readonly NekoMarketSkill[]> {
		if (!this.#skillMarket) return Promise.reject(new Error(getT()("gw.notConnected")));
		return this.#skillMarket.list({ ...(query ? { query } : {}), workspaceRoot: this.#workspace });
	}

	marketDetail(name: string): Promise<NekoMarketSkill> {
		if (!this.#skillMarket) return Promise.reject(new Error(getT()("gw.notConnected")));
		return this.#skillMarket.detail({ name, workspaceRoot: this.#workspace });
	}

	marketPreview(name: string): Promise<NekoMarketPreview> {
		if (!this.#skillMarket) return Promise.reject(new Error(getT()("gw.notConnected")));
		return this.#skillMarket.preview({ name });
	}

	marketInstall(name: string, scope: "user" | "project", overwrite?: boolean): Promise<NekoMarketInstallResult> {
		if (!this.#skillMarket) return Promise.reject(new Error(getT()("gw.notConnected")));
		return this.#skillMarket.install({
			name,
			scope,
			workspaceRoot: this.#workspace,
			...(overwrite ? { overwrite } : {}),
		});
	}

	async marketUninstall(name: string, scope: "user" | "project"): Promise<void> {
		if (!this.#skillMarket) return Promise.reject(new Error(getT()("gw.notConnected")));
		await this.#skillMarket.uninstall({ name, scope, workspaceRoot: this.#workspace });
	}

	async #connect(): Promise<void> {
		const epoch = ++this.#epoch;
		const address = this.#options.discover
			? await this.#options.discover()
			: { gatewayWs: this.#options.url, serverId: this.#options.serverId };
		this.#assert(epoch);
		const client = createGatewayConnection(boundedWebSocketLink(new WebSocket(address.gatewayWs)), address.serverId, {
			computerUseUi: true,
		});
		this.#client = client;
		client.link.onClose(() => {
			if (client === this.#client) this.#scheduleReconnect();
		});
		try {
			await client.ready();
		} catch (error) {
			if (error instanceof ApplicationProtocolError) {
				this.#incompatible = true;
				if (this.#timer) {
					clearTimeout(this.#timer);
					this.#timer = undefined;
				}
				this.#options.events.onPhase("error");
			}
			throw error;
		}
		this.#assert(epoch);
		this.#unsub.push(
			subscribeState(client.application.info, (value) => {
				if (epoch !== this.#epoch) return;
				this.#options.events.onUpdates?.(value);
				this.#options.events.onShell?.(value.shell ?? null);
			}),
		);
		this.#management = client.management;
		this.#workspaces = client.workspaces;
		this.#workspaceFiles = client.workspaceFiles;
		this.#models = client.models;
		this.#credentials = client.credentials;
		this.#searchSettings = client.searchSettings;
		this.#contextSettings = client.contextSettings;
		this.#codemodeSettings = client.codemodeSettings;
		this.#permissions = client.permissions;
		this.#computerUse = client.computerUse;
		this.#mcp = client.mcp;
		this.#networkProxy = client.networkProxy;
		this.#customProviders = client.customProviders;
		this.#defaultModel = client.defaultModel;
		this.#skillMarket = client.skillMarket;

		if (client.modelCatalog) {
			let revision = client.modelCatalog.snapshot.value.revision;
			this.#unsub.push(
				subscribeState(client.modelCatalog.snapshot, (value) => {
					if (epoch !== this.#epoch) return;
					this.#options.events.onCatalog?.(value);
					if (this.#connected && value.revision !== revision) this.#refreshModels(epoch);
					revision = value.revision;
				}),
			);
		}
		if (client.modelQuota) {
			this.#unsub.push(
				client.modelQuota.subscribe((value) => {
					if (epoch === this.#epoch) this.#options.events.onQuota?.(value);
				}),
			);
		}
		let credentialRevision = safeValue(this.#credentials.snapshot)?.revision;
		this.#unsub.push(
			subscribeState(this.#credentials.snapshot, (value) => {
				if (epoch !== this.#epoch) return;
				this.#options.events.onCredentials?.(value);
				// Enablement and keys decide which models are selectable, so a changed state refetches the list.
				if (this.#connected && value.revision !== credentialRevision) this.#refreshModels(epoch);
				credentialRevision = value.revision;
			}),
		);
		this.#unsub.push(
			subscribeState(this.#searchSettings.snapshot, (value) => {
				if (epoch === this.#epoch) this.#options.events.onSearchSettings?.(value);
			}),
		);
		const contextSettings = this.#contextSettings;
		this.#unsub.push(
			subscribeState(contextSettings.snapshot, (value) => {
				if (epoch === this.#epoch) this.#options.events.onContextSettings?.(value);
			}),
		);
		const codemodeSettings = this.#codemodeSettings;
		this.#unsub.push(
			subscribeState(codemodeSettings.snapshot, (value) => {
				if (epoch === this.#epoch) this.#options.events.onCodemodeSettings?.(value);
			}),
		);
		const permissions = this.#permissions;
		this.#unsub.push(
			subscribeState(permissions.snapshot, (value) => {
				if (epoch === this.#epoch) this.#options.events.onPermissions?.(value);
			}),
		);
		const computerUse = this.#computerUse;
		this.#unsub.push(
			subscribeState(computerUse.snapshot, (value) => {
				if (epoch === this.#epoch) this.#options.events.onComputerUse?.(value);
			}),
		);
		const mcp = this.#mcp;
		this.#unsub.push(
			subscribeState(mcp.snapshot, (value) => {
				if (epoch === this.#epoch) this.#options.events.onMcp?.(value);
			}),
		);
		const networkProxy = this.#networkProxy;
		this.#unsub.push(
			subscribeState(networkProxy.snapshot, (value) => {
				if (epoch === this.#epoch) this.#options.events.onNetworkProxy?.(value);
			}),
		);
		const customProviders = this.#customProviders;
		let customProviderRevision = safeValue(customProviders.snapshot)?.revision;
		this.#unsub.push(
			subscribeState(customProviders.snapshot, (value) => {
				if (epoch !== this.#epoch) return;
				this.#options.events.onCustomProviders?.(value);
				if (this.#connected && value.revision !== customProviderRevision) this.#refreshModels(epoch);
				customProviderRevision = value.revision;
			}),
		);
		const defaultModel = this.#defaultModel;
		this.#unsub.push(
			subscribeState(defaultModel.snapshot, (value) => {
				if (epoch === this.#epoch) this.#options.events.onDefaultModel?.(value);
			}),
		);
		const directory = client.directory;
		const publish = (value: NekoDirectoryState) => {
			if (epoch !== this.#epoch) return;
			this.#sessions = value.sessions;
			this.#options.events.onDirectory(value);
			this.#reconcile();
		};
		this.#unsub.push(subscribeState(directory.snapshot, publish));
		this.#unsub.push(
			subscribeState(this.#workspaces.snapshot, (value) => {
				if (epoch !== this.#epoch) return;
				this.#options.events.onWorkspaces(value);
				const listed = value.workspaces.some((w) => w.path === this.#workspace);
				if (!listed && this.#workspaceListed) {
					this.#workspaceGone = true;
					this.#reconcile();
				}
				this.#workspaceListed = listed;
			}),
		);
		if (!this.#initialized) {
			await this.#workspaces.add({ path: this.#workspace });
			this.#assert(epoch);
			this.#initialized = true;
		}
		publish(directory.snapshot.value);
		this.#options.events.onWorkspaces(this.#workspaces.snapshot.value);
		await this.#select(this.#workspace, this.#currentSessionId, epoch);
		this.#assert(epoch);
		this.#connected = true;
		this.#attempt = 0;
		this.#options.events.onPhase("ready");
		this.#refreshModels(epoch);
	}

	#modelRequest = 0;

	#refreshModels(epoch: number): void {
		const request = ++this.#modelRequest;
		void this.#models
			?.list()
			.then((models) => {
				if (epoch === this.#epoch && request === this.#modelRequest) this.#options.events.onModels(models);
			})
			.catch(() => {});
	}

	async checkUpdates(): Promise<UpdateState> {
		if (!this.#client) throw new Error(getT()("gw.notConnected"));
		return this.#client.application.check();
	}

	#scheduleReconnect(): void {
		if (this.#disposed || this.#incompatible || this.#timer) return;
		++this.#epoch;
		this.#connected = false;
		this.#dropView();
		this.#options.events.onCatalog?.(null);
		this.#options.events.onQuota?.(null);
		this.#options.events.onPhase("reconnecting");
		this.#options.events.onUpdates?.(null);
		this.#options.events.onShell?.(null);
		const delay = Math.min((this.#options.retryBaseMs ?? 800) * ++this.#attempt, this.#options.retryMaxMs ?? 8000);
		this.#timer = setTimeout(() => {
			this.#timer = undefined;
			void this.#teardown()
				.then(() => {
					if (!this.#disposed) return this.#connect();
				})
				.catch((e) => {
					this.#error(e);
					if (e instanceof ApplicationProtocolError) {
						this.#options.events.onPhase("error");
						void this.#teardown();
					} else this.#scheduleReconnect();
				});
		}, delay);
	}

	#dropView(): void {
		++this.#viewEpoch;
		this.#unsubView?.();
		this.#unsubView = undefined;
		this.#chat?.release();
		this.#chat = undefined;
		this.#options.events.onView(null);
	}

	async #teardown(): Promise<void> {
		for (const unsubscribe of this.#unsub.splice(0)) unsubscribe();
		this.#dropView();
		this.#management = undefined;
		this.#workspaces = undefined;
		this.#workspaceFiles = undefined;
		this.#credentials = undefined;
		this.#options.events.onCatalog?.(null);
		this.#options.events.onQuota?.(null);
		this.#options.events.onCredentials?.(null);
		this.#searchSettings = undefined;
		this.#options.events.onSearchSettings?.(null);
		this.#contextSettings = undefined;
		this.#options.events.onContextSettings?.(null);
		this.#codemodeSettings = undefined;
		this.#options.events.onCodemodeSettings?.(null);
		this.#permissions = undefined;
		this.#options.events.onPermissions?.(null);
		this.#computerUse = undefined;
		this.#options.events.onComputerUse?.(null);
		this.#mcp = undefined;
		this.#options.events.onMcp?.(null);
		this.#networkProxy = undefined;
		this.#options.events.onNetworkProxy?.(null);
		this.#customProviders = undefined;
		this.#options.events.onCustomProviders?.(null);
		this.#defaultModel = undefined;
		this.#options.events.onDefaultModel?.(null);
		this.#models = undefined;

		const client = this.#client;
		this.#client = undefined;
		await client?.close().catch(() => {});
	}

	dispose(): void {
		this.#disposed = true;
		++this.#epoch;
		this.#connected = false;
		clearTimeout(this.#timer);
		void this.#teardown();
	}
}

export type { NekoDirectoryState, NekoSessionSummary };
