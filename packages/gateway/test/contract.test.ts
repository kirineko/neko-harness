import { createHost, defineFacet } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { compile } from "@earendil-works/pi-schema";
import { expect, it } from "vitest";
import {
	ApprovalPreviewSchema,
	ChatViewSchema,
	CodemodeViewSchema,
	ComputerUseStateSchema,
	DefaultModelStateSchema,
	DirectoryStateSchema,
	decodeSubagentTarget,
	encodeSubagentTarget,
	GATEWAY_ADDRESS,
	NekoChat,
	NekoComputerUse,
	NekoDefaultModel,
	NekoSessionDirectory,
	NekoStorage,
	NekoSubagent,
} from "../src/contract.ts";
import { NekoMobileAdmin } from "../src/mobile/admin.ts";

it("validates Chord v2 contract params, closed method arguments, and snapshot delivery", async () => {
	const facet = defineFacet((host) => {
		host.serve(NekoDefaultModel, (_params, _principal, self) => {
			const w = self.writable<import("../src/contract.ts").NekoDefaultModelState>({
				effective: { provider: "deepseek", modelId: "deepseek-flash" },
				source: "default",
			});
			return {
				snapshot: self.derive([w], ([v]) => v),
				set: async (next) => {
					w.set({ effective: next, source: "saved" });
					return null;
				},
				clear: async () => null,
			};
		});
		host.serve(NekoSessionDirectory, (_params, _principal, self) => {
			const w = self.writable({ revision: 1, sessions: [] });
			return {
				snapshot: self.derive([w], ([v]) => v),
			};
		});
	});
	const host = createHost({ address: GATEWAY_ADDRESS, principal: { kind: "host" }, onError() {} });
	await host.load([{ name: "@neko-harness/gateway-test", facet }], BACKGROUND_CONTEXT);
	try {
		const [defaultModel, directory] = await Promise.all([
			host.get(NekoDefaultModel, {}, BACKGROUND_CONTEXT),
			host.get(NekoSessionDirectory, {}, BACKGROUND_CONTEXT),
		]);
		expect(directory.snapshot.value).toEqual({ revision: 1, sessions: [] });
		expect(defaultModel.snapshot.value).toEqual({
			effective: { provider: "deepseek", modelId: "deepseek-flash" },
			source: "default",
		});
		// Closed argument objects reject extra unknown fields and wrong types with invalid/args.
		await expect(
			defaultModel.set({ provider: "deepseek", modelId: "deepseek-chat", extra: true } as never, BACKGROUND_CONTEXT),
		).rejects.toMatchObject({ code: "invalid", reason: "args" });
		await expect(
			defaultModel.set({ provider: 123, modelId: "deepseek-chat" } as never, BACKGROUND_CONTEXT),
		).rejects.toMatchObject({ code: "invalid", reason: "args" });
		// Params are checked synchronously on get/hold with invalid/params.
		await expect(
			host.get(NekoChat, { sessionId: 42, attachmentId: "a1" } as never, BACKGROUND_CONTEXT),
		).rejects.toMatchObject({ code: "invalid", reason: "params" });
		expect(NekoMobileAdmin.name).toBe("neko.mobile-admin");
		expect(NekoSubagent.name).toBe("neko.subagent");
	} finally {
		await host.close(BACKGROUND_CONTEXT);
	}
});

it("encodes and decodes flat NekoSubagent target params round-trip", () => {
	expect(encodeSubagentTarget(42)).toBe("round:42");
	expect(encodeSubagentTarget("explore-1")).toBe("agent:explore-1");
	expect(decodeSubagentTarget("round:42")).toEqual({ kind: "round", taskId: 42 });
	expect(decodeSubagentTarget("agent:explore-1")).toEqual({ kind: "agent", agentId: "explore-1" });
	expect(decodeSubagentTarget("round:notanumber")).toBeUndefined();
	expect(decodeSubagentTarget("agent:")).toBeUndefined();
	expect(decodeSubagentTarget("other:1")).toBeUndefined();
	expect(compile(DirectoryStateSchema).check({ revision: 1, sessions: [{ id: 42 }] })).toBe(false);
});

