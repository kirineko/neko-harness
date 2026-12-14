import { JSDOM } from "jsdom";
import * as React from "react";
import { expect, it, vi } from "vitest";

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
const { PurgeModal } = await import("../src/client/components/storage-dialogs.tsx");
const { StoragePanel } = await import("../src/client/components/storage-panel.tsx");

import type { StorageApi } from "../src/client/components/storage-panel.tsx";

const { act } = React;

const data = {
	revision: 1,
	time: 1,
	free: 1024,
	files: { main: 2048, wal: 50, shm: 12, journal: 0 },
	groups: [{ path: "/work", archived: 1, count: 2, bytes: 4096, removed: true, missing: true }],
};

function render() {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	const summary = vi.fn(async () => data);
	const api = {
		summary,
		list: vi.fn<StorageApi["list"]>(async () => ({ total: 0, items: [] })),
		restore: vi.fn(),
		preview: vi.fn(),
		page: vi.fn(),
		purge: vi.fn(),
		vacuum: vi.fn(),
	};
	const connect = vi.fn(() => api as StorageApi);
	const show = async (ready = true) => {
		await act(async () => root.render(<StoragePanel connect={connect} ready={ready} />));
	};
	const click = async (label: string) => {
		const b = [...host.querySelectorAll("button")].find((el) => el.textContent?.includes(label));
		expect(b, label).toBeDefined();
		await act(async () => b!.click());
	};
	return {
		api,
		connect,
		host,
		show,
		click,
		close: () => {
			act(() => root.unmount());
			host.remove();
		},
	};
}

it("renders estimates, retries unavailable storage and ignores stale refreshes", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.summary.mockRejectedValueOnce(Error("STORAGE_UNSUPPORTED"));
	await show();
	expect(host.textContent).toContain("不支持");
	await click("重新统计");
	expect(host.textContent).toContain("4.0 KiB");
	expect(host.textContent).toContain("已移除");
	const stale = Promise.withResolvers<typeof data>();
	api.summary.mockReturnValueOnce(stale.promise);
	await click("重新统计");
	api.summary.mockResolvedValueOnce({ ...data, groups: [] });
	await click("重新统计");
	await act(async () => stale.resolve(data));
	expect(host.textContent).toContain("没有匹配");
});

const item = {
	id: 7,
	title: "Stored",
	activity: 1,
	archived: true,
	busy: false,
	path: "/work",
	parent: null,
	forks: 0,
	bytes: 128,
};

const sessions = (total: number) =>
	Array.from({ length: total }, (_, i) => ({ ...item, id: i + 1, title: `Session ${i + 1}`, archived: i === 0 }));

const serve = (api: ReturnType<typeof render>["api"], total: number) => {
	const all = sessions(total);
	api.list.mockImplementation(async (q) => ({ total, items: all.slice(q.offset ?? 0, (q.offset ?? 0) + 50) }));
};

const titles = (host: HTMLElement) =>
	[...host.querySelectorAll("li li label span.block.font-medium")].map((x) => x.textContent);

it("keeps selections across pages, clears on switching and reloads after restore", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.summary.mockResolvedValue({ ...data, groups: [...data.groups, { ...data.groups[0]!, path: "/other" }] });
	serve(api, 51);
	await show();
	await click("/work");
	await act(async () => host.querySelector<HTMLInputElement>("li li input[type=checkbox]")!.click());
	await click("下一页");
	expect(host.textContent).toContain("已选 1");
	await click("/other");
	expect(host.textContent).toContain("已选 0");
	await click("恢复");
	expect(api.restore).toHaveBeenCalledWith({ id: 1 });
	expect(api.summary).toHaveBeenCalledTimes(2);
});

it("shows ten sessions per page and asks the gateway again only when a page leaves its 50-row chunk", async ({
	onTestFinished,
}) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	serve(api, 120);
	await show();
	await click("/work");
	expect(titles(host)).toEqual(Array.from({ length: 10 }, (_, i) => `Session ${i + 1}`));
	expect(host.querySelector("nav")?.textContent).toContain("1–10 / 120");
	for (let i = 0; i < 4; i++) await click("下一页");
	expect(titles(host)[0]).toBe("Session 41");
	expect(api.list).toHaveBeenCalledTimes(1);
	await click("下一页");
	expect(api.list).toHaveBeenCalledTimes(2);
	expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 50 }));
	expect(titles(host)[0]).toBe("Session 51");
	expect(host.querySelector("nav")?.textContent).toContain("51–60 / 120");
	await click("下一页");
	expect(api.list).toHaveBeenCalledTimes(2);
	await click("上一页");
	await click("上一页");
	expect(api.list).toHaveBeenCalledTimes(3);
	expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0 }));
	expect(titles(host)[0]).toBe("Session 41");
});

