import { randomUUID } from "node:crypto";
import { ChordError, defineFacet, type Host, invalid } from "@earendil-works/chord";
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import {
	CREDENTIAL_PROVIDERS,
	type CustomModelConfig,
	type CustomProviderConfigInput,
	type CustomProvidersSnapshot,
	type NekoRuntime,
	onCommits,
	PermissionSettingsDoc,
	planPurge,
	purgeClosedStore,
	vacuumClosedStore,
} from "@neko-harness/core";
import { UpdateChecker, type UpdateCheckerOptions } from "@neko-harness/core/application-updates";
import type { UpdateState } from "@neko-harness/core/application-version";
import {
	NekoApplicationInfo,
	NekoCodemodeSettings,
	type NekoCodemodeSettingsState,
	NekoComputerUse,
	type NekoComputerUseState,
	NekoContextSettings,
	type NekoContextSettingsState,
	type NekoCredentialState,
	NekoCredentials,
	type NekoCustomProviderConfigInput,
	NekoCustomProviders,
	type NekoCustomProvidersState,
	NekoDefaultModel,
	type NekoDefaultModelState,
	type NekoDirectoryState,
	type NekoMarketSkill,
	NekoMcp,
	type NekoMcpState,
	NekoModelCatalog,
	NekoModelQuota,
	NekoModels,
	NekoNetworkProxy,
	type NekoNetworkProxyState,
	type NekoPermissionSettingsState,
	NekoPermissions,
	NekoRoles,
	NekoSearchSettings,
	type NekoSearchSettingsState,
	NekoSessionDirectory,
	NekoSessionManagement,
	type NekoSessionSummary,
	NekoSkillMarket,
	NekoStorage,
	NekoWorkspaceFiles,
	NekoWorkspaces,
} from "./contract.ts";
import { createMobileAdminFactory, type MobileAdminDepsProvider, NekoMobileAdmin } from "./mobile/admin.ts";
import type { GatewayPrincipal } from "./principal.ts";
import { registerSessionServices, toConversationId } from "./session-host.ts";
import { activeLevelOf, createSkillMarketClient, SkillMarketError } from "./skill-market.ts";
import { createPrincipalAttachments, createStateHub, watchHub } from "./state-hub.ts";
import { browseWorkspaces } from "./workspaces.ts";

export { toConversationId };

export async function createNekoServerServices<
	R extends import("@earendil-works/chord/json").JsonValue = string,