it("round-trips the fork source of a directory entry and keeps it optional", () => {
	const base = {
		id: "2",
		workspaceRoot: "/w",
		lastUsedAt: 1,
		title: "t",
		firstPromptPreview: "p",
		createdAt: 1,
		lastMessageAt: null,
		model: null,
		status: "idle",
	};
	const check = compile(DirectoryStateSchema).check;
	expect(check({ revision: 1, sessions: [base] })).toBe(true);
	expect(check({ revision: 1, sessions: [{ ...base, forkedFrom: { sessionId: "1", entryId: 7 } }] })).toBe(true);
	expect(check({ revision: 1, sessions: [{ ...base, forkedFrom: { sessionId: 1, entryId: 7 } }] })).toBe(false);
	expect(check({ revision: 1, sessions: [{ ...base, forkedFrom: { sessionId: "1", entryId: "7" } }] })).toBe(false);
});

it("accepts only known default-model sources in states", () => {
	const state = { effective: { provider: "deepseek", modelId: "deepseek-flash" }, source: "default" };
	expect(compile(DefaultModelStateSchema).check(state)).toBe(true);
	expect(compile(DefaultModelStateSchema).check({ ...state, source: "saved" })).toBe(true);
	expect(compile(DefaultModelStateSchema).check({ ...state, source: "bogus" })).toBe(false);
	expect(compile(DefaultModelStateSchema).check({ effective: { provider: "deepseek" }, source: "default" })).toBe(
		false,
	);
	expect(compile(DefaultModelStateSchema).check({ source: "default" })).toBe(false);
	expect(NekoDefaultModel.version).toBe(1);
	expect(NekoDefaultModel.name).toBe("neko.default-model");
});

it("accepts codemode calls with and without a file path, running or finished", () => {
	const call = { id: 1, name: "read", args: "{}", durationMs: null, error: null };
	const view = (calls: unknown[]) => ({ calls, omitted: 0, fullOutputPath: null });
	for (const status of ["running", "ok"]) {
		expect(compile(CodemodeViewSchema).check(view([{ ...call, status, path: "src/a.ts" }]))).toBe(true);
		expect(compile(CodemodeViewSchema).check(view([{ ...call, status }]))).toBe(true);
	}
	expect(compile(CodemodeViewSchema).check(view([{ ...call, status: "ok", path: 1 }]))).toBe(false);
});

it("accepts nullable diff fields on tool items and streaming calls", () => {
	const baseView = {
		model: "deepseek/deepseek-chat",
		agent: { model: null, thinkingLevel: "off" },
		cwd: "/tmp",
		busy: false,
		status: null,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
		items: [],
		streaming: null,
	};
	const toolItem = {
		type: "tool",
		key: "t1",
		callId: "c1",
		name: "edit",
		summary: "src/a.ts (1 edits)",
		detail: null,
		phase: "done",
		isError: false,
		output: null,
		result: "done",
		durationMs: 12,
		note: null,
		diff: "+ 1 export const a = 1",
		diffAdded: 1,
		diffRemoved: 0,
	};
	const streamCall = {
		callId: "c2",
		name: "write",
		summary: "b.ts",
		detail: null,
		phase: "running",
		output: null,
		diff: null,
		diffAdded: null,
		diffRemoved: null,
	};
	const view = { ...baseView, items: [toolItem], streaming: { thinking: "", text: "", toolCalls: [streamCall] } };
	expect(compile(ChatViewSchema).check(view)).toBe(true);
	const truncatedView = {
		...view,
		items: [{ ...toolItem, diffTruncated: true }],
		streaming: { ...view.streaming, toolCalls: [{ ...streamCall, diffTruncated: true }] },
	};
	expect(compile(ChatViewSchema).check(truncatedView)).toBe(true);
	expect(compile(ChatViewSchema).check({ ...truncatedView, items: [{ ...toolItem, diffTruncated: "true" }] })).toBe(
		false,
	);
	// Fields are required-nullable: omitting them on a tool item is a contract violation.
	const missingDiff = {
		...view,
		items: [Object.fromEntries(Object.entries(toolItem).filter(([key]) => key !== "diff"))],
	};
	expect(compile(ChatViewSchema).check(missingDiff)).toBe(false);
});

