/**
 * Turns a proxy mode plus its inputs (saved settings, environment, operating system) into one `ProxyPlan`, and decides
 * per destination whether that plan sends it through a proxy. Pure: the dispatcher, the status view and the
 * connectivity test all use these two functions, so what is shown is what is done.
 */

import {
	type BypassOrigin,
	type BypassRule,
	builtinBypass,
	bypassMatches,
	NETWORK_PROXY_LIMITS,
	type NetworkProxyEffective,
	type NetworkProxyMode,
	type ProxySource,
	parseBypassList,
	type UnsupportedProxyKind,
} from "./network-proxy-mode.ts";

export type ProxyAuth = { readonly username: string; readonly password: string };

/** A proxy to connect to. `url` is `http(s)://host[:port]` and never carries credentials. */
export type ProxyEndpoint = { readonly url: string; readonly auth?: ProxyAuth };

export type PlanBypass = { readonly entry: string; readonly origin: BypassOrigin; readonly rule: BypassRule };

export type ProxyPlan = {
	readonly source: ProxySource;
	/** Proxy for `http:` destinations. */
	readonly http?: ProxyEndpoint;
	/** Proxy for `https:` destinations. */
	readonly https?: ProxyEndpoint;
	readonly bypass: readonly PlanBypass[];
	readonly unsupported?: UnsupportedProxyKind;
};

/** What the operating system's proxy settings say; addresses are `http://host:port`. */
export type SystemProxyInfo = {
	readonly http?: string;
	readonly https?: string;
	/** Raw exception entries as the system writes them; parsed leniently. */
	readonly bypass: readonly string[];
	readonly unsupported?: UnsupportedProxyKind;
};

export type ResolveProxyInput = {
	readonly mode: NetworkProxyMode;
	/** The saved custom configuration, with its password already read from the credential store. */
	readonly custom?: { readonly url: string; readonly auth?: ProxyAuth; readonly bypass: readonly string[] } | null;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly system: SystemProxyInfo | null;
};

export type RouteDecision =
	| { readonly route: "proxy"; readonly endpoint: ProxyEndpoint }
	| { readonly route: "direct"; readonly reason: "no-proxy" | "bypass" | "not-http" };

/** Picks the plan for `input.mode`. */
export function resolveProxyPlan(input: ResolveProxyInput): ProxyPlan {
	switch (input.mode) {
		case "direct":
			return { source: "saved", bypass: withBuiltin([]) };
		case "custom":
			return customPlan(input.custom);
		case "system":
			return systemPlan(input.env, input.system);
	}
}

function customPlan(custom: ResolveProxyInput["custom"]): ProxyPlan {
	if (!custom) return { source: "saved", bypass: withBuiltin([]) };
	const endpoint: ProxyEndpoint = custom.auth ? { url: custom.url, auth: custom.auth } : { url: custom.url };
	return {
		source: "saved",
		http: endpoint,
		https: endpoint,
		bypass: withBuiltin(listed(custom.bypass, "saved", false)),
	};
}

function systemPlan(env: ResolveProxyInput["env"], system: SystemProxyInfo | null): ProxyPlan {
	const rawHttp = pick(env, "http_proxy", "HTTP_PROXY");
	const rawHttps = pick(env, "https_proxy", "HTTPS_PROXY");
	const fromHttp = parseProxyValue(rawHttp);
	const fromHttps = parseProxyValue(rawHttps);
	// An unset HTTPS_PROXY falls back to HTTP_PROXY (the same rule the common HTTP clients apply).
	const https = rawHttps === "" ? fromHttp.endpoint : fromHttps.endpoint;
	const unsupported = fromHttp.unsupported ?? fromHttps.unsupported;
	if (fromHttp.endpoint || https) {
		return {
			source: "environment",
			...(fromHttp.endpoint ? { http: fromHttp.endpoint } : {}),
			...(https ? { https } : {}),
			bypass: withBuiltin(listed([pick(env, "no_proxy", "NO_PROXY")], "environment", true)),
			...(unsupported ? { unsupported } : {}),
		};
	}
	// An explicit unsupported environment proxy (for example HTTPS_PROXY=socks5://...) wins over the system proxy
	// instead of silently routing through a different system proxy.
	if (unsupported) return { source: "none", bypass: withBuiltin([]), unsupported };

	if (system) {
		const http = parseProxyValue(system.http).endpoint;
		const systemHttps = parseProxyValue(system.https).endpoint;
		if (http || systemHttps) {
			return {
				source: "system",
				...(http ? { http } : {}),
				...(systemHttps ? { https: systemHttps } : {}),
				bypass: withBuiltin(listed(system.bypass, "system", true)),
			};
		}
		return {
			source: "none",
			bypass: withBuiltin([]),
			...(system.unsupported ? { unsupported: system.unsupported } : {}),
		};
	}
	return { source: "none", bypass: withBuiltin([]) };
}