>(options: {
	host: Host<GatewayPrincipal, R>;
	gate?: import("./maintenance.ts").MaintenanceGate;
	storage?: import("@neko-harness/core").SessionStorage | undefined;
	maintain?: <T>(work: () => T) => Promise<T>;
	runtime: NekoRuntime;
	context: Context;
	marketUrl: string;
	serverId: string;
	promptHome?: string;
	updates?: UpdateCheckerOptions;
	updateIntervalMs?: number;
	mobileAdmin?: MobileAdminDepsProvider;
}) {
	const { runtime, context, host } = options;
	const updates = new UpdateChecker(options.updates);
	await updates.local();
	// The Windows shell status rides along with the update state; only Windows runtimes report one.
	const info = (value: UpdateState) => {
		const shell = runtime.shellStatus();
		return { ...value, serverId: options.serverId, ...(shell === undefined ? {} : { shell }) };
	};
	const appInfoHub = createStateHub(info(updates.state));
	let published = JSON.stringify(appInfoHub.value);
	let closed = false;
	const publishUpdates = () => {
		if (closed) return;
		const currentInfo = info(updates.state);
		const next = JSON.stringify(currentInfo);
		if (next === published) return;
		published = next;
		appInfoHub.set(currentInfo);
	};

	const updateTimer = setInterval(() => {
		void updates
			.local()
			.then(() => {
				publishUpdates();
				return updates.check();
			})
			.then(publishUpdates);
	}, options.updateIntervalMs ?? 30000);
	updateTimer.unref();
	void updates.check().then(publishUpdates);

	const market = createSkillMarketClient({
		marketUrl: options.marketUrl,
		...(options.promptHome !== undefined ? { home: options.promptHome } : {}),
	});
	// ChordError details.reason 保留业务原因，前端无需解析格式化后的 message。
	const toRemote = (error: unknown): never => {
		if (error instanceof SkillMarketError) {
			if (error.code === "skill_not_found" || error.code === "skill_not_installed") {
				throw new ChordError({ code: "gone", message: error.message, details: { reason: error.code } });
			}
			throw invalid("args", error.message, { reason: error.code });
		}
		throw error;
	};
	const withInstallState = async (
		skill: {
			name: string;
			description: string;
			category: string;
			source: string;
			license: string;
			version: string;
			sha256: string;
			sizeBytes: number;
			uploadedAt: string;
		},
		workspaceRoot: string | undefined,
	): Promise<NekoMarketSkill> => {
		const locals = await runtime.listSkillsByLevel(workspaceRoot);
		const installed = {
			project: locals.some((s) => s.name === skill.name && s.level === "project"),
			user: locals.some((s) => s.name === skill.name && s.level === "user"),
			builtin: locals.some((s) => s.name === skill.name && s.level === "builtin"),
		};
		return { ...skill, installed, activeLevel: activeLevelOf(installed) };
	};
	const list = async (): Promise<NekoSessionSummary[]> =>
		(await runtime.listConversations()).map((item) => ({
			id: String(item.id),
			workspaceRoot: item.workspaceRoot,
			lastUsedAt: item.lastUsedAt,
			title: item.title,
			firstPromptPreview: item.firstPromptPreview,
			createdAt: item.createdAt,
			lastMessageAt: item.lastMessageAt,
			model: item.model,
			status: item.status,
			awaitingAnswer: item.awaitingAnswer,
			awaitingPlan: item.awaitingPlan,
			awaitingApproval: item.awaitingApproval,
			...(item.forkedFrom ? { forkedFrom: item.forkedFrom } : {}),
		}));

	const parseJsonObject = (raw: string | undefined, label: string): Record<string, unknown> | undefined => {
		if (raw === undefined || !raw.trim()) return undefined;
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (error) {
			throw invalid("args", `Invalid ${label} JSON: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw invalid("args", `${label} must be a JSON object.`);
		}
		return parsed as Record<string, unknown>;
	};
	const toWireCustomProviders = (snap: CustomProvidersSnapshot): NekoCustomProvidersState => ({
		revision: snap.revision,
		configPath: snap.configPath,
		configError: snap.configError,
		entryErrors: [...snap.entryErrors],
		rawJson: snap.rawJson,
		providers: snap.providers.map((entry) => ({
			id: entry.id,
			name: entry.name,
			api: entry.api,
			baseUrl: entry.baseUrl,
			enabled: entry.enabled,
			auth: entry.auth,
			...(entry.apiKeyEnv !== undefined ? { apiKeyEnv: entry.apiKeyEnv } : {}),
			...(entry.authHeader !== undefined ? { authHeader: entry.authHeader } : {}),
			...(entry.headers !== undefined ? { headers: { ...entry.headers } } : {}),
			...(entry.compat !== undefined ? { compatJson: JSON.stringify(entry.compat) } : {}),
			models: entry.models.map((m) => ({
				id: m.id,
				...(m.name !== undefined ? { name: m.name } : {}),
				...(m.api !== undefined ? { api: m.api } : {}),
				...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
				...(m.maxTokens !== undefined ? { maxTokens: m.maxTokens } : {}),
				...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
				...(m.input !== undefined ? { input: [...m.input] } : {}),
				...(m.thinkingLevelMap !== undefined ? { thinkingLevelMapJson: JSON.stringify(m.thinkingLevelMap) } : {}),
				...(m.samplingParams !== undefined ? { samplingParamsJson: JSON.stringify(m.samplingParams) } : {}),
				...(m.compat !== undefined ? { compatJson: JSON.stringify(m.compat) } : {}),
			})),
		})),
	});
	const readStatuses = async (): Promise<NekoCredentialState["statuses"]> => {
		const enabled = new Set<string>(runtime.enabledProviders());
		const builtinEntries = await Promise.all(
			CREDENTIAL_PROVIDERS.map(async (spec) => {
				const status = await runtime.credentialStatus(spec.id);
				return [spec.id, spec.kind === "model" ? { ...status, enabled: enabled.has(spec.id) } : status] as const;
			}),
		);
		const customEntries = await Promise.all(
			runtime.customProvidersSnapshot().providers.map(async (entry) => {
				const status = await runtime.credentialStatus(entry.id);
				return [entry.id, { ...status, enabled: entry.enabled }] as const;
			}),
		);
		return Object.fromEntries([...builtinEntries, ...customEntries]);
	};
	const [
		sessions,
		workspaces,
		statuses,
		search,
		contextSettings0,
		codemodeSettings0,
		permissionSettings0,
		defaultModel0,
	] = await Promise.all([
		list(),
		runtime.listWorkspaces(),
		readStatuses(),
		runtime.searchSettings(),
		runtime.contextSettings(),
		runtime.codemodeSettings(),
		runtime.permissionSettings(),
		runtime.defaultModel(),
	]);

	const directoryHub = createStateHub<NekoDirectoryState>({ revision: 1, sessions });
	const workspacesHub = createStateHub({ revision: 1, workspaces });
	const credentialsHub = createStateHub<NekoCredentialState>({ revision: 1, statuses });
	const searchSettingsHub = createStateHub<NekoSearchSettingsState>({ revision: 1, ...search });
	const contextSettingsHub = createStateHub<NekoContextSettingsState>({ revision: 1, ...contextSettings0 });
	const rolesHub = createStateHub({ revision: 1 });
	const codemodeSettingsHub = createStateHub<NekoCodemodeSettingsState>({ revision: 1, ...codemodeSettings0 });
	const toWirePermissionSettings = (
		state: Awaited<ReturnType<NekoRuntime["permissionSettings"]>>,
		revision: number,
	): NekoPermissionSettingsState => ({
		revision,
		effective: {
			defaultMode: state.effective.defaultMode,
			allow: [...state.effective.allow],
			deny: [...state.effective.deny],
		},
		saved: {
			defaultMode: state.saved.defaultMode,
			allow: state.saved.allow === null ? null : [...state.saved.allow],
			deny: state.saved.deny === null ? null : [...state.saved.deny],
		},
		config: {
			...(state.config.defaultMode !== undefined ? { defaultMode: state.config.defaultMode } : {}),
			...(state.config.allow !== undefined ? { allow: [...state.config.allow] } : {}),
			...(state.config.deny !== undefined ? { deny: [...state.config.deny] } : {}),
		},
		source: state.source,
	});
	const permissionSettingsHub = createStateHub<NekoPermissionSettingsState>(
		toWirePermissionSettings(permissionSettings0, 1),
	);
	const defaultModelHub = createStateHub<NekoDefaultModelState>(defaultModel0);
	// Every change the runtime reports (a saved setting, a polled system proxy, a test starting or ending, a proxy
	// failure) is a new revision; a rejected change never reaches here, so the state and its revision stay as they were.
	const toWireNetworkProxy = (
		state: ReturnType<NekoRuntime["networkProxy"]>,
		revision: number,
	): NekoNetworkProxyState => ({
		...state,
		revision,
		custom: state.custom && { ...state.custom, bypass: [...state.custom.bypass] },
		effective: { ...state.effective, bypass: state.effective.bypass.map((item) => ({ ...item })) },
		test: { ...state.test, results: state.test.results.map((result) => ({ ...result })) },
	});
	const networkProxyHub = createStateHub<NekoNetworkProxyState>(toWireNetworkProxy(runtime.networkProxy(), 1));
	const stopNetworkProxy = runtime.onNetworkProxyChange((state) => {
		if (!closed) networkProxyHub.set(toWireNetworkProxy(state, networkProxyHub.value.revision + 1));
	});
	const toWireComputerUse = (
		state: ReturnType<NekoRuntime["computerUse"]["state"]>,
		revision: number,
	): NekoComputerUseState => ({
		revision,
		enabled: state.enabled,
		riskAcknowledged: state.riskAcknowledged,
		capabilities: { ...state.capabilities },
		allowedApps: state.allowedApps.map((app) => ({ ...app })),
		driver: {
			...state.driver,
			macPermissions: state.driver.macPermissions ? { ...state.driver.macPermissions } : null,
			winPermissions: state.driver.winPermissions ? { ...state.driver.winPermissions } : null,
		},
		install: { ...state.install },
		activeControl: state.activeControl ? { ...state.activeControl } : null,
	});
	const computerUseHub = createStateHub<NekoComputerUseState>(toWireComputerUse(runtime.computerUse.state(), 1));
	const stopComputerUse = runtime.computerUse.onStateChange((state) => {
		if (!closed) computerUseHub.set(toWireComputerUse(state, computerUseHub.value.revision + 1));
	});
	const cloneMcp = (snap: ReturnType<NekoRuntime["mcpSnapshot"]>): NekoMcpState =>
		JSON.parse(JSON.stringify(snap)) as NekoMcpState;
	const mcpHub = createStateHub<NekoMcpState>(cloneMcp(runtime.mcpSnapshot()));
	const stopMcp = runtime.onMcpChange((snap) => {
		if (!closed) mcpHub.set(cloneMcp(snap));
	});
	const customProvidersHub = createStateHub<NekoCustomProvidersState>(
		toWireCustomProviders(runtime.customProvidersSnapshot()),
	);
	let refreshCredentialsQueued = false;
	const stopCustomProviders = runtime.onCustomProvidersChange((snap) => {
		if (closed) return;
		customProvidersHub.set(toWireCustomProviders(snap));
		if (!refreshCredentialsQueued) {
			refreshCredentialsQueued = true;
			void serialize(async () => {
				refreshCredentialsQueued = false;
				await refreshCredentials();
			}).catch(() => {});
		}
	});

	let mutationTail = Promise.resolve();
	const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
		const result = mutationTail.catch(() => {}).then(fn);
		mutationTail = result.then(
			() => {},
			() => {},
		);
		return result;
	};

	const stopLogins = runtime.modelLogin.onFlowChange(() => {
		void serialize(refreshCredentials).catch(() => {});
	});
	const refreshCredentials = async () => {
		if (closed) return null;
		credentialsHub.set({
			revision: credentialsHub.value.revision + 1,
			statuses: await readStatuses(),
		});
		return null;
	};
	const refreshSearchSettings = async () => {
		if (closed) return null;
		const next = await runtime.searchSettings();
		const current = searchSettingsHub.value;
		if (next.selected !== current.selected) {
			searchSettingsHub.set({ revision: current.revision + 1, ...next });
		}
		return null;
	};
	const refreshContextSettings = async () => {
		if (closed) return null;
		const next = await runtime.contextSettings();
		const { revision, ...current } = contextSettingsHub.value;
		if (JSON.stringify(next) !== JSON.stringify(current)) {
			contextSettingsHub.set({ revision: revision + 1, ...next });
		}
		return null;
	};
	const refreshCodemodeSettings = async () => {
		if (closed) return null;
		const next = await runtime.codemodeSettings();
		const { revision, ...current } = codemodeSettingsHub.value;
		if (JSON.stringify(next) !== JSON.stringify(current)) {
			codemodeSettingsHub.set({ revision: revision + 1, ...next });
		}
		return null;
	};
	const refreshPermissionSettings = async () => {
		if (closed) return null;
		const next = await runtime.permissionSettings();
		const { revision, ...current } = permissionSettingsHub.value;
		const nextWire = toWirePermissionSettings(next, revision + 1);
		const { revision: _ignored, ...nextBody } = nextWire;
		if (JSON.stringify(nextBody) !== JSON.stringify(current)) {
			permissionSettingsHub.set(nextWire);
		}
		return null;
	};
	const refreshDefaultModel = async () => {
		if (closed) return null;
		const next = await runtime.defaultModel();
		if (JSON.stringify(next) !== JSON.stringify(defaultModelHub.value)) {
			defaultModelHub.set(next);
		}
		return null;
	};

	const stopDirectoryCommits = onCommits(runtime.harness, (event) => {
		if (closed) return;
		if (
			event.changes.some(
				(change) => change.type === "document" && change.record.kind === PermissionSettingsDoc.definition.kind,
			)
		) {
			void serialize(() => refreshPermissionSettings()).catch(() => {});
		}
		if (
			!event.changes.some(
				(change) =>
					change.type === "conversation" ||
					(change.type === "document" &&
						[
							"app.neko.session-metadata",
							"app.neko.activity",
							"app.neko.conversation",
							"app.neko.workspaces",
							"app.neko.workspaces-removed",
							"pi.agent",
						].includes(change.record.kind)),
			)
		)
			return;
		void serialize(async () => {
			if (closed) return;
			const [items, roots] = await Promise.all([list(), runtime.listWorkspaces()]);
			if (closed) return;
			directoryHub.set({ revision: directoryHub.value.revision + 1, sessions: items });
			workspacesHub.set({ revision: workspacesHub.value.revision + 1, workspaces: roots });
		});
	});

	const principals = createPrincipalAttachments();

	const facet = defineFacet<GatewayPrincipal>((rawHost) => {
		const facetHost = options.gate?.guard(rawHost) ?? rawHost;
		facetHost.serve(NekoApplicationInfo, (_input, _principal, self) => ({
			info: watchHub(self, appInfoHub),
			check: async () => {
				runtime.shellStatus({ refresh: true });
				await updates.check(true);
				publishUpdates();
				return info(updates.state);
			},
		}));

		facetHost.serve(NekoSessionDirectory, (_input, _principal, self) => ({
			snapshot: watchHub(self, directoryHub),
		}));

		facetHost.serve(NekoWorkspaces, (_input, _principal, self) => ({
			snapshot: watchHub(self, workspacesHub),
			browse: (input) => browseWorkspaces(input),
			add: (input) => serialize(() => runtime.addWorkspace(input.path)),
			remove: (input) =>
				serialize(async () => {
					await runtime.removeWorkspace(input.path);
					return null;
				}),
		}));

		facetHost.serve(NekoModelCatalog, (_input, principal, self) => {
			if (principal.kind !== "local") throw invalid("args", "Local connection required");
			const catalog = runtime.modelCatalog;
			return {
				snapshot: watchHub(self, {
					get value() {
						return catalog.snapshot();
					},
					subscribe: (fn) => catalog.subscribe(() => fn(catalog.snapshot())),
				}),
				refresh: async ({ provider }) => {
					if (!catalog.request(provider)) throw invalid("args", "Catalog unavailable");
					return null;
				},
			};
		});
		facetHost.serve(NekoModelQuota, (_input, principal, self) => {
			if (principal.kind !== "local") throw invalid("args", "Local connection required");
			const quota = runtime.modelQuota;
			return {
				snapshot: watchHub(self, {
					get value() {
						return quota.snapshot();
					},
					subscribe: (fn) => quota.subscribe(fn),
				}),
				request: async ({ provider, manual }) => {
					quota.request(provider, manual);
					return null;
				},
			};
		});

		facetHost.serve(NekoCredentials, (_input, principal, self) => {
			const owner = principal.kind === "local" ? principal.connectionId : undefined;
			self.open(
				async () => owner,
				(id) => {
					if (id) runtime.modelLogin.disconnect(id);
				},
			);
			return {
				login: async (input) => {
					if (!owner) throw invalid("args", "Local connection required");
					try {
						return runtime.modelLogin.interact(owner, input.provider, input.action, input.flowId, input.value);
					} catch {
						throw invalid("args", "Login unavailable or already in progress.");
					}
				},
				selectAuth: (input) =>
					serialize(async () => {
						if (!owner) throw invalid("args", "Local connection required");
						try {
							await runtime.modelLogin.change(input.provider, input.action);
						} catch {
							throw invalid("args", "Cannot change authentication. Check credentials.");
						}
						return refreshCredentials();
					}),
				snapshot: watchHub(self, credentialsHub),
				save: async (input) => {
					try {
						await runtime.saveCredential(input.provider, input.key);
					} catch (error) {
						throw invalid("args", error instanceof Error ? error.message : "Cannot save API key.");
					}
					return serialize(refreshCredentials);
				},
				remove: async (input) => {
					try {
						await runtime.removeCredential(input.provider);
					} catch (error) {
						throw invalid("args", error instanceof Error ? error.message : "Cannot remove API key.");
					}
					return serialize(refreshCredentials);
				},
				setEnabled: (input) =>
					serialize(async () => {
						try {
							await runtime.setProviderEnabled(input.provider, input.enabled);
						} catch (error) {
							throw invalid("args", error instanceof Error ? error.message : "Cannot change provider.");
						}
						return refreshCredentials();
					}),
			};
		});

		facetHost.serve(NekoSearchSettings, (_input, _principal, self) => ({
			snapshot: watchHub(self, searchSettingsHub),
			set: (input) =>
				serialize(async () => {
					await runtime.setSearchProvider(input.provider);
					return refreshSearchSettings();
				}),
		}));

		facetHost.serve(NekoContextSettings, (_input, _principal, self) => ({
			snapshot: watchHub(self, contextSettingsHub),
			set: (input) =>
				serialize(async () => {
					await runtime.setContextSettings(input);
					return refreshContextSettings();
				}),
			reset: () =>
				serialize(async () => {
					await runtime.resetContextSettings();
					return refreshContextSettings();
				}),
		}));

		facetHost.serve(NekoRoles, (_input, principal, self) => {
			if (principal.kind === "mobile") throw invalid("args", "Local settings only");
			const check = async (workspace?: string) => {
				if (workspace !== undefined && !(await runtime.listWorkspaces()).some((w) => w.path === workspace))
					throw invalid("args", "Unknown workspace");
			};
			const save = (fn: () => Promise<void>) =>
				serialize(async () => {
					try {
						await fn();
						rolesHub.set({ revision: rolesHub.value.revision + 1 });
						return null;
					} catch (error) {
						throw invalid("args", error instanceof Error ? error.message : "Cannot save the role settings");
					}
				});
			return {
				snapshot: watchHub(self, rolesHub),
				read: async ({ workspace }) => {
					await check(workspace);
					return { policy: await runtime.roles.settings(), entries: await runtime.roles.list(workspace) };
				},
				policy: (input) => save(() => runtime.roles.policy(input, input.revision)),
				change: (input) =>
					save(async () => {
						await check(input.workspace);
						await runtime.roles.change(input, input.workspace);
					}),
			};
		});
		facetHost.serve(NekoCodemodeSettings, (_input, _principal, self) => ({
			snapshot: watchHub(self, codemodeSettingsHub),
			set: (input) =>
				serialize(async () => {
					await runtime.setCodemodeMode(input.mode);
					return refreshCodemodeSettings();
				}),
			reset: () =>
				serialize(async () => {
					await runtime.resetCodemodeMode();
					return refreshCodemodeSettings();
				}),
		}));

		const toPermissionError = (error: unknown): never => {
			throw invalid("args", error instanceof Error ? error.message : String(error));
		};
		facetHost.serve(NekoPermissions, (_input, _principal, self) => ({
			snapshot: watchHub(self, permissionSettingsHub),
			setDefaultMode: (input) =>
				serialize(async () => {
					await runtime.setPermissionDefaultMode(input.mode).catch(toPermissionError);
					return refreshPermissionSettings();
				}),
			addRule: (input) =>
				serialize(async () => {
					await runtime.addPermissionRule(input.list, input.rule).catch(toPermissionError);
					return refreshPermissionSettings();
				}),
			removeRule: (input) =>
				serialize(async () => {
					await runtime.removePermissionRule(input.list, input.rule).catch(toPermissionError);
					return refreshPermissionSettings();
				}),
			reset: () =>
				serialize(async () => {
					await runtime.resetPermissionSettings().catch(toPermissionError);
					return refreshPermissionSettings();
				}),
		}));

		let cuaUiClients = 0;
		runtime.computerUse.setApprovalUiAvailable(() => cuaUiClients > 0);
		const toComputerUseError = (error: unknown): never => {
			throw invalid("args", error instanceof Error ? error.message : String(error));
		};
		facetHost.serve(NekoComputerUse, (_input, principal, self) => {
			if (principal.kind !== "local") throw invalid("args", "Local connection required");
			self.open(
				async () => {
					cuaUiClients += 1;
				},
				() => {
					cuaUiClients = Math.max(0, cuaUiClients - 1);
				},
			);
			return {
				snapshot: watchHub(self, computerUseHub),
				setEnabled: (input) =>
					serialize(async () => {
						const next = await runtime.computerUse
							.setEnabled({
								enabled: input.enabled,
								...(input.acknowledgeRisk !== undefined ? { acknowledgeRisk: input.acknowledgeRisk } : {}),
							})
							.catch(toComputerUseError);
						return toWireComputerUse(next, computerUseHub.value.revision);
					}),
				setCapabilities: (input) =>
					serialize(async () => {
						const next = await runtime.computerUse
							.setCapabilities({
								...(input.allowForeground !== undefined ? { allowForeground: input.allowForeground } : {}),
								...(input.allowClipboard !== undefined ? { allowClipboard: input.allowClipboard } : {}),
								...(input.allowRecording !== undefined ? { allowRecording: input.allowRecording } : {}),
							})
							.catch(toComputerUseError);
						return toWireComputerUse(next, computerUseHub.value.revision);
					}),
				recheck: async (input) => {
					await runtime.computerUse
						.recheck({ ...(input.checkUpdates !== undefined ? { checkUpdates: input.checkUpdates } : {}) })
						.catch(toComputerUseError);
					return computerUseHub.value;
				},
				installDriver: async () => {
					const next = await runtime.computerUse.installOrUpdateDriver().catch(toComputerUseError);
					return toWireComputerUse(next, computerUseHub.value.revision);
				},
				configurePermissions: async (input) => {
					return runtime.computerUse.configurePermissions(input.action).catch(toComputerUseError);
				},
				removeApp: (input) =>
					serialize(async () => {
						const next = await runtime.computerUse.removeAlwaysAllowedApp(input.id).catch(toComputerUseError);
						return toWireComputerUse(next, computerUseHub.value.revision);
					}),
				stopControl: async () => {
					const { withdrawn, ...next } = await runtime.computerUse.stopControl().catch(toComputerUseError);
					return {
						...toWireComputerUse(next, computerUseHub.value.revision),
						...(withdrawn
							? { withdrawn: { conversationId: withdrawn.conversationId, items: [...withdrawn.items] } }
							: {}),
					};
				},
			};
		});

		rawHost.serve(NekoStorage, (_input, principal) => {
			const { gate, storage, maintain } = options;
			if (principal.kind !== "local" || !storage || !gate || !maintain) throw invalid("args", "STORAGE_UNSUPPORTED");
			let pending: { token: string; expires: number; revision: number; plan: ReturnType<typeof planPurge> } | undefined;
			const failure = (error: unknown): never => {
				const message = error instanceof Error ? error.message : "";
				if (message.startsWith("STORAGE_UNSUPPORTED:")) throw invalid("args", "STORAGE_UNSUPPORTED");
				throw invalid("args", /^STORAGE_[A-Z_]+$/.test(message) ? message : "STORAGE_FAILED");
			};
			const run = <T>(work: () => Promise<T>) => gate.run(work).catch(failure);
			const getPlan = (token: string) => {
				if (!pending || pending.token !== token || Date.now() >= pending.expires) throw Error("STORAGE_STALE");
				return pending;
			};
			const page = (token: string, offset: number) => {
				const { plan } = getPlan(token);
				return {
					token,
					bytes: plan.bytes,
					count: plan.ids.length,
					total: plan.rows.length,
					canSubmit: plan.canSubmit,
					needsForks: plan.needsForks,
					rows: plan.rows.slice(offset, offset + 50),
				};
			};
			return {
				summary: () => run(async () => (await storage.refresh()).summary),
				list: (q) => run(async () => storage.list(q.revision, q)),
				restore: ({ id }) =>
					run(async () => {
						await runtime.restoreConversation(id as ConversationId);
						storage.invalidate();
						return null;
					}),
				preview: (input) =>
					run(async () => {
						pending = undefined;
						const { items, summary } = await storage.refresh();
						if (summary.revision !== input.revision) throw Error("STORAGE_STALE");
						const plan = planPurge(items, input);
						pending = { plan, revision: summary.revision, expires: Date.now() + 120000, token: randomUUID() };
						return page(pending.token, 0);
					}),
				page: ({ token, offset }) => run(async () => page(token, offset)),
				purge: async ({ token }) => {
					try {
						const { revision, plan } = getPlan(token);
						pending = undefined;
						if (!plan.canSubmit) throw Error("STORAGE_DEPENDENCY");
						if ((await gate.run(() => storage.refresh())).summary.revision !== revision) throw Error("STORAGE_STALE");
						return await maintain(() => {
							purgeClosedStore(storage.path, plan.ids, revision);
							return null;
						});
					} catch (error) {
						return failure(error);
					}
				},
				vacuum: () => maintain(() => vacuumClosedStore(storage.path)).catch(failure),
			};
		});
		facetHost.serve(NekoNetworkProxy, (_input, _principal, self) => ({
			snapshot: watchHub(self, networkProxyHub),
			set: async (input) => {
				await runtime.setNetworkProxy(input);
				return null;
			},
			reset: async () => {
				await runtime.resetNetworkProxy();
				return null;
			},
			test: async () => {
				await runtime.testNetworkProxy();
				return null;
			},
		}));

		const toMcpError = (error: unknown): never => {
			throw invalid("args", error instanceof Error ? error.message : String(error));
		};
		const toKeyValueRecord = (
			entries: readonly { readonly key: string; readonly value: string }[] | undefined,
		): Record<string, string> | undefined => {
			if (!entries || entries.length === 0) return undefined;
			const record: Record<string, string> = {};
			for (const entry of entries) record[entry.key] = entry.value;
			return record;
		};
		facetHost.serve(NekoMcp, (_input, _principal, self) => ({
			snapshot: watchHub(self, mcpHub),
			upsertServer: (input) =>
				serialize(async () => {
					const cfg =
						input.config.transport === "stdio"
							? { ...input.config, env: toKeyValueRecord(input.config.env) }
							: { ...input.config, headers: toKeyValueRecord(input.config.headers) };
					return cloneMcp(await runtime.upsertMcpServer(input.name, cfg).catch(toMcpError));
				}),
			removeServer: (input) =>
				serialize(async () => cloneMcp(await runtime.removeMcpServer(input.name).catch(toMcpError))),
			setEnabled: (input) =>
				serialize(async () => cloneMcp(await runtime.setMcpServerEnabled(input.name, input.enabled).catch(toMcpError))),
			saveRawConfig: (input) =>
				serialize(async () => cloneMcp(await runtime.saveMcpRawConfig(input.rawJson).catch(toMcpError))),
			reconnect: (input) =>
				serialize(async () => cloneMcp(await runtime.reconnectMcpServer(input.name).catch(toMcpError))),
			beginSignIn: (input) => runtime.beginMcpSignIn(input.server).catch(toMcpError),
			pasteSignIn: (input) => runtime.pasteMcpSignIn(input.id, input.redirectUrl).then(cloneMcp).catch(toMcpError),
			cancelSignIn: (input) => runtime.cancelMcpSignIn(input.id).then(cloneMcp).catch(toMcpError),
			signOut: (input) =>
				serialize(async () => cloneMcp(await runtime.signOutMcpServer(input.server).catch(toMcpError))),
		}));

		const fromWireCustomProviderConfig = (cfg: NekoCustomProviderConfigInput): CustomProviderConfigInput => {
			const headers = toKeyValueRecord(cfg.headers);
			const compat = parseJsonObject(cfg.compatJson, "compat");
			const models: CustomModelConfig[] = cfg.models.map((m) => {
				const thinkingLevelMap = parseJsonObject(m.thinkingLevelMapJson, "thinkingLevelMap") as
					| Record<string, string | null>
					| undefined;
				const samplingParams = parseJsonObject(m.samplingParamsJson, "samplingParams");
				const modelCompat = parseJsonObject(m.compatJson, "model compat");
				return {
					id: m.id,
					...(m.name !== undefined ? { name: m.name } : {}),
					...(m.api !== undefined ? { api: m.api } : {}),
					...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
					...(m.maxTokens !== undefined ? { maxTokens: m.maxTokens } : {}),
					...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
					...(m.input !== undefined ? { input: m.input } : {}),
					...(thinkingLevelMap !== undefined ? { thinkingLevelMap } : {}),
					...(samplingParams !== undefined ? { samplingParams } : {}),
					...(modelCompat !== undefined ? { compat: modelCompat } : {}),
				};
			});
			return {
				name: cfg.name,
				api: cfg.api,
				baseUrl: cfg.baseUrl,
				...(cfg.enabled !== undefined ? { enabled: cfg.enabled } : {}),
				auth: cfg.auth,
				...(cfg.apiKeyEnv !== undefined ? { apiKeyEnv: cfg.apiKeyEnv } : {}),
				...(cfg.authHeader !== undefined ? { authHeader: cfg.authHeader } : {}),
				...(headers !== undefined ? { headers } : {}),
				...(compat !== undefined ? { compat } : {}),
				models,
			};
		};
		facetHost.serve(NekoCustomProviders, (_input, _principal, self) => ({
			snapshot: watchHub(self, customProvidersHub),
			upsertProvider: (input) =>
				serialize(async () => {
					const config = fromWireCustomProviderConfig(input.config);
					const snap = await runtime
						.upsertCustomProvider({
							id: input.id,
							config,
							...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
							...(input.removeApiKey !== undefined ? { removeApiKey: input.removeApiKey } : {}),
							...(input.createOnly !== undefined ? { createOnly: input.createOnly } : {}),
						})
						.catch(toMcpError);
					await refreshCredentials();
					return toWireCustomProviders(snap);
				}),
			removeProvider: (input) =>
				serialize(async () => {
					const snap = await runtime.removeCustomProvider(input.id).catch(toMcpError);
					await refreshCredentials();
					return toWireCustomProviders(snap);
				}),
			setEnabled: (input) =>
				serialize(async () => {
					const snap = await runtime.setCustomProviderEnabled(input.id, input.enabled).catch(toMcpError);
					await refreshCredentials();
					return toWireCustomProviders(snap);
				}),
			saveRawConfig: (input) =>
				serialize(async () => {
					const snap = await runtime.saveCustomProvidersRawConfig(input.rawJson).catch(toMcpError);
					await refreshCredentials();
					return toWireCustomProviders(snap);
				}),
			discoverModels: (input) =>
				runtime
					.discoverCustomProviderModels({
						...(input.id !== undefined ? { id: input.id } : {}),
						api: input.api,
						baseUrl: input.baseUrl,
						auth: input.auth,
						...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
						...(input.apiKeyEnv !== undefined ? { apiKeyEnv: input.apiKeyEnv } : {}),
						...(input.authHeader !== undefined ? { authHeader: input.authHeader } : {}),
						...(toKeyValueRecord(input.headers) !== undefined ? { headers: toKeyValueRecord(input.headers) } : {}),
					})
					.then((res) => ({
						models: res.models.map((m) => ({
							id: m.id,
							...(m.name !== undefined ? { name: m.name } : {}),
							...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
							...(m.maxTokens !== undefined ? { maxTokens: m.maxTokens } : {}),
							...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
							...(m.input !== undefined ? { input: [...m.input] } : {}),
						})),
						truncated: res.truncated,
					}))
					.catch(toMcpError),
		}));

		facetHost.serve(NekoDefaultModel, (_input, _principal, self) => ({
			snapshot: watchHub(self, defaultModelHub),
			set: (input) =>
				serialize(async () => {
					await runtime.setDefaultModel(input);
					return refreshDefaultModel();
				}),
			clear: () =>
				serialize(async () => {
					await runtime.setDefaultModel(null);
					return refreshDefaultModel();
				}),
		}));

		facetHost.serve(NekoModels, () => ({
			list: async () =>
				(await runtime.listSelectableModels()).map((value) => ({
					...value,
					input: [...value.input],
					supportedThinkingLevels: [...value.supportedThinkingLevels],
				})),
		}));

		facetHost.serve(NekoWorkspaceFiles, () => ({
			search: async (input, ctx) => {
				const roots = await runtime.listWorkspaces();
				if (!roots.some((root) => root.path === input.workspaceRoot)) throw invalid("args", "Unknown workspace.");
				return runtime.workspaceFiles.search(
					input.workspaceRoot,
					input.query,
					ctx.abortSignal ?? new AbortController().signal,
				);
			},
		}));

		registerSessionServices(facetHost, runtime, context, principals);

		facetHost.serve(NekoSessionManagement, (_input, principal, self) => {
			self.open(
				async () => principals.retain(principal),
				(release) => release(),
			);
			const summary = async (id: ConversationId) => {
				const found = (await list()).find((item) => item.id === String(id));
				if (!found) throw new ChordError({ code: "gone", message: "Session unavailable" });
				return found;
			};
			// Unknown, archived and sub-agent sessions are the same "gone" for the caller, as in `attach`.
			const available = async (sessionId: string) => {
				const id = toConversationId(sessionId);
				if (!(await runtime.getConversation(id)))
					throw new ChordError({ code: "gone", message: `Unknown session: ${sessionId}` });
				return id;
			};
			return {
				create: (input) => serialize(async () => summary((await runtime.createConversation(input)).id)),
				fork: (id) => serialize(async () => summary((await runtime.forkConversation(toConversationId(id))).id)),
				forkAt: (input) =>
					serialize(async () => {
						const { session, restored } = await runtime.forkConversationAt(await available(input.sessionId), {
							kind: input.anchor,
							entryId: input.entryId,
						});
						return {
							session: await summary(session.id),
							...(restored ? { draft: restored.text } : {}),
							imagesDropped: restored?.images ?? 0,
						};
					}),
				rename: (input) =>
					serialize(async () => {
						const id = await available(input.sessionId);
						await runtime.renameConversation(id, input.title);
						return summary(id);
					}),
				archive: async (id) => {
					await runtime.archiveConversation(toConversationId(id));
					return null;
				},
				attach: (id) =>
					serialize(async () => {
						if (!(await runtime.getConversation(toConversationId(id))))
							throw new ChordError({ code: "gone", message: `Unknown session: ${id}` });
						const current = principals.get(principal);
						if (current?.sessionId !== id) {
							const next = { sessionId: id, attachmentId: randomUUID() };
							principals.set(principal, next);
							await runtime.touchConversation(toConversationId(id));
							return next;
						}
						return current;
					}),
				detach: async () => {
					principals.set(principal, null);
					return null;
				},
			};
		});

		facetHost.serve(NekoSkillMarket, () => ({
			list: (input) =>
				market
					.list(input.query)
					.then((skills) => Promise.all(skills.map((skill) => withInstallState(skill, input.workspaceRoot))))
					.catch(toRemote),
			detail: (input) =>
				market
					.detail(input.name)
					.then((skill) => withInstallState(skill, input.workspaceRoot))
					.catch(toRemote),
			preview: (input) =>
				market
					.preview(input.name)
					.then((value) => ({ ...value, files: [...value.files] }))
					.catch(toRemote),
			install: (input) =>
				serialize(() =>
					market
						.install(input)
						.then((result) => ({ ...result }))
						.catch(toRemote),
				),
			uninstall: (input) =>
				serialize(async () => {
					await market.uninstall(input).catch(toRemote);
					return null;
				}),
		}));

		if (options.mobileAdmin !== undefined) {
			facetHost.serve(NekoMobileAdmin, createMobileAdminFactory(options.mobileAdmin));
		}
	});

	const report = await host.load([{ name: "@neko-harness/gateway", facet }], context);
	if (report.failed.length > 0) {
		closed = true;
		stopDirectoryCommits();
		stopMcp();
		stopNetworkProxy();
		stopComputerUse();
		stopCustomProviders();
		stopLogins();
		clearInterval(updateTimer);
		updates.close();
		throw report.failed[0]?.error ?? new Error("Failed to load gateway facet");
	}

	return {
		async dispose() {
			closed = true;
			stopDirectoryCommits();
			stopMcp();
			stopNetworkProxy();
			stopComputerUse();
			stopCustomProviders();
			stopLogins();
			clearInterval(updateTimer);
			updates.close();
			appInfoHub.clear();
			directoryHub.clear();
			workspacesHub.clear();
			credentialsHub.clear();
			searchSettingsHub.clear();
			contextSettingsHub.clear();
			rolesHub.clear();
			codemodeSettingsHub.clear();
			permissionSettingsHub.clear();
			networkProxyHub.clear();
			computerUseHub.clear();
			defaultModelHub.clear();
			mcpHub.clear();
			customProvidersHub.clear();
			await mutationTail;
		},
	};
}