it("keeps the previous page on screen while the next gateway chunk loads", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	serve(api, 120);
	await show();
	await click("/work");
	for (let i = 0; i < 4; i++) await click("下一页");
	const pending = Promise.withResolvers<{ total: number; items: ReturnType<typeof sessions> }>();
	api.list.mockReturnValueOnce(pending.promise);
	await click("下一页");
	expect(host.querySelector("[aria-busy=true]")).not.toBeNull();
	expect(titles(host)[0]).toBe("Session 41");
	await act(async () => pending.resolve({ total: 120, items: sessions(120).slice(50, 100) }));
	expect(host.querySelector("[aria-busy=true]")).toBeNull();
	expect(titles(host)[0]).toBe("Session 51");
});

it("returns to the first page when a filter changes and when a refresh shrinks the list", async ({
	onTestFinished,
}) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	serve(api, 120);
	await show();
	await click("/work");
	await click("下一页");
	await click("下一页");
	expect(titles(host)[0]).toBe("Session 21");
	const select = host.querySelector<HTMLSelectElement>('select[aria-label="排序方式"]')!;
	await act(async () => {
		select.value = "activity";
		select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
	expect(titles(host)[0]).toBe("Session 1");
	await click("下一页");
	await click("下一页");
	await click("下一页");
	serve(api, 12);
	api.summary.mockResolvedValue({ ...data, revision: 2 });
	await click("重新统计");
	expect(titles(host)).toEqual(["Session 11", "Session 12"]);
	expect(host.querySelector("nav")?.textContent).toContain("11–12 / 12");
});

it("pages through workspaces ten at a time, collapsing the open one and restarting on search", async ({
	onTestFinished,
}) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	const groups = Array.from({ length: 25 }, (_, i) => ({
		...data.groups[0]!,
		path: `/ws/${String(i + 1).padStart(2, "0")}`,
	}));
	api.summary.mockResolvedValue({ ...data, groups });
	api.list.mockResolvedValue({ total: 1, items: [item] });
	await show();
	const heads = () => [...host.querySelectorAll("h3 button")].map((b) => b.textContent?.match(/\/ws\/\d+/)?.[0]);
	expect(heads()).toHaveLength(10);
	expect(heads()[0]).toBe("/ws/01");
	await click("/ws/03");
	expect(expanded(host)[2]).toBe("true");
	await click("下一页");
	expect(heads()[0]).toBe("/ws/11");
	expect(expanded(host).every((x) => x === "false")).toBe(true);
	await click("下一页");
	expect(heads()).toEqual(["/ws/21", "/ws/22", "/ws/23", "/ws/24", "/ws/25"]);
	expect(host.querySelector("section nav")?.textContent).toContain("21–25 / 25");
	const box = host.querySelector<HTMLInputElement>('input[aria-label="搜索工作区路径"]')!;
	await act(async () => type(box, "/ws/1"));
	expect(heads()[0]).toBe("/ws/10");
	expect(heads()).toHaveLength(10);
	await act(async () => type(box, "/ws/2"));
	expect(heads()).toHaveLength(6);
	expect(host.querySelector("section nav")).toBeNull();
});

dom.window.HTMLDialogElement.prototype.showModal = function () {
	this.open = true;
};

dom.window.HTMLDialogElement.prototype.close = function () {
	this.open = false;
};

async function dialogClick(label: string) {
	const b = [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find((el) => el.textContent === label);
	expect(b, label).toBeDefined();
	await act(async () => b!.click());
}

const preview = {
	token: "one",
	count: 1,
	total: 1,
	bytes: 128,
	needsForks: false,
	canSubmit: true,
	rows: [{ ...item, reason: "", blocking: null }],
};

it("requires another confirmation after expanding forks and locks a pending deletion", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.preview
		.mockResolvedValueOnce({ ...preview, canSubmit: false, needsForks: true })
		.mockResolvedValue({ ...preview, token: "two" });
	await show();
	await click("/work");
	await click("删除全部会话");
	expect(api.preview).toHaveBeenCalledWith(expect.objectContaining({ path: "/work" }));
	await dialogClick("选中全部关联分叉");
	expect(api.purge).not.toHaveBeenCalled();
	await dialogClick("取消");
	expect(api.purge).not.toHaveBeenCalled();
	await click("删除全部会话");
	api.purge.mockRejectedValueOnce(Error("STORAGE_STALE"));
	await dialogClick("确认永久删除");
	expect(document.body.textContent).toContain("过期");
	await dialogClick("取消");
	await click("删除全部会话");
	const wait = Promise.withResolvers<void>();
	api.purge.mockReturnValueOnce(wait.promise);
	await dialogClick("确认永久删除");
	await dialogClick("正在维护，请稍候…");
	expect(api.purge).toHaveBeenCalledTimes(2);
	await act(async () => wait.resolve());
	expect(host.textContent).toContain("已删除 1");
});

