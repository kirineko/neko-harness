import { isDeepStrictEqual } from "node:util";
import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { CompatSchemasByApi } from "@earendil-works/pi-ai/providers/compat-schema";
import {
	ModelCostSchema,
	ModelInputLimitsSchema,
	ModelInputModalitySchema,
	ModelPromptCacheSchema,
	ThinkingLevelMapSchema,
} from "@earendil-works/pi-ai/providers/model-schema";
import { arr, bool, compile, int, lit, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import { catalogLimit } from "./catalog-request.ts";

const tokens = int({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });

const valid = compile(
	obj({
		type: opt(lit("chat")),
		id: str({ minLength: 1, maxLength: 512 }),
		name: str({ minLength: 1, maxLength: 512 }),
		api: str(),
		provider: str(),
		baseUrl: str(),
		contextWindow: tokens,
		maxTokens: tokens,
		reasoning: bool(),
		input: arr(ModelInputModalitySchema, { minItems: 1, maxItems: 2 }),
		cost: ModelCostSchema,
		inputLimits: opt(ModelInputLimitsSchema),
		thinkingLevelMap: opt({ ...ThinkingLevelMapSchema, additionalProperties: false }),
		promptCache: opt(ModelPromptCacheSchema),
		compat: opt(unknown()),
		headers: opt(unknown()),
	}),
).check;

const compatChecks = new Map(
	Object.entries(CompatSchemasByApi).map(([api, schema]) => [
		api,
		compile({ ...schema, additionalProperties: false }).check,
	]),
);

const efforts = new Set(["none", "off", "minimal", "low", "medium", "high", "xhigh", "max", "MINIMAL", "HIGH", null]);

function ensure(condition: unknown): asserts condition {
	if (!condition) throw new Error("invalid catalog");
}

export function catalogModels(provider: Provider, data: unknown): Model<Api>[] {
	ensure(Array.isArray(data) && data.length && Buffer.byteLength(JSON.stringify(data)) <= catalogLimit);
	const base = provider.getModels();
	const known = new Map(base.map((m) => [m.id, m]));
	const seen = new Set<string>();
	// Some providers return other modalities even with types=chat.
	const chats = data.filter((item) => typeof item?.type !== "string" || item.type === "chat");
	ensure(chats.length);
	return chats.map((item) => {
		const m: unknown = item;
		ensure(valid(m) && m.provider === provider.id && m.id.trim() && m.name.trim() && !seen.has(m.id));
		ensure(!/\p{Cc}/u.test(m.id + m.name) && !m.id.split("/").some((part) => part === "." || part === ".."));
		seen.add(m.id);
		const local = known.get(m.id);
		const routes = local ? [local] : base.filter((b) => b.api === m.api && b.baseUrl === m.baseUrl);
		const route = routes[0];
		ensure(route && route.api === m.api && route.baseUrl === m.baseUrl);
		// Never select between model-specific headers based on untrusted data or SDK ordering.
		ensure(routes.every((candidate) => isDeepStrictEqual(candidate.headers, route.headers)));
		ensure(m.headers === undefined || isDeepStrictEqual(m.headers, route.headers));
		const {
			id,
			name,
			reasoning,
			input,
			cost,
			contextWindow,
			maxTokens,
			thinkingLevelMap,
			inputLimits,
			promptCache,
			compat,
		} = m;
		ensure(Object.values(thinkingLevelMap ?? {}).every((level) => efforts.has(level)));
		for (const rate of [cost, ...(cost.tiers ?? [])])
			for (const v of Object.values(rate)) ensure(Array.isArray(v) || (Number.isFinite(v) && v >= 0));
		// Some built-in dialects have provider-specific fields outside the general API schema.
		const localCompat = local?.compat;
		const sameCompat = isDeepStrictEqual(compat, localCompat);
		if (!sameCompat && compat !== undefined) {
			ensure(compatChecks.get(route.api)?.(compat));
			ensure(
				compat &&
					typeof compat === "object" &&
					!("openRouterRouting" in compat || "vercelGatewayRouting" in compat || "allowedFallbackModels" in compat),
			);
		}
		if (local && isDeepStrictEqual(m, route)) return route;
		return {
			type: "chat",
			provider: provider.id,
			api: route.api,
			baseUrl: route.baseUrl,
			...(route.headers ? { headers: route.headers } : {}),
			id,
			name,
			reasoning,
			input,
			cost,
			contextWindow,
			maxTokens,
			...(thinkingLevelMap ? { thinkingLevelMap } : {}),
			...(inputLimits ? { inputLimits } : {}),
			...(promptCache ? { promptCache } : {}),
			...(compat ? { compat: sameCompat ? localCompat : (compat as Model<Api>["compat"]) } : {}),
		};
	});
}

export function mergeCatalog(provider: Provider, models: readonly Model<Api>[]) {
	const byId = new Map(provider.getModels().map((model) => [model.id, model]));
	for (const model of models) byId.set(model.id, model);
	return [...byId.values()];
}
