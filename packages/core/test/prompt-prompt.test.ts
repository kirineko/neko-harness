import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { PromptInput } from "@earendil-works/pi-durable";
import { afterEach, expect, it } from "vitest";
import { removeDirSync } from "../../../test/temp-dir.ts";
import { createNekoPrompt } from "../src/prompt/prompt.ts";
import { createResourceLoader } from "../src/prompt/resources.ts";

const dirs: string[] = [];

function directory() {
	const d = realpathSync(mkdtempSync(join(tmpdir(), "neko-prompt-")));
	dirs.push(d);
	return d;
}

afterEach(() => {
	for (const d of dirs.splice(0)) removeDirSync(d);
});

const input = (cwd: string, tools: string[], callable: string[] = tools): PromptInput =>
	({
		agent: { cwd, tools: tools.map((name) => ({ name })), callable: callable.map((name) => ({ name })) },
		read: { snapshot: async () => ({ role: null, parentId: null }) },
	}) as unknown as PromptInput;

const renderAll = async (home: string, cwd: string, tools: string[], callable: string[] = tools) => {
	const load = createResourceLoader(home, undefined, { builtinDir: null });
	const extension = createNekoPrompt((_id, workspace) => load(workspace));
	const out: Record<string, string | undefined> = {};
	const shared = input(cwd, tools, callable);
	for (const s of extension.sections ?? []) out[s.key] = await s.render(shared, BACKGROUND_CONTEXT);
	return { keys: (extension.sections ?? []).map((s) => s.key), out };
};

it("renders five ordered sections, untagged preamble, tagged rest", async () => {
	const home = directory();
	const workspace = directory();
	const { keys, out } = await renderAll(home, workspace, ["read", "bash"]);
	expect(keys).toEqual(["preamble", "rules", "project_context", "skills", "cwd"]);
	expect(out.preamble).not.toContain("<preamble>");
	expect(out.rules).toMatch(/^<rules>\n/);
	expect(out.project_context).toBeUndefined();
	expect(out.skills).toBeUndefined();
	expect(out.cwd).toBe(`<cwd>\n${workspace.replaceAll("\\", "/")}\n</cwd>`);
});

it("renders project_context and skills when resources exist", async () => {
	const home = directory();
	const workspace = directory();
	mkdirSync(join(home, ".agents"), { recursive: true });
	writeFileSync(join(home, ".agents", "AGENTS.md"), "user rules");
	writeFileSync(join(workspace, "AGENTS.md"), "project rules");
	const skillDir = join(workspace, ".agents", "skills", "pdf");
	mkdirSync(skillDir, { recursive: true });
	writeFileSync(join(skillDir, "SKILL.md"), "---\ndescription: Read PDFs\n---\nbody");

	const { out } = await renderAll(home, workspace, ["read"]);
	expect(out.project_context).toContain(`<project_instructions path="${join(home, ".agents", "AGENTS.md")}">`);
	expect(out.project_context).toContain("user rules");
	expect(out.project_context).toContain("project rules");
	expect(out.skills).toContain("<available_skills>");
	expect(out.skills).toContain("<name>pdf</name>");
});

it("escapes instruction paths embedded in XML attributes", async () => {
	const extension = createNekoPrompt(async () => ({
		contextFiles: [{ path: '/project/"quoted"/AGENTS.md', content: "rules" }],
		skills: [],
	}));
	const shared = input("/project", ["read"]);
	const output = await Promise.all((extension.sections ?? []).map((s) => s.render(shared, BACKGROUND_CONTEXT)));
	expect(output.join("\n")).toContain('path="/project/&quot;quoted&quot;/AGENTS.md"');
});

it("adds todo and ask_user rules only for the tools that are enabled, keeping the five sections", async () => {
	const home = directory();
	const workspace = directory();
	const both = await renderAll(home, workspace, ["read", "todo", "ask_user"]);
	expect(both.keys).toEqual(["preamble", "rules", "project_context", "skills", "cwd"]);
	expect(both.out.rules).toContain('{action:"list"}');
	expect(both.out.rules).toContain('{action:"replace", items:[{id, text, status}]}');
	expect(both.out.rules).toContain("Do not create a list for simple questions");
	expect(both.out.rules).toContain("after the context was compacted");
	expect(both.out.rules).toContain(
		"ask_user {question, options?: [{id, label, description?, recommended?}], multiple?}",
	);
	expect(both.out.rules).toContain("A skip is not consent");
	expect(both.out.rules).toContain("do not poll");
	expect(both.out.rules).toContain("do not ask about things you can find out");
	expect(both.out.rules).toContain("Never ask for passwords, API keys or other secrets");
	expect(both.out.rules).toContain("never widens tool permissions");
	// The tool contract has no batch or form fields, so the rules must not invent them.
	expect(both.out.rules).not.toMatch(/\bquestions\s*:|JSON schema|\bbatch|\bform\b/i);
	const todoOnly = await renderAll(home, workspace, ["read", "todo"]);
	expect(todoOnly.out.rules).toContain("Use todo for multi-step work");
	expect(todoOnly.out.rules).not.toContain("ask_user");
	const none = await renderAll(home, workspace, ["read", "bash"]);
	expect(none.out.rules).not.toContain("todo");
	expect(none.out.rules).not.toContain("ask_user");
	expect(none.keys).toEqual(both.keys);
});