it.for([30, 90, 180])("previews a strict %i day cutoff", async (n, { onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.preview.mockResolvedValue(preview);
	await show();
	await click("/work");
	const select = host.querySelector<HTMLSelectElement>('select[aria-label="按最后活动时间筛选"]')!;
	const time = Date.now();
	await act(async () => {
		select.value = String(n);
		select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
	await click(`清理 ${n} 天前的会话`);
	expect(Math.abs(api.preview.mock.calls[0]![0].before - time + n * 86400000)).toBeLessThan(2000);
});

it("reports busy and low space, keeps zero reduction and refreshes on reconnect", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	await show();
	for (const [code, detail] of [
		["STORAGE_BUSY", "忙碌"],
		["STORAGE_SPACE", "空间不足"],
		["STORAGE_CLOSE_FAILED", "维护未提交"],
	] as const) {
		api.vacuum.mockRejectedValueOnce(Error(code));
		await click("压缩数据库");
		await dialogClick("压缩数据库");
		expect(document.body.textContent).toContain(detail);
		await dialogClick("取消");
	}
	api.vacuum.mockResolvedValue({ before: data.files, after: data.files });
	await click("压缩数据库");
	await dialogClick("压缩数据库");
	await show(false);
	await show(true);
	expect(host.textContent).toContain("减少 0 B");
	expect(api.summary).toHaveBeenCalledTimes(2);
});

const second = { ...data.groups[0]!, path: "/other", bytes: 1024, removed: false, missing: false };
const two = { ...data, groups: [data.groups[0]!, second] };

const expanded = (host: HTMLElement) =>
	[...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].map((b) => b.getAttribute("aria-expanded"));

const region = (button: HTMLElement) => document.getElementById(button.getAttribute("aria-controls") ?? "");

function type(input: HTMLInputElement, value: string) {
	const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
	set.call(input, value);
	input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
}

it("opens a workspace's sessions inside its own row, one workspace at a time", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.summary.mockResolvedValue(two);
	api.list.mockResolvedValue({ total: 1, items: [item] });
	await show();
	expect(expanded(host)).toEqual(["false", "false"]);
	await click("/work");
	const [first, other] = host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]");
	expect(expanded(host)).toEqual(["true", "false"]);
	expect(region(first!)?.closest("li")).toBe(first!.closest("li"));
	expect(region(first!)?.textContent).toContain("Stored");
	expect(other!.closest("li")!.textContent).not.toContain("Stored");
	await click("/other");
	expect(expanded(host)).toEqual(["false", "true"]);
	expect(host.querySelectorAll("section[aria-labelledby][id]").length).toBe(1);
	await click("/other");
	expect(expanded(host)).toEqual(["false", "false"]);
	expect(host.textContent).not.toContain("Stored");
});

it("keeps the open workspace while the search still matches it and collapses it otherwise", async ({
	onTestFinished,
}) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.summary.mockResolvedValue(two);
	api.list.mockResolvedValue({ total: 1, items: [item] });
	await show();
	await click("/work");
	const box = host.querySelector<HTMLInputElement>('input[aria-label="搜索工作区路径"]')!;
	await act(async () => type(box, "wor"));
	expect(expanded(host)).toEqual(["true"]);
	await act(async () => type(box, "oth"));
	expect(expanded(host)).toEqual(["false"]);
	await act(async () => type(box, ""));
	expect(expanded(host)).toEqual(["false", "false"]);
});

it("shows totals, the usage split and the statistics time", async ({ onTestFinished }) => {
	const { api, host, show, close } = render();
	onTestFinished(close);
	api.summary.mockResolvedValue(two);
	await show();
	const text = host.textContent ?? "";
	expect(text).toContain("2.1 KiB");
	expect(text).toMatch(/有效数据\s*1\.0 KiB/);
	expect(text).toMatch(/内部可复用\s*1\.0 KiB/);
	expect(text).toContain("WAL 50 B · SHM 12 B · Journal 0 B");
	expect(text).toContain("统计于");
	expect([...host.querySelectorAll("dl > div")].map((x) => x.textContent)).toEqual(["工作区2", "会话4", "已归档2"]);
});

