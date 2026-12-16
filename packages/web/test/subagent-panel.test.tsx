import type { SubagentSummary } from "@neko-harness/core";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chatView } from "./support/interaction-fixtures.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	HTMLElement: dom.window.HTMLElement,
	FormData: dom.window.FormData,
	IS_REACT_ACT_ENVIRONMENT: true,
});

Object.assign(dom.window.HTMLElement.prototype, { scrollTo() {}, scrollIntoView() {} });

Object.assign(dom.window, {
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { SubagentPanel } = await import("../src/client/components/subagent-panel.tsx");
const { appActions } = await import("../src/client/lib/bootstrap.ts");
const { storeActions } = await import("../src/client/lib/store.ts");
const { SUBAGENT_COLLAPSED_KEY } = await import("../src/client/lib/subagent-layout.ts");

const entry: SubagentSummary = {
	agentId: "agent-36654",
	parentId: 1,
	childId: 36654,
	role: "coder",
	title: "Coder-A frontend",
	status: "idle",
	activeRoundId: null,
	lastRoundId: 7,
	roundCount: 1,
	taskTitle: "Coder-A frontend",
	approvalCount: 0,
	createdAt: 0,
};

const round = {
	taskId: 7,
	status: "completed",
	background: true,
	round: 1,
	createdAt: 1000,
	endedAt: 47_000,
	progress: [{ id: 1, text: "Ran the tests" }],
};

const job = {
	jobId: "job-2",
	roundId: 7,
	title: "sleep",
	command: "sleep 30",
	cwd: "/w",
	status: "exited",
	startedAt: 1000,
	endedAt: 31_000,
	exitCode: 0,
	outputBytes: 0,
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
	localStorage.clear();
	document.body.innerHTML = "";
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	const child = {
		...chatView({ busy: false }),
		usage: { input: 3908, output: 1005, cacheRead: 0, cacheWrite: 0, cost: 0.0397 },
		rounds: [round],
	};
	vi.spyOn(appActions, "subagent").mockReturnValue({
		view: {
			subscribe: (listener: (value: unknown) => void) => {
				listener(child);
				return () => {};
			},
		},
		error: "",
		stop: vi.fn(),
		history: vi.fn(),
		getImage: vi.fn(),
	} as unknown as ReturnType<typeof appActions.subagent>);
	storeActions.setPhase("ready");
	storeActions.setOperation(false);
	storeActions.setSession("parent-session");
	storeActions.setView(chatView({ busy: false, jobs: [job] as never }));
});

afterEach(async () => {
	await act(async () => root.unmount());
	vi.restoreAllMocks();
});

async function mount() {
	await act(async () =>
		root.render(
			React.createElement(SubagentPanel, {
				entries: [entry],
				selected: entry.agentId,
				open: true,
				onSelect: () => {},
				onClose: () => {},
			}),
		),
	);
}

const toggle = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const byText = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;

it("shows the agent, mode, round, usage and duration on one line", async () => {
	await mount();
	const line = host.querySelector("header p")!;
	const parts = [...line.children].filter((child) => !child.hasAttribute("aria-hidden"));
	expect(parts.map((part) => part.textContent)).toEqual([
		"agent-36654",
		"后台执行",
		"第 1 轮",
		"↑3908 ↓1005 · $0.0397",
		"46s",
	]);
	expect(line.className).toContain("whitespace-nowrap");
	expect(line.querySelector("br")).toBeNull();
});

it("folds the status line and each activity area, and remembers it", async () => {
	await mount();
	expect(host.textContent).toContain("sleep 30");
	expect(host.textContent).toContain("Ran the tests");

	await act(async () => toggle("收起状态").click());
	expect(host.querySelector("header p")).toBeNull();
	expect(toggle("展开状态").getAttribute("aria-expanded")).toBe("false");
	// The title row stays, so a folded agent is still identifiable.
	expect(host.querySelector("header h2")?.textContent).toBe("Coder-A frontend");

	await act(async () => byText("后台任务").click());
	expect(host.textContent).not.toContain("sleep 30");
	expect(byText("后台任务").getAttribute("aria-expanded")).toBe("false");
	expect(host.textContent).toContain("Ran the tests");

	await act(async () => byText("进度备注").click());
	expect(host.textContent).not.toContain("Ran the tests");
	expect(JSON.parse(localStorage.getItem(SUBAGENT_COLLAPSED_KEY)!)).toEqual({ status: true, notes: true, jobs: true });

	await act(async () => root.unmount());
	root = createRoot(host);
	await mount();
	expect(host.querySelector("header p")).toBeNull();
	expect(host.textContent).not.toContain("sleep 30");

	await act(async () => byText("后台任务").click());
	expect(host.textContent).toContain("sleep 30");
});

it("keeps a newer draft when an earlier send completes", async () => {
	const running = { ...round, status: "running", endedAt: null };
	vi.mocked(appActions.subagent).mockReturnValue({
		view: {
			subscribe: (listener: (value: unknown) => void) => {
				listener({ ...chatView({ busy: true }), rounds: [running] });
				return () => {};
			},
		},
		error: "",
		stop: vi.fn(),
		history: vi.fn(),
		getImage: vi.fn(),
	} as unknown as ReturnType<typeof appActions.subagent>);
	const sends: { message: string; key: string }[] = [];
	const finish: (() => void)[] = [];
	vi.spyOn(appActions, "roundAction").mockImplementation((async (_session: string, _round: number, body: never) => {
		sends.push(body);
		await new Promise<void>((resolve) => finish.push(resolve));
	}) as never);
	await act(async () =>
		root.render(
			React.createElement(SubagentPanel, {
				entries: [{ ...entry, status: "running", activeRoundId: 7 }],
				selected: entry.agentId,
				open: true,
				onSelect: () => {},
				onClose: () => {},
			}),
		),
	);
	const input = host.querySelector<HTMLInputElement>("input[name=message]")!;
	const type = async (value: string) =>
		act(async () => {
			Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
			input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
	const send = async () =>
		act(async () => {
			input.form!.requestSubmit();
		});
	await type("first");
	await send();
	await type("second, still being typed");
	await act(async () => finish[0]!());
	expect(input.value).toBe("second, still being typed");

	await send();
	expect(sends.map((s) => s.message)).toEqual(["first", "second, still being typed"]);
	await act(async () => finish[1]!());
	expect(input.value).toBe("");

	// An untouched draft is cleared as before.
	await type("third");
	await send();
	await act(async () => finish[2]!());
	expect(input.value).toBe("");
});

const waitingSection = () => host.querySelector("section[aria-label='待送达的补充指令']");

const pushChild = (queued: unknown[]) => {
	const running = { ...round, status: "running", endedAt: null };
	const listeners: ((value: unknown) => void)[] = [];
	vi.mocked(appActions.subagent).mockReturnValue({
		view: {
			subscribe: (listener: (value: unknown) => void) => {
				listeners.push(listener);
				listener({ ...chatView({ busy: true }), rounds: [running], queued });
				return () => {};
			},
		},
		error: "",
		stop: vi.fn(),
		history: vi.fn(),
		getImage: vi.fn(),
	} as unknown as ReturnType<typeof appActions.subagent>);
	return (next: unknown[]) => {
		for (const listener of listeners) listener({ ...chatView({ busy: true }), rounds: [running], queued: next });
	};
};

const render = (extra: Partial<SubagentSummary> = {}) =>
	act(async () =>
		root.render(
			React.createElement(SubagentPanel, {
				entries: [{ ...entry, status: "running", activeRoundId: 7, ...extra }],
				selected: entry.agentId,
				open: true,
				onSelect: () => {},
				onClose: () => {},
			}),
		),
	);

it("lists the instructions still waiting for the sub-agent and drops them once it places them", async () => {
	const update = pushChild([
		{ id: 44, mode: "steer", preview: "also check the docs", images: 0 },
		{ id: 45, mode: "steer", preview: "", images: 1 },
	]);
	await render();
	const section = waitingSection()!;
	expect(section.textContent).toContain("待送达 · 2");
	expect(section.textContent).toContain("子智能体完成当前步骤后收到");
	expect([...section.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
		"排队中also check the docs",
		"排队中（仅图片）",
	]);
	// It sits between the transcript and the send form, like the main chat's queue above its composer.
	expect(section.nextElementSibling?.tagName).toBe("FORM");

	await act(async () => update([{ id: 45, mode: "steer", preview: "", images: 1 }]));
	expect(waitingSection()!.textContent).toContain("待送达 · 1");
	await act(async () => update([]));
	expect(waitingSection()).toBeNull();
});

it("does not list waiting instructions in a fork's frozen history", async () => {
	pushChild([{ id: 44, mode: "steer", preview: "also check the docs", images: 0 }]);
	await render({ historyThrough: 5 });
	expect(waitingSection()).toBeNull();
});

it("reads subagent job output incrementally with since offset and long-poll waitMs", async () => {
	vi.useFakeTimers();
	try {
		const runningJob = { ...job, status: "running", endedAt: null, exitCode: null };
		storeActions.setView(chatView({ busy: false, jobs: [runningJob] as never }));
		pushChild([]);
		const calls: Array<{ since: number | undefined; waitMs: number | undefined }> = [];
		const responses = [
			{ job: runningJob, text: "first\n", offset: 6, truncated: false, dropped: 0 },
			{
				job: { ...runningJob, status: "exited", exitCode: 0, endedAt: 5000 },
				text: "second\n",
				offset: 13,
				truncated: false,
				dropped: 0,
			},
		];
		vi.spyOn(appActions, "jobOutput").mockImplementation(async (_sessionId, _jobId, since, options) => {
			calls.push({ since, waitMs: options?.waitMs });
			return responses.shift() as never;
		});

		await render();
		await act(async () => byText("输出").click());
		expect(calls).toEqual([{ since: undefined, waitMs: undefined }]);
		expect(host.textContent).toContain("first");

		await act(async () => {
			await vi.advanceTimersByTimeAsync(60);
		});
		expect(calls).toEqual([
			{ since: undefined, waitMs: undefined },
			{ since: 6, waitMs: 20_000 },
		]);
		expect(host.textContent).toContain("first\nsecond");
	} finally {
		vi.useRealTimers();
	}
});
