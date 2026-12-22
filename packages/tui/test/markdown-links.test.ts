import "./support/lang-en.ts";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resetCapabilitiesCache, setCapabilityOverrides, stripTerminalSequences } from "@earendil-works/pi-tui";
import type { ChatView, Delegation } from "@neko-harness/core";
import type { NekoGatewayConnection } from "@neko-harness/gateway/client-session";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { rm } from "../../../test/temp-dir.ts";
import { AssistantMessageComponent } from "../src/components/assistant-message.ts";
import { PickerPanel } from "../src/components/picker.ts";
import { UserMessageComponent } from "../src/components/user-message.ts";
import { SubagentDetail } from "../src/subagents-ui.ts";
import { resolveLinkUrl } from "../src/theme/link-target.ts";

const probed = vi.hoisted((): string[] => []);
vi.mock("node:fs", async (original) => {
	const fs = await original<typeof import("node:fs")>();
	return { ...fs, existsSync: (path: string) => (probed.push(String(path)), fs.existsSync(path)) };
});

let workspace = "";

beforeAll(async () => {
	workspace = await mkdtemp(join(tmpdir(), "neko-links-"));
	await mkdir(join(workspace, "src"));
	await mkdir(join(workspace, "my dir"));
	await writeFile(join(workspace, "src", "index.ts"), "");
	await writeFile(join(workspace, "my dir", "notes.md"), "");
});

afterAll(() => rm(workspace, { recursive: true, force: true }));

beforeEach(() => {
	probed.length = 0;
	setCapabilityOverrides({ hyperlinks: true });
});

afterEach(() => resetCapabilitiesCache());

const url = (...parts: string[]) => pathToFileURL(join(workspace, ...parts)).href;
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal hyperlinks is the point
const OSC8 = /\u001b\]8;[^;]*;([^\u001b\u0007]+)(?:\u001b\\|\u0007)/g;
/** OSC 8 targets in rendered lines. */
const targets = (lines: readonly string[]) => [...lines.join("\n").matchAll(OSC8)].map((match) => match[1]);

it("keeps web and mail links and opens existing files, ignoring line suffixes", () => {
	for (const href of ["https://example.com/a:12", "http://example.com", "mailto:a@example.com"])
		expect(resolveLinkUrl(href, workspace)).toBe(href);
	for (const suffix of ["", ":12", ":12:3", "#L12", "#L3-L9"])
		expect(resolveLinkUrl(`src/index.ts${suffix}`, workspace)).toBe(url("src", "index.ts"));
	expect(resolveLinkUrl(join(workspace, "src", "index.ts"), undefined)).toBe(url("src", "index.ts"));
	expect(resolveLinkUrl(`${url("src", "index.ts")}#L2`, undefined)).toBe(url("src", "index.ts"));
});

it("tries a percent-encoded path decoded when it does not exist as written", () => {
	expect(resolveLinkUrl("my%20dir/notes.md", workspace)).toBe(url("my dir", "notes.md"));
	expect(resolveLinkUrl("my dir/notes.md", workspace)).toBe(url("my dir", "notes.md"));
	expect(resolveLinkUrl("100%.md", workspace)).toBeUndefined();
});

it("rejects missing files and other schemes", () => {
	expect(resolveLinkUrl("src/missing.ts", workspace)).toBeUndefined();
	expect(resolveLinkUrl(url("src", "missing.ts"), workspace)).toBeUndefined();
	for (const href of ["vscode://file/x", "javascript:alert(1)", "data:text/plain,a", "#section", ""])
		expect(resolveLinkUrl(href, workspace)).toBeUndefined();
});

it("rejects network paths without touching the file system", () => {
	for (const href of [
		"\\\\host\\share\\a.txt",
		"//host/share/a.txt",
		"file://host/share/a.txt",
		"file:////host/share/a.txt",
	])
		expect(resolveLinkUrl(href, workspace)).toBeUndefined();
	expect(probed).toEqual([]);
	expect(resolveLinkUrl("%2F%2Fhost/share", workspace)).toBeUndefined();
	expect(probed.filter((path) => /^[\\/]{2}/.test(path))).toEqual([]);
});

it("renders links against the conversation workspace and shows the target of dead ones", () => {
	const text = "[entry](src/index.ts:12) [gone](src/missing.ts) [other](vscode://x)";
	const answer = new AssistantMessageComponent({ thinking: "", text, note: null }, false, () => workspace).render(120);
	expect(targets(answer)).toEqual([url("src", "index.ts")]);
	const plain = stripTerminalSequences(answer.join("\n"));
	expect(plain).toContain("gone (src/missing.ts)");
	expect(plain).toContain("other (vscode://x)");

	const user = new UserMessageComponent("[entry](src/index.ts)", undefined, undefined, () => workspace).render(120);
	expect(targets(user)).toEqual([url("src", "index.ts")]);
});

it("does not resolve relative links of a subagent against any workspace", () => {
	const view = {
		model: "faux",
		agent: { model: null, thinkingLevel: "off" },
		cwd: workspace,
		busy: false,
		status: null,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
		streaming: null,
		items: [
			{
				type: "assistant",
				key: "e1",
				id: 1,
				thinking: "",
				text: `[relative](package.json) [absolute](${join(workspace, "src", "index.ts")})`,
				stopReason: "stop",
				errorMessage: null,
				note: null,
			},
		],
	} satisfies ChatView;
	const service = {
		view: {
			subscribe: (fn: (value: ChatView) => void) => {
				fn(view);
				return () => {};
			},
		},
		history: async () => ({ items: view.items, next: null }),
		stop: async () => null,
	};
	const panel = new PickerPanel(
		() => {},
		() => {},
	);
	const detail = new SubagentDetail(
		{ subagent: () => service } as unknown as NekoGatewayConnection,
		3,
		panel,
		() => {},
	);
	detail.entry = { taskId: 3, status: "completed", title: "t", role: "explore" } as Delegation;
	detail.open();
	try {
		expect(targets(detail.lines(120, 40))).toEqual([url("src", "index.ts")]);
	} finally {
		detail.close();
	}
});
