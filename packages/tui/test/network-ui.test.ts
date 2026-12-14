import "./support/lang-en.ts";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { NekoNetworkProxyInput, NekoNetworkProxyState } from "@neko-harness/gateway";
import { expect, it } from "vitest";
import { PickerPanel } from "../src/components/picker.ts";
import { helpLines } from "../src/help-ui.ts";
import { setLanguage } from "../src/i18n/index.ts";
import { commands } from "../src/labels.ts";
import { openNetworkPanel } from "../src/network-ui.ts";
import { setActiveTheme } from "../src/theme/index.ts";
import { createFakeWatchable } from "./support/fake-watchable.ts";

setActiveTheme("light");

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const render = (panel: PickerPanel, width = 100) => panel.render(width).map(stripTerminalSequences).join("\n");
const UP = "\x1b[A";
const DOWN = "\x1b[B";
const ENTER = "\r";
const TAB = "\t";
const ESC = "\x1b";
const CTRL_R = "\x12";

const type = (panel: PickerPanel, text: string) => {
	for (const char of text) panel.handleInput(char);
};

const BUILTIN = ["localhost", "*.localhost", "127.0.0.0/8", "::1"].map((entry) => ({
	entry,
	origin: "builtin" as const,
}));

const state = (patch: Partial<NekoNetworkProxyState> = {}): NekoNetworkProxyState => ({
	revision: 1,
	mode: "system",
	modeSource: "default",
	custom: null,
	effective: { route: "direct", source: "none", bypass: BUILTIN, checkedAt: 0 },
	lastProxyError: null,
	test: { state: "idle", results: [] },
	...patch,
});

const saved = (extra: Partial<NonNullable<NekoNetworkProxyState["custom"]>> = {}) => ({
	url: "http://127.0.0.1:7890",
	hasPassword: false,
	bypass: [],
	...extra,
});

function fakeClient(initial: NekoNetworkProxyState | undefined, options: { failSet?: Error } = {}) {
	const snapshot = createFakeWatchable(initial);
	const calls: unknown[] = [];
	const client = {
		networkProxy: {
			snapshot: snapshot.watchable,
			set: async (input: NekoNetworkProxyInput) => {
				calls.push({ op: "set", input });
				if (options.failSet) throw options.failSet;
			},
			reset: async () => {
				calls.push({ op: "reset" });
			},
			test: async () => {
				calls.push({ op: "test" });
			},
		},
	};
	return {
		client: client as never,
		calls,
		listeners: snapshot.listeners,
		setValue: (value: NekoNetworkProxyState | undefined) => snapshot.setValue(value),
		publish: (value: NekoNetworkProxyState) => snapshot.publish(value),
	};
}

async function open(initial: NekoNetworkProxyState | undefined, options: { failSet?: Error } = {}, height = 40) {
	const fake = fakeClient(initial, options);
	const panel = new PickerPanel(
		() => {},
		() => {},
	);
	panel.height = height;
	const notices: { message: string; level: string | undefined }[] = [];
	const stop = openNetworkPanel(panel, fake.client, (message, level) => notices.push({ message, level }));
	await tick();
	return { ...fake, panel, notices, stop };
}

it("registers /network in the command list and in /help", () => {
	expect(commands().map((command) => command.name)).toContain("network");
	const help = helpLines().map(stripTerminalSequences).join("\n");
	expect(help).toContain("/network");
	expect(help).toContain("Network proxy");
});

it("shows the mode, route, source, address, bypass list and warnings", async () => {
	const { panel } = await open(
		state({
			mode: "system",
			modeSource: "saved",
			effective: {
				route: "proxy",
				source: "environment",
				proxyUrl: "http://127.0.0.1:7890",
				httpProxyUrl: "http://127.0.0.1:7891",
				bypass: [...BUILTIN, { entry: "*.corp.example.com", origin: "environment" }],
				unsupported: "pac",
				credentialsUnavailable: true,
				checkedAt: 1,
			},
			custom: saved({ username: "alice", hasPassword: true }),
			lastProxyError: { code: "proxy-unreachable", host: "api.deepseek.com", at: 1_700_000_000_000 },
		}),
	);
	const text = render(panel);
	expect(text).toContain("Mode");
	expect(text).toContain("Follow system · Saved");
	expect(text).toContain("Via proxy · http://127.0.0.1:7890");
	expect(text).toContain("Environment variables");
	expect(text).toContain("http://127.0.0.1:7891");
	expect(text).toContain("5 entries: localhost, *.localhost, 127.0.0.0/8, ::1, *.corp.example.com");
	expect(text).toContain("http://127.0.0.1:7890 · account alice · password saved");
	expect(text).toContain("PAC script");
	expect(text).toContain("could not be read");
	expect(text).toContain("Last proxy error: Cannot reach the proxy · api.deepseek.com");
	expect(text).not.toContain("(0)");
});

