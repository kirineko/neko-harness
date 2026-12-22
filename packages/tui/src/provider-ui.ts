import type { Watchable } from "@earendil-works/chord/watch";
import { CREDENTIAL_PROVIDERS, MODEL_PROVIDERS, type NekoModelRef, type NekoSelectableModel } from "@neko-harness/core";
import {
	type NekoCredentialState,
	type NekoCustomProvidersState,
	type NekoDefaultModelState,
	safeValue,
	subscribeState,
} from "@neko-harness/gateway";
import type { ModelCatalogState } from "@neko-harness/gateway/client-session";
import type { PickerItem, PickerPanel } from "./components/picker.ts";
import { shortcutHints } from "./components/shortcut-hints.ts";
import { formatTokens } from "./format.ts";
import { t } from "./i18n/index.ts";
import { plainLine } from "./plain-text.ts";

export const modelKey = (model: { provider: string; modelId: string }): string => `${model.provider}/${model.modelId}`;

export const providerName = (id: string, fallbackName?: string): string =>
	plainLine(CREDENTIAL_PROVIDERS.find((spec) => spec.id === id)?.name ?? fallbackName ?? id);

/** The gateway rejects sends with these prefixes when the current provider is disabled, missing, or has no key. */
export const isProviderRejection = (message: string): boolean =>
	/^(PROVIDER_KEY_REQUIRED|PROVIDER_DISABLED|PROVIDER_NOT_FOUND):/.test(message);

/** Client-side mirror of the gateway check so the draft is kept and the user gets a pointer to /login. */
export function providerSendBlock(
	model: { provider: string } | null | undefined,
	credentials: NekoCredentialState | undefined,
	customProviders?: NekoCustomProvidersState | undefined,
): string | undefined {
	const status = model ? credentials?.statuses[model.provider] : undefined;
	if (!model || !status || status.enabled === undefined) return undefined;
	const customName = customProviders?.providers.find((entry) => entry.id === model.provider)?.name;
	const name = providerName(model.provider, customName);
	if (status.enabled === false) return t("provider.disabled", { name });
	if (status.source === "none") return t("provider.configure", { name });
	return undefined;
}

const usesLogin = (credentials: NekoCredentialState | undefined, provider: string): boolean =>
	credentials?.statuses[provider]?.mode === "oauth";

/** Short tag for a row without credentials: OAuth providers need a sign-in, the rest a key. */
const missingLabel = (credentials: NekoCredentialState | undefined, provider: string): string =>
	usesLogin(credentials, provider) ? t("modelLogin.missing") : t("provider.needsKey");

/** Why a model row cannot be picked or set as default; shown when Enter/`d` lands on it. */
const blockedReason = (credentials: NekoCredentialState | undefined, provider: string, displayName?: string): string =>
	usesLogin(credentials, provider)
		? `${t("modelLogin.auth")} · /login`
		: t("provider.needsKeyHint", { name: providerName(provider, displayName) });

/**
 * Grouped /model rows: current provider first, then built-in catalog order, then custom providers alphabetically;
 * models without credentials are not confirmable.
 * `defaultModel` is the resolved model new sessions start with, so the row the `d` key would clear is visible.
 */
export function modelItems(
	models: readonly NekoSelectableModel[],
	current: { provider: string; modelId: string } | null | undefined,
	defaultModel?: { provider: string; modelId: string } | null,
	credentials?: NekoCredentialState,
) {
	const currentKey = current ? modelKey(current) : undefined;
	const defaultKey = defaultModel ? modelKey(defaultModel) : undefined;
	const order = new Map<string, number>(MODEL_PROVIDERS.map((spec, index) => [spec.id, index + 1]));
	const displayNames = new Map<string, string>();
	for (const model of models) {
		if (!displayNames.has(model.provider)) {
			displayNames.set(model.provider, providerName(model.provider, model.providerName));
		}
	}
	const rank = (provider: string) => (provider === current?.provider ? 0 : (order.get(provider) ?? order.size + 1));
	const providers = [...new Set(models.map((model) => model.provider))].sort(
		(a, b) =>
			rank(a) - rank(b) || (displayNames.get(a) ?? a).localeCompare(displayNames.get(b) ?? b) || a.localeCompare(b),
	);
	const items: PickerItem[] = [];
	for (const provider of providers) {
		const group = models
			.filter((model) => model.provider === provider)
			.sort(
				(a, b) =>
					Number(modelKey(b) === currentKey) - Number(modelKey(a) === currentKey) || a.name.localeCompare(b.name),
			);
		const name = displayNames.get(provider) ?? providerName(provider);
		const missing = missingLabel(credentials, provider);
		const available = group.some((model) => model.available);
		items.push({
			value: `header:${provider}`,
			label: `${name}${available ? "" : ` · ${missing}`}`,
			header: true,
		});
		for (const model of group) {
			const key = modelKey(model);
			const safeKey = plainLine(key);
			const safeModelName = plainLine(model.name);
			const image = model.input.includes("image");
			const tags = [
				...(key === defaultKey ? [t("provider.default")] : []),
				...(model.available ? [] : [missing]),
				formatTokens(model.contextWindow),
				...(model.reasoning ? [t("provider.thinking")] : []),
				...(image ? [t("provider.images")] : []),
			];
			items.push({
				value: key,
				label: `${safeKey}${key === currentKey ? t("common.currentSuffix") : ""}${key === defaultKey ? " ★" : ""}`,
				rightLabel: tags.join(" · "),
				searchText: `${safeModelName} ${name} ${plainLine(provider)}`,
				description: `${safeModelName} | ${t("provider.context", { tokens: formatTokens(model.contextWindow) })}${model.reasoning ? ` | ${t("provider.thinking")}` : ""} | ${image ? t("provider.images") : t("provider.textOnly")}`,
				...(model.available ? {} : { blockedHint: blockedReason(credentials, provider, name) }),
			});
		}
	}
	return items;
}

