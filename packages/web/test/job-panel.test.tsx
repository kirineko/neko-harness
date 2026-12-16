import type { WireJobOutput, WireJobSummary } from "@neko-harness/gateway/contract";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

Object.assign(dom.window, {
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { JobPanel } = await import("../src/client/components/job-panel.tsx");
const { JobReportCard } = await import("../src/client/components/job-report-card.tsx");
const { appActions } = await import("../src/client/lib/bootstrap.ts");

const makeJob = (jobId: string, extra: Partial<WireJobSummary> = {}): WireJobSummary => ({
	jobId,
	title: `title-${jobId}`,
	command: `run ${jobId}`,
	cwd: "/work",
	status: "running",
	startedAt: 1000,
	endedAt: null,
	exitCode: null,
	outputBytes: 0,
	...extra,
});

const makeOutput = (job: WireJobSummary, text: string, offset: number): WireJobOutput => ({
	job,
	text,
	offset,
	truncated: false,
	dropped: 0,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
	vi.useFakeTimers();
	localStorage.clear();
	document.body.innerHTML = "";
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(async () => {
	await act(async () => root.unmount());
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const buttonByText = (label: string) =>
	[...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes(label));

it("long-polls incrementally, recovers from transient errors via retry/backoff, filters locally, and copies displayed output", async () => {
	const job = makeJob("j1", { roundId: 7 });
	const calls: Array<{ since: number | undefined; waitMs: number | undefined }> = [];
	const queue: Array<() => Promise<WireJobOutput>> = [
		async () => makeOutput(job, "info boot\nerror boom\ninfo ready\n", 30),
		async () => {
			throw new Error("network blip");
		},
		async () => makeOutput({ ...job, status: "stopped", endedAt: 5000 }, "error second\n", 43),
	];
	vi.spyOn(appActions, "jobOutput").mockImplementation(async (_sessionId, _jobId, since, options) => {
		calls.push({ since, waitMs: options?.waitMs });
		const next = queue.shift();
		if (!next) return makeOutput(job, "", since ?? 0);
		return next();
	});
	const copied: string[] = [];
	Object.defineProperty(dom.window.navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: async (text: string) => {
				copied.push(text);
			},
		},
	});

	await act(async () => {
		root.render(React.createElement(JobPanel, { sessionId: "s1", jobs: [job], open: true, onClose: () => {} }));
	});
	expect(host.textContent).toContain("轮次 #7");
	expect(calls).toEqual([{ since: undefined, waitMs: undefined }]);
	expect(host.querySelector("[data-testid='job-output']")?.textContent).toContain("info boot");

	// Advance past initial short reschedule to hit the second (failing) long-poll call.
	await act(async () => {
		await vi.advanceTimersByTimeAsync(60);
	});
	expect(calls).toEqual([
		{ since: undefined, waitMs: undefined },
		{ since: 30, waitMs: 20_000 },
	]);
	expect(host.querySelector("[role='alert']")?.textContent).toContain("network blip");

	// Click manual Retry button to recover immediately.
	await act(async () => {
		buttonByText("重试")!.click();
	});
	expect(calls).toEqual([
		{ since: undefined, waitMs: undefined },
		{ since: 30, waitMs: 20_000 },
		{ since: 30, waitMs: 20_000 },
	]);
	expect(host.querySelector("[role='alert']")).toBeNull();
	expect(host.querySelector("[data-testid='job-output']")?.textContent).toContain("error second");

	// Filter locally without mutating the underlying buffer, then copy displayed lines.
	const input = host.querySelector<HTMLInputElement>("input[type='search']")!;
	await act(async () => {
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "error");
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	expect(host.querySelector("[data-testid='job-output']")?.textContent).toBe("error boom\nerror second");
	expect(host.textContent).toContain("2 / 5 行");

	await act(async () => {
		buttonByText("复制输出")!.click();
	});
	expect(copied).toEqual(["error boom\nerror second"]);

	// Clearing the filter restores the untouched full buffer.
	await act(async () => {
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "");
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	expect(host.querySelector("[data-testid='job-output']")?.textContent).toContain("info boot");
	expect(host.querySelector("[data-testid='job-output']")?.textContent).toContain("error second");
});

it("supports one-click takeover for running coder jobs and restart for terminal/lost jobs", async () => {
	const coderJob = makeJob("j1", { roundId: 9, startedAt: 2000 });
	const lostJob = makeJob("j2", { status: "lost", reason: "restart", endedAt: 1500, startedAt: 1000 });
	const restartedJob = makeJob("j3", { command: lostJob.command, cwd: lostJob.cwd, startedAt: 3000 });
	vi.spyOn(appActions, "jobOutput").mockImplementation(async (_sessionId, jobId) =>
		makeOutput(jobId === "j3" ? restartedJob : jobId === "j2" ? lostJob : coderJob, `out-${jobId}`, 6),
	);
	const takeoverSpy = vi.spyOn(appActions, "roundAction").mockResolvedValue(undefined as never);
	const restartSpy = vi.spyOn(appActions, "jobRestart").mockResolvedValue(restartedJob);

	await act(async () => {
		root.render(
			React.createElement(JobPanel, { sessionId: "s1", jobs: [coderJob, lostJob], open: true, onClose: () => {} }),
		);
	});
	// Newest (j1) is selected by default and has Takeover.
	await act(async () => {
		buttonByText("接管")!.click();
	});
	expect(takeoverSpy).toHaveBeenCalledWith("s1", 9, { jobId: "j1" });

	// Select lost job j2 and click Restart; no arbitrary command input exists in the panel.
	expect(host.querySelectorAll("input:not([type='search'])")).toHaveLength(0);
	await act(async () => {
		buttonByText("j2")!.click();
	});
	await act(async () => {
		buttonByText("重新运行")!.click();
	});
	expect(restartSpy).toHaveBeenCalledWith("s1", "j2");

	// When the view pushes the new j3 job, Detail switches to j3 automatically.
	await act(async () => {
		root.render(
			React.createElement(JobPanel, {
				sessionId: "s1",
				jobs: [coderJob, lostJob, restartedJob],
				open: true,
				onClose: () => {},
			}),
		);
	});
	expect(host.querySelector("[data-testid='job-output']")?.textContent).toContain("out-j3");
});

it("renders coalesced multi-job report cards with each job's status and foldable output", async () => {
	const text = [
		'[Background job j1 "api" exited, exit code 0]\nCommand: npm run api\nLast output (use the job tool\'s output action with jobId "j1" for more):\napi done',
		'[Background job j2 "worker" failed, exit code 1]\nCommand: npm run worker\nLast output (use the job tool\'s output action with jobId "j2" for more):\nworker crash',
	].join("\n\n");
	const jobs = [
		makeJob("j1", { status: "exited", exitCode: 0, endedAt: 2000 }),
		makeJob("j2", { status: "failed", exitCode: 1, endedAt: 2500 }),
	];

	await act(async () => {
		root.render(
			React.createElement(JobReportCard, {
				text,
				jobId: "j1",
				jobIds: ["j1", "j2"],
				jobs,
			}),
		);
	});
	expect(host.querySelector("[data-job-report='j1,j2']")).not.toBeNull();
	expect(host.textContent).toContain("后台任务回报（2 个）");
	expect(host.textContent).toContain("后台任务 j1");
	expect(host.textContent).toContain("后台任务 j2");
	expect(host.querySelectorAll("details")).toHaveLength(2);
	expect(host.textContent).toContain("api done");
	expect(host.textContent).toContain("worker crash");
});

it("automatically retries jobOutput with exponential backoff and clears the error on recovery", async () => {
	const job = makeJob("j1");
	let attempt = 0;
	vi.spyOn(appActions, "jobOutput").mockImplementation(async () => {
		attempt++;
		if (attempt === 1) throw new Error("temporary failure");
		return makeOutput({ ...job, status: "exited", exitCode: 0, endedAt: 4000 }, "recovered output\n", 17);
	});

	await act(async () => {
		root.render(React.createElement(JobPanel, { sessionId: "s1", jobs: [job], open: true, onClose: () => {} }));
	});
	expect(attempt).toBe(1);
	expect(host.querySelector("[role='alert']")?.textContent).toContain("temporary failure");

	// Not retried before 1000ms initial backoff.
	await act(async () => {
		await vi.advanceTimersByTimeAsync(900);
	});
	expect(attempt).toBe(1);

	// Retried at 1000ms, clearing the error and showing output.
	await act(async () => {
		await vi.advanceTimersByTimeAsync(150);
	});
	expect(attempt).toBe(2);
	expect(host.querySelector("[role='alert']")).toBeNull();
	expect(host.querySelector("[data-testid='job-output']")?.textContent).toContain("recovered output");
});

it("performs a final non-blocking fetch when a running jobOutput response arrives after the view marks the job terminal", async () => {
	const runningJob = makeJob("j1", { status: "running" });
	const exitedJob = makeJob("j1", { status: "exited", exitCode: 0, endedAt: 5000 });
	let resolveFirst!: (out: WireJobOutput) => void;
	const calls: Array<{ since: number | undefined; waitMs: number | undefined }> = [];
	vi.spyOn(appActions, "jobOutput").mockImplementation((_sessionId, _jobId, since, options) => {
		calls.push({ since, waitMs: options?.waitMs });
		if (calls.length === 1) {
			return new Promise<WireJobOutput>((resolve) => {
				resolveFirst = resolve;
			});
		}
		return Promise.resolve(makeOutput(exitedJob, "final line\n", 20));
	});

	await act(async () => {
		root.render(React.createElement(JobPanel, { sessionId: "s1", jobs: [runningJob], open: true, onClose: () => {} }));
	});
	// View announces completion while the first (running) jobOutput response is still in flight.
	await act(async () => {
		root.render(React.createElement(JobPanel, { sessionId: "s1", jobs: [exitedJob], open: true, onClose: () => {} }));
	});
	// The stale in-flight response arrives with running status and earlier bytes.
	await act(async () => {
		resolveFirst(makeOutput(runningJob, "early line\n", 11));
	});
	// Detail must schedule an immediate final non-blocking read to drain "final line".
	await act(async () => {
		await vi.advanceTimersByTimeAsync(10);
	});
	expect(calls).toEqual([
		{ since: undefined, waitMs: undefined },
		{ since: 11, waitMs: undefined },
	]);
	expect(host.querySelector("[data-testid='job-output']")?.textContent).toBe("early line\nfinal line\n");
});