it("shows a default direct route without a proxy address", async () => {
	const { panel } = await open(state());
	const text = render(panel);
	expect(text).toContain("Follow system · Default");
	expect(text).toMatch(/Route\s+Direct/);
	expect(text).toMatch(/Source in use\s+None/);
	expect(text).toContain("4 entries: localhost, *.localhost, 127.0.0.0/8, ::1");
});

it("shows loading and refuses every change until the gateway state arrives", async () => {
	const { panel, calls, publish, setValue } = await open(undefined);
	const text = render(panel);
	expect(text).toContain("Loading...");
	expect(text).toContain("has not sent the network proxy state yet");
	for (const key of [DOWN, ENTER, DOWN, DOWN, ENTER, ENTER]) panel.handleInput(key);
	expect(calls).toEqual([]);
	expect(panel.open).toBe(true);

	setValue(state());
	publish(state());
	expect(render(panel)).toContain("Current status");
});

it("switches the mode, confirms with a notice and follows state published by another client", async () => {
	const { panel, calls, notices, publish } = await open(state());
	panel.handleInput(DOWN);
	panel.handleInput(ENTER);
	await tick();
	expect(calls).toEqual([{ op: "set", input: { mode: "direct" } }]);
	expect(notices).toEqual([{ message: "Network proxy saved. Applies to new requests immediately.", level: undefined }]);
	expect(panel.open).toBe(true);

	publish(state({ revision: 2, mode: "direct", modeSource: "saved" }));
	const text = render(panel);
	expect(text).toContain("Direct · Saved");
	expect(text).toContain("● Direct");
	expect(text).toContain("○ Follow system");

	// The mode that is already in effect is not saved again.
	panel.handleInput(ENTER);
	await tick();
	expect(calls).toHaveLength(1);
});

it("switches to a saved custom proxy directly and opens the form when none is saved", async () => {
	const withSaved = await open(state({ custom: saved() }));
	for (let i = 0; i < 2; i++) withSaved.panel.handleInput(DOWN);
	expect(render(withSaved.panel)).toContain("Custom  http://127.0.0.1:7890");
	withSaved.panel.handleInput(ENTER);
	await tick();
	expect(withSaved.calls).toEqual([{ op: "set", input: { mode: "custom" } }]);

	const empty = await open(state());
	for (let i = 0; i < 2; i++) empty.panel.handleInput(DOWN);
	empty.panel.handleInput(ENTER);
	expect(render(empty.panel)).toContain("Proxy address");
	expect(empty.calls).toEqual([]);
});

it("reports a failed mode switch without changing the panel", async () => {
	const { panel, notices } = await open(state(), { failSet: new Error("NETWORK_PROXY_STORAGE: disk full") });
	panel.handleInput(DOWN);
	panel.handleInput(ENTER);
	await tick();
	expect(notices).toEqual([
		{ message: "Could not write the settings on this machine. Nothing was changed.", level: "error" },
	]);
	expect(render(panel)).toContain("Follow system · Default");
});

it("asks twice before restoring the default and any other key cancels the confirmation", async () => {
	const { panel, calls, notices } = await open(state({ mode: "direct", modeSource: "saved" }));
	for (let i = 0; i < 5; i++) panel.handleInput(DOWN);
	panel.handleInput(ENTER);
	expect(render(panel)).toContain("Press Enter again to restore the default");
	expect(calls).toEqual([]);
	panel.handleInput(UP);
	panel.handleInput(DOWN);
	panel.handleInput(ENTER);
	expect(calls).toEqual([]);
	panel.handleInput(ENTER);
	await tick();
	expect(calls).toEqual([{ op: "reset" }]);
	expect(notices.map((notice) => notice.message)).toEqual(["Network proxy restored to the default."]);
});

async function openForm(initial: NekoNetworkProxyState, options: { failSet?: Error } = {}) {
	const opened = await open(initial, options);
	for (let i = 0; i < 3; i++) opened.panel.handleInput(DOWN);
	opened.panel.handleInput(ENTER);
	return opened;
}

