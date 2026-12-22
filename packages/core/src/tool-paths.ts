// The file Pi's read, write and edit touch for a model's path. Mirrors pi-durable's tools/path-utils and
// NodeExecutionEnv's path placement, which the package does not export: approvals must judge the same file.
import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type ToolPathAccess = "read" | "write";

export type ToolPath = { readonly spelling: string; readonly absolutePath: string };

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const NARROW_NO_BREAK_SPACE = "\u202F";

/** `read` and `edit` take the first spelling that exists; `write` takes the path as written. */
export async function resolveToolPath(cwd: string, path: string, access: ToolPathAccess): Promise<ToolPath> {
	const written = { spelling: path, absolutePath: place(cwd, path) };
	if (access === "write") return written;
	const others = spellings(path).slice(1);
	if (others.length === 0 || (await exists(written.absolutePath)) !== false) return written;
	const tried = new Set([written.absolutePath]);
	for (const spelling of others) {
		const absolutePath = place(cwd, spelling);
		if (tried.has(absolutePath)) continue;
		tried.add(absolutePath);
		const found = await exists(absolutePath);
		if (found) return { spelling, absolutePath };
		// The tool fails on a spelling it cannot look up, so nothing past it is reachable.
		if (found === undefined) break;
	}
	return written;
}

function place(cwd: string, path: string) {
	let expanded = path;
	if (expanded === "~") {
		expanded = homedir();
	} else if (expanded.startsWith("~/") || (process.platform === "win32" && expanded.startsWith("~\\"))) {
		expanded = join(homedir(), expanded.slice(2));
	} else if (expanded.startsWith("file://")) {
		try {
			expanded = fileURLToPath(expanded);
		} catch {
			// A malformed URL stays an ordinary path, as the environment keeps it.
		}
	}
	return isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);
}

async function exists(path: string): Promise<boolean | undefined> {
	try {
		await lstat(path);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? false : undefined;
	}
}

function spellings(path: string): string[] {
	const urls = path.startsWith("file://") ? urlForms(path) : undefined;
	return [...new Set(urls === undefined ? forms(path) : [path, ...urls])];
}

function urlForms(href: string): string[] | undefined {
	let url: URL;
	let names: string[][];
	try {
		url = new URL(href);
		names = url.pathname.split("/").map((name) => forms(decodeURIComponent(name)));
	} catch {
		return undefined;
	}
	const changed: string[] = [];
	for (let form = 1; form < names[0]!.length; form++) {
		if (names.every((name) => name[form] === name[0])) continue;
		const varied = new URL(url);
		varied.pathname = names.map((name) => encodeURIComponent(name[form]!).replace(/%3A/gi, ":")).join("/");
		changed.push(varied.href);
	}
	return changed;
}

function forms(path: string): string[] {
	return [...variants(path), ...variants(path.replace(UNICODE_SPACES, " "))];
}

function variants(path: string): string[] {
	const decomposed = path.normalize("NFD");
	return [
		path,
		path.replace(/ (AM|PM)\./gi, `${NARROW_NO_BREAK_SPACE}$1.`),
		decomposed,
		path.replace(/'/g, "\u2019"),
		decomposed.replace(/'/g, "\u2019"),
	];
}
