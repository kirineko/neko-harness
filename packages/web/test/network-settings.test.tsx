import { JSDOM } from "jsdom";
import * as React from "react";
import { beforeEach, expect, it } from "vitest";
import type { NekoNetworkProxyInput, NekoNetworkProxyState } from "../src/client/lib/contract.ts";
import { getState, storeActions } from "../src/client/lib/store.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	HTMLElement: dom.window.HTMLElement,
	scrollTo: () => {},
	IS_REACT_ACT_ENVIRONMENT: true,
});

dom.window.matchMedia ??= (() => ({
	matches: false,
	addEventListener() {},
	removeEventListener() {},
})) as unknown as typeof dom.window.matchMedia;

const { createRoot } = await import("react-dom/client");
const { act } = React;

const { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } = await import(
	"@tanstack/react-router"
);

const { NetworkSettingsPanel } = await import("../src/client/components/network-settings-panel.tsx");
const { SettingsShell } = await import("../src/client/components/settings-shell.tsx");

const SECRET = "hunter2-pa55word";

const BUILTIN = ["localhost", "*.localhost", "127.0.0.0/8", "::1"].map((entry) => ({
	entry,
	origin: "builtin" as const,
}));

type Overrides = Partial<Omit<NekoNetworkProxyState, "effective" | "test">> & {
	effective?: Partial<NekoNetworkProxyState["effective"]>;
	test?: Partial<NekoNetworkProxyState["test"]>;
};

const state = (overrides: Overrides = {}): NekoNetworkProxyState => ({
	revision: 1,
	mode: "system",
	modeSource: "default",
	custom: null,
	lastProxyError: null,
	...overrides,
	effective: {
		route: "direct",
		source: "none",
		bypass: BUILTIN,
		checkedAt: 1_700_000_000_000,
		...overrides.effective,
	},
	test: { state: "idle", results: [], ...overrides.test },
});

const savedCustom = (hasPassword = true): NonNullable<NekoNetworkProxyState["custom"]> => ({
	url: "http://127.0.0.1:7890",
	username: "alice",
	hasPassword,
	bypass: ["*.corp.example"],
});

type Props = React.ComponentProps<typeof NetworkSettingsPanel>;

const noop = async () => {};

const baseProps = (props: Partial<Props> = {}): Props => ({
	state: state(),
	ready: true,
	onSet: noop,
	onReset: noop,
	onTest: noop,
	...props,
});

async function mount(props: Props) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(React.createElement(NetworkSettingsPanel, props)));
	return {
		host,
		rerender: (next: Props) => act(async () => root.render(React.createElement(NetworkSettingsPanel, next))),
		unmount: () => act(async () => root.unmount()),
	};
}

const radio = (host: HTMLElement, mode: string) =>
	host.querySelector<HTMLInputElement>(`input[name="network-mode"][value="${mode}"]`)!;

const button = (host: HTMLElement, label: string) =>
	[...host.querySelectorAll("button")].find((item) => item.textContent?.trim() === label)!;

const byLabel = <T extends HTMLElement>(host: HTMLElement, label: string) => {
	const found = [...host.querySelectorAll("label")].find((item) => item.textContent?.trim() === label);
	return host.ownerDocument.getElementById(found?.htmlFor ?? "missing") as T;
};

const click = (el: HTMLElement) => act(async () => el.click());

