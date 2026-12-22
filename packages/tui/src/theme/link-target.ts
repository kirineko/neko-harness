import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WEB = /^(https?|mailto):/i;
// Agents link files with a line suffix (`a.ts:12`, `a.ts#L12`) that terminals cannot open.
const LINE_SUFFIX = /(:\d+(:\d+)?|#L\d+(-L?\d+)?)$/;
// One letter before the colon is a Windows drive, not a scheme.
const SCHEME = /^[a-z][a-z0-9+.-]+:/i;
// Merely testing a UNC path on Windows contacts the named host, so these never reach the file system.
const NETWORK = /^[\\/]{2}/;

/**
 * The URL a terminal may open for a Markdown link: web and mail links as written, local files only when they exist.
 * Relative paths need `cwd`, the workspace of the conversation that wrote them.
 */
export function resolveLinkUrl(href: string, cwd: string | undefined): string | undefined {
	if (WEB.test(href)) return href;
	if (/^file:/i.test(href)) {
		const path = filePathOf(href.replace(LINE_SUFFIX, ""));
		return path === undefined ? undefined : existingUrl(path, cwd);
	}
	const path = href.replace(LINE_SUFFIX, "");
	if (path === "" || SCHEME.test(path)) return undefined;
	return existingUrl(path, cwd) ?? existingUrl(percentDecoded(path), cwd);
}

function filePathOf(href: string): string | undefined {
	try {
		const url = new URL(href);
		return url.host === "" ? fileURLToPath(url) : undefined;
	} catch {
		return undefined;
	}
}

function existingUrl(path: string, cwd: string | undefined): string | undefined {
	if (NETWORK.test(path)) return undefined;
	const expanded = path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
	if (!cwd && !isAbsolute(expanded)) return undefined;
	const absolute = resolve(cwd || "/", expanded);
	if (NETWORK.test(absolute) || !existsSync(absolute)) return undefined;
	return pathToFileURL(absolute).href;
}

function percentDecoded(path: string): string {
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
}
