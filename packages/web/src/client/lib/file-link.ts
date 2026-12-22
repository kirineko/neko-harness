import { createContext } from "react";

/** A workspace file or folder a Markdown link points at; `path` is relative to the workspace root ("" for the root). */
export type FileLinkTarget = { path: string; directory: boolean };

/** Opens a local link of rendered Markdown; absent where there is no workspace to open it in. */
export const FileLinkContext = createContext<((href: string) => void) | null>(null);

// The schemes DOMPurify keeps: the browser or the desktop shell handles them.
const EXTERNAL = /^(?:(?:https?|ftps?|mailto|tel|callto|sms|cid|xmpp|matrix):|\/\/|#)/i;

// Two or more characters before the colon; a single letter is a Windows drive.
const SCHEME = /^[a-z][a-z0-9+.-]+:/i;
const DRIVE = /^[a-z]:\//i;
const LINE_SUFFIX = /:\d+(:\d+)?$/;

// `app.ts:12` reads as the scheme `app.ts:`.
const BARE_FILE_WITH_LINE = /^[^/\\?#:]+:\d+(:\d+)?$/;

/**
 * DOMPurify drops the href of anything that looks like an unknown scheme, so local links are spelled as paths first:
 * a file name with a line number, a Windows drive and a host-less `file:` URL.
 */
export function sanitizableHref(href: string): string {
	if (EXTERNAL.test(href)) return href;
	if (/^file:/i.test(href)) {
		try {
			const url = new URL(href);
			// A path starting with `//` would be read as a link to that host; left as `file:`, its href is dropped.
			return url.host === "" && !url.pathname.startsWith("//") ? `${url.pathname}${url.hash}` : href;
		} catch {
			return href;
		}
	}
	if (/^[a-z]:[\\/]/i.test(href)) return `/${href}`;
	return BARE_FILE_WITH_LINE.test(href) ? `./${href}` : href;
}

export function isLocalFileHref(href: string): boolean {
	if (EXTERNAL.test(href)) return false;
	const path = href.replace(/#.*$/, "").replace(LINE_SUFFIX, "");
	return path !== "" && !SCHEME.test(path);
}

export const decodedHref = (href: string): string => {
	try {
		return decodeURIComponent(href);
	} catch {
		return href;
	}
};

function normalized(path: string): string | undefined {
	const parts: string[] = [];
	for (const part of path.split("/")) {
		if (part === "" || part === ".") continue;
		if (part !== "..") parts.push(part);
		else if (parts.pop() === undefined) return undefined;
	}
	return parts.join("/");
}

/**
 * Where a local link points inside the workspace, or undefined when it is elsewhere. Line suffixes are dropped.
 * Relative links need `relative`: they only mean something in the workspace of the agent that wrote them.
 */
export function fileLinkTarget(
	href: string,
	root: string | undefined,
	{ relative = true }: { relative?: boolean } = {},
): FileLinkTarget | undefined {
	let path = decodedHref(href.replace(/#.*$/, "").replace(LINE_SUFFIX, "")).replaceAll("\\", "/");
	if (/^\/[a-z]:\//i.test(path)) path = path.slice(1);
	const directory = path.endsWith("/") || path === ".";
	if (path.startsWith("/") || DRIVE.test(path)) {
		if (!root) return undefined;
		const base = root.replaceAll("\\", "/").replace(/\/+$/, "");
		// Windows paths compare without case.
		const fold = (value: string) => (DRIVE.test(base) ? value.toLowerCase() : value);
		if (fold(path) !== fold(base) && !fold(path).startsWith(`${fold(base)}/`)) return undefined;
		path = path.slice(base.length);
	} else if (!relative || path === "~" || path.startsWith("~/")) return undefined;
	const inside = normalized(path);
	return inside === undefined ? undefined : { path: inside, directory: directory || inside === "" };
}