it("keeps the previous statistics visible while refreshing", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	await show();
	const pending = Promise.withResolvers<typeof data>();
	api.summary.mockReturnValueOnce(pending.promise);
	await click("重新统计");
	expect(host.textContent).toContain("4.0 KiB");
	expect(host.querySelector("svg.animate-spin")).not.toBeNull();
	await act(async () => pending.resolve({ ...data, groups: [] }));
	expect(host.textContent).toContain("没有匹配");
	expect(host.querySelector("svg.animate-spin")).toBeNull();
});

it("selects the whole page without touching busy sessions", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.list.mockResolvedValue({
		total: 3,
		items: [
			{ ...item, id: 1, archived: false },
			{ ...item, id: 2, archived: false, busy: true },
			{ ...item, id: 3, archived: false },
		],
	});
	await show();
	await click("/work");
	const all = host.querySelector<HTMLInputElement>('input[aria-label="选择本页全部会话"]')!;
	const rows = () => [...host.querySelectorAll<HTMLInputElement>("li li input[type=checkbox]")];
	expect(rows().map((x) => x.disabled)).toEqual([false, true, false]);
	await act(async () => all.click());
	expect(rows().map((x) => x.checked)).toEqual([true, false, true]);
	expect(host.textContent).toContain("已选 2 个");
	await act(async () => rows()[0]!.click());
	expect(all.indeterminate).toBe(true);
	await act(async () => all.click());
	expect(host.textContent).toContain("已选 2 个");
	await act(async () => all.click());
	expect(host.textContent).toContain("已选 0 个");
	await act(async () => rows()[2]!.click());
	await click("永久删除");
	expect(api.preview).toHaveBeenCalledWith(expect.objectContaining({ ids: [3], revision: 1 }));
});

it("names the scope in the confirmation and lets the success notice be dismissed", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.preview.mockResolvedValue(preview);
	api.purge.mockResolvedValue(undefined);
	await show();
	await click("清理全部已归档");
	expect(api.preview).toHaveBeenCalledWith({ revision: 1, archived: true, includeForks: false });
	expect(document.querySelector("dialog")?.textContent).toContain("全部工作区");
	expect(document.querySelector("dialog")?.textContent).toContain("已归档");
	await dialogClick("确认永久删除");
	const notice = host.querySelector("output");
	expect(notice?.textContent).toContain("已删除 1");
	await act(async () => notice!.querySelector("button")!.click());
	expect(host.textContent).not.toContain("已删除 1");
});

it("shows the cutoff of an age-based cleanup in the confirmation", async ({ onTestFinished }) => {
	const { api, show, click, close } = render();
	onTestFinished(close);
	api.preview.mockResolvedValue(preview);
	await show();
	await click("/work");
	const select = document.querySelector<HTMLSelectElement>('select[aria-label="按最后活动时间筛选"]')!;
	await act(async () => {
		select.value = "90";
		select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
	await click("清理 90 天前的会话");
	const text = document.querySelector("dialog")?.textContent ?? "";
	expect(text).toContain("/work");
	expect(text).toContain("早于");
});

it("explains that deleting all sessions equals selecting everything and names that scope in the confirmation", async ({
	onTestFinished,
}) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.preview.mockResolvedValue(preview);
	await show();
	await click("/work");
	const bulk = host.querySelector('section[aria-label="整个工作区"]')!;
	expect(bulk.textContent).toContain("不限于当前页");
	expect(bulk.textContent).toContain("删除已归档的 1 个会话");
	expect(bulk.textContent).toContain("删除全部 2 个会话，等同于全选后点「永久删除」");
	expect(bulk.textContent).not.toContain("天前的会话");
	expect(host.textContent).not.toContain("清空工作区历史");
	await click("删除全部会话");
	expect(api.preview).toHaveBeenCalledWith({ revision: 1, path: "/work", includeForks: false });
	const dialog = document.querySelector("dialog")?.textContent ?? "";
	expect(dialog).toContain("/work");
	expect(dialog).toContain("全部会话");
	await dialogClick("取消");
	await click("清理已归档");
	expect(api.preview).toHaveBeenLastCalledWith({ revision: 1, path: "/work", archived: true, includeForks: false });
	expect(document.querySelector("dialog")?.textContent).not.toContain("全部会话");
});

it("draws the three filters as equally sized fields with their own arrow", async ({ onTestFinished }) => {
	const { host, show, click, close } = render();
	onTestFinished(close);
	await show();
	await click("/work");
	const selects = [...host.querySelectorAll<HTMLSelectElement>("section select")];
	expect(selects.map((s) => s.getAttribute("aria-label"))).toEqual(["按状态筛选", "按最后活动时间筛选", "排序方式"]);
	for (const s of selects) {
		expect(s.className).toContain("appearance-none");
		expect(s.className).toContain("h-10");
		expect(s.parentElement?.querySelector("svg.pointer-events-none")).not.toBeNull();
	}
	expect(host.querySelector<HTMLInputElement>('section input[type="search"]')!.className).toContain("h-10");
});

it("marks sessions that forks depend on right in the list", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	api.list.mockResolvedValue({
		total: 3,
		items: [
			{ ...item, id: 1, archived: false, forks: 2 },
			{ ...item, id: 2, archived: false, parent: 1 },
			{ ...item, id: 3, archived: false },
		],
	});
	await show();
	await click("/work");
	const rows = [...host.querySelectorAll("li li input[type=checkbox]")].map((box) => box.closest("li")!);
	const marks = rows.map((row) => row.querySelector("span[title]")?.textContent ?? "");
	expect(marks).toEqual(["受分叉保护 ×2", "", ""]);
	expect(rows[0]!.querySelector("span[title]")!.getAttribute("title")).toContain("有 2 个分叉依赖它");
	expect(rows[1]!.textContent).toContain("分叉自 #1");
	expect(rows[1]!.textContent).not.toContain("受分叉保护");
});