it("validates optional system item payloads for subagent deliveries and compactions", () => {
	const view = {
		model: "deepseek/deepseek-chat",
		agent: { model: null, thinkingLevel: "off" },
		cwd: "/tmp",
		busy: false,
		status: null,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
		items: [] as unknown[],
		streaming: null,
	};
	const report = {
		kind: "final",
		agentId: "agent-7",
		roundId: 12,
		title: "Frontend",
		role: "coder",
		profileId: "project:web",
		status: "completed",
		report: "done",
	};
	const system = { type: "system", key: "e2", id: 2, text: "Subagent agent-7 round 12 completed: done" };
	const check = compile(ChatViewSchema).check;
	const compacted = { type: "system", key: "e3", id: 3, text: "[context compacted]" };
	expect(check({ ...view, items: [compacted, { ...compacted, key: "e4", id: 4, compactionSummary: "## Goal" }] })).toBe(
		true,
	);
	for (const compactionSummary of [123, {}, null]) {
		expect(check({ ...view, items: [{ ...compacted, compactionSummary }] })).toBe(false);
	}

	expect(check({ ...view, items: [{ ...system, subagentReport: [report, { ...report, kind: "blocked" }] }] })).toBe(
		true,
	);
	expect(check({ ...view, items: [system] })).toBe(true);
	expect(check({ ...view, items: [{ ...system, subagentReport: [{ ...report, status: "paused" }] }] })).toBe(false);
});

it("accepts the optional codemode view on tool items and streaming calls, and items without it", () => {
	const codemode = {
		calls: [{ id: 1, name: "read", args: '{"path":"a"}', status: "ok", durationMs: 4, error: null }],
		omitted: 0,
		fullOutputPath: null,
	};
	const toolItem = {
		type: "tool",
		key: "t1",
		callId: "c1",
		name: "codemode",
		summary: "text(a)",
		detail: null,
		phase: "done",
		isError: false,
		output: null,
		result: "done",
		durationMs: 12,
		note: null,
		diff: null,
		diffAdded: null,
		diffRemoved: null,
	};
	const streamCall = {
		callId: "c2",
		name: "codemode",
		summary: "x",
		detail: null,
		phase: "running",
		output: null,
		diff: null,
		diffAdded: null,
		diffRemoved: null,
	};
	const view = (item: object, call: object) => ({
		model: "deepseek/deepseek-chat",
		agent: { model: null, thinkingLevel: "off" },
		cwd: "/tmp",
		busy: false,
		status: null,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
		items: [item],
		streaming: { thinking: "", text: "", toolCalls: [call] },
	});
	expect(compile(ChatViewSchema).check(view(toolItem, streamCall))).toBe(true);
	expect(compile(ChatViewSchema).check(view({ ...toolItem, codemode }, { ...streamCall, codemode }))).toBe(true);
	const bad = { ...codemode, calls: [{ ...codemode.calls[0], status: "weird" }] };
	expect(compile(ChatViewSchema).check(view({ ...toolItem, codemode: bad }, streamCall))).toBe(false);
});

