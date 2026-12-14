import {
	adaptCustomProviderBaseUrlForApi,
	CUSTOM_PROVIDER_APIS,
	CUSTOM_PROVIDER_LIMITS,
	CUSTOM_PROVIDER_PRESETS,
	type CustomProviderApi,
	type CustomProviderAuthMode,
	type CustomProviderPreset,
	customProviderApiLabel,
	customProviderBaseUrlPlaceholder,
	previewCustomProviderEndpoint,
	SECRET_MASK_SENTINEL,
	slugifyCustomProviderId,
	validateCustomProviderBaseUrl,
	validateCustomProviderId,
} from "@neko-harness/core/custom-providers";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { appActions } from "../lib/bootstrap";
import type {
	NekoCredentialState,
	NekoCustomModelInput,
	NekoCustomProviderEntry,
	NekoCustomProvidersState,
	NekoDiscoveredModel,
} from "../lib/contract.ts";
import { useT } from "../lib/i18n/index.ts";
import { formatContextWindow } from "../lib/providers";
import { Icon, Modal } from "./primitives";

const INPUT_CLASS =
	"focus-neko w-full min-w-0 rounded-xl border border-sakura-200 bg-base px-3.5 py-2.5 text-sm text-ink-900 placeholder:text-ink-400 disabled:opacity-60";

const MONO_INPUT_CLASS = `${INPUT_CLASS} font-mono`;
const SELECT_CLASS = `${INPUT_CLASS} appearance-none pr-9 cursor-pointer disabled:cursor-not-allowed`;

const PRIMARY_BTN =
	"btn-primary btn-lift focus-neko inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-50";

const PRIMARY_BTN_SM =
	"btn-primary btn-lift focus-neko inline-flex items-center justify-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50";

const SECONDARY_BTN =
	"focus-neko inline-flex items-center justify-center gap-1.5 rounded-full border border-sakura-200 bg-surface px-4 py-2 text-sm font-medium text-ink-700 hover:bg-sakura-50 disabled:opacity-50";

const SECONDARY_BTN_SM =
	"focus-neko inline-flex items-center justify-center gap-1.5 rounded-full border border-sakura-200 bg-surface px-3 py-1.5 text-xs font-medium text-ink-700 hover:bg-sakura-50 disabled:opacity-50";

type HeaderRow = { rowId: string; key: string; value: string };

type ModelRow = {
	rowId: string;
	id: string;
	name: string;
	contextWindow: string;
	maxTokens?: number;
	reasoning: boolean;
	image: boolean;
	api?: CustomProviderApi;
	thinkingLevelMapJson?: string;
	samplingParamsJson?: string;
	compatJson?: string;
};

let rowSeq = 1;
const nextRowId = () => `r-${rowSeq++}`;

function nextAvailableId(baseId: string, existingIds: ReadonlySet<string>): string {
	if (!existingIds.has(baseId)) return baseId;
	for (let n = 2; n < 1000; n++) {
		const candidate = `${baseId.slice(0, 60)}-${n}`;
		if (!existingIds.has(candidate)) return candidate;
	}
	return baseId;
}

function localizedIdError(
	id: string,
	isEdit: boolean,
	existingIds: ReadonlySet<string>,
	t: ReturnType<typeof useT>,
): string | null {
	const raw = validateCustomProviderId(id);
	if (raw) {
		if (raw.includes("conflicts with a built-in provider")) return t("customProviders.idConflict", { id });
		return t("customProviders.idInvalid");
	}
	if (!isEdit && existingIds.has(id)) return t("customProviders.idDuplicate", { id });
	return null;
}

function localizedUrlError(value: string, t: ReturnType<typeof useT>): string | null {
	const raw = validateCustomProviderBaseUrl(value);
	if (!raw) return null;
	if (raw === "baseUrl is required") return t("customProviders.urlRequired");
	if (raw.includes("must use http:// or https://")) return t("customProviders.urlProtocol");
	if (raw.includes("must not include credentials")) return t("customProviders.urlCredentials");
	if (raw.includes("must not include query parameters")) return t("customProviders.urlQuery");
	return t("customProviders.urlInvalid");
}