/** First non-empty value among the given variable names; `""` when none is set. */
function pick(env: ResolveProxyInput["env"], ...names: string[]): string {
	for (const name of names) {
		const value = env[name]?.trim();
		if (value) return value;
	}
	return "";
}

/** Reads a proxy address as environments and operating systems write it: with or without scheme, maybe with userinfo. */
function parseProxyValue(value: string | undefined): { endpoint?: ProxyEndpoint; unsupported?: UnsupportedProxyKind } {
	const text = value?.trim() ?? "";
	if (text === "") return {};
	let url: URL;
	try {
		url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
	} catch {
		return {};
	}
	if (url.protocol.startsWith("socks")) return { unsupported: "socks" };
	if ((url.protocol !== "http:" && url.protocol !== "https:") || url.hostname === "") return {};
	if (url.username === "" && url.password === "") return { endpoint: { url: url.origin } };
	return { endpoint: { url: url.origin, auth: { username: decode(url.username), password: decode(url.password) } } };
}

function decode(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

/** Entries are parsed leniently from environment and system lists, and from saved lists (validated when saved). */
function listed(entries: readonly string[], origin: BypassOrigin, allowLocal: boolean): PlanBypass[] {
	const parsed = parseBypassList(entries, { allowLocal }).entries;
	// Saved lists were validated against the limits; what the environment or the system supplies is bounded here, so the
	// status that shows it stays small whatever those variables contain.
	const kept =
		origin === "saved"
			? parsed
			: parsed
					.filter(({ entry }) => entry.length <= NETWORK_PROXY_LIMITS.bypassEntryChars)
					.slice(0, NETWORK_PROXY_LIMITS.ambientBypassEntries);
	return kept.map(({ entry, rule }) => ({ entry, origin, rule }));
}

function withBuiltin(rest: readonly PlanBypass[]): PlanBypass[] {
	const seen = new Set<string>();
	const merged: PlanBypass[] = [];
	for (const item of [...builtinBypass().map((b) => ({ ...b, origin: "builtin" as const })), ...rest]) {
		if (seen.has(item.entry)) continue;
		seen.add(item.entry);
		merged.push(item);
	}
	return merged;
}

/** Decides how to reach `target` under `plan`. Anything that is not http(s) never uses a proxy. */
export function routeFor(target: URL | string, plan: ProxyPlan): RouteDecision {
	let url: URL;
	try {
		url = typeof target === "string" ? new URL(target) : target;
	} catch {
		return { route: "direct", reason: "not-http" };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return { route: "direct", reason: "not-http" };
	const endpoint = url.protocol === "https:" ? plan.https : plan.http;
	if (!endpoint) return { route: "direct", reason: "no-proxy" };

	const host = url.hostname.length > 1 && url.hostname.endsWith(".") ? url.hostname.slice(0, -1) : url.hostname;
	const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
	for (const item of plan.bypass) {
		if (bypassMatches(item.rule, host, port)) return { route: "direct", reason: "bypass" };
	}
	return { route: "proxy", endpoint };
}

/** The part of the status that comes from the plan; it never contains credentials. */
export function describePlan(
	plan: ProxyPlan,
): Pick<NetworkProxyEffective, "route" | "source" | "proxyUrl" | "httpProxyUrl" | "bypass" | "unsupported"> {
	const primary = plan.https ?? plan.http;
	return {
		route: primary ? "proxy" : "direct",
		source: plan.source,
		...(primary ? { proxyUrl: primary.url } : {}),
		...(plan.http && plan.https && plan.http.url !== plan.https.url ? { httpProxyUrl: plan.http.url } : {}),
		bypass: plan.bypass.map(({ entry, origin }) => ({ entry, origin })),
		...(plan.unsupported ? { unsupported: plan.unsupported } : {}),
	};
}

/** Field-by-field comparison, so a poll that finds nothing new does not rebuild the dispatcher. */
export function samePlan(a: ProxyPlan, b: ProxyPlan): boolean {
	return (
		a.source === b.source &&
		a.unsupported === b.unsupported &&
		sameEndpoint(a.http, b.http) &&
		sameEndpoint(a.https, b.https) &&
		a.bypass.length === b.bypass.length &&
		a.bypass.every((item, i) => item.entry === b.bypass[i]?.entry && item.origin === b.bypass[i]?.origin)
	);
}

/** Same address and same credentials. */
export function sameEndpoint(a: ProxyEndpoint | undefined, b: ProxyEndpoint | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.url === b.url && a.auth?.username === b.auth?.username && a.auth?.password === b.auth?.password;
}