it("accepts additive storage response fields at every level while keeping requests closed", async () => {
	const files = { main: 1, wal: 0, shm: 0, journal: 0, extra: true };
	const group = { path: "/work", removed: false, missing: false, count: 1, archived: 0, bytes: 1, extra: true };
	const item = {
		id: 1,
		path: group.path,
		title: "a",
		bytes: 1,
		activity: 0,
		archived: false,
		busy: false,
		parent: null,
		forks: 0,
		extra: true,
	};
	const preview = {
		token: "a",
		count: 1,
		total: 1,
		bytes: 1,
		canSubmit: true,
		needsForks: false,
		rows: [{ ...item, reason: "", blocking: null }],
		extra: true,
	};
	const facet = defineFacet((host) => {
		host.serve(NekoStorage, () => ({
			summary: async () => ({ revision: 1, time: 1, free: 0, files, groups: [group], extra: true }),
			list: async () => ({ total: 1, items: [item], extra: true }),
			preview: async () => preview,
			page: async () => preview,
			vacuum: async () => ({ before: files, after: files, extra: true }),
			restore: async () => null,
			purge: async () => null,
		}));
	});
	const host = createHost({ address: GATEWAY_ADDRESS, principal: { kind: "host" }, onError() {} });
	await host.load([{ name: "@neko-harness/storage-test", facet }], BACKGROUND_CONTEXT);
	try {
		const storage = await host.get(NekoStorage, {}, BACKGROUND_CONTEXT);
		expect(await storage.summary(BACKGROUND_CONTEXT)).toMatchObject({ files, groups: [group], extra: true });
		expect(await storage.list({ revision: 1 }, BACKGROUND_CONTEXT)).toMatchObject({ items: [item], extra: true });
		expect(await storage.preview({ revision: 1, ids: [1] }, BACKGROUND_CONTEXT)).toEqual(preview);
		expect(await storage.vacuum({}, BACKGROUND_CONTEXT)).toEqual({ before: files, after: files, extra: true });
		for (const query of [
			{ revision: 1, extra: true },
			{ revision: 1, offset: -1 },
		])
			await expect(storage.list(query, BACKGROUND_CONTEXT)).rejects.toMatchObject({ code: "invalid", reason: "args" });
	} finally {
		await host.close(BACKGROUND_CONTEXT);
	}
});

it("validates ComputerUseStateSchema, computer_app preview, and ChatView.computerUse / tool.cua fields", () => {
	expect(NekoComputerUse.name).toBe("neko.computer-use");
	expect(
		compile(ApprovalPreviewSchema).check({
			kind: "computer_app",
			appId: "com.apple.calculator",
			displayId: "com.apple.calculator",
			appName: "Calculator",
			sensitive: false,
		}),
	).toBe(true);
	expect(
		compile(ComputerUseStateSchema).check({
			revision: 1,
			enabled: false,
			riskAcknowledged: false,
			capabilities: { allowForeground: true, allowClipboard: false, allowRecording: false },
			allowedApps: [],
			driver: {
				platform: "darwin",
				status: "ready",
				executablePath: "/usr/local/bin/cua-driver",
				appBundlePath: "/Applications/CuaDriver.app",
				version: "0.73.7",
				minVersion: "0.73.7",
				latestVersion: null,
				updateAvailable: false,
				unverifiedVersion: false,
				macPermissions: { accessibility: true, screenRecording: true },
				winPermissions: null,
				reason: null,
				checkedAt: 1,
			},
			install: { status: "idle", logTail: "", error: null, updatedAt: null },
			activeControl: null,
		}),
	).toBe(true);
	expect(
		compile(ChatViewSchema).check({
			model: "deepseek/deepseek-chat",
			agent: { model: null, thinkingLevel: "off" },
			cwd: "/tmp",
			busy: false,
			status: null,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
			computerUse: {
				available: true,
				holdingControl: true,
				appName: "Calculator",
				recordingActive: false,
				recordingDir: null,
			},
			items: [
				{
					type: "tool",
					key: "cua1",
					callId: "c1",
					name: "cua__click",
					summary: "click @10,20",
					detail: null,
					phase: "done",
					isError: false,
					output: null,
					result: "clicked",
					durationMs: 15,
					note: null,
					diff: null,
					diffAdded: null,
					diffRemoved: null,
					cua: { tool: "click", appName: "Calculator", effect: "verified" },
				},
			],
			streaming: null,
		}),
	).toBe(true);
});
