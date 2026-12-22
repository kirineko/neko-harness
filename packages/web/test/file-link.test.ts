import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

const dom = new JSDOM("<!doctype html>");

// DOMPurify binds the global window on import.
Object.assign(globalThis, { window: dom.window, document: dom.window.document });

const { renderMarkdownHtml } = await import("../src/client/lib/markdown-html.ts");
const { fileLinkTarget, isLocalFileHref } = await import("../src/client/lib/file-link.ts");

const hrefOf = (destination: string) => {
	const host = dom.window.document.createElement("div");
	host.innerHTML = renderMarkdownHtml(`[x](${destination})`);
	return host.querySelector("a")?.getAttribute("href") ?? null;
};

const target = (destination: string, root = "/w", options?: { relative?: boolean }) => {
	const href = hrefOf(destination);
	return href !== null && isLocalFileHref(href) ? fileLinkTarget(href, root, options) : "not local";
};

const file = (path: string) => ({ path, directory: false });

it("maps local links that survive sanitization to workspace paths", () => {
	expect(target("src/app.ts:2")).toEqual(file("src/app.ts"));
	expect(target("app.ts:12:4")).toEqual(file("app.ts"));
	expect(target("./src/app.ts#L3")).toEqual(file("src/app.ts"));
	expect(target("my%20dir/notes.md")).toEqual(file("my dir/notes.md"));
	expect(target("<my dir/笔记.md>")).toEqual(file("my dir/笔记.md"));
	expect(target("/w/src/app.ts:2")).toEqual(file("src/app.ts"));
	expect(target("file:///w/src/app.ts#L3")).toEqual(file("src/app.ts"));
	expect(target("src/")).toEqual({ path: "src", directory: true });
	expect(target("/w")).toEqual({ path: "", directory: true });
	expect(target("C:\\Repo\\src\\a.ts:1", "c:\\repo")).toEqual(file("src/a.ts"));
});

it("refuses paths outside the workspace", () => {
	expect(target("/etc/hosts")).toBeUndefined();
	expect(target("/workspace-2/a.ts")).toBeUndefined();
	expect(target("../secret.txt")).toBeUndefined();
	expect(target("src/../../secret.txt")).toBeUndefined();
	expect(target("~/notes.md")).toBeUndefined();
});

it("resolves only absolute paths when relative links belong to another workspace", () => {
	expect(target("src/app.ts", "/w", { relative: false })).toBeUndefined();
	expect(target("/w/src/app.ts", "/w", { relative: false })).toEqual(file("src/app.ts"));
});

it("leaves external links and anchors alone and keeps unsafe ones without href", () => {
	for (const href of ["https://example.com/a:1", "mailto:a@example.com", "#part"]) {
		expect(hrefOf(href)).toBe(href);
		expect(isLocalFileHref(href)).toBe(false);
	}
	expect(hrefOf("javascript:alert(1)")).toBeNull();
	for (const href of [
		"file://server/share/a.ts",
		"file:////server/share/a.ts",
		"file://///server/a.ts",
		"file:///.//server/a.ts",
		"file:///\\\\server/a.ts",
	]) {
		expect(hrefOf(href), href).toBeNull();
	}
});