export type ModelPanelClient = {
	readonly modelCatalog?: { readonly snapshot: Watchable<ModelCatalogState> };
	readonly credentials?: { readonly snapshot: Watchable<NekoCredentialState> };
	readonly models: {
		list(): Promise<readonly NekoSelectableModel[]>;
	};
	readonly defaultModel: {
		readonly snapshot: Watchable<NekoDefaultModelState>;
		set(input: NekoModelRef): Promise<unknown>;
		clear(): Promise<unknown>;
	};
};

/**
 * Opens the /model panel. Enter switches the current session's model; `d` toggles the highlighted
 * row as the default for new sessions (set when not the default, clear when it is). Rows without a
 * key are not confirmable: `d` explains and leaves the default untouched. The default marker follows
 * the `neko.default-model` subscription, so changes from the Web UI or another client sync live.
 */
export function openModelPanel(
	panel: PickerPanel,
	client: ModelPanelClient,
	current: NekoModelRef | null | undefined,
	applyModel: (model: NekoSelectableModel) => Promise<void>,
	notify: (message: string) => void,
): () => void {
	let models: readonly NekoSelectableModel[] = [];
	const currentKey = current ? modelKey(current) : null;
	const effectiveDefault = () => safeValue(client.defaultModel.snapshot)?.effective ?? null;
	const credentials = () => (client.credentials ? safeValue(client.credentials.snapshot) : undefined);
	const items = () => modelItems(models, current, effectiveDefault(), credentials());
	let version = 0;
	async function reload() {
		const request = ++version;
		const result = await client.models.list();
		if (request === version) models = result;
		return items();
	}
	const stop = subscribeState(client.defaultModel.snapshot, () => panel.update(items()));
	panel.groupedFilter = true;
	panel.help = shortcutHints(
		["↑↓", t("action.select")],
		["Enter", t("action.open")],
		["D", t("action.toggleDefault")],
		["Esc", t("action.close")],
	);
	panel.listKey = (data, value) => {
		if (data.toLowerCase() !== "d" || panel.search.getValue() !== "" || value === undefined) return false;
		const model = models.find((m) => modelKey(m) === value);
		if (!model) return false;
		if (!model.available) {
			panel.hint = blockedReason(credentials(), model.provider, model.providerName);
			return true;
		}
		const effective = effectiveDefault();
		const toggle =
			effective !== null && modelKey(effective) === value
				? client.defaultModel.clear()
				: client.defaultModel.set({ provider: model.provider, modelId: model.modelId });
		void toggle.catch((error) => notify(error instanceof Error ? error.message : String(error)));
		return true;
	};
	void panel.show(t("provider.title"), reload, async (value) => {
		const selected = models.find((m) => modelKey(m) === value);
		if (selected?.available && value !== currentKey) await applyModel(selected);
	});
	let active = true;
	function watchRevision<T extends { revision: number }>(snapshot?: Watchable<T>) {
		if (!snapshot) return;
		let revision = safeValue(snapshot)?.revision;
		return subscribeState(snapshot, (next) => {
			if (next.revision === revision) return;
			revision = next.revision;
			const pending = reload();
			const request = version;
			void pending
				.then((rows) => {
					if (active && request === version) panel.update(rows);
				})
				.catch(() => {
					if (active && request === version) panel.update([]);
				});
		});
	}
	const stopCredentials = watchRevision(client.credentials?.snapshot);
	const stopCatalog = watchRevision(client.modelCatalog?.snapshot);
	return () => {
		active = false;
		stopCredentials?.();
		stopCatalog?.();
		stop();
	};
}