it("keeps the todo list body out of the system prompt", async () => {
	const home = directory();
	const workspace = directory();
	const { out } = await renderAll(home, workspace, ["read", "todo"]);
	expect(Object.values(out).join("\n")).not.toContain("revision");
});

it("adds the Git Bash rule on win32 only when bash or job is enabled, deterministically", async () => {
	const render = async (platform: NodeJS.Platform, tools: string[]) => {
		const extension = createNekoPrompt(async () => ({ contextFiles: [], skills: [] }), platform);
		const rules = (extension.sections ?? []).find((s) => s.key === "rules")!;
		return rules.render(input("/project", tools), BACKGROUND_CONTEXT);
	};
	const rule = "On Windows, commands run in Git Bash (not PowerShell, cmd or WSL)";
	const win = await render("win32", ["read", "bash", "job"]);
	expect(win).toContain(rule);
	expect(win?.split(rule).length).toBe(2);
	expect(await render("win32", ["read", "job"])).toContain(rule);
	expect(await render("darwin", ["read", "bash", "job"])).not.toContain(rule);
	expect(await render("linux", ["read", "bash", "job"])).not.toContain(rule);
	expect(await render("win32", ["read", "bash", "search_text"])).toContain(rule);
	expect(await render("win32", ["read", "edit"])).not.toContain(rule);
	expect(await render("win32", ["read", "bash"])).toBe(await render("win32", ["read", "bash"]));
});

const CODEMODE_RULE = "Use codemode to batch independent tool calls";

it("adds the codemode rule once, and keeps the rules of tools that only scripts can call", async () => {
	const home = directory();
	const workspace = directory();
	const only = await renderAll(
		home,
		workspace,
		["codemode", "todo", "ask_user"],
		["read", "edit", "bash", "todo", "ask_user"],
	);
	expect(only.out.rules?.split(CODEMODE_RULE)).toHaveLength(2);
	expect(only.out.rules).toContain("Use edit for precise changes");
	expect(only.out.rules).toContain("Use bash for file operations");
	expect(only.out.rules).toContain("Use read to examine files");
	const on = await renderAll(home, workspace, ["read", "bash", "codemode"]);
	expect(on.out.rules?.split(CODEMODE_RULE)).toHaveLength(2);
});

it("recommends bash for file operations only while no search tool is enabled", async () => {
	const home = directory();
	const workspace = directory();
	const rule = "Use bash for file operations like ls, rg, find";
	expect((await renderAll(home, workspace, ["read", "bash"])).out.rules).toContain(rule);
	expect((await renderAll(home, workspace, ["read", "edit"])).out.rules).not.toContain(rule);
	for (const search of [["find_files", "search_text"], ["search_text"], ["find_files"]]) {
		const { out } = await renderAll(home, workspace, ["read", "bash", ...search]);
		expect(out.rules).not.toContain("Use bash for file operations");
		expect(out.rules).toContain("Use read to examine files");
	}
	const scripted = await renderAll(home, workspace, ["codemode"], ["read", "bash", "find_files", "search_text"]);
	expect(scripted.out.rules).not.toContain("Use bash for file operations");
});

it("leaves the rules byte-for-byte unchanged when codemode is off", async () => {
	const home = directory();
	const workspace = directory();
	const tools = ["read", "bash", "edit", "write", "find_files", "search_text", "todo", "ask_user", "subagent", "job"];
	const off = await renderAll(home, workspace, tools);
	expect(off.out.rules).not.toContain("codemode");
	const same = await renderAll(home, workspace, tools, [...tools].reverse());
	expect(same.out.rules).toBe(off.out.rules);
});

it("describes history scope only for enabled tools including script calls", async () => {
	const cwd = directory();
	const rules = async (names: string[]) => (await renderAll(cwd, cwd, ["codemode"], ["codemode", ...names])).out.rules!;
	const search = await rules(["search_history"]);
	for (const term of ["partial", 'role="tool"', "current instructions"]) expect(search).toContain(term);
	expect(search).not.toContain("read_history");
	expect(await rules(["read_history"])).toContain("nextOffset");
	expect(await rules([])).not.toMatch(/search_history|read_history/);
});