it("edits the custom proxy with a masked password and saves it as custom mode", async () => {
	const { panel, calls, notices } = await openForm(state());
	let text = render(panel);
	expect(text).toContain("Custom proxy");
	expect(text).not.toContain("(0)");
	expect(text).toContain("http://127.0.0.1:7890");

	type(panel, "http://127.0.0.1:7890");
	panel.handleInput(TAB);
	type(panel, "alice");
	panel.handleInput(TAB);
	type(panel, "s3cret-pw");
	text = render(panel);
	expect(text).toContain("********");
	expect(text).toContain("9 characters");
	expect(text).not.toContain("s3cret");
	panel.handleInput(TAB);
	type(panel, "*.corp.example.com, 10.0.0.0/8");
	expect(render(panel)).toContain("*.corp.example.com, 10.0.0.0/8");

	panel.handleInput(ENTER);
	await tick();
	expect(calls).toEqual([
		{
			op: "set",
			input: {
				mode: "custom",
				custom: {
					url: "http://127.0.0.1:7890",
					username: "alice",
					password: { kind: "set", value: "s3cret-pw" },
					bypass: ["*.corp.example.com", "10.0.0.0/8"],
				},
			},
		},
	]);
	expect(notices.map((notice) => notice.message)).toEqual([
		"Network proxy saved. Applies to new requests immediately.",
	]);
	// Back on the status view, which now follows the gateway.
	expect(render(panel)).toContain("Current status");
});

it("keeps the typed input and names the problem when the address is not valid", async () => {
	const { panel, calls } = await openForm(state());
	type(panel, "socks5://127.0.0.1:1080");
	panel.handleInput(TAB);
	type(panel, "bob");
	panel.handleInput(ENTER);
	await tick();
	const text = render(panel);
	expect(text).toContain("must start with http:// or https://");
	expect(text).toContain("SOCKS is not supported");
	expect(text).toContain("socks5://127.0.0.1:1080");
	expect(text).toContain("bob");
	expect(calls).toEqual([]);

	// The failed field has the focus; editing it clears the message.
	for (let i = 0; i < "socks5://127.0.0.1:1080".length; i++) panel.handleInput("\x7f");
	expect(render(panel)).not.toContain("SOCKS is not supported.");
});

it("rejects a password without an account and an unreadable bypass entry", async () => {
	const { panel, calls } = await openForm(state());
	type(panel, "http://127.0.0.1:7890");
	panel.handleInput(TAB);
	panel.handleInput(TAB);
	type(panel, "pw");
	panel.handleInput(ENTER);
	await tick();
	expect(render(panel)).toContain("The account is invalid");
	expect(calls).toEqual([]);

	type(panel, "alice");
	panel.handleInput(TAB);
	panel.handleInput(TAB);
	type(panel, "bad host!");
	panel.handleInput(ENTER);
	await tick();
	expect(render(panel)).toContain("Cannot understand “host!” in the bypass list");
	expect(calls).toEqual([]);
});

it("never shows a saved password, keeps it when left empty and clears it on request", async () => {
	const savedState = state({
		mode: "custom",
		modeSource: "saved",
		custom: saved({ username: "alice", hasPassword: true, bypass: ["10.0.0.0/8"] }),
	});
	const { panel, calls } = await openForm(savedState);
	let text = render(panel);
	expect(text).toContain("http://127.0.0.1:7890");
	expect(text).toContain("alice");
	expect(text).toContain("10.0.0.0/8");
	expect(text).toContain("Saved (leave empty to keep, Ctrl+R clears)");
	expect(text).toContain("Clear password");

	panel.handleInput(ENTER);
	await tick();
	expect(calls[0]).toMatchObject({
		input: { mode: "custom", custom: { password: { kind: "keep" }, username: "alice", bypass: ["10.0.0.0/8"] } },
	});

	const again = await openForm(savedState);
	again.panel.handleInput(CTRL_R);
	text = render(again.panel);
	expect(text).toContain("The password will be cleared on save");
	again.panel.handleInput(ENTER);
	await tick();
	expect(again.calls[0]).toMatchObject({ input: { custom: { password: { kind: "clear" } } } });
});

it("keeps the form and its input when the gateway rejects the save", async () => {
	const { panel, calls, notices } = await openForm(state(), { failSet: new Error("NETWORK_PROXY_INVALID: nope") });
	type(panel, "http://proxy.example.com:8080");
	panel.handleInput(ENTER);
	await tick();
	expect(calls).toHaveLength(1);
	const text = render(panel);
	expect(text).toContain("The gateway did not accept these settings");
	expect(text).toContain("http://proxy.example.com:8080");
	expect(notices).toEqual([]);
	// The form is still the top view: Esc goes back to the status view, then closes the panel.
	panel.handleInput(ESC);
	expect(render(panel)).toContain("Current status");
	panel.handleInput(ESC);
	expect(panel.open).toBe(false);
});

