import { realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { type ConversationId, type Harness, LiveDoc } from "@earendil-works/pi-durable";
import { onCommits } from "../commits.ts";
import type { ProxyPlan } from "../network-proxy-plan.ts";
import type { NekoWithdrawnInput } from "../queued.ts";
import { classifyComputerUseApp, normalizeAppId } from "./apps.ts";
import { type CatalogAppEntry, ComputerUseAppCatalog } from "./catalog.ts";
import {
	configureComputerUsePermissions,
	type DriverHost,
	detectComputerUseDriver,
	resolveComputerUsePlatform,
	systemDriverHost,
} from "./driver.ts";
import { ComputerUseRuntimeManager } from "./driver-runtime.ts";
import {
	ComputerUseInstaller,
	type InstallerRunner,
	type InstallerScriptFetcher,
	proxyEnvFromPlan,
} from "./installer.ts";
import type { ManifestApp } from "./manifest.ts";
import {
	applyAlwaysAllowedAppToDoc,
	applySetComputerUseCapabilities,
	applySetComputerUseEnabled,
	ComputerUseSessionDoc,
	ComputerUseSettingsDoc,
	emptySavedComputerUseSettings,
	normalizeSavedComputerUseSettings,
	removeAllowedApp,
	type SavedComputerUseSettings,
} from "./settings.ts";
import {
	type ComputerUseCapabilities,
	type ComputerUseDriverInfo,
	type ComputerUsePermissionAction,
	type ComputerUseState,
	type ComputerUseStopResult,
	INITIAL_COMPUTER_USE_INSTALL_STATE,
	isWindowsAumid,
	isWindowsExecutable,
	MIN_CUA_DRIVER_VERSION,
	type SessionComputerUseView,
	sanitizeAppDisplayId,
} from "./types.ts";
import { resolveWindowsPackage } from "./windows-package.ts";

export class ComputerUseBusyError extends Error {
	constructor(
		message = "Another session is currently controlling the desktop. Wait for it to finish or stop it first.",
	) {
		super(message);
		this.name = "ComputerUseBusyError";
	}
}

export class ComputerUseUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ComputerUseUnavailableError";
	}
}

type ActiveControlInternal = {
	readonly conversationId: ConversationId;
	readonly sessionId: string;
	appId: string | null;
	appName: string | null;
	recordingActive: boolean;
	recordingDir: string | null;
};

export type ComputerUseControllerOptions = {
	readonly stateDir: string;
	readonly socketDir?: string;
	readonly driverPath?: string;
	readonly host?: DriverHost;
	readonly getProxyPlan?: () => ProxyPlan | undefined;
	readonly sessionIdForConversation?: (id: ConversationId) => string;
	readonly stopConversationRun?: (id: ConversationId) => Promise<NekoWithdrawnInput[]>;
	readonly onToolsChanged?: () => void;
	readonly idleTimeoutMs?: number;
	readonly installerRunner?: InstallerRunner;
	readonly installerFetchScript?: InstallerScriptFetcher;
};

export class ComputerUseController {
	readonly #stateDir: string;
	readonly #recordingsRootDir: string;
	readonly #driverPath: string | undefined;
	readonly #host: DriverHost;
	readonly #getProxyPlan: () => ProxyPlan | undefined;
	readonly #sessionIdForConversation: (id: ConversationId) => string;
	#stopConversationRun: ((id: ConversationId) => Promise<NekoWithdrawnInput[]>) | undefined;
	readonly #onToolsChanged: (() => void) | undefined;

	readonly runtimeManager: ComputerUseRuntimeManager;
	readonly catalog: ComputerUseAppCatalog;
	readonly installer: ComputerUseInstaller;

	#harness: Harness | null = null;
	#rootId: ConversationId = 1 as ConversationId;
	#context: Context = BACKGROUND_CONTEXT;
	#unsubscribeCommits: (() => void) | null = null;