async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const proto =
		el instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement : dom.window.HTMLInputElement;
	const setter = Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!;
	await act(async () => {
		setter.call(el, value);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

const submit = (host: HTMLElement) =>
	act(async () => {
		host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
	});

beforeEach(() => {
	document.body.innerHTML = "";
});

it("places 网络 between MCP and 外观 in the settings menu and marks it current", async () => {
	const rootRoute = createRootRoute({
		component: () =>
			React.createElement(
				SettingsShell,
				{ active: "network" } as React.ComponentProps<typeof SettingsShell>,
				React.createElement("p", null, "body"),
			),
	});
	const page = createRoute({ getParentRoute: () => rootRoute, path: "/settings/network" });
	const router = createRouter({
		routeTree: rootRoute.addChildren([page]),
		history: createMemoryHistory({ initialEntries: ["/settings/network"] }),
	});
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(React.createElement(RouterProvider, { router })));
	const nav = host.querySelector("nav[aria-label='设置菜单']")!;
	const links = [...nav.querySelectorAll("a")];
	const labels = links.map((link) => link.textContent?.trim());
	expect(labels.indexOf("工具权限")).toBe(labels.indexOf("MCP") + 1);
	const computerUseIndex = labels.findIndex((label) => label?.startsWith("桌面控制"));
	expect(computerUseIndex).toBe(labels.indexOf("工具权限") + 1);
	expect(labels.indexOf("网络")).toBe(computerUseIndex + 1);
	expect(labels.indexOf("外观")).toBe(labels.indexOf("网络") + 1);
	const current = links.find((link) => link.getAttribute("aria-current") === "page");
	expect(current?.textContent?.trim()).toBe("网络");
	expect(current?.getAttribute("href")).toBe("/settings/network");
	// Narrow screens turn the menu into a horizontally scrolling row; every item stays a plain link.
	expect(nav.className).toContain("overflow-x-auto");
	expect(links.every((link) => link.hasAttribute("href"))).toBe(true);
	await act(async () => root.unmount());
});

it("waits for the gateway state before offering any option", async () => {
	const view = await mount(baseProps({ state: null }));
	expect(view.host.textContent).toContain("读取中");
	expect(view.host.querySelector("input")).toBeNull();
	expect(view.host.querySelector("button")).toBeNull();

	await view.rerender(baseProps({ ready: false }));
	expect(radio(view.host, "system").closest("fieldset")!.disabled).toBe(true);
	expect(button(view.host, "测试连接").disabled).toBe(true);
	await view.unmount();
});

it("shows the default state: mode and source, route, where the proxy comes from and the masked address", async () => {
	const view = await mount(
		baseProps({
			state: state({
				effective: {
					route: "proxy",
					source: "environment",
					proxyUrl: "http://proxy.corp.example:3128",
					httpProxyUrl: "http://plain.corp.example:8080",
					bypass: [...BUILTIN, { entry: "*.corp.example", origin: "environment" }],
				},
			}),
		}),
	);
	const text = view.host.textContent ?? "";
	expect(radio(view.host, "system").checked).toBe(true);
	expect(text).toContain("跟随系统 · 默认");
	expect(text).toContain("经代理");
	expect(text).toContain("环境变量");
	expect(text).toContain("http://proxy.corp.example:3128");
	expect(text).toContain("http://plain.corp.example:8080");
	expect(text).toContain("5 项");
	const chips = [...view.host.querySelectorAll("details li")].map((item) => item.textContent);
	expect(chips).toContain("localhost内置");
	expect(chips).toContain("*.corp.example环境变量");
	expect(text).toContain("localhost、127.0.0.0/8、::1");
	expect(view.host.querySelector("form")).toBeNull();
	await view.unmount();
});

it("explains system proxies it cannot use and a saved password it cannot read", async () => {
	const view = await mount(baseProps({ state: state({ effective: { unsupported: "pac" } }) }));
	expect(view.host.textContent).toContain("PAC");
	expect(view.host.textContent).toContain("请改用「自定义」");
	await view.rerender(baseProps({ state: state({ effective: { unsupported: "socks" } }) }));
	expect(view.host.textContent).toContain("SOCKS");
	await view.rerender(
		baseProps({
			state: state({
				mode: "custom",
				modeSource: "saved",
				custom: savedCustom(),
				effective: { route: "proxy", source: "saved", credentialsUnavailable: true },
			}),
		}),
	);
	expect(view.host.textContent).toContain("无法读取已保存的代理密码");
	await view.unmount();
});

it("shows the last proxy error with its type, host and time", async () => {
	const at = Date.UTC(2025, 0, 2, 3, 4, 5);
	const view = await mount(
		baseProps({ state: state({ lastProxyError: { code: "connection-refused", host: "api.example.com", at } }) }),
	);
	const text = view.host.textContent ?? "";
	expect(text).toContain("最近的代理错误");
	expect(text).toContain("连接被拒绝 · api.example.com ·");
	await view.unmount();
});

it("saves direct and system at once without opening the custom form", async () => {
	const sent: NekoNetworkProxyInput[] = [];
	const props = baseProps({
		onSet: async (input) => {
			sent.push(input);
		},
	});
	const view = await mount(props);
	await click(radio(view.host, "direct"));
	expect(sent).toEqual([{ mode: "direct" }]);
	expect(view.host.textContent).toContain("已保存，对新请求立即生效");
	expect(view.host.querySelector("form")).toBeNull();

	await view.rerender({ ...props, state: state({ mode: "direct", modeSource: "saved", revision: 2 }) });
	expect(radio(view.host, "direct").checked).toBe(true);
	await click(radio(view.host, "system"));
	expect(sent).toEqual([{ mode: "direct" }, { mode: "system" }]);
	await view.unmount();
});

it("does not save when previewing custom and switching back to the active mode", async () => {
	const sent: NekoNetworkProxyInput[] = [];
	const view = await mount(
		baseProps({
			onSet: async (input) => {
				sent.push(input);
			},
		}),
	);
	await click(radio(view.host, "custom"));
	expect(view.host.querySelector("form")).not.toBeNull();
	await click(radio(view.host, "system"));
	expect(view.host.querySelector("form")).toBeNull();
	expect(radio(view.host, "system").checked).toBe(true);
	expect(sent).toEqual([]);
	await view.unmount();
});

it("reports a failed save and leaves the shown mode on what the gateway holds", async () => {
	const view = await mount(
		baseProps({
			onSet: async () => {
				throw new Error("NETWORK_PROXY_STORAGE: cannot write");
			},
		}),
	);
	await click(radio(view.host, "direct"));
	expect(view.host.textContent).toContain("无法写入本机设置");
	expect(view.host.textContent).not.toContain("已保存，");
	expect(radio(view.host, "system").checked).toBe(true);
	await view.unmount();
});

it("saves a custom proxy with the typed password, then empties the password box and says it is saved", async () => {
	const sent: NekoNetworkProxyInput[] = [];
	const props = baseProps({
		onSet: async (input) => {
			sent.push(input);
		},
	});
	const view = await mount(props);
	await click(radio(view.host, "custom"));
	expect(sent).toEqual([]);
	expect(view.host.querySelector("form")).not.toBeNull();
	expect(byLabel<HTMLInputElement>(view.host, "密码（可选）").type).toBe("password");

	await type(byLabel(view.host, "代理地址"), "http://127.0.0.1:7890");
	await type(byLabel(view.host, "账号（可选）"), "alice");
	await type(byLabel(view.host, "密码（可选）"), SECRET);
	await type(byLabel(view.host, "直连名单"), "*.Corp.example\n10.0.0.0/8, localhost");
	await submit(view.host);
	expect(sent).toEqual([
		{
			mode: "custom",
			custom: {
				url: "http://127.0.0.1:7890",
				username: "alice",
				password: { kind: "set", value: SECRET },
				bypass: ["*.corp.example", "10.0.0.0/8", "localhost"],
			},
		},
	]);
	expect(view.host.textContent).toContain("已保存，对新请求立即生效");
	expect(byLabel<HTMLInputElement>(view.host, "密码（可选）").value).toBe("");

	await view.rerender({
		...props,
		state: state({
			mode: "custom",
			modeSource: "saved",
			revision: 2,
			custom: { ...savedCustom(), bypass: ["*.corp.example", "10.0.0.0/8", "localhost"] },
			effective: { route: "proxy", source: "saved", proxyUrl: "http://127.0.0.1:7890" },
		}),
	});
	const text = view.host.textContent ?? "";
	expect(text).toContain("自定义 · 已保存");
	expect(text).toContain("密码已保存");
	expect(radio(view.host, "custom").checked).toBe(true);
	expect(view.host.innerHTML).not.toContain(SECRET);
	expect(byLabel<HTMLInputElement>(view.host, "密码（可选）").value).toBe("");
	await view.unmount();
});

it("keeps a saved password when the box is left empty and clears it only on request", async () => {
	const sent: NekoNetworkProxyInput[] = [];
	const props = baseProps({
		state: state({
			mode: "custom",
			modeSource: "saved",
			custom: savedCustom(),
			effective: { route: "proxy", source: "saved" },
		}),
		onSet: async (input) => {
			sent.push(input);
		},
	});
	const view = await mount(props);
	expect(byLabel<HTMLInputElement>(view.host, "代理地址").value).toBe("http://127.0.0.1:7890");
	expect(byLabel<HTMLInputElement>(view.host, "账号（可选）").value).toBe("alice");
	expect(byLabel<HTMLInputElement>(view.host, "密码（可选）").value).toBe("");
	expect(byLabel<HTMLTextAreaElement>(view.host, "直连名单").value).toBe("*.corp.example");

	await type(byLabel(view.host, "直连名单"), "*.corp.example\n192.168.0.0/16");
	await submit(view.host);
	expect(sent.at(-1)).toMatchObject({
		custom: { password: { kind: "keep" }, bypass: ["*.corp.example", "192.168.0.0/16"] },
	});
	expect(view.host.textContent).toContain("密码已保存");

	await click(button(view.host, "清除密码"));
	expect(view.host.textContent).toContain("保存时将清除密码");
	await submit(view.host);
	expect(sent.at(-1)).toMatchObject({ custom: { password: { kind: "clear" } } });

	await view.rerender({ ...props, state: state({ ...props.state!, revision: 3, custom: savedCustom(false) }) });
	expect(view.host.textContent).not.toContain("密码已保存");
	expect(view.host.textContent).not.toContain("清除密码");
	await view.unmount();
});

it("rejects invalid input next to the field, keeps what was typed and sends nothing", async () => {
	const sent: NekoNetworkProxyInput[] = [];
	const view = await mount(
		baseProps({
			onSet: async (input) => {
				sent.push(input);
			},
		}),
	);
	await click(radio(view.host, "custom"));

	await type(byLabel(view.host, "代理地址"), "socks5://127.0.0.1:1080");
	await type(byLabel(view.host, "直连名单"), "10.0.0.0/99");
	await submit(view.host);
	const url = byLabel<HTMLInputElement>(view.host, "代理地址");
	expect(url.getAttribute("aria-invalid")).toBe("true");
	expect(view.host.textContent).toContain("不支持 SOCKS");
	expect(url.value).toBe("socks5://127.0.0.1:1080");
	expect(sent).toEqual([]);

	await type(url, "http://127.0.0.1:7890");
	expect(url.getAttribute("aria-invalid")).toBeNull();
	await submit(view.host);
	expect(byLabel<HTMLTextAreaElement>(view.host, "直连名单").getAttribute("aria-invalid")).toBe("true");
	expect(view.host.textContent).toContain("无法识别直连名单里的「10.0.0.0/99」");
	expect(byLabel<HTMLTextAreaElement>(view.host, "直连名单").value).toBe("10.0.0.0/99");
	expect(sent).toEqual([]);

	await type(byLabel(view.host, "直连名单"), "");
	await type(byLabel(view.host, "密码（可选）"), SECRET);
	await submit(view.host);
	expect(view.host.textContent).toContain("设置密码时必须填写账号");
	expect(sent).toEqual([]);
	await view.unmount();
});

it("keeps the form when the gateway rejects the save", async () => {
	const view = await mount(
		baseProps({
			onSet: async () => {
				throw new Error("NETWORK_PROXY_INVALID: The proxy address is not valid.");
			},
		}),
	);
	await click(radio(view.host, "custom"));
	await type(byLabel(view.host, "代理地址"), "http://127.0.0.1:7890");
	await submit(view.host);
	expect(view.host.textContent).toContain("网关没有接受这组设置");
	expect(byLabel<HTMLInputElement>(view.host, "代理地址").value).toBe("http://127.0.0.1:7890");
	await view.unmount();
});

it("shows an edit made on another client unless the form is being edited", async () => {
	const props = baseProps({
		state: state({ mode: "custom", modeSource: "saved", custom: savedCustom() }),
	});
	const view = await mount(props);
	await view.rerender({
		...props,
		state: state({
			mode: "custom",
			modeSource: "saved",
			revision: 2,
			custom: { ...savedCustom(), url: "http://10.0.0.5:3128" },
		}),
	});
	expect(byLabel<HTMLInputElement>(view.host, "代理地址").value).toBe("http://10.0.0.5:3128");

	await type(byLabel(view.host, "账号（可选）"), "bob");
	await view.rerender({
		...props,
		state: state({
			mode: "custom",
			modeSource: "saved",
			revision: 3,
			custom: { ...savedCustom(), url: "http://10.0.0.6:3128" },
		}),
	});
	expect(byLabel<HTMLInputElement>(view.host, "代理地址").value).toBe("http://10.0.0.5:3128");
	expect(byLabel<HTMLInputElement>(view.host, "账号（可选）").value).toBe("bob");

	await view.rerender({ ...props, state: state({ revision: 4 }) });
	expect(radio(view.host, "system").checked).toBe(true);
	expect(view.host.querySelector("form")).toBeNull();
	await view.unmount();
});

it("restores the default only after a confirmation and empties the custom form", async () => {
	let resets = 0;
	const props = baseProps({
		state: state({ mode: "custom", modeSource: "saved", custom: savedCustom() }),
		onReset: async () => {
			resets++;
		},
	});
	const view = await mount(props);
	await click(button(view.host, "恢复默认"));
	expect(resets).toBe(0);
	await click(button(view.host, "取消"));
	expect(resets).toBe(0);
	await click(button(view.host, "恢复默认"));
	await click(button(view.host, "确认恢复默认"));
	expect(resets).toBe(1);
	expect(view.host.textContent).toContain("已恢复默认");

	await view.rerender({ ...props, state: state({ revision: 2 }) });
	expect(button(view.host, "恢复默认").disabled).toBe(true);
	await click(radio(view.host, "custom"));
	expect(byLabel<HTMLInputElement>(view.host, "代理地址").value).toBe("");
	expect(byLabel<HTMLTextAreaElement>(view.host, "直连名单").value).toBe("");
	await view.unmount();
});

it("runs a connectivity test and lists each target with its route, outcome and time", async () => {
	let runs = 0;
	const props = baseProps({
		onTest: async () => {
			runs++;
		},
	});
	const view = await mount(props);
	expect(view.host.textContent).not.toContain("结果只对应当前设置");
	await click(button(view.host, "测试连接"));
	expect(runs).toBe(1);

	await view.rerender({ ...props, state: state({ revision: 2, test: { state: "running", results: [] } }) });
	const running = button(view.host, "测试中…");
	expect(running.disabled).toBe(true);

	await view.rerender({
		...props,
		state: state({
			revision: 3,
			test: {
				state: "done",
				at: 1_700_000_000_000,
				results: [
					{ host: "api.deepseek.com", via: "proxy", ok: true, status: 200, ms: 123.4 },
					{ host: "registry.npmjs.org", via: "direct", ok: false, ms: 5000, error: "timeout" },
					{ host: "proxy-down.example", via: "proxy", ok: false, ms: 12, error: "proxy-unreachable" },
				],
			},
		}),
	});
	const rows = [...view.host.querySelectorAll("tbody tr")].map((row) =>
		[...row.querySelectorAll("td")].map((cell) => cell.textContent),
	);
	expect(rows).toEqual([
		["api.deepseek.com", "经代理", "可达 · HTTP 200", "123 毫秒"],
		["registry.npmjs.org", "直连", "不可达 · 超时", "5000 毫秒"],
		["proxy-down.example", "经代理", "不可达 · 无法连接代理", "12 毫秒"],
	]);
	expect(view.host.textContent).toContain("结果只对应当前设置，修改并保存后需要重新测试");
	expect(button(view.host, "测试连接").disabled).toBe(false);

	// Saving a change makes the gateway drop the old results.
	await view.rerender({ ...props, state: state({ revision: 4 }) });
	expect(view.host.querySelector("table")).toBeNull();
	expect(view.host.textContent).not.toContain("结果只对应当前设置");
	await view.unmount();
});

it("tells the user when a test could not be started", async () => {
	const view = await mount(
		baseProps({
			onTest: async () => {
				throw new Error("offline");
			},
		}),
	);
	await click(button(view.host, "测试连接"));
	expect(view.host.textContent).toContain("无法发起测试");
	expect(button(view.host, "测试连接").disabled).toBe(false);
	await view.unmount();
});

it("never puts the proxy password in the page, even while it is being typed and sent", async () => {
	const sent: string[] = [];
	const view = await mount(
		baseProps({
			onSet: async (input) => {
				sent.push(JSON.stringify(input));
			},
		}),
	);
	await click(radio(view.host, "custom"));
	await type(byLabel(view.host, "代理地址"), "http://127.0.0.1:7890");
	await type(byLabel(view.host, "账号（可选）"), "alice");
	await type(byLabel(view.host, "密码（可选）"), SECRET);
	await submit(view.host);
	expect(sent).toHaveLength(1);
	expect(sent[0]).toContain(SECRET);
	expect(view.host.innerHTML).not.toContain(SECRET);
	expect(view.host.textContent).not.toContain(SECRET);
	await view.unmount();
});

it("ignores stale network proxy revisions in the store", () => {
	storeActions.setNetworkProxy(state({ revision: 5, mode: "direct" }));
	storeActions.setNetworkProxy(state({ revision: 4, mode: "custom" }));
	expect(getState().networkProxy?.mode).toBe("direct");
	storeActions.setNetworkProxy(null);
	expect(getState().networkProxy).toBeNull();
});

it("syncs a change made elsewhere through the gateway connection and runs the test and reset calls", async () => {
	const { mkdtemp, rm } = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { fauxProvider } = await import("../../../test/faux.ts");
	const { startGateway } = await import("../../gateway/src/gateway.ts");
	const { waitFor } = await import("../../gateway/test/helpers.ts");
	const { GatewayConnection } = await import("../src/client/lib/gateway.ts");
	const dir = await mkdtemp(join(tmpdir(), "neko-web-network-"));
	const faux = fauxProvider();
	const gateway = await startGateway({
		storage: "memory",
		storagePath: join(dir, "db.sqlite"),
		credentialsPath: join(dir, "credentials.json"),
		port: 0,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		networkProxy: { testTargets: async () => [new URL("http://127.0.0.1:9/")], testTimeoutMs: 2000 },
	});
	let latest: NekoNetworkProxyState | null = null;
	const open = () =>
		new GatewayConnection({
			url: gateway.wsUrl!,
			serverId: gateway.serverId,
			workspaceRoot: dir,
			events: {
				onPhase: () => {},
				onNetworkProxy: (value) => {
					latest = value;
				},
				onError: () => {},
				onDirectory: () => {},
				onWorkspaces: () => {},
				onWorkspace: () => {},
				onOperation: () => {},
				onModels: () => {},
				onSessionChange: () => {},
				onView: () => {},
			},
		});
	const first = open();
	const second = open();
	const current = () => latest as NekoNetworkProxyState | null;
	try {
		await first.start();
		await second.start();
		await waitFor(() => current() !== null, "network proxy delivered");
		expect(current()).toMatchObject({ mode: "system", modeSource: "default", custom: null });
		await second.setNetworkProxy({
			mode: "custom",
			custom: { url: "http://127.0.0.1:7890", username: "alice", password: { kind: "set", value: SECRET }, bypass: [] },
		});
		await waitFor(() => current()?.mode === "custom", "change published");
		expect(current()).toMatchObject({ modeSource: "saved", custom: { hasPassword: true } });
		expect(JSON.stringify(current())).not.toContain(SECRET);
		await first.testNetworkProxy();
		await waitFor(() => current()?.test.state === "done", "test finished");
		expect(current()?.test.results).toHaveLength(1);
		await first.resetNetworkProxy();
		await waitFor(() => current()?.modeSource === "default", "reset published");
		expect(current()).toMatchObject({ mode: "system", custom: null, test: { state: "idle" } });
	} finally {
		first.dispose();
		second.dispose();
		await gateway.close();
		await rm(dir, { recursive: true, force: true });
	}
});
