/**
 * Reads the operating system's static HTTP / HTTPS proxy: macOS through `scutil --proxy`, Windows through the
 * Internet Settings registry key. Other platforms have no system proxy. The parsers are pure; the reader never
 * throws, because "could not read" and "no proxy" must both end in a direct connection.
 */

import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";
import type { SystemProxyInfo } from "./network-proxy-plan.ts";

/** Runs a program and returns its standard output; rejects on failure or timeout. */
export type ExecText = (file: string, args: readonly string[], timeoutMs: number) => Promise<string>;

export type ReadSystemProxyOptions = {
	readonly platform?: NodeJS.Platform;
	readonly exec?: ExecText;
	readonly env?: Readonly<Record<string, string | undefined>>;
	readonly timeoutMs?: number;
};

const READ_TIMEOUT_MS = 3000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const execFileAsync = promisify(execFile);

const runProgram: ExecText = async (file, args, timeoutMs) => {
	const { stdout } = await execFileAsync(file, [...args], {
		timeout: timeoutMs,
		maxBuffer: MAX_OUTPUT_BYTES,
		windowsHide: true,
		encoding: "utf8",
	});
	return stdout;
};

/** The system proxy, or `null` when the platform has none or it could not be read. */
export async function readSystemProxy(options: ReadSystemProxyOptions = {}): Promise<SystemProxyInfo | null> {
	const platform = options.platform ?? process.platform;
	const exec = options.exec ?? runProgram;
	const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;
	try {
		if (platform === "darwin") return parseScutilProxy(await exec("/usr/sbin/scutil", ["--proxy"], timeoutMs));
		if (platform === "win32") {
			const root = options.env?.SystemRoot ?? process.env.SystemRoot ?? "C:\\Windows";
			const reg = win32.join(root, "System32", "reg.exe");
			const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
			return parseWindowsProxy(await exec(reg, ["query", key], timeoutMs));
		}
	} catch {
		return null;
	}
	return null;
}

// ---- macOS ----

/** Parses `scutil --proxy`: top-level `Key : value` lines plus the top-level `ExceptionsList` array. */
export function parseScutilProxy(output: string): SystemProxyInfo {
	const values = new Map<string, string>();
	const exceptions: string[] = [];
	let depth = 0;
	let inExceptions = false;
	for (const line of output.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed === "}") {
			if (inExceptions && depth === 2) inExceptions = false;
			depth = Math.max(0, depth - 1);
			continue;
		}
		if (inExceptions && depth === 2) {
			const item = /^\s+\d+\s*:\s*(.*)$/.exec(line);
			if (item) {
				exceptions.push((item[1] ?? "").trim());
				continue;
			}
		}
		if (depth === 1) {
			const entry = /^\s+(\w+)\s*:\s*(.*)$/.exec(line);
			if (entry) {
				const [, key = "", value = ""] = entry;
				const trimmedValue = value.trim();
				if (key === "ExceptionsList" && trimmedValue.endsWith("{")) {
					inExceptions = true;
					depth++;
					continue;
				}
				if (!trimmedValue.endsWith("{")) values.set(key, trimmedValue);
			}
		}
		if (trimmed.endsWith("{")) depth++;
	}

	const http = scutilProxy(values, "HTTP", 80);
	const https = scutilProxy(values, "HTTPS", 443);
	const bypass = [...exceptions, ...(values.get("ExcludeSimpleHostnames") === "1" ? ["<local>"] : [])];
	if (http || https) return { ...(http ? { http } : {}), ...(https ? { https } : {}), bypass };
	if (values.get("ProxyAutoConfigEnable") === "1" || values.get("ProxyAutoDiscoveryEnable") === "1")
		return { bypass, unsupported: "pac" };
	if (values.get("SOCKSEnable") === "1") return { bypass, unsupported: "socks" };
	return { bypass };
}

function scutilProxy(
	values: ReadonlyMap<string, string>,
	prefix: "HTTP" | "HTTPS",
	defaultPort: number,
): string | undefined {
	if (values.get(`${prefix}Enable`) !== "1") return undefined;
	const host = values.get(`${prefix}Proxy`);
	if (!host) return undefined;
	const port = Number(values.get(`${prefix}Port`));
	return proxyUrl(host, Number.isInteger(port) && port > 0 && port <= 65535 ? port : defaultPort);
}

function proxyUrl(host: string, port: number): string {
	return `http://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}:${port}`;
}

// ---- Windows ----

/** Parses `reg query "HKCU\...\Internet Settings"`. */
export function parseWindowsProxy(output: string): SystemProxyInfo {
	const values = new Map<string, string>();
	for (const line of output.split(/\r?\n/)) {
		const entry = /^\s+(\S+)\s+REG_\w+\s+(.*)$/.exec(line);
		if (entry) values.set((entry[1] ?? "").toLowerCase(), (entry[2] ?? "").trim());
	}

	const bypass = (values.get("proxyoverride") ?? "").split(";").flatMap((item) => windowsBypassEntry(item.trim()));
	const enabled = Number(values.get("proxyenable") ?? "0") === 1;
	const server = values.get("proxyserver") ?? "";
	if (enabled && server !== "") {
		const parsed = parseWindowsServers(server);
		if (parsed.http || parsed.https) {
			return {
				...(parsed.http ? { http: parsed.http } : {}),
				...(parsed.https ? { https: parsed.https } : {}),
				bypass,
			};
		}
		if (parsed.socks) return { bypass, unsupported: "socks" };
	}
	if ((values.get("autoconfigurl") ?? "") !== "") return { bypass, unsupported: "pac" };
	return { bypass };
}

/** `host:port` applies to every protocol; `http=a:1;https=b:2;socks=c:3` is per protocol. */
function parseWindowsServers(server: string): { http?: string; https?: string; socks?: boolean } {
	if (!server.includes("=")) {
		if (/^socks/i.test(server)) return { socks: true };
		const url = withScheme(server);
		return url ? { http: url, https: url } : {};
	}
	const result: { http?: string; https?: string; socks?: boolean } = {};
	for (const part of server.split(";")) {
		const at = part.indexOf("=");
		if (at === -1) continue;
		const protocol = part.slice(0, at).trim().toLowerCase();
		const value = part.slice(at + 1).trim();
		if (protocol === "http" || protocol === "https") {
			if (/^socks/i.test(value)) result.socks = true;
			else {
				const url = withScheme(value);
				if (url) result[protocol] = url;
			}
		} else if (protocol === "socks") result.socks = true;
	}
	return result;
}

function withScheme(value: string): string | undefined {
	if (value === "") return undefined;
	if (/^socks/i.test(value)) return undefined;
	return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`;
}

/** Windows writes IP prefixes as `10.*` or `192.168.*`; those become CIDR ranges. */
function windowsBypassEntry(entry: string): string[] {
	if (entry === "") return [];
	const prefix = /^(\d{1,3}(?:\.\d{1,3}){0,2})\.\*$/.exec(entry);
	if (!prefix) return [entry];
	const octets = (prefix[1] ?? "").split(".");
	const bits = octets.length * 8;
	while (octets.length < 4) octets.push("0");
	return [`${octets.join(".")}/${bits}`];
}
