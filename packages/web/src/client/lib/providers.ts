import type { NekoSelectableModel } from "@neko-harness/core";
import { isModelProvider, MODEL_PROVIDERS } from "@neko-harness/core/credential-providers";
import type { NekoCredentialState, NekoCustomProvidersState, NekoDefaultModelState } from "./contract.ts";
import { getT } from "./i18n/index.ts";

export type ProviderIssue = "disabled" | "missing-key" | "missing-provider";

const NAMES = new Map<string, string>(MODEL_PROVIDERS.map((item) => [item.id, item.name]));

export function providerName(id: string, customProviders?: NekoCustomProvidersState | null): string {
	return NAMES.get(id) ?? customProviders?.providers.find((entry) => entry.id === id)?.name ?? id;
}

/**
 * Why a session on `provider` cannot send. Built-in providers and registered custom providers check
 * enablement and key availability; when `customProviders` is loaded and a non-built-in provider is
 * absent from both `credentials.statuses` and `models`, it reports `"missing-provider"`.
 */
export function providerIssue(
	credentials: NekoCredentialState | null,
	provider: string | undefined,
	customProviders?: NekoCustomProvidersState | null,
	models?: readonly NekoSelectableModel[],
): ProviderIssue | null {
	if (!credentials || !provider) return null;
	const status = credentials.statuses[provider];
	if (isModelProvider(provider)) {
		if (!status) return null;
		if (status.enabled === false) return "disabled";
		return status.source === "none" ? "missing-key" : null;
	}
	if (status && status.enabled !== undefined) {
		if (status.enabled === false) return "disabled";
		return status.source === "none" ? "missing-key" : null;
	}
	if (customProviders !== undefined && customProviders !== null && !status) {
		const knownCustom = customProviders.providers.some((entry) => entry.id === provider);
		const knownUnmanaged = models?.some((model) => model.provider === provider) ?? false;
		if (!knownCustom && !knownUnmanaged) return "missing-provider";
	}
	return null;
}

/** Wording for a missing credential: providers whose active mode is OAuth ask for a sign-in, others use `keyText`. */
export function missingCredentialLabel(status: { mode?: string } | null | undefined, keyText: string): string {
	return status?.mode === "oauth" ? getT()("modelLogin.missing") : keyText;
}

export type ModelGroup = {
	provider: string;
	name: string;
	available: boolean;
	models: NekoSelectableModel[];
};

const ORDER = new Map<string, number>(MODEL_PROVIDERS.map((item, index) => [item.id, index]));

/** Whether `model` is the saved default that new sessions start with (the state is the whole chain's result). */
export function isDefaultModel(
	state: NekoDefaultModelState | null,
	model: { provider: string; modelId: string } | null | undefined,
): boolean {
	return (
		state !== null &&
		model !== null &&
		model !== undefined &&
		state.effective.provider === model.provider &&
		state.effective.modelId === model.modelId
	);
}

/** Group models by provider (built-ins in catalog order, then custom providers alphabetically), filtering by query words. */
export function groupModels(models: readonly NekoSelectableModel[], query: string): ModelGroup[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	const groups = new Map<string, ModelGroup>();
	for (const model of models) {
		const displayName = model.providerName ?? providerName(model.provider);
		const haystack = `${model.name} ${model.modelId} ${model.provider} ${displayName}`.toLowerCase();
		if (!words.every((word) => haystack.includes(word))) continue;
		let group = groups.get(model.provider);
		if (!group) {
			group = { provider: model.provider, name: displayName, available: model.available, models: [] };
			groups.set(model.provider, group);
		}
		group.models.push(model);
	}
	return [...groups.values()].sort((a, b) => {
		const orderDiff = (ORDER.get(a.provider) ?? ORDER.size) - (ORDER.get(b.provider) ?? ORDER.size);
		return orderDiff !== 0 ? orderDiff : a.name.localeCompare(b.name);
	});
}

/** The provider a model picker starts on: the preferred one if listed, else the first usable, else the first. */
export function resolveProviderId(groups: readonly ModelGroup[], preferred: string | undefined): string | null {
	if (preferred && groups.some((group) => group.provider === preferred)) return preferred;
	return (groups.find((group) => group.available) ?? groups[0])?.provider ?? null;
}

export type ProviderOption = {
	id: string;
	name: string;
	/** Short status shown at the right of the option (model count, key state). */
	detail?: string;
	tone?: "on" | "warn" | "off";
	/** Extra searchable text beyond the name and id. */
	keywords?: string;
};

/** Options matching every query word on name, id and keywords, keeping the given order. */
export function filterProviderOptions(options: readonly ProviderOption[], query: string): ProviderOption[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	return options.filter((option) => {
		const haystack = `${option.name} ${option.id} ${option.keywords ?? ""}`.toLowerCase();
		return words.every((word) => haystack.includes(word));
	});
}

export function formatContextWindow(tokens: number): string {
	if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
	if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
	return String(tokens);
}

export function describeModel(model: NekoSelectableModel): string {
	const t = getT();
	return [
		t("model.context", { size: formatContextWindow(model.contextWindow) }),
		model.input.includes("image") ? t("model.images") : t("model.textOnly"),
		model.reasoning ? t("model.reasoning") : t("model.noReasoning"),
	].join(" · ");
}
