/**
 * Network proxy modes, state shapes and the pure grammar (proxy URL, bypass list) shared by core, the gateway
 * contract and the frontends. Browser-safe: no Node imports, so keep it that way.
 */

/** `system`: environment variables, then the operating system's proxy. `direct`: never a proxy. `custom`: the saved one. */
export const NETWORK_PROXY_MODES = ["system", "direct", "custom"] as const;
export type NetworkProxyMode = (typeof NETWORK_PROXY_MODES)[number];

export const DEFAULT_NETWORK_PROXY_MODE: NetworkProxyMode = "system";

export const isNetworkProxyMode = (value: unknown): value is NetworkProxyMode =>
	typeof value === "string" && (NETWORK_PROXY_MODES as readonly string[]).includes(value);

/** Where the saved mode comes from: never saved, or saved by a user. */
export type NetworkProxyModeSource = "default" | "saved";

/** Where the proxy that is actually in use comes from. */
export type ProxySource = "environment" | "system" | "saved" | "none";

/** System proxy shapes neko cannot use; they are reported, never applied. */
export type UnsupportedProxyKind = "pac" | "socks";

/** Who contributed a bypass entry; built-in entries are read-only. */
export type BypassOrigin = "builtin" | "environment" | "system" | "saved";

/** Closed error classes shown for proxy-stage failures and connectivity tests. */
export const PROXY_ERROR_CODES = [
	"connection-refused",
	"timeout",
	"dns",
	"tls",
	"proxy-auth",
	"proxy-unreachable",
	"unknown",
] as const;
export type ProxyErrorCode = (typeof PROXY_ERROR_CODES)[number];

export const isProxyErrorCode = (value: unknown): value is ProxyErrorCode =>
	typeof value === "string" && (PROXY_ERROR_CODES as readonly string[]).includes(value);

export const NETWORK_PROXY_LIMITS = {
	/** Characters of the proxy address. */
	urlChars: 2048,
	/** Characters of the proxy account name. */
	usernameChars: 256,
	/** Characters of the proxy password. */
	passwordChars: 1024,
	/** Bypass entries a user may save. */
	bypassEntries: 200,
	/** Characters of one bypass entry. */
	bypassEntryChars: 255,
	/** Entries kept from a bypass list that the environment or the operating system supplies; the rest is ignored. */
	ambientBypassEntries: 1000,
} as const;

/** Targets that never go through a proxy, in any mode. */
export const BUILTIN_BYPASS: readonly string[] = ["localhost", "*.localhost", "127.0.0.0/8", "::1"];

// ---- state shapes (the gateway adds `revision`) ----

export type NetworkProxyCustomState = {
	readonly url: string;
	readonly username?: string;
	readonly hasPassword: boolean;
	readonly bypass: readonly string[];
};

export type NetworkProxyBypassItem = { readonly entry: string; readonly origin: BypassOrigin };

export type NetworkProxyEffective = {
	readonly route: "proxy" | "direct";
	readonly source: ProxySource;
	/** Address without credentials; HTTPS targets' proxy when both exist. */
	readonly proxyUrl?: string;
	/** Only when HTTP targets use a different proxy than `proxyUrl`. */
	readonly httpProxyUrl?: string;
	readonly bypass: readonly NetworkProxyBypassItem[];
	readonly unsupported?: UnsupportedProxyKind;
	readonly credentialsUnavailable?: boolean;
	/** Epoch milliseconds of the last environment / system proxy read. */
	readonly checkedAt: number;
};

export type NetworkProxyProblem = { readonly code: ProxyErrorCode; readonly host: string; readonly at: number };

export type NetworkProxyTestResult = {
	readonly host: string;
	readonly via: "proxy" | "direct";
	readonly ok: boolean;
	readonly status?: number;
	readonly ms: number;
	readonly error?: ProxyErrorCode;
};

export type NetworkProxyTestState = {
	readonly state: "idle" | "running" | "done";
	readonly at?: number;
	readonly results: readonly NetworkProxyTestResult[];
};

