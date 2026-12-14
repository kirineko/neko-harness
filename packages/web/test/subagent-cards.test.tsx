import type { Delegation, SubagentReport } from "@neko-harness/core";
import { JSDOM } from "jsdom";
import * as React from "react";
import { beforeEach, expect, it, vi } from "vitest";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { SubagentCallCard, SubagentReportCard } = await import("../src/client/components/subagent-cards.tsx");

async function mount(element: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	return { host, unmount: () => act(async () => root.unmount()) };
}

const buttons = (host: HTMLElement, label: string) =>
	[...host.querySelectorAll("button")].filter((button) => button.textContent === label);

beforeEach(() => {
	document.body.innerHTML = "";
});

const report = (over: Partial<SubagentReport>): SubagentReport => ({
	kind: "final",
	agentId: "agent-1",
	roundId: 1,
	title: "Survey",
	role: "explore",
	status: "completed",
	report: "Found it.",
	...over,
});

it("lists reports in delivery order with the status of each round", async () => {
	const open = vi.fn();
	const { host, unmount } = await mount(
		<SubagentReportCard
			onOpen={open}
			reports={[
				report({ agentId: "agent-2", roundId: 4, title: "Second finished first", status: "failed", report: "Broke." }),
				report({ agentId: "agent-1", roundId: 3, title: "First started", profileId: "user:reviewer" }),
			]}
		/>,
	);
	try {
		const entries = [...host.querySelectorAll("[data-report-kind]")];
		expect(entries.map((entry) => entry.querySelector("h3")?.textContent)).toEqual([
			"Second finished first",
			"First started",
		]);
		expect(host.textContent).toContain("子智能体回报 · 2 条");
		expect(host.textContent).toContain("user:reviewer");
		expect(entries[0]?.textContent).toContain("失败");
		expect(entries[1]?.textContent).toContain("已完成");
		await act(async () => buttons(host, "查看")[1]!.click());
		expect(open).toHaveBeenCalledWith(3);
	} finally {
		await unmount();
	}
});

it("folds long reports, keeps a blocker open and says when a report was cut", async () => {
	const long = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
	const { host, unmount } = await mount(
		<SubagentReportCard
			reports={[
				report({ roundId: 1, report: long, truncated: true }),
				report({ roundId: 2, kind: "blocked", status: "running", report: long }),
				report({ roundId: 3, kind: "progress", status: "running", report: "Halfway." }),
			]}
		/>,
	);
	try {
		const [folded, blocked, progress] = [...host.querySelectorAll("[data-report-kind]")];
		expect(folded?.querySelector("button[aria-expanded=false]")).toBeTruthy();
		expect(blocked?.querySelector("button[aria-expanded=true]")).toBeTruthy();
		expect(progress?.querySelector("button[aria-expanded]")).toBeNull();
		expect(folded?.textContent).toContain("报告过长，已截断。");
		expect(blocked?.textContent).toContain("需要决策");
		expect(progress?.textContent).toContain("进度");
		await act(async () => buttons(folded as HTMLElement, "展开全文")[0]!.click());
		expect(folded?.querySelector("button[aria-expanded=true]")).toBeTruthy();
		expect(buttons(folded as HTMLElement, "收起")).toHaveLength(1);
	} finally {
		await unmount();
	}
});

it("shows the sub-agent call as a card that opens its panel", async () => {
	const open = vi.fn();
	const round = {
		parentId: 1,
		taskId: 6,
		callId: "c",
		childId: 9,
		role: "coder",
		profileId: "user:fixer",
		title: "Patch the loop",
		createdAt: 1_000,
		startedAt: 1_000,
		endedAt: null,
		status: "running",
		report: null,
		agentId: "agent-9",
		background: true,
		approvalCount: 2,
	} satisfies Delegation;
	const { host, unmount } = await mount(<SubagentCallCard round={round} onOpen={open} />);
	try {
		expect(host.textContent).toContain("user:fixer");
		expect(host.textContent).toContain("Patch the loop");
		expect(host.textContent).toContain("agent-9");
		expect(host.textContent).toContain("后台执行");
		expect(host.textContent).toContain("待审批 2");
		expect(host.textContent).toContain("运行中");
		await act(async () => host.querySelector("button")!.click());
		expect(open).toHaveBeenCalledTimes(1);
	} finally {
		await unmount();
	}
});