	#saved: SavedComputerUseSettings = emptySavedComputerUseSettings();
	#driverInfo: ComputerUseDriverInfo;
	#holder: ActiveControlInternal | null = null;
	#activeRecordingDir: string | null = null;
	readonly #latestRecordingByConv = new Map<ConversationId, string>();
	readonly #activeRuns = new Set<ConversationId>();

	readonly #onceAllowed = new Map<ConversationId, Map<string, string>>();
	readonly #onceDenied = new Map<ConversationId, Set<string>>();

	readonly #pidToAppId = new Map<number, string>();
	readonly #appNames = new Map<string, string>();
	readonly #appDisplayIds = new Map<string, string>();
	readonly #windowOwners = new Map<number, { pid: number; appId: string }>();
	readonly #packages = new Map<string, { aumid: string; executable: string }>();
	readonly #snapshotToWindow = new Map<string, { readonly pid: number; readonly windowId: number }>();

	readonly #listeners = new Set<(state: ComputerUseState) => void>();
	#canPromptApproval: () => boolean = () => true;
	#closed = false;

	constructor(options: ComputerUseControllerOptions) {
		this.#stateDir = options.stateDir;
		this.#recordingsRootDir = join(options.stateDir, "recordings");
		this.#driverPath = options.driverPath;
		this.#host = options.host ?? systemDriverHost();
		this.#getProxyPlan = options.getProxyPlan ?? (() => undefined);
		this.#sessionIdForConversation = options.sessionIdForConversation ?? ((id) => String(id));
		this.#stopConversationRun = options.stopConversationRun;
		this.#onToolsChanged = options.onToolsChanged;

		const platform = resolveComputerUsePlatform(this.#host.platform);
		this.#driverInfo = {
			platform,
			status: platform === "unsupported" ? "unsupported_platform" : "not_installed",
			executablePath: null,
			appBundlePath: null,
			version: null,
			minVersion: MIN_CUA_DRIVER_VERSION,
			latestVersion: null,
			updateAvailable: false,
			unverifiedVersion: false,
			macPermissions: null,
			winPermissions: null,
			reason:
				platform === "unsupported"
					? "CUA_UNSUPPORTED_PLATFORM: Computer Use is currently available on macOS and Windows only."
					: "CUA_CHECKING_DRIVER: Checking Cua Driver status...",
			checkedAt: (this.#host.now ?? Date.now)(),
		};

		this.runtimeManager = new ComputerUseRuntimeManager({
			stateDir: this.#stateDir,
			...(options.socketDir ? { socketDir: options.socketDir } : {}),
			env: this.#host.env,
			...(options.idleTimeoutMs !== undefined ? { idleTimeoutMs: options.idleTimeoutMs } : {}),
			onBoundaryFailure: (reason) => {
				this.#driverInfo = {
					...this.#driverInfo,
					status: "boundary_check_failed",
					reason,
					checkedAt: (this.#host.now ?? Date.now)(),
				};
				this.#emit();
			},
		});

		this.catalog = new ComputerUseAppCatalog({
			fetchListApps: async (signal) => {
				const platformChecked = this.assertSupportedAndExecutable();
				return this.runtimeManager.runCatalogListApps({
					executablePath: platformChecked.executablePath,
					platform: platformChecked.platform,
					...(signal ? { signal } : {}),
				});
			},
		});

		this.installer = new ComputerUseInstaller({
			host: this.#host,
			getDriverPath: () => this.#driverPath,
			getProxyPlan: this.#getProxyPlan,
			stopRuntimes: async () => {
				await this.runtimeManager.stopControlRuntime();
			},
			recheck: () => this.recheck({ checkUpdates: false }),
			onStateChange: () => this.#emit(),
			...(options.installerRunner ? { runner: options.installerRunner } : {}),
			...(options.installerFetchScript ? { fetchScript: options.installerFetchScript } : {}),
		});
	}

	setStopConversationRun(handler: (id: ConversationId) => Promise<NekoWithdrawnInput[]>): void {
		this.#stopConversationRun = handler;
	}

	setApprovalUiAvailable(check: () => boolean): void {
		this.#canPromptApproval = check;
	}

	canPromptApproval(): boolean {
		return this.#canPromptApproval();
	}

	async attachHarness(harness: Harness, rootId: ConversationId, context: Context): Promise<void> {
		this.#harness = harness;
		this.#rootId = rootId;
		this.#context = context;

		const stored = await harness.snapshot(ComputerUseSettingsDoc, rootId, context);
		this.#saved = normalizeSavedComputerUseSettings(stored);
		for (const app of this.#saved.allowedApps) {
			this.#appNames.set(app.id, app.name);
			this.#rememberDisplayId(app.id, app.displayId);
		}
		await this.runtimeManager.cleanupStaleRuntimes();
		await this.recheck({ checkUpdates: false });

		this.#unsubscribeCommits?.();
		this.#unsubscribeCommits = onCommits(harness, ({ changes }) => {
			const liveConvIds = new Set<ConversationId>();
			for (const change of changes) {
				if (change.type !== "document" || change.record.kind !== LiveDoc.definition.kind) continue;
				if (change.conversationId !== undefined) liveConvIds.add(change.conversationId);
			}
			for (const convId of liveConvIds) {
				void harness
					.snapshot(LiveDoc, convId, context)
					.then((live) => {
						if (this.#closed) return;
						const running = live?.run !== undefined;
						if (running) {
							this.#activeRuns.add(convId);
						} else if (this.#activeRuns.has(convId) || this.#holder?.conversationId === convId) {
							this.#activeRuns.delete(convId);
							return this.releaseForConversation(convId, { terminateDaemon: false });
						}
					})
					.catch(() => {});
			}
		});
		this.#onToolsChanged?.();
	}