export type NetworkProxyState = {
	readonly mode: NetworkProxyMode;
	readonly modeSource: NetworkProxyModeSource;
	readonly custom: NetworkProxyCustomState | null;
	readonly effective: NetworkProxyEffective;
	readonly lastProxyError: NetworkProxyProblem | null;
	readonly test: NetworkProxyTestState;
};

/** What to do with the saved password: keep it, replace it, or remove it. */
export type NetworkProxyPassword =
	| { readonly kind: "keep" }
	| { readonly kind: "set"; readonly value: string }
	| { readonly kind: "clear" };

export type NetworkProxyCustomInput = {
	readonly url: string;
	readonly username?: string;
	readonly password: NetworkProxyPassword;
	readonly bypass: readonly string[];
};

/** `custom` may be omitted to keep the saved custom configuration untouched. */
export type NetworkProxyInput = { readonly mode: NetworkProxyMode; readonly custom?: NetworkProxyCustomInput };

// ---- proxy address ----

export type ProxyUrlProblem = "empty" | "invalid" | "protocol" | "credentials" | "path";

export type ParsedProxyUrl = {
	/** `http://host:port` without credentials, path or default port. */
	readonly url: string;
	readonly protocol: "http:" | "https:";
	readonly hostname: string;
	readonly port: number;
};

/** Validates a proxy address typed by a user: only `http(s)://host[:port]`, credentials go in their own fields. */
export function parseProxyUrl(
	value: string,
): { ok: true; value: ParsedProxyUrl } | { ok: false; problem: ProxyUrlProblem } {
	const text = value.trim();
	if (text === "") return { ok: false, problem: "empty" };
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return { ok: false, problem: "invalid" };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, problem: "protocol" };
	if (url.hostname === "") return { ok: false, problem: "invalid" };
	if (url.username !== "" || url.password !== "") return { ok: false, problem: "credentials" };
	if ((url.pathname !== "/" && url.pathname !== "") || url.search !== "" || url.hash !== "")
		return { ok: false, problem: "path" };
	const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
	if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, problem: "invalid" };
	return { ok: true, value: { url: url.origin, protocol: url.protocol, hostname: url.hostname, port } };
}

/** The address without credentials, path or query; `undefined` when it is not a proxy address. */
export function maskProxyUrl(value: string): string | undefined {
	try {
		const url = new URL(value);
		if (url.hostname === "") return undefined;
		return url.origin === "null" ? undefined : url.origin;
	} catch {
		return undefined;
	}
}

// ---- bypass list ----

/** One parsed bypass entry. `port` restricts the rule to that destination port. */
export type BypassRule =
	| { readonly kind: "all"; readonly port?: number }
	| { readonly kind: "host"; readonly host: string; readonly subdomainsOnly: boolean; readonly port?: number }
	| { readonly kind: "ip"; readonly ip: string; readonly port?: number }
	| { readonly kind: "cidr"; readonly network: number; readonly mask: number; readonly port?: number }
	/** Windows `<local>`: names without a dot. */
	| { readonly kind: "local" };

export type ParsedBypassEntry = { readonly entry: string; readonly rule: BypassRule };

export type ParsedBypassList = {
	readonly entries: readonly ParsedBypassEntry[];
	/** Entries that could not be understood, as typed. */
	readonly invalid: readonly string[];
};

const BYPASS_SEPARATOR = /[\s,]+/;
const HOST_CHARS = /^[a-z0-9_.-]+$/;

function parseIpv4(text: string, strictOctets: boolean): number | undefined {
	const parts = text.split(".");
	if (parts.length === 0 || parts.length > 4 || (strictOctets && parts.length !== 4)) return undefined;
	let value = 0;
	for (let i = 0; i < 4; i++) {
		const part = parts[i] ?? "0";
		if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return undefined;
		value = value * 256 + Number(part);
	}
	return value;
}