function parseCompatObject(json: string | undefined): Record<string, unknown> {
	if (!json?.trim()) return {};
	try {
		const parsed: unknown = JSON.parse(json);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

function defaultModelRow(partial?: Partial<ModelRow>): ModelRow {
	return {
		rowId: nextRowId(),
		id: partial?.id ?? "",
		name: partial?.name ?? "",
		contextWindow: partial?.contextWindow ?? String(CUSTOM_PROVIDER_LIMITS.defaultContextWindow),
		maxTokens: partial?.maxTokens,
		reasoning: partial?.reasoning ?? false,
		image: partial?.image ?? false,
		api: partial?.api,
		thinkingLevelMapJson: partial?.thinkingLevelMapJson,
		samplingParamsJson: partial?.samplingParamsJson,
		compatJson: partial?.compatJson,
	};
}

function entryToModelRows(entry: NekoCustomProviderEntry): ModelRow[] {
	return entry.models.map((m) =>
		defaultModelRow({
			id: m.id,
			name: m.name && m.name !== m.id ? m.name : "",
			contextWindow: String(m.contextWindow ?? CUSTOM_PROVIDER_LIMITS.defaultContextWindow),
			maxTokens: m.maxTokens,
			reasoning: m.reasoning ?? false,
			image: m.input?.includes("image") ?? false,
			api: m.api,
			thinkingLevelMapJson: m.thinkingLevelMapJson,
			samplingParamsJson: m.samplingParamsJson,
			compatJson: m.compatJson,
		}),
	);
}

type ModalMode = { kind: "create"; preset?: CustomProviderPreset } | { kind: "edit"; entry: NekoCustomProviderEntry };

function CustomProviderModal(props: {
	mode: ModalMode;
	existingIds: ReadonlySet<string>;
	status: NekoCredentialState["statuses"][string] | undefined;
	ready: boolean;
	onClose: () => void;
	onSaved: (message: string) => void;
}) {
	const t = useT();
	const formId = useId();
	const isEdit = props.mode.kind === "edit";
	const initialPreset = props.mode.kind === "create" ? props.mode.preset : undefined;
	const initialEntry = props.mode.kind === "edit" ? props.mode.entry : undefined;

	const [activePreset, setActivePreset] = useState<string | null>(initialPreset?.key ?? null);
	const [name, setName] = useState(initialEntry?.name ?? initialPreset?.name ?? "");
	const [id, setId] = useState(() =>
		initialEntry ? initialEntry.id : initialPreset ? nextAvailableId(initialPreset.suggestedId, props.existingIds) : "",
	);
	const [idTouched, setIdTouched] = useState(isEdit || Boolean(initialPreset));
	const [api, setApi] = useState<CustomProviderApi>(initialEntry?.api ?? initialPreset?.api ?? "openai-completions");
	const [baseUrl, setBaseUrl] = useState(initialEntry?.baseUrl ?? initialPreset?.baseUrl ?? "");
	const [auth, setAuth] = useState<CustomProviderAuthMode>(initialEntry?.auth ?? initialPreset?.auth ?? "api-key");
	const [apiKey, setApiKey] = useState("");
	const [removeApiKey, setRemoveApiKey] = useState(false);
	const [apiKeyEnv, setApiKeyEnv] = useState(initialEntry?.apiKeyEnv ?? "");
	const [authHeader, setAuthHeader] = useState(initialEntry?.authHeader ?? false);
	const [headers, setHeaders] = useState<HeaderRow[]>(() =>
		initialEntry?.headers
			? Object.entries(initialEntry.headers).map(([key, value]) => ({ rowId: nextRowId(), key, value }))
			: [],
	);
	const initialCompat = parseCompatObject(
		initialEntry?.compatJson ?? (initialPreset?.compat ? JSON.stringify(initialPreset.compat) : undefined),
	);
	const [disableStore, setDisableStore] = useState(initialCompat.supportsStore === false);
	const [useMaxTokens, setUseMaxTokens] = useState(initialCompat.maxTokensField === "max_tokens");
	const [disableReasoningEffort, setDisableReasoningEffort] = useState(initialCompat.supportsReasoningEffort === false);
	const [disableStrict, setDisableStrict] = useState(initialCompat.supportsStrictMode === false);
	const [extraCompatJson, setExtraCompatJson] = useState(() => {
		const rest = { ...initialCompat };
		if (rest.supportsStore === false) delete rest.supportsStore;
		if (rest.maxTokensField === "max_tokens") delete rest.maxTokensField;
		if (rest.supportsReasoningEffort === false) delete rest.supportsReasoningEffort;
		if (rest.supportsStrictMode === false) delete rest.supportsStrictMode;
		return Object.keys(rest).length > 0 ? JSON.stringify(rest, null, 2) : "";
	});
	const [models, setModels] = useState<ModelRow[]>(() => (initialEntry ? entryToModelRows(initialEntry) : []));
	const [advancedOpen, setAdvancedOpen] = useState(false);

	// Discovery state
	const [discovering, setDiscovering] = useState(false);
	const [discoverError, setDiscoverError] = useState("");
	const [discovered, setDiscovered] = useState<{ models: readonly NekoDiscoveredModel[]; truncated: boolean } | null>(
		null,
	);
	const [discoverQuery, setDiscoverQuery] = useState("");
	const [selectedDiscovered, setSelectedDiscovered] = useState<Set<string>>(() => new Set());

	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const pending = useRef(false);
	const discoverGenRef = useRef(0);

	function invalidateDiscovery() {
		discoverGenRef.current += 1;
		setDiscovering(false);
		setDiscovered(null);
		setDiscoverError("");
		setSelectedDiscovered(new Set());
	}

	function applyPreset(preset: CustomProviderPreset) {
		invalidateDiscovery();
		setActivePreset(preset.key);
		setName(preset.name);
		setId(nextAvailableId(preset.suggestedId, props.existingIds));
		setIdTouched(true);
		setApi(preset.api);
		setBaseUrl(preset.baseUrl);
		setAuth(preset.auth);
		setApiKey("");
		setRemoveApiKey(false);
		const c = preset.compat ?? {};
		setDisableStore(c.supportsStore === false);
		setUseMaxTokens(c.maxTokensField === "max_tokens");
		setDisableReasoningEffort(c.supportsReasoningEffort === false);
		setDisableStrict(c.supportsStrictMode === false);
		setExtraCompatJson("");
		setError("");
	}

	const idError = id.trim() ? localizedIdError(id.trim(), isEdit, props.existingIds, t) : null;
	const urlError = baseUrl.trim() ? localizedUrlError(baseUrl.trim(), t) : null;
	const endpointPreview = !urlError ? previewCustomProviderEndpoint(api, baseUrl) : null;
	const existingModelIds = useMemo(() => new Set(models.map((m) => m.id.trim()).filter(Boolean)), [models]);
	const remainingModelSlots = Math.max(0, CUSTOM_PROVIDER_LIMITS.maxModelsPerProvider - existingModelIds.size);

	const filteredDiscovered = useMemo(() => {
		if (!discovered) return [];
		const q = discoverQuery.trim().toLowerCase();
		if (!q) return discovered.models;
		return discovered.models.filter(
			(m) => m.id.toLowerCase().includes(q) || (m.name?.toLowerCase().includes(q) ?? false),
		);
	}, [discovered, discoverQuery]);

	async function handleDiscover() {
		setDiscoverError("");
		const badUrl = localizedUrlError(baseUrl, t);
		if (badUrl) {
			setDiscoverError(badUrl);
			return;
		}
		const gen = ++discoverGenRef.current;
		setDiscovering(true);
		try {
			const cleanHeaders = headers.map((h) => ({ key: h.key.trim(), value: h.value })).filter((h) => h.key.length > 0);
			const needsIdForProbe =
				isEdit && (auth === "api-key" || cleanHeaders.some((h) => h.value === SECRET_MASK_SENTINEL));
			const result = await appActions.discoverCustomProviderModels({
				...(needsIdForProbe ? { id } : {}),
				api,
				baseUrl: baseUrl.trim(),
				auth,
				...(auth === "api-key" && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
				...(auth === "api-key" ? { apiKeyEnv: apiKeyEnv.trim() } : {}),
				...(authHeader ? { authHeader: true } : {}),
				...(cleanHeaders.length > 0 ? { headers: cleanHeaders } : {}),
			});
			if (gen !== discoverGenRef.current) return;
			setDiscovered(result);
			setDiscoverQuery("");
			// Pre-select first 1-5 models when starting empty for instant 1-click import
			const pre = new Set<string>();
			if (models.length === 0 && result.models.length > 0 && result.models.length <= 5) {
				for (const m of result.models.slice(0, remainingModelSlots)) pre.add(m.id);
			}
			setSelectedDiscovered(pre);
		} catch (err) {
			if (gen !== discoverGenRef.current) return;
			setDiscovered(null);
			setDiscoverError(err instanceof Error ? err.message : String(err));
		} finally {
			if (gen === discoverGenRef.current) setDiscovering(false);
		}
	}

	function importSelectedModels() {
		if (!discovered || selectedDiscovered.size === 0) return;
		const added: ModelRow[] = [];
		for (const item of discovered.models) {
			if (added.length >= remainingModelSlots) break;
			if (!selectedDiscovered.has(item.id) || existingModelIds.has(item.id)) continue;
			added.push(
				defaultModelRow({
					id: item.id,
					name: item.name && item.name !== item.id ? item.name : "",
					contextWindow: String(item.contextWindow ?? CUSTOM_PROVIDER_LIMITS.defaultContextWindow),
					maxTokens: item.maxTokens,
					reasoning: item.reasoning ?? false,
					image: item.input?.includes("image") ?? false,
				}),
			);
		}
		if (added.length > 0) {
			setModels((prev) => [...prev.filter((m) => m.id.trim().length > 0), ...added]);
		}
		setDiscovered(null);
		setSelectedDiscovered(new Set());
	}

	function buildCompatJson(): string | undefined {
		let merged: Record<string, unknown> = {};
		if (extraCompatJson.trim()) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(extraCompatJson);
			} catch {
				throw new Error(t("customProviders.invalidCompatJson"));
			}
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				throw new Error(t("customProviders.invalidCompatJson"));
			}
			merged = { ...(parsed as Record<string, unknown>) };
		}
		if (api === "openai-completions") {
			if (disableStore) merged.supportsStore = false;
			if (useMaxTokens) merged.maxTokensField = "max_tokens";
			if (disableReasoningEffort) merged.supportsReasoningEffort = false;
			if (disableStrict) merged.supportsStrictMode = false;
		}
		return Object.keys(merged).length > 0 ? JSON.stringify(merged) : undefined;
	}

	async function handleSubmit(event: React.FormEvent) {
		event.preventDefault();
		if (pending.current || !props.ready) return;
		setError("");

		const cleanId = id.trim();
		const idErr = localizedIdError(cleanId, isEdit, props.existingIds, t);
		if (idErr) {
			setError(idErr);
			return;
		}
		const baseErr = localizedUrlError(baseUrl, t);
		if (baseErr) {
			setError(baseErr);
			return;
		}
		const cleanModels: NekoCustomModelInput[] = models
			.map((row) => ({ row, id: row.id.trim() }))
			.filter(({ id: modelId }) => modelId.length > 0)
			.map(({ row, id: modelId }) => {
				const parsedCtx = Number(row.contextWindow);
				const contextWindow =
					Number.isFinite(parsedCtx) && parsedCtx > 0
						? Math.floor(parsedCtx)
						: CUSTOM_PROVIDER_LIMITS.defaultContextWindow;
				return {
					id: modelId,
					...(row.name.trim() ? { name: row.name.trim() } : {}),
					...(row.api ? { api: row.api } : {}),
					contextWindow,
					...(row.maxTokens !== undefined ? { maxTokens: row.maxTokens } : {}),
					reasoning: row.reasoning,
					input: row.image ? (["text", "image"] as const) : (["text"] as const),
					...(row.thinkingLevelMapJson ? { thinkingLevelMapJson: row.thinkingLevelMapJson } : {}),
					...(row.samplingParamsJson ? { samplingParamsJson: row.samplingParamsJson } : {}),
					...(row.compatJson ? { compatJson: row.compatJson } : {}),
				};
			});
		if (cleanModels.length === 0) {
			setError(t("customProviders.needModel"));
			return;
		}
		if (cleanModels.length > CUSTOM_PROVIDER_LIMITS.maxModelsPerProvider) {
			setError(t("customProviders.tooManyModels", { max: CUSTOM_PROVIDER_LIMITS.maxModelsPerProvider }));
			return;
		}

		let compatJson: string | undefined;
		try {
			compatJson = buildCompatJson();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			return;
		}

		const cleanHeaders = headers.map((h) => ({ key: h.key.trim(), value: h.value })).filter((h) => h.key.length > 0);

		pending.current = true;
		setSaving(true);
		try {
			await appActions.upsertCustomProvider({
				id: cleanId,
				config: {
					name: name.trim() || cleanId,
					api,
					baseUrl: baseUrl.trim(),
					enabled: isEdit ? (initialEntry?.enabled ?? true) : true,
					auth,
					...(auth === "api-key" && apiKeyEnv.trim() ? { apiKeyEnv: apiKeyEnv.trim() } : {}),
					...(authHeader ? { authHeader: true } : {}),
					...(cleanHeaders.length > 0 ? { headers: cleanHeaders } : {}),
					...(compatJson ? { compatJson } : {}),
					models: cleanModels,
				},
				...(auth === "api-key" && apiKey.trim() && !removeApiKey ? { apiKey: apiKey.trim() } : {}),
				...(removeApiKey ? { removeApiKey: true } : {}),
				...(!isEdit ? { createOnly: true } : {}),
			});
			setApiKey("");
			props.onSaved(t("customProviders.saved"));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			pending.current = false;
			setSaving(false);
		}
	}

	return (
		<Modal
			title={
				isEdit ? t("customProviders.modalEdit", { name: initialEntry?.name ?? id }) : t("customProviders.modalAdd")
			}
			onClose={props.onClose}
			locked={saving}
		>
			<form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
					{!isEdit && (
						<div>
							<div className="mb-2 text-xs font-semibold text-ink-600">{t("customProviders.presetsLabel")}</div>
							<div className="flex flex-wrap gap-1.5">
								{CUSTOM_PROVIDER_PRESETS.map((preset) => (
									<button
										key={preset.key}
										type="button"
										onClick={() => applyPreset(preset)}
										className={`focus-neko rounded-full border px-3 py-1 text-xs font-medium transition ${
											activePreset === preset.key
												? "border-sakura-400 bg-sakura-100 text-sakura-900"
												: "border-sakura-200 bg-base text-ink-700 hover:bg-sakura-50"
										}`}
									>
										{preset.name}
									</button>
								))}
							</div>
						</div>
					)}

					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<div className="min-w-0">
							<label htmlFor={`${formId}-name`} className="mb-1.5 block text-xs font-semibold text-ink-700">
								{t("customProviders.nameLabel")}
							</label>
							<input
								id={`${formId}-name`}
								type="text"
								value={name}
								maxLength={80}
								placeholder={t("customProviders.namePlaceholder")}
								onChange={(e) => {
									const next = e.target.value;
									setName(next);
									if (!idTouched && !isEdit) setId(slugifyCustomProviderId(next));
								}}
								className={INPUT_CLASS}
							/>
						</div>
						<div className="min-w-0">
							<label htmlFor={`${formId}-id`} className="mb-1.5 block text-xs font-semibold text-ink-700">
								{t("customProviders.idLabel")}
							</label>
							<input
								id={`${formId}-id`}
								type="text"
								value={id}
								maxLength={64}
								disabled={isEdit}
								placeholder={t("customProviders.idPlaceholder")}
								onChange={(e) => {
									setIdTouched(true);
									setId(e.target.value);
								}}
								className={MONO_INPUT_CLASS}
							/>
							{idError && <p className="mt-1.5 text-xs text-sakura-800">{idError}</p>}
						</div>
						<div className="min-w-0">
							<label htmlFor={`${formId}-api`} className="mb-1.5 block text-xs font-semibold text-ink-700">
								{t("customProviders.apiLabel")}
							</label>
							<div className="relative">
								<select
									id={`${formId}-api`}
									value={api}
									onChange={(e) => {
										const nextApi = e.target.value as CustomProviderApi;
										invalidateDiscovery();
										setApi(nextApi);
										setBaseUrl((prev) => adaptCustomProviderBaseUrlForApi(prev, nextApi));
										setActivePreset((prev) => {
											if (!prev) return null;
											const matched = CUSTOM_PROVIDER_PRESETS.find((preset) => preset.key === prev);
											return matched?.api === nextApi ? prev : null;
										});
									}}
									className={SELECT_CLASS}
								>
									{CUSTOM_PROVIDER_APIS.map((item) => (
										<option key={item} value={item}>
											{customProviderApiLabel(item)} ({item})
										</option>
									))}
								</select>
								<span
									aria-hidden
									className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-ink-500"
								>
									<Icon name="chevron" size={16} />
								</span>
							</div>
						</div>
						<div className="min-w-0">
							<label htmlFor={`${formId}-url`} className="mb-1.5 block text-xs font-semibold text-ink-700">
								{t("customProviders.baseUrlLabel")}
							</label>
							<input
								id={`${formId}-url`}
								type="url"
								value={baseUrl}
								spellCheck={false}
								placeholder={customProviderBaseUrlPlaceholder(api)}
								onChange={(e) => {
									invalidateDiscovery();
									setBaseUrl(e.target.value);
								}}
								className={MONO_INPUT_CLASS}
							/>
							{urlError && <p className="mt-1.5 text-xs text-sakura-800">{urlError}</p>}
						</div>
						{endpointPreview && (
							<p
								data-endpoint-preview
								title={endpointPreview}
								className="truncate font-mono text-[11px] text-ink-500 sm:col-span-2 sm:-mt-2"
							>
								{t("customProviders.endpointPreview", { endpoint: endpointPreview })}
							</p>
						)}
					</div>

					{/* Auth mode + inline API Key */}
					<div className="rounded-xl border border-sakura-200/80 bg-base/60 p-4">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="text-xs font-semibold text-ink-700">{t("customProviders.authLabel")}</span>
							<div className="inline-flex rounded-full border border-sakura-200 bg-surface p-0.5">
								<button
									type="button"
									aria-pressed={auth === "none"}
									onClick={() => {
										invalidateDiscovery();
										setAuth("none");
										setApiKey("");
									}}
									className={`focus-neko rounded-full px-3 py-1 text-xs font-medium transition ${
										auth === "none" ? "bg-tianyi-100 text-tianyi-900" : "text-ink-600 hover:text-ink-900"
									}`}
								>
									{t("customProviders.authNoneOption")}
								</button>
								<button
									type="button"
									aria-pressed={auth === "api-key"}
									onClick={() => {
										invalidateDiscovery();
										setAuth("api-key");
									}}
									className={`focus-neko rounded-full px-3 py-1 text-xs font-medium transition ${
										auth === "api-key" ? "bg-sakura-100 text-sakura-900" : "text-ink-600 hover:text-ink-900"
									}`}
								>
									{t("customProviders.authKeyOption")}
								</button>
							</div>
						</div>
						{auth === "none" && isEdit && props.status?.savedConfigured && (
							<div className="mt-3 flex flex-wrap items-center justify-between gap-2">
								<span className="text-xs text-ink-500">{t("customProviders.authSaved")}</span>
								<button type="button" onClick={() => setRemoveApiKey((prev) => !prev)} className={SECONDARY_BTN_SM}>
									{removeApiKey ? t("customProviders.undoRemoveKey") : t("customProviders.removeSavedKey")}
								</button>
							</div>
						)}
						{auth === "api-key" && (
							<div className="mt-3 flex flex-col gap-1.5">
								<div className="flex flex-wrap items-center gap-2">
									<label htmlFor={`${formId}-apikey`} className="sr-only">
										{t("customProviders.apiKeyLabel")}
									</label>
									<input
										id={`${formId}-apikey`}
										type="password"
										autoComplete="off"
										spellCheck={false}
										maxLength={4096}
										disabled={removeApiKey}
										value={apiKey}
										onChange={(e) => setApiKey(e.target.value)}
										placeholder={
											props.status?.savedConfigured
												? t("customProviders.apiKeyPlaceholderReplace")
												: t("customProviders.apiKeyPlaceholderNew")
										}
										className="focus-neko min-w-0 flex-1 rounded-xl border border-sakura-200 bg-surface px-3.5 py-2 text-sm text-ink-900 placeholder:text-ink-400 disabled:opacity-50"
									/>
									{isEdit && props.status?.savedConfigured && (
										<button
											type="button"
											onClick={() => {
												setRemoveApiKey((prev) => !prev);
												setApiKey("");
											}}
											className={SECONDARY_BTN_SM}
										>
											{removeApiKey ? t("customProviders.undoRemoveKey") : t("customProviders.removeSavedKey")}
										</button>
									)}
								</div>
							</div>
						)}
					</div>

					{/* Models + live discovery */}
					<div className="rounded-xl border border-sakura-200/80 bg-base/60 p-4">
						<div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
							<span className="text-xs font-semibold text-ink-800">
								{t("customProviders.modelsTitle")} ({models.filter((m) => m.id.trim()).length})
							</span>
							<div className="flex flex-wrap items-center gap-2">
								<button
									type="button"
									disabled={discovering || !props.ready || !baseUrl.trim()}
									onClick={() => void handleDiscover()}
									className="focus-neko inline-flex items-center gap-1.5 rounded-full border border-tianyi-200 bg-tianyi-50 px-3 py-1.5 text-xs font-medium text-tianyi-900 hover:bg-tianyi-100 disabled:opacity-50"
								>
									<Icon
										name={discovering ? "spinner" : "download"}
										size={13}
										className={discovering ? "animate-spin" : ""}
									/>
									{discovering ? t("customProviders.discovering") : t("customProviders.discover")}
								</button>
								<button
									type="button"
									onClick={() => setModels((prev) => [...prev, defaultModelRow()])}
									className={SECONDARY_BTN_SM}
								>
									<Icon name="plus" size={13} />
									{t("customProviders.addModel")}
								</button>
							</div>
						</div>

						{discoverError && (
							<div
								role="alert"
								className="mb-2.5 rounded-xl border border-sakura-400 bg-sakura-50 px-3.5 py-2.5 text-xs text-sakura-900"
							>
								{discoverError}
							</div>
						)}

						{discovered && (
							<div className="mb-3 rounded-xl border border-tianyi-200 bg-surface p-3">
								{discovered.models.length === 0 ? (
									<p className="text-xs text-ink-500">{t("customProviders.discoverEmpty")}</p>
								) : (
									<>
										<div className="mb-2 flex flex-wrap items-center gap-2">
											<input
												type="search"
												value={discoverQuery}
												onChange={(e) => setDiscoverQuery(e.target.value)}
												placeholder={t("customProviders.discoverSearchPlaceholder")}
												aria-label={t("customProviders.discoverSearchPlaceholder")}
												className="focus-neko min-w-0 flex-1 rounded-lg border border-sakura-200 bg-base px-2.5 py-1.5 text-xs"
											/>
											<span className="text-xs text-ink-500">
												{discovered.truncated
													? t("customProviders.discoverTruncated", { count: discovered.models.length })
													: t("customProviders.discoverFound", { count: discovered.models.length })}
											</span>
											<button
												type="button"
												onClick={() =>
													setSelectedDiscovered(
														new Set(
															filteredDiscovered
																.filter((m) => !existingModelIds.has(m.id))
																.slice(0, remainingModelSlots)
																.map((m) => m.id),
														),
													)
												}
												className="focus-neko text-xs font-medium text-sakura-700 hover:underline"
											>
												{t("customProviders.discoverSelectAll")}
											</button>
											<button
												type="button"
												onClick={() => setSelectedDiscovered(new Set())}
												className="focus-neko text-xs text-ink-500 hover:underline"
											>
												{t("customProviders.discoverClear")}
											</button>
										</div>
										<div className="max-h-40 space-y-1 overflow-y-auto pr-1">
											{filteredDiscovered.map((item) => {
												const already = existingModelIds.has(item.id);
												const checked = already || selectedDiscovered.has(item.id);
												return (
													<label
														key={item.id}
														className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1 text-xs ${
															already ? "opacity-60" : "hover:bg-sakura-50"
														}`}
													>
														<input
															type="checkbox"
															disabled={already}
															checked={checked}
															onChange={(e) => {
																setSelectedDiscovered((prev) => {
																	const next = new Set(prev);
																	if (e.target.checked) next.add(item.id);
																	else next.delete(item.id);
																	return next;
																});
															}}
														/>
														<span className="min-w-0 flex-1 truncate font-mono text-ink-900">{item.id}</span>
														{item.contextWindow && (
															<span className="shrink-0 text-ink-500">{formatContextWindow(item.contextWindow)}</span>
														)}
														{already && (
															<span className="shrink-0 rounded-full bg-sakura-100 px-2 py-0.5 text-[11px] text-sakura-700">
																{t("customProviders.discoverAdded")}
															</span>
														)}
													</label>
												);
											})}
										</div>
										<div className="mt-2.5 flex items-center justify-end gap-2">
											<button type="button" onClick={() => setDiscovered(null)} className={SECONDARY_BTN_SM}>
												{t("customProviders.discoverClose")}
											</button>
											<button
												type="button"
												disabled={selectedDiscovered.size === 0}
												onClick={importSelectedModels}
												className={PRIMARY_BTN_SM}
											>
												{t("customProviders.discoverImport", { count: selectedDiscovered.size })}
											</button>
										</div>
									</>
								)}
							</div>
						)}

						{models.length === 0 ? (
							<p className="py-3 text-center text-xs text-ink-500">{t("customProviders.modelsEmpty")}</p>
						) : (
							<div className="space-y-2">
								{models.map((row) => (
									<div
										key={row.rowId}
										className="flex flex-wrap items-center gap-1.5 rounded-xl border border-sakura-200/70 bg-surface p-2.5"
									>
										<input
											type="text"
											value={row.id}
											placeholder={t("customProviders.modelIdPlaceholder")}
											aria-label={t("customProviders.modelIdPlaceholder")}
											onChange={(e) =>
												setModels((prev) => prev.map((m) => (m.rowId === row.rowId ? { ...m, id: e.target.value } : m)))
											}
											className="focus-neko min-w-36 flex-[2] rounded-lg border border-sakura-200 bg-base px-2.5 py-1.5 font-mono text-xs"
										/>
										<input
											type="text"
											value={row.name}
											placeholder={t("customProviders.modelNamePlaceholder")}
											aria-label={t("customProviders.modelNamePlaceholder")}
											onChange={(e) =>
												setModels((prev) =>
													prev.map((m) => (m.rowId === row.rowId ? { ...m, name: e.target.value } : m)),
												)
											}
											className="focus-neko min-w-28 flex-1 rounded-lg border border-sakura-200 bg-base px-2.5 py-1.5 text-xs"
										/>
										<input
											type="number"
											min={1024}
											step={1024}
											value={row.contextWindow}
											placeholder={t("customProviders.modelContextPlaceholder")}
											aria-label={t("customProviders.modelContextPlaceholder")}
											onChange={(e) =>
												setModels((prev) =>
													prev.map((m) => (m.rowId === row.rowId ? { ...m, contextWindow: e.target.value } : m)),
												)
											}
											className="focus-neko w-24 rounded-lg border border-sakura-200 bg-base px-2 py-1.5 text-xs"
										/>
										<button
											type="button"
											aria-pressed={row.reasoning}
											onClick={() =>
												setModels((prev) =>
													prev.map((m) => (m.rowId === row.rowId ? { ...m, reasoning: !m.reasoning } : m)),
												)
											}
											className={`focus-neko rounded-full border px-2.5 py-1 text-xs ${
												row.reasoning
													? "border-sakura-300 bg-sakura-100 font-medium text-sakura-800"
													: "border-sakura-200 text-ink-500 hover:bg-sakura-50"
											}`}
										>
											{t("customProviders.modelReasoning")}
										</button>
										<button
											type="button"
											aria-pressed={row.image}
											onClick={() =>
												setModels((prev) => prev.map((m) => (m.rowId === row.rowId ? { ...m, image: !m.image } : m)))
											}
											className={`focus-neko rounded-full border px-2.5 py-1 text-xs ${
												row.image
													? "border-tianyi-300 bg-tianyi-50 font-medium text-tianyi-800"
													: "border-sakura-200 text-ink-500 hover:bg-sakura-50"
											}`}
										>
											{t("customProviders.modelImage")}
										</button>
										<button
											type="button"
											aria-label={t("customProviders.removeModel")}
											onClick={() => setModels((prev) => prev.filter((m) => m.rowId !== row.rowId))}
											className="focus-neko rounded-lg p-1 text-ink-400 hover:bg-sakura-50 hover:text-ink-700"
										>
											<Icon name="close" size={14} />
										</button>
									</div>
								))}
							</div>
						)}
					</div>

					{/* Collapsible advanced options */}
					<div className="rounded-xl border border-sakura-200/80 bg-base/40">
						<button
							type="button"
							aria-expanded={advancedOpen}
							onClick={() => setAdvancedOpen((prev) => !prev)}
							className="focus-neko flex w-full items-center justify-between rounded-xl px-4 py-3 text-xs font-semibold text-ink-600 hover:bg-sakura-50/50"
						>
							<span>{t("customProviders.advancedToggle")}</span>
							<Icon name="chevron" size={14} className={advancedOpen ? "rotate-180 transition" : "transition"} />
						</button>
						{advancedOpen && (
							<div className="space-y-4 border-t border-sakura-200/70 p-4">
								{auth === "api-key" && (
									<div>
										<label htmlFor={`${formId}-env`} className="mb-1.5 block text-xs font-semibold text-ink-700">
											{t("customProviders.apiKeyEnvLabel")}
										</label>
										<input
											id={`${formId}-env`}
											type="text"
											value={apiKeyEnv}
											placeholder={t("customProviders.apiKeyEnvPlaceholder")}
											onChange={(e) => setApiKeyEnv(e.target.value)}
											className="focus-neko w-full rounded-xl border border-sakura-200 bg-surface px-3 py-2 font-mono text-xs text-ink-900 placeholder:text-ink-400"
										/>
									</div>
								)}

								<label className="flex cursor-pointer items-center gap-2 text-xs text-ink-700">
									<input type="checkbox" checked={authHeader} onChange={(e) => setAuthHeader(e.target.checked)} />
									{t("customProviders.authHeaderLabel")}
								</label>

								<div>
									<div className="mb-1.5 flex items-center justify-between">
										<span className="text-xs font-semibold text-ink-700">{t("customProviders.headersLabel")}</span>
										<button
											type="button"
											onClick={() => setHeaders((prev) => [...prev, { rowId: nextRowId(), key: "", value: "" }])}
											className="focus-neko text-xs font-medium text-sakura-700 hover:underline"
										>
											+ {t("customProviders.addHeader")}
										</button>
									</div>
									<div className="space-y-2">
										{headers.map((row) => (
											<div key={row.rowId} className="flex items-center gap-2">
												<input
													type="text"
													value={row.key}
													placeholder={t("customProviders.headerKeyPlaceholder")}
													onChange={(e) =>
														setHeaders((prev) =>
															prev.map((h) =>
																h.rowId === row.rowId
																	? {
																			...h,
																			key: e.target.value,
																			value: h.value === SECRET_MASK_SENTINEL ? "" : h.value,
																		}
																	: h,
															),
														)
													}
													className="focus-neko min-w-0 flex-1 rounded-lg border border-sakura-200 bg-surface px-2.5 py-1.5 font-mono text-xs"
												/>
												<input
													type="text"
													value={row.value}
													placeholder={t("customProviders.headerValuePlaceholder", { env: `\${ENV_VAR}` })}
													onChange={(e) =>
														setHeaders((prev) =>
															prev.map((h) => (h.rowId === row.rowId ? { ...h, value: e.target.value } : h)),
														)
													}
													className="focus-neko min-w-0 flex-[1.5] rounded-lg border border-sakura-200 bg-surface px-2.5 py-1.5 font-mono text-xs"
												/>
												<button
													type="button"
													aria-label={t("customProviders.removeHeader")}
													onClick={() => setHeaders((prev) => prev.filter((h) => h.rowId !== row.rowId))}
													className="focus-neko rounded-lg p-1 text-ink-400 hover:bg-sakura-50 hover:text-ink-700"
												>
													<Icon name="close" size={14} />
												</button>
											</div>
										))}
									</div>
								</div>

								{api === "openai-completions" && (
									<div className="space-y-2">
										<div className="text-xs font-semibold text-ink-700">{t("customProviders.compatTitle")}</div>
										<label className="flex cursor-pointer items-center gap-2 text-xs text-ink-600">
											<input
												type="checkbox"
												checked={disableStore}
												onChange={(e) => setDisableStore(e.target.checked)}
											/>
											{t("customProviders.compatDisableStore")}
										</label>
										<label className="flex cursor-pointer items-center gap-2 text-xs text-ink-600">
											<input
												type="checkbox"
												checked={useMaxTokens}
												onChange={(e) => setUseMaxTokens(e.target.checked)}
											/>
											{t("customProviders.compatMaxTokens")}
										</label>
										<label className="flex cursor-pointer items-center gap-2 text-xs text-ink-600">
											<input
												type="checkbox"
												checked={disableReasoningEffort}
												onChange={(e) => setDisableReasoningEffort(e.target.checked)}
											/>
											{t("customProviders.compatDisableReasoningEffort")}
										</label>
										<label className="flex cursor-pointer items-center gap-2 text-xs text-ink-600">
											<input
												type="checkbox"
												checked={disableStrict}
												onChange={(e) => setDisableStrict(e.target.checked)}
											/>
											{t("customProviders.compatDisableStrict")}
										</label>
									</div>
								)}

								<div>
									<label htmlFor={`${formId}-compat`} className="mb-1.5 block text-xs font-semibold text-ink-700">
										{t("customProviders.compatJsonLabel")}
									</label>
									<textarea
										id={`${formId}-compat`}
										rows={3}
										spellCheck={false}
										value={extraCompatJson}
										onChange={(e) => setExtraCompatJson(e.target.value)}
										placeholder='{"thinkingFormat": "qwen-chat-template"}'
										className="focus-neko w-full rounded-xl border border-sakura-200 bg-surface px-3 py-2 font-mono text-xs text-ink-900 placeholder:text-ink-400"
									/>
								</div>
							</div>
						)}
					</div>

					{error && (
						<div
							role="alert"
							className="rounded-xl border border-sakura-400 bg-sakura-50 px-4 py-3 text-xs text-sakura-900"
						>
							{error}
						</div>
					)}
				</div>

				<div className="flex shrink-0 items-center justify-end gap-3 border-t border-sakura-200 bg-surface px-6 py-4">
					<button type="button" disabled={saving} onClick={props.onClose} className={SECONDARY_BTN}>
						{t("customProviders.cancel")}
					</button>
					<button type="submit" disabled={saving || !props.ready} className={PRIMARY_BTN}>
						{saving
							? t("customProviders.saving")
							: isEdit
								? t("customProviders.save")
								: t("customProviders.saveAndEnable")}
					</button>
				</div>
			</form>
		</Modal>
	);
}

export function CustomProvidersPanel(props: {
	state: NekoCustomProvidersState | null;
	credentials: NekoCredentialState | null;
	ready: boolean;
	highlightId?: string;
}) {
	const { state, credentials, ready, highlightId } = props;
	const t = useT();
	const [viewMode, setViewMode] = useState<"form" | "json">("form");
	const [modal, setModal] = useState<ModalMode | null>(null);
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [notice, setNotice] = useState("");
	const [rawDraft, setRawDraft] = useState(state?.rawJson ?? '{\n  "providers": {}\n}\n');
	const [rawDirty, setRawDirty] = useState(false);
	const [rawSaving, setRawSaving] = useState(false);
	const [rawError, setRawError] = useState("");

	useEffect(() => {
		if (state && !rawDirty) setRawDraft(state.rawJson);
	}, [state, rawDirty]);

	const providers = state?.providers ?? [];
	const highlightedExists = Boolean(highlightId && providers.some((entry) => entry.id === highlightId));

	useEffect(() => {
		if (highlightId && viewMode === "form" && highlightedExists) {
			document.getElementById(`credential-${highlightId}`)?.scrollIntoView?.({ block: "center" });
		}
	}, [highlightId, viewMode, highlightedExists]);

	function authBadge(entry: NekoCustomProviderEntry): { text: string; tone: "ok" | "warn" } {
		if (entry.auth === "none") return { text: t("customProviders.authKeyless"), tone: "ok" };
		const st = credentials?.statuses[entry.id];
		if (st?.source === "saved") return { text: t("customProviders.authSaved"), tone: "ok" };
		if (st?.source === "environment") return { text: t("customProviders.authEnv"), tone: "ok" };
		return { text: t("customProviders.authMissing"), tone: "warn" };
	}

	async function toggleEnabled(entry: NekoCustomProviderEntry, enabled: boolean) {
		if (busyId) return;
		setBusyId(entry.id);
		setNotice("");
		try {
			await appActions.setCustomProviderEnabled(entry.id, enabled);
		} catch (err) {
			setNotice(err instanceof Error ? err.message : String(err));
		} finally {
			setBusyId(null);
		}
	}

	async function deleteProvider(id: string) {
		if (busyId) return;
		setBusyId(id);
		setNotice("");
		try {
			await appActions.removeCustomProvider(id);
			setConfirmDeleteId(null);
			setNotice(t("customProviders.deleted"));
		} catch (err) {
			setNotice(err instanceof Error ? err.message : String(err));
		} finally {
			setBusyId(null);
		}
	}

	async function saveRaw() {
		if (rawSaving || !ready) return;
		setRawSaving(true);
		setRawError("");
		setNotice("");
		try {
			await appActions.saveCustomProvidersRawConfig(rawDraft);
			setRawDirty(false);
			setNotice(t("customProviders.rawSaved"));
		} catch (err) {
			setRawError(err instanceof Error ? err.message : String(err));
		} finally {
			setRawSaving(false);
		}
	}

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				{viewMode === "form" && providers.length > 0 ? (
					<button
						type="button"
						disabled={!ready}
						onClick={() => setModal({ kind: "create" })}
						className={PRIMARY_BTN_SM}
					>
						<Icon name="plus" size={14} />
						{t("customProviders.add")}
					</button>
				) : (
					<div />
				)}
				<div className="inline-flex rounded-full border border-sakura-200 bg-surface p-0.5">
					<button
						type="button"
						aria-pressed={viewMode === "form"}
						onClick={() => setViewMode("form")}
						className={`focus-neko rounded-full px-3 py-1 text-xs font-medium ${
							viewMode === "form" ? "bg-sakura-100 text-sakura-800" : "text-ink-600"
						}`}
					>
						{t("customProviders.viewForm")}
					</button>
					<button
						type="button"
						aria-pressed={viewMode === "json"}
						onClick={() => {
							setViewMode("json");
							if (state && !rawDirty) setRawDraft(state.rawJson);
						}}
						className={`focus-neko rounded-full px-3 py-1 text-xs font-medium ${
							viewMode === "json" ? "bg-sakura-100 text-sakura-800" : "text-ink-600"
						}`}
					>
						{t("customProviders.viewJson")}
					</button>
				</div>
			</div>

			{state?.configError && (
				<div className="rounded-xl border border-sakura-400 bg-sakura-50 px-3 py-2 text-xs text-sakura-900">
					{t("customProviders.configError", { error: state.configError })}
				</div>
			)}
			{state && state.entryErrors.length > 0 && (
				<div className="rounded-xl border border-sakura-300 bg-sakura-50 px-3 py-2 text-xs text-sakura-800">
					{t("customProviders.entryErrors", { errors: state.entryErrors.join("; ") })}
				</div>
			)}

			{viewMode === "json" ? (
				<section className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft">
					<div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500">
						<span>{t("customProviders.rawNotice")}</span>
						{state?.configPath && <code className="truncate font-mono text-[11px]">{state.configPath}</code>}
					</div>
					<textarea
						rows={14}
						spellCheck={false}
						value={rawDraft}
						disabled={!ready || rawSaving}
						onChange={(e) => {
							setRawDraft(e.target.value);
							setRawDirty(true);
							setRawError("");
						}}
						aria-label={t("customProviders.viewJson")}
						className="focus-neko w-full rounded-xl border border-sakura-200 bg-base p-3.5 font-mono text-xs leading-relaxed text-ink-900 disabled:opacity-60"
					/>
					{rawError && (
						<p
							role="alert"
							className="mt-2.5 rounded-xl border border-sakura-400 bg-sakura-50 px-3.5 py-2 text-xs text-sakura-900"
						>
							{rawError}
						</p>
					)}
					<div className="mt-4 flex flex-wrap items-center gap-3">
						<button
							type="button"
							disabled={!ready || rawSaving || !rawDirty}
							onClick={() => void saveRaw()}
							className={PRIMARY_BTN}
						>
							{rawSaving ? t("customProviders.saving") : t("customProviders.rawSave")}
						</button>
						<button
							type="button"
							disabled={rawSaving || !rawDirty}
							onClick={() => {
								setRawDraft(state?.rawJson ?? '{\n  "providers": {}\n}\n');
								setRawDirty(false);
								setRawError("");
							}}
							className={SECONDARY_BTN}
						>
							{t("customProviders.rawReset")}
						</button>
					</div>
				</section>
			) : providers.length === 0 ? (
				<section className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft">
					<h2 className="text-base font-bold text-ink-900">{t("customProviders.emptyTitle")}</h2>
					<p className="mt-1 text-xs text-ink-500">{t("customProviders.emptySubtitle")}</p>
					<div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
						{CUSTOM_PROVIDER_PRESETS.map((preset) => (
							<button
								key={preset.key}
								type="button"
								disabled={!ready}
								onClick={() => setModal({ kind: "create", preset })}
								className="focus-neko flex items-center justify-between gap-2 rounded-xl border border-sakura-200 bg-base px-3.5 py-2.5 text-left transition hover:border-sakura-400 hover:bg-sakura-50/50 disabled:opacity-50"
							>
								<div className="min-w-0">
									<div className="truncate text-sm font-semibold text-ink-900">{preset.name}</div>
									<div className="truncate font-mono text-[11px] text-ink-500">
										{customProviderApiLabel(preset.api)}
									</div>
								</div>
								<span
									className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
										preset.local ? "bg-tianyi-50 text-tianyi-800" : "bg-sakura-50 text-sakura-700"
									}`}
								>
									{preset.local ? t("customProviders.presetLocal") : t("customProviders.presetApi")}
								</span>
							</button>
						))}
					</div>
				</section>
			) : (
				<div className="flex flex-col gap-2.5">
					{providers.map((entry) => {
						const badge = authBadge(entry);
						const highlighted = highlightId === entry.id;
						const busy = busyId === entry.id;
						return (
							<section
								key={entry.id}
								id={`credential-${entry.id}`}
								className={`rounded-2xl border bg-surface p-4 shadow-soft transition ${
									highlighted ? "border-sakura-400 ring-2 ring-sakura-200" : "border-sakura-200"
								}`}
							>
								<div className="flex flex-wrap items-center justify-between gap-2">
									<div className="flex min-w-0 flex-wrap items-center gap-2">
										<h2 className="truncate text-sm font-bold text-ink-900">{entry.name}</h2>
										<span className="rounded-full bg-sakura-50 px-2.5 py-0.5 text-[11px] font-medium text-sakura-700">
											{customProviderApiLabel(entry.api)}
										</span>
										<span
											className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
												badge.tone === "ok" ? "bg-tianyi-50 text-tianyi-800" : "bg-sakura-50 text-sakura-800"
											}`}
										>
											{badge.text}
										</span>
									</div>
									<label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-sakura-200 px-2.5 py-1 text-xs text-ink-700">
										<input
											type="checkbox"
											checked={entry.enabled}
											disabled={!ready || busy}
											aria-label={t("customProviders.enableAria", { name: entry.name })}
											onChange={(e) => void toggleEnabled(entry, e.target.checked)}
										/>
										{t("credential.enable")}
									</label>
								</div>
								<div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-500">
									<div className="flex min-w-0 flex-wrap items-center gap-2">
										<span className="max-w-full truncate font-mono text-[11px]">{entry.baseUrl}</span>
										<span>·</span>
										<span>{t("customProviders.modelsCount", { count: entry.models.length })}</span>
									</div>
									<div className="flex items-center gap-2">
										<button
											type="button"
											disabled={!ready || busy}
											onClick={() => setModal({ kind: "edit", entry })}
											className={SECONDARY_BTN_SM}
										>
											{t("customProviders.edit")}
										</button>
										{confirmDeleteId === entry.id ? (
											<>
												<button
													type="button"
													disabled={busy}
													onClick={() => void deleteProvider(entry.id)}
													className="btn-danger focus-neko rounded-full px-3 py-1.5 text-xs"
												>
													{t("customProviders.confirmDelete")}
												</button>
												<button
													type="button"
													disabled={busy}
													onClick={() => setConfirmDeleteId(null)}
													className={SECONDARY_BTN_SM}
												>
													{t("customProviders.cancel")}
												</button>
											</>
										) : (
											<button
												type="button"
												disabled={!ready || busy}
												onClick={() => setConfirmDeleteId(entry.id)}
												className="focus-neko rounded-full border border-sakura-200 bg-surface px-3 py-1.5 text-xs font-medium text-ink-600 hover:bg-sakura-50 hover:text-sakura-800 disabled:opacity-50"
											>
												{t("customProviders.delete")}
											</button>
										)}
									</div>
								</div>
							</section>
						);
					})}
				</div>
			)}

			{notice && <output className="block text-xs text-tianyi-800">{notice}</output>}

			{modal && (
				<CustomProviderModal
					mode={modal}
					existingIds={new Set(providers.map((entry) => entry.id))}
					status={modal.kind === "edit" ? credentials?.statuses[modal.entry.id] : undefined}
					ready={ready}
					onClose={() => setModal(null)}
					onSaved={(msg) => {
						setModal(null);
						setNotice(msg);
					}}
				/>
			)}
		</div>
	);
}