it("runs the connectivity test and lists each target without credentials", async () => {
	const { panel, calls, publish } = await open(
		state({
			mode: "custom",
			modeSource: "saved",
			custom: saved({ username: "alice", hasPassword: true }),
		}),
	);
	expect(render(panel)).toContain("Not tested yet");
	for (let i = 0; i < 4; i++) panel.handleInput(DOWN);
	panel.handleInput(ENTER);
	await tick();
	expect(calls).toEqual([{ op: "test" }]);

	publish(state({ revision: 2, test: { state: "running", results: [] } }));
	expect(render(panel)).toContain("Testing…");
	// A second request while the test is running is not sent.
	panel.handleInput(ENTER);
	await tick();
	expect(calls).toHaveLength(1);

	publish(
		state({
			revision: 3,
			mode: "custom",
			modeSource: "saved",
			custom: saved({ username: "alice", hasPassword: true }),
			test: {
				state: "done",
				at: 1_700_000_000_000,
				results: [
					{ host: "api.deepseek.com", via: "proxy", ok: true, status: 200, ms: 123.4 },
					{ host: "registry.npmjs.org", via: "direct", ok: false, ms: 5000, error: "timeout" },
				],
			},
		}),
	);
	const text = render(panel);
	expect(text).toMatch(/api\.deepseek\.com\s+Via proxy\s+Reachable · HTTP 200\s+123 ms/);
	expect(text).toMatch(/registry\.npmjs\.org\s+Direct\s+Unreachable · Timed out\s+5000 ms/);
	expect(text).toContain("Tested at");
	expect(text).not.toContain("s3cret");
	expect(text).not.toContain("alice@");
});

it("keeps every line inside the panel width at narrow sizes and small heights", async () => {
	const long = "very-long-host-name.internal.corp.example.com";
	const { panel } = await open(
		state({
			mode: "custom",
			modeSource: "saved",
			custom: saved({ url: `http://${long}:8080`, username: "alice", hasPassword: true, bypass: [long] }),
			effective: {
				route: "proxy",
				source: "saved",
				proxyUrl: `http://${long}:8080`,
				bypass: [...BUILTIN, { entry: long, origin: "saved" }],
				checkedAt: 1,
			},
			test: {
				state: "done",
				results: [{ host: long, via: "proxy", ok: false, ms: 10, error: "proxy-auth" }],
			},
		}),
		{},
		8,
	);
	for (const width of [30, 40, 60]) {
		expect(panel.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
		expect(panel.render(width)).toHaveLength(8);
	}
	// The selected row stays visible while moving down through every action.
	const labels = ["Direct", "Custom", "Edit custom proxy…", "Test connection", "Restore default"];
	for (const label of labels) {
		panel.handleInput(DOWN);
		expect(render(panel, 60)).toMatch(new RegExp(`❯ [●○ ] ${label}`));
	}
	panel.handleInput(ENTER);
	await tick();
	panel.handleInput(UP);
	for (let i = 0; i < 2; i++) panel.handleInput(UP);
	panel.handleInput(ENTER);
	for (const width of [30, 40, 60]) expect(panel.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
});

it("stops following the gateway when the returned function is called", async () => {
	const { stop, listeners } = await open(state());
	expect(listeners.size).toBe(1);
	stop();
	expect(listeners.size).toBe(0);
});

it("lines up and fits double-width Chinese text in the status view and the form", async () => {
	setLanguage("zh");
	try {
		const { panel } = await open(
			state({
				mode: "custom",
				modeSource: "saved",
				custom: saved({ username: "alice", hasPassword: true }),
				effective: {
					route: "proxy",
					source: "saved",
					proxyUrl: "http://127.0.0.1:7890",
					bypass: BUILTIN,
					checkedAt: 1,
				},
				test: {
					state: "done",
					results: [{ host: "api.deepseek.com", via: "proxy", ok: false, ms: 9, error: "proxy-auth" }],
				},
			}),
			{},
			30,
		);
		for (const width of [40, 80]) expect(panel.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
		const text = render(panel);
		expect(text).toContain("经代理 · http://127.0.0.1:7890");
		expect(text).toContain("不可达 · 代理认证失败");
		for (let i = 0; i < 3; i++) panel.handleInput(DOWN);
		panel.handleInput(ENTER);
		for (const width of [40, 80]) expect(panel.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
		expect(render(panel)).toContain("已保存（留空保留，Ctrl+R 清除）");
	} finally {
		setLanguage("en");
	}
});