function splitPort(text: string): { host: string; port?: number } | undefined {
	let host = text;
	let portText: string | undefined;
	const bracketed = /^(\[.+\]):(\d+)$/.exec(text);
	if (bracketed) {
		host = bracketed[1] ?? "";
		portText = bracketed[2];
	} else if (!text.startsWith("[") && text.indexOf(":") !== -1 && text.indexOf(":") === text.lastIndexOf(":")) {
		const at = text.indexOf(":");
		host = text.slice(0, at);
		portText = text.slice(at + 1);
		if (!/^\d+$/.test(portText)) return undefined;
	}
	if (portText === undefined) return { host };
	const port = Number(portText);
	if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined;
	return { host, port };
}

/** Canonical form of a host as `URL` prints it (IPv6 stays in brackets), or `undefined` when it is not a host. */
function canonicalHost(raw: string): string | undefined {
	if (raw === "" || /[\s/?#@\\]/.test(raw)) return undefined;
	const wrapped = raw.includes(":") && !raw.startsWith("[") ? `[${raw}]` : raw;
	let hostname: string;
	try {
		hostname = new URL(`http://${wrapped}`).hostname;
	} catch {
		return undefined;
	}
	if (hostname.startsWith("[")) return hostname;
	if (hostname.length > 1 && hostname.endsWith(".")) hostname = hostname.slice(0, -1);
	if (!HOST_CHARS.test(hostname) || hostname.startsWith(".") || hostname.includes("..")) return undefined;
	return hostname;
}

/** Parses one bypass entry; `allowLocal` accepts Windows' `<local>` (system-provided lists only). */
export function parseBypassEntry(entry: string, options: { allowLocal?: boolean } = {}): BypassRule | undefined {
	const text = entry.trim().toLowerCase();
	if (text === "") return undefined;
	if (text === "<local>") return options.allowLocal ? { kind: "local" } : undefined;

	const cidr = /^([\d.]+)\/(\d{1,2})$/.exec(text);
	if (cidr) {
		const prefix = Number(cidr[2]);
		const base = parseIpv4(cidr[1] ?? "", false);
		if (base === undefined || prefix > 32) return undefined;
		const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
		return { kind: "cidr", network: (base & mask) >>> 0, mask };
	}

	const split = splitPort(text);
	if (!split) return undefined;
	const portPart = split.port === undefined ? {} : { port: split.port };
	if (split.host === "*") return { kind: "all", ...portPart };

	const subdomainsOnly = split.host.startsWith("*.");
	const leadingDot = split.host.startsWith(".");
	const hostText = subdomainsOnly ? split.host.slice(2) : leadingDot ? split.host.slice(1) : split.host;
	const host = canonicalHost(hostText);
	if (host === undefined) return undefined;
	if (host.startsWith("[") || parseIpv4(host, true) !== undefined) {
		return subdomainsOnly || leadingDot ? undefined : { kind: "ip", ip: host, ...portPart };
	}
	return { kind: "host", host, subdomainsOnly, ...portPart };
}

/** Parses a comma / whitespace / newline separated bypass list; invalid entries are reported, never thrown. */
export function parseBypassList(
	input: string | readonly string[],
	options: { allowLocal?: boolean } = {},
): ParsedBypassList {
	const tokens = (typeof input === "string" ? [input] : input).flatMap((part) => part.split(BYPASS_SEPARATOR));
	const entries: ParsedBypassEntry[] = [];
	const invalid: string[] = [];
	const seen = new Set<string>();
	for (const token of tokens) {
		if (token === "") continue;
		const key = token.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		const rule = parseBypassEntry(token, options);
		if (rule) entries.push({ entry: key, rule });
		else invalid.push(token);
	}
	return { entries, invalid };
}

/** Whether `rule` matches a destination. `host` is a URL hostname (lower case, IPv6 in brackets). */
export function bypassMatches(rule: BypassRule, host: string, port: number): boolean {
	if (rule.kind === "local") return !host.includes(".") && !host.startsWith("[");
	if (rule.port !== undefined && rule.port !== port) return false;
	switch (rule.kind) {
		case "all":
			return true;
		case "ip":
			return host === rule.ip;
		case "cidr": {
			const address = parseIpv4(host, true);
			return address !== undefined && (address & rule.mask) >>> 0 === rule.network;
		}
		case "host":
			return (!rule.subdomainsOnly && host === rule.host) || host.endsWith(`.${rule.host}`);
	}
}

const BUILTIN_RULES: readonly ParsedBypassEntry[] = parseBypassList(BUILTIN_BYPASS).entries;

/** Built-in entries with their parsed rules; every plan includes them. */
export const builtinBypass = (): readonly ParsedBypassEntry[] => BUILTIN_RULES;

// ---- user input validation ----

export type NetworkProxyInputProblem =
	| { readonly code: "url"; readonly detail: ProxyUrlProblem }
	| { readonly code: "username" }
	| { readonly code: "password" }
	| { readonly code: "bypass"; readonly detail: string }
	| { readonly code: "bypass-count" }
	| { readonly code: "custom-required" };

export type ValidatedCustomInput = {
	readonly url: ParsedProxyUrl;
	readonly username: string | undefined;
	readonly bypass: readonly string[];
};

function hasControlCharacter(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

/** Validates what a user typed into the custom form (everything except the password variant's persistence). */
export function validateCustomInput(
	custom: NetworkProxyCustomInput,
): { ok: true; value: ValidatedCustomInput } | { ok: false; problem: NetworkProxyInputProblem } {
	if (custom.url.length > NETWORK_PROXY_LIMITS.urlChars)
		return { ok: false, problem: { code: "url", detail: "invalid" } };
	const url = parseProxyUrl(custom.url);
	if (!url.ok) return { ok: false, problem: { code: "url", detail: url.problem } };

	const username = custom.username?.trim() ? custom.username.trim() : undefined;
	// RFC 7617: the user id cannot contain a colon; control characters would corrupt the header.
	if (
		username !== undefined &&
		(username.length > NETWORK_PROXY_LIMITS.usernameChars || username.includes(":") || hasControlCharacter(username))
	) {
		return { ok: false, problem: { code: "username" } };
	}
	if (custom.password.kind === "set") {
		const value = custom.password.value;
		if (value === "" || value.length > NETWORK_PROXY_LIMITS.passwordChars || hasControlCharacter(value)) {
			return { ok: false, problem: { code: "password" } };
		}
		if (username === undefined) return { ok: false, problem: { code: "username" } };
	}

	const tooLong = custom.bypass.find((item) => item.length > NETWORK_PROXY_LIMITS.bypassEntryChars);
	if (tooLong !== undefined) return { ok: false, problem: { code: "bypass", detail: tooLong.slice(0, 40) } };
	const parsed = parseBypassList(custom.bypass);
	const firstInvalid = parsed.invalid[0];
	if (firstInvalid !== undefined) return { ok: false, problem: { code: "bypass", detail: firstInvalid } };
	if (parsed.entries.length > NETWORK_PROXY_LIMITS.bypassEntries)
		return { ok: false, problem: { code: "bypass-count" } };

	return { ok: true, value: { url: url.value, username, bypass: parsed.entries.map((item) => item.entry) } };
}

function urlProblemMessage(problem: ProxyUrlProblem): string {
	switch (problem) {
		case "empty":
			return "The proxy address is required.";
		case "protocol":
			return "The proxy address must start with http:// or https://. SOCKS proxies are not supported.";
		case "credentials":
			return "Enter the account and password in their own fields, not in the proxy address.";
		case "path":
			return "The proxy address must not contain a path, query or fragment.";
		case "invalid":
			return "The proxy address is not valid. Use http://host:port.";
	}
}

/** English error text for an input problem; it never contains the password. */
export function networkProxyProblemMessage(problem: NetworkProxyInputProblem): string {
	switch (problem.code) {
		case "url":
			return urlProblemMessage(problem.detail);
		case "username":
			return "The account name is invalid (no colon or control characters; required when a password is set).";
		case "password":
			return "The password is invalid (not empty, no control characters).";
		case "bypass":
			return `Cannot understand the bypass entry "${problem.detail}".`;
		case "bypass-count":
			return `At most ${NETWORK_PROXY_LIMITS.bypassEntries} bypass entries are allowed.`;
		case "custom-required":
			return "Custom mode needs a proxy address.";
	}
}