it("handles a synchronous disconnect while opening the session list", async ({ onTestFinished }) => {
	const { connect, host, show, click, close } = render();
	onTestFinished(close);
	await show();
	connect.mockImplementationOnce(() => {
		throw Error("STORAGE_UNSUPPORTED");
	});
	await click("/work");
	expect(host.textContent).toContain("不支持");
});

it("keeps the list available for retry after a restore error", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	serve(api, 2);
	api.restore.mockRejectedValueOnce(Error("STORAGE_BUSY")).mockResolvedValueOnce(null);
	await show();
	await click("/work");
	await click("恢复");
	expect(host.textContent).toContain("忙碌");
	expect(titles(host)).toEqual(["Session 1", "Session 2"]);
	await click("恢复");
	expect(api.restore).toHaveBeenCalledTimes(2);
	expect(host.textContent).not.toContain("忙碌");
});

it("locks old rows during refresh and drops selections on revision change", async ({ onTestFinished }) => {
	const { api, host, show, click, close } = render();
	onTestFinished(close);
	serve(api, 2);
	await show();
	await click("/work");
	const checkbox = () => host.querySelector<HTMLInputElement>("li li input[type=checkbox]")!;
	await act(async () => checkbox().click());
	expect(host.textContent).toContain("已选 1");
	const summary = Promise.withResolvers<typeof data>();
	api.summary.mockReturnValueOnce(summary.promise);
	await click("重新统计");
	expect(checkbox().disabled).toBe(true);
	await click("永久删除");
	expect(api.preview).not.toHaveBeenCalled();
	const list = Promise.withResolvers<{ total: number; items: ReturnType<typeof sessions> }>();
	api.list.mockReturnValueOnce(list.promise);
	await act(async () => summary.resolve({ ...data, revision: 2 }));
	expect(host.textContent).toContain("已选 0");
	expect(checkbox().disabled).toBe(true);
	await act(async () => list.resolve({ total: 1, items: sessions(1) }));
	expect(checkbox().disabled).toBe(false);
	expect(checkbox().checked).toBe(false);
});

it("clears a previous preview failure when requesting another selection", async ({ onTestFinished }) => {
	const { api, connect, close } = render();
	const root = createRoot(document.createElement("div"));
	onTestFinished(() => {
		act(() => root.unmount());
		close();
	});
	api.preview.mockRejectedValueOnce(Error("STORAGE_STALE")).mockResolvedValueOnce(preview);
	const show = (id: number) =>
		act(async () =>
			root.render(
				<PurgeModal selection={{ revision: 1, ids: [id] }} connect={connect} close={() => {}} done={() => {}} />,
			),
		);
	await show(6);
	expect(document.body.textContent).toContain("过期");
	await show(7);
	expect(document.body.textContent).not.toContain("过期");
	expect(document.body.textContent).toContain("将删除 1 个会话");
});