	get recordingsRootDir(): string {
		return this.#recordingsRootDir;
	}

	get effectiveRecordingDir(): string {
		return this.#activeRecordingDir ?? this.#recordingsRootDir;
	}

	get hostPlatform(): NodeJS.Platform {
		return this.#host.platform;
	}

	get isToolNamespaceEnabled(): boolean {
		return this.#saved.enabled && resolveComputerUsePlatform(this.#host.platform) !== "unsupported";
	}

	get capabilities(): ComputerUseCapabilities {
		return this.#saved.capabilities;
	}

	get driverInfo(): ComputerUseDriverInfo {
		return this.#driverInfo;
	}

	state(): ComputerUseState {
		return {
			enabled: this.#saved.enabled,
			riskAcknowledged: this.#saved.riskAcknowledged,
			capabilities: { ...this.#saved.capabilities },
			allowedApps: [...this.#saved.allowedApps],
			driver: this.#driverInfo,
			install: this.installer ? this.installer.state : INITIAL_COMPUTER_USE_INSTALL_STATE,
			activeControl: this.#holder
				? {
						sessionId: this.#holder.sessionId,
						appId: this.#holder.appId,
						appName: this.#holder.appName,
						recordingActive: this.#holder.recordingActive,
						recordingDir: this.#holder.recordingDir,
					}
				: null,
		};
	}

	sessionView(conversationId: ConversationId, isSubagent = false): SessionComputerUseView | undefined {
		if (!this.isToolNamespaceEnabled || isSubagent) return undefined;
		const holding = this.#holder?.conversationId === conversationId;
		return {
			available: this.#driverInfo.status === "ready",
			holdingControl: holding,
			appName: holding ? this.#holder!.appName : null,
			recordingActive: holding ? this.#holder!.recordingActive : false,
			recordingDir:
				(holding ? this.#holder!.recordingDir : null) ?? this.#latestRecordingByConv.get(conversationId) ?? null,
		};
	}

	onStateChange(listener: (state: ComputerUseState) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	#emit(): void {
		if (this.#closed) return;
		const snap = this.state();
		for (const listener of this.#listeners) {
			listener(snap);
		}
	}

	assertSupportedAndExecutable(): { readonly platform: "darwin" | "win32"; readonly executablePath: string } {
		if (!this.#saved.enabled) {
			throw new ComputerUseUnavailableError("Computer Use is disabled. Enable it in /settings/computer-use first.");
		}
		const platform = resolveComputerUsePlatform(this.#host.platform);
		if (platform === "unsupported") {
			throw new ComputerUseUnavailableError("Computer Use is only supported on macOS and Windows.");
		}
		if (this.#driverInfo.status !== "ready" || !this.#driverInfo.executablePath) {
			throw new ComputerUseUnavailableError(
				`Computer Use is unavailable (${this.#driverInfo.status}): ${this.#driverInfo.reason ?? "driver is not ready."}`,
			);
		}
		return { platform, executablePath: this.#driverInfo.executablePath };
	}

	async setEnabled(input: {
		readonly enabled: boolean;
		readonly acknowledgeRisk?: boolean;
	}): Promise<ComputerUseState> {
		if (input.enabled && resolveComputerUsePlatform(this.#host.platform) === "unsupported") {
			throw new ComputerUseUnavailableError("Computer Use is only supported on macOS and Windows.");
		}
		const next = applySetComputerUseEnabled(this.#saved, input);
		await this.#saveGlobalSettings(next);
		if (!next.enabled) {
			this.#holder = null;
			this.#onceAllowed.clear();
			this.#onceDenied.clear();
			this.#clearRuntimeOwnershipCache();
			await this.runtimeManager.stopControlRuntime();
		} else {
			await this.recheck({ checkUpdates: false });
		}
		this.#onToolsChanged?.();
		this.#emit();
		return this.state();
	}

	async setCapabilities(patch: Partial<ComputerUseCapabilities>): Promise<ComputerUseState> {
		const next = applySetComputerUseCapabilities(this.#saved, patch);
		await this.#saveGlobalSettings(next);
		this.#clearRuntimeOwnershipCache();
		await this.runtimeManager.stopControlRuntime();
		this.#onToolsChanged?.();
		this.#emit();
		return this.state();
	}

	async recheck(options?: { readonly checkUpdates?: boolean }): Promise<ComputerUseDriverInfo> {
		this.runtimeManager.clearBoundaryFailure();
		this.catalog.invalidate();
		this.#clearRuntimeOwnershipCache();
		await this.runtimeManager.stopControlRuntime();
		const proxyEnv = proxyEnvFromPlan(this.#getProxyPlan());
		this.#driverInfo = await detectComputerUseDriver({
			host: this.#host,
			...(this.#driverPath !== undefined ? { driverPath: this.#driverPath } : {}),
			checkUpdates: options?.checkUpdates === true,
			proxyEnv,
			boundaryCheckFailedReason: this.runtimeManager.boundaryFailureReason,
		});
		this.#emit();
		return this.#driverInfo;
	}

	async installOrUpdateDriver(): Promise<ComputerUseState> {
		await this.installer.installOrUpdate();
		this.#emit();
		return this.state();
	}

	async configurePermissions(
		action: ComputerUsePermissionAction,
	): Promise<{ readonly ok: true; readonly detail?: string }> {
		const res = await configureComputerUsePermissions(action, {
			host: this.#host,
			...(this.#driverPath !== undefined ? { driverPath: this.#driverPath } : {}),
		});
		return res;
	}

	async removeAlwaysAllowedApp(appId: string): Promise<ComputerUseState> {
		const platform = resolveComputerUsePlatform(this.#host.platform);
		const norm = platform === "unsupported" ? appId.trim().toLowerCase() : normalizeAppId(appId, platform);
		const next: SavedComputerUseSettings = {
			...this.#saved,
			allowedApps: removeAllowedApp(this.#saved.allowedApps, norm),
		};
		await this.#saveGlobalSettings(next);
		this.#clearRuntimeOwnershipCache();
		await this.runtimeManager.stopControlRuntime();
		this.#emit();
		return this.state();
	}

	async addAlwaysAllowedApp(appId: string, appName: string): Promise<void> {
		const platform = resolveComputerUsePlatform(this.#host.platform);
		if (platform === "unsupported") return;
		const norm = normalizeAppId(appId, platform);
		const securityClass = classifyComputerUseApp({
			id: norm,
			name: appName,
			platform,
			hostExecutablePath: process.execPath,
			driverExecutablePath: this.#driverInfo.executablePath,
		});
		if (securityClass !== "normal") {
			throw new Error("Sensitive or forbidden applications cannot be granted permanent access.");
		}
		const rawDisplayId = appId.trim();
		const now = (this.#host.now ?? Date.now)();
		if (this.#harness) {
			let next: SavedComputerUseSettings = this.#saved;
			await this.#harness.commit(async (tx) => {
				const doc = await tx.doc(ComputerUseSettingsDoc, this.#rootId);
				next = applyAlwaysAllowedAppToDoc(doc, { id: norm, displayId: rawDisplayId, name: appName, now });
			}, this.#context);
			this.#saved = next;
		} else {
			const draft = structuredClone(this.#saved);
			this.#saved = applyAlwaysAllowedAppToDoc(draft, { id: norm, displayId: rawDisplayId, name: appName, now });
		}
		this.#appNames.set(norm, appName);
		this.#rememberDisplayId(norm, rawDisplayId);
		this.#emit();
	}

	allowAppOnce(conversationId: ConversationId, appId: string, appName: string, displayId?: string): void {
		const platform = resolveComputerUsePlatform(this.#host.platform);
		if (platform === "unsupported") return;
		const norm = normalizeAppId(appId, platform);
		let map = this.#onceAllowed.get(conversationId);
		if (!map) {
			map = new Map();
			this.#onceAllowed.set(conversationId, map);
		}
		map.set(norm, appName);
		this.#appNames.set(norm, appName);
		this.#rememberDisplayId(norm, displayId ?? appId);
	}

	denyAppOnce(conversationId: ConversationId, appId: string): void {
		const platform = resolveComputerUsePlatform(this.#host.platform);
		if (platform === "unsupported") return;
		const norm = normalizeAppId(appId, platform);
		let set = this.#onceDenied.get(conversationId);
		if (!set) {
			set = new Set();
			this.#onceDenied.set(conversationId, set);
		}
		set.add(norm);
	}

	isAppDeniedInRun(conversationId: ConversationId, appId: string): boolean {
		const platform = resolveComputerUsePlatform(this.#host.platform);
		if (platform === "unsupported") return false;
		const norm = normalizeAppId(appId, platform);
		return this.#onceDenied.get(conversationId)?.has(norm) === true;
	}

	deniedAppsInRun(conversationId: ConversationId): ReadonlySet<string> {
		return this.#onceDenied.get(conversationId) ?? new Set<string>();
	}

	syncSavedSettingsFromTx(next: SavedComputerUseSettings): void {
		this.#saved = normalizeSavedComputerUseSettings(next);
		for (const app of this.#saved.allowedApps) {
			this.#appNames.set(app.id, app.name);
			this.#rememberDisplayId(app.id, app.displayId);
		}
		this.#emit();
	}

	recordAppDisplayId(normalizedId: string, displayId: string): void {
		this.#rememberDisplayId(normalizedId, displayId);
	}

	#rememberDisplayId(normalizedId: string, displayId: unknown): void {
		const safe = sanitizeAppDisplayId(displayId);
		if (safe) this.#appDisplayIds.set(normalizedId, safe);
	}

	async preparePackage(id: string, signal?: AbortSignal): Promise<string> {
		const target = await resolveWindowsPackage(this.#host, id);
		signal?.throwIfAborted();
		this.#packages.set(normalizeAppId(id, "win32"), target);
		return target.aumid;
	}

	manifestAllowedApps(authorizedAppIds: Iterable<string>): ManifestApp[] {
		const out: ManifestApp[] = [];
		for (const norm of authorizedAppIds) {
			const display = this.#appDisplayIds.get(norm) ?? norm;
			if (this.#host.platform === "win32") {
				if (isWindowsAumid(norm)) {
					const target = this.#packages.get(norm);
					if (target) out.push(target);
					continue;
				}
				// Old grants may contain a package family name, not an executable path.
				if (!isWindowsExecutable(display) || this.classifyApp(display).securityClass === "forbidden") continue;
			}
			out.push(display);
		}
		return out;
	}

	async effectiveAuthorizedApps(
		conversationId: ConversationId,
		context: Context = this.#context,
	): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		for (const item of this.#saved.allowedApps) {
			out.set(item.id, item.name);
			this.#rememberDisplayId(item.id, item.displayId);
		}
		if (this.#harness) {
			const sessionSnap = await this.#harness.snapshot(ComputerUseSessionDoc, conversationId, context);
			for (const item of sessionSnap?.allowedApps ?? []) {
				out.set(item.id, item.name);
				this.#rememberDisplayId(item.id, item.displayId);
			}
		}
		const once = this.#onceAllowed.get(conversationId);
		if (once) {
			for (const [id, name] of once) out.set(id, name);
		}
		return out;
	}

	classifyApp(
		rawId: string,
		appName?: string,
	): {
		readonly normalizedId: string;
		readonly securityClass: "normal" | "sensitive" | "forbidden";
	} {
		const platform = resolveComputerUsePlatform(this.#host.platform);
		if (platform === "unsupported") {
			return { normalizedId: rawId.trim().toLowerCase(), securityClass: "forbidden" };
		}
		const normalizedId = normalizeAppId(rawId, platform);
		const securityClass = classifyComputerUseApp({
			id: normalizedId,
			...(appName ? { name: appName } : {}),
			platform,
			hostExecutablePath: process.execPath,
			driverExecutablePath: this.#driverInfo.executablePath,
		});
		return { normalizedId, securityClass };
	}

	async listCatalogApps(
		conversationId: ConversationId,
		options?: { readonly query?: string; readonly limit?: number; readonly signal?: AbortSignal },
		context: Context = this.#context,
	): Promise<{
		readonly apps: readonly CatalogAppEntry[];
		readonly totalMatched: number;
		readonly omittedCount: number;
	}> {
		const { platform } = this.assertSupportedAndExecutable();
		const authorized = await this.effectiveAuthorizedApps(conversationId, context);
		const res = await this.catalog.list({
			platform,
			authorizedAppIds: new Set(authorized.keys()),
			...(options?.query !== undefined ? { query: options.query } : {}),
			...(options?.limit !== undefined ? { limit: options.limit } : {}),
			hostExecutablePath: process.execPath,
			driverExecutablePath: this.#driverInfo.executablePath,
			...(options?.signal ? { signal: options.signal } : {}),
		});
		for (const app of res.apps) {
			this.#appNames.set(app.id, app.name);
			this.#rememberDisplayId(app.id, app.displayId);
		}
		return res;
	}

	lookupKnownAppName(normalizedId: string): string | undefined {
		return this.#appNames.get(normalizedId) ?? this.#saved.allowedApps.find((a) => a.id === normalizedId)?.name;
	}

	lookupAppName(normalizedId: string): string {
		return this.lookupKnownAppName(normalizedId) ?? normalizedId;
	}

	acquireControl(conversationId: ConversationId, appMeta?: { readonly appId: string; readonly appName: string }): void {
		if (this.#holder && this.#holder.conversationId !== conversationId) {
			throw new ComputerUseBusyError();
		}
		const sessionId = this.#sessionIdForConversation(conversationId);
		if (!this.#holder) {
			this.#holder = {
				conversationId,
				sessionId,
				appId: appMeta?.appId ?? null,
				appName: appMeta?.appName ?? null,
				recordingActive: false,
				recordingDir: null,
			};
		} else if (appMeta) {
			this.#holder.appId = appMeta.appId;
			this.#holder.appName = appMeta.appName;
		}
		this.#emit();
	}

	assertCanUseControl(conversationId: ConversationId): void {
		if (this.#holder && this.#holder.conversationId !== conversationId) {
			throw new ComputerUseBusyError();
		}
	}

	async allocateRecordingDir(conversationId: ConversationId): Promise<string> {
		const sessionId = this.#sessionIdForConversation(conversationId).replace(/[^A-Za-z0-9_-]/g, "_");
		const dir = join(this.#recordingsRootDir, `${sessionId}-${(this.#host.now ?? Date.now)()}`);
		await mkdir(dir, { recursive: true });
		let canonical = dir;
		try {
			canonical = realpathSync(dir);
		} catch {
			// Fall back to raw path on virtual/non-standard filesystems
		}
		this.#activeRecordingDir = canonical;
		return canonical;
	}

	setRecordingState(conversationId: ConversationId, active: boolean, recordingDir?: string | null): void {
		if (recordingDir) {
			this.#latestRecordingByConv.set(conversationId, recordingDir);
		}
		if (this.#holder?.conversationId === conversationId) {
			this.#holder.recordingActive = active;
			if (recordingDir !== undefined) {
				this.#holder.recordingDir = recordingDir;
			}
			this.#emit();
		}
	}

	#clearRuntimeOwnershipCache(): void {
		this.#pidToAppId.clear();
		this.#windowOwners.clear();
		this.#packages.clear();
		this.#snapshotToWindow.clear();
	}

	registerLaunchedApp(appId: string, appName: string, pid: number, windowIds: readonly number[]): void {
		// ApplicationFrameHost can own windows from several Store apps. Never grant that PID as a whole.
		if (this.#host.platform === "win32" && isWindowsAumid(appId)) {
			for (const wid of windowIds) this.#windowOwners.set(wid, { pid, appId });
			this.#appNames.set(appId, appName);
			return;
		}
		const previousAppId = this.#pidToAppId.get(pid);
		if (previousAppId && previousAppId !== appId) {
			for (const [wid, owner] of this.#windowOwners) {
				if (owner.pid === pid) this.#windowOwners.delete(wid);
			}
			for (const [snapId, snap] of this.#snapshotToWindow) {
				if (snap.pid === pid) this.#snapshotToWindow.delete(snapId);
			}
		}
		this.#pidToAppId.set(pid, appId);
		this.#appNames.set(appId, appName);
		for (const wid of windowIds) {
			this.#windowOwners.set(wid, { pid, appId });
		}
	}

	registerWindowsForPid(pid: number, windowIds: readonly number[]): void {
		const appId = this.#pidToAppId.get(pid);
		if (!appId) return;
		for (const [wid, owner] of this.#windowOwners) {
			if (owner.pid === pid && !windowIds.includes(wid)) {
				this.#windowOwners.delete(wid);
			}
		}
		for (const wid of windowIds) {
			this.#windowOwners.set(wid, { pid, appId });
		}
	}

	registerSnapshot(snapshotId: string, pid: number, windowId: number): void {
		this.#snapshotToWindow.set(snapshotId, { pid, windowId });
	}

	resolveTargetOwnership(args: Record<string, unknown>): {
		readonly pid: number | undefined;
		readonly windowId: number | undefined;
		readonly appId: string | undefined;
		readonly ownershipMismatch: boolean;
	} {
		const explicitPid = typeof args.pid === "number" && Number.isInteger(args.pid) ? args.pid : undefined;
		const explicitWindowId =
			typeof args.window_id === "number" && Number.isInteger(args.window_id) ? args.window_id : undefined;

		let pid = explicitPid;
		let windowId = explicitWindowId;
		let ownershipMismatch = false;

		if (typeof args.element_token === "string") {
			const match = /^([A-Za-z0-9_-]+):\d+$/.exec(args.element_token.trim());
			if (match) {
				const snap = this.#snapshotToWindow.get(match[1]!);
				if (snap) {
					if (explicitPid !== undefined && explicitPid !== snap.pid) ownershipMismatch = true;
					if (explicitWindowId !== undefined && explicitWindowId !== snap.windowId) ownershipMismatch = true;
					pid ??= snap.pid;
					windowId ??= snap.windowId;
				}
			}
		}

		let appId: string | undefined;
		if (windowId !== undefined) {
			const owner = this.#windowOwners.get(windowId);
			if (!owner) {
				// Window was never observed via launch_app/list_windows/get_window_state for an authorized PID
				ownershipMismatch = true;
			} else if (pid !== undefined && pid !== owner.pid) {
				ownershipMismatch = true;
			} else {
				pid = owner.pid;
				appId = owner.appId;
			}
		} else if (pid !== undefined) {
			appId = this.#pidToAppId.get(pid);
		}

		return { pid, windowId, appId: ownershipMismatch ? undefined : appId, ownershipMismatch };
	}

	async releaseForConversation(
		conversationId: ConversationId,
		options?: { readonly terminateDaemon?: boolean },
	): Promise<void> {
		this.#onceAllowed.delete(conversationId);
		this.#onceDenied.delete(conversationId);
		const wasHolder = this.#holder?.conversationId === conversationId;
		const wasRecording = wasHolder && this.#holder?.recordingActive === true;
		if (wasHolder) {
			this.#holder = null;
			this.#emit();
		}
		if (options?.terminateDaemon && (wasHolder || (!this.#holder && this.runtimeManager.isControlRunning))) {
			this.#clearRuntimeOwnershipCache();
			await this.runtimeManager.stopControlRuntime();
			return;
		}
		if (wasRecording && this.runtimeManager.isControlRunning) {
			const stopped = await this.runtimeManager.stopActiveRecordingBestEffort();
			if (!stopped) {
				this.#clearRuntimeOwnershipCache();
				await this.runtimeManager.stopControlRuntime();
			}
		}
	}

	/** Stops control and the holder's run; `withdrawn` carries the holder's queued inputs the stop took back. */
	async stopControl(): Promise<ComputerUseStopResult> {
		const currentHolder = this.#holder;
		if (!currentHolder) {
			if (this.runtimeManager.isControlRunning) {
				this.#clearRuntimeOwnershipCache();
				await this.runtimeManager.stopControlRuntime();
			}
			return this.state();
		}
		this.#holder = null;
		this.#onceAllowed.delete(currentHolder.conversationId);
		this.#onceDenied.delete(currentHolder.conversationId);
		this.#clearRuntimeOwnershipCache();
		this.#emit();
		const [, items] = await Promise.all([
			this.runtimeManager.stopControlRuntime(),
			this.#stopConversationRun?.(currentHolder.conversationId).catch((): NekoWithdrawnInput[] => []),
		]);
		return { ...this.state(), withdrawn: { conversationId: currentHolder.sessionId, items: items ?? [] } };
	}

	async close(): Promise<void> {
		this.#closed = true;
		this.#unsubscribeCommits?.();
		this.#unsubscribeCommits = null;
		this.#listeners.clear();
		this.#holder = null;
		await this.runtimeManager.close();
	}

	async #saveGlobalSettings(next: SavedComputerUseSettings): Promise<void> {
		this.#saved = next;
		if (!this.#harness) return;
		await this.#harness.commit(async (tx) => {
			const doc = await tx.doc(ComputerUseSettingsDoc, this.#rootId);
			doc.enabled = next.enabled;
			doc.riskAcknowledged = next.riskAcknowledged;
			doc.capabilities = { ...next.capabilities };
			doc.allowedApps = next.allowedApps.map((item) => ({ ...item }));
		}, this.#context);
	}
}
