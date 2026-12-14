import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ToolTaskInput } from "@earendil-works/pi-durable";
import { type JsonRpcMessage, MCP_OUTPUT_MAX_BYTES, McpAuthRequiredError } from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import { SANDBOX_BUSY } from "../src/codemode.ts";
import type { CodemodeMode } from "../src/codemode-mode.ts";
import { McpManager, type McpTransportFactory } from "../src/mcp-manager.ts";
import { createMcpExtension } from "../src/mcp-tools.ts";
import { createNekoRuntime, type NekoRuntime } from "../src/runtime.ts";
import { listDelegations } from "../src/subagents.ts";

const model = { provider: "faux", modelId: "faux-1" };
const dirs: string[] = [];

const directory = () => {
	const d = realpathSync(mkdtempSync(join(tmpdir(), "neko-mcp-tools-")));
	dirs.push(d);
	return d;
};

afterEach(() => {
	for (const d of dirs.splice(0)) removeDirSync(d);
});

type Args = Parameters<typeof fauxToolCall>[1];

const call = (name: string, args: Args) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

const toolResults = async (runtime: NekoRuntime, id?: number) => {
	const conv =
		id === undefined ? runtime.conversation : (await runtime.harness.conversation(id as never, runtime.context))!;
	return (await conv.entries({ order: "ascending" }, 500, undefined, runtime.context)).items
		.flatMap((entry) => entry.model ?? [])
		.flatMap((m) => (m.role === "toolResult" ? [m] : []));
};

const resultText = (m: { content: { type: string; text?: string }[] }) => m.content.map((c) => c.text ?? "").join("");

function stopFixtureHelper(pidFile: string) {
	try {
		const pid = Number(readFileSync(pidFile, "utf8"));
		if (Number.isSafeInteger(pid) && pid > 0) process.kill(pid, "SIGKILL");
	} catch (error) {
		if (!["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
	}
}

function connectionGate() {
	return {
		start: Promise.withResolvers<void>(),
		list: Promise.withResolvers<void>(),
		outcome: "ready" as "ready" | "auth" | "error",
	};
}

function fakeTransportFactory(
	calls: Array<{ tool: string; args: Record<string, unknown> }>,
	toollessServers: ReadonlySet<string> = new Set(),
	gate?: ReturnType<typeof connectionGate>,
): McpTransportFactory {
	return (parsed) => {
		const { client, server } = createInMemoryTransportPair();
		void server.start();
		if (gate && parsed.name === "docs") {
			const start = client.start.bind(client);
			client.start = async () => {
				await gate.start.promise;
				if (gate.outcome === "auth") throw new McpAuthRequiredError(new Response(null, { status: 401 }));
				if (gate.outcome === "error") throw new Error("connection failed");
				await start();
			};
			const send = client.send.bind(client);
			client.send = async (msg) => {
				if ("method" in msg && msg.method === "tools/list") await gate.list.promise;
				return send(msg);
			};
		}
		server.onMessage((msg: JsonRpcMessage) => {
			if (!("method" in msg) || !("id" in msg) || msg.id === undefined) return;
			if (msg.method === "initialize") {
				void server.send({
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						protocolVersion: "2025-11-25",
						capabilities: { tools: {} },
						serverInfo: { name: "demo", version: "1.0.0" },
						...(!gate && { instructions: "Demo MCP server instructions." }),
					},
				});
				return;
			}
			if (msg.method === "tools/list") {
				void server.send({
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						tools: toollessServers.has(parsed.name)
							? []
							: [
									{
										name: "read_doc",
										description: "Read documentation entry",
										inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
										outputSchema: { type: "object", properties: { body: { type: "string" } } },
										annotations: { readOnlyHint: true },
									},
									{
										name: "delete_doc",
										description: "Delete documentation entry",
										annotations: { destructiveHint: true },
										inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
									},
								],
					},
				});
				return;
			}
			if (msg.method === "tools/call") {
				const params = msg.params as { name: string; arguments?: Record<string, unknown> };
				calls.push({ tool: params.name, args: params.arguments ?? {} });
				const body =
					params.arguments?.id === "huge"
						? "X".repeat(MCP_OUTPUT_MAX_BYTES + 4096)
						: `doc:${String(params.arguments?.id)}`;
				void server.send({
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						content: [{ type: "text", text: body }],
						structuredContent: { body },
					},
				});
			}
		});
		return client;
	};
}

function parseCodemodeJson<T>(text: string): T {
	const marker = "Output:\n";
	const idx = text.indexOf(marker);
	const body = idx === -1 ? text : text.slice(idx + marker.length);
	return JSON.parse(body.trim()) as T;
}

async function openRuntime(
	provider: ReturnType<typeof fauxProvider>["provider"],
	mode: CodemodeMode,
	transportFactory?: McpTransportFactory,
	codemodeLimits?: { maxWorkers: number; waitMs: number },
) {
	const dir = directory();
	return createNekoRuntime({
		storage: "memory",
		providers: [provider],
		model,
		cwd: dir,
		codemodeSettings: { mode },
		...(codemodeLimits && { codemodeLimits }),
		mcpConfigPath: join(dir, "mcp.json"),
		mcpAuthPath: join(dir, "mcp-auth.json"),
		mcpDisableWatch: true,
		...(transportFactory ? { mcpTransportFactory: transportFactory } : {}),
	});
}

it("refreshes declarations when empty discovery settles without tool or instruction changes", async () => {
	const dir = directory();
	const gate = connectionGate();
	const manager = new McpManager({
		configPath: join(dir, "mcp.json"),
		authPath: join(dir, "auth.json"),
		disableWatch: true,
		transportFactory: fakeTransportFactory([], new Set(["docs"]), gate),
	});
	const changes: string[] = [];
	try {
		await manager.start();
		manager.onToolsChange(() => changes.push(manager.offeredServers()[0]?.status ?? "absent"));
		await manager.upsertServer("docs", { transport: "stdio", command: "fake" });
		gate.start.resolve();
		gate.list.resolve();
		await manager.waitForReady();
		expect(changes).toEqual(["connecting", "connected"]);
		gate.outcome = "error";
		await manager.reconnect("docs");
		await manager.waitForReady();
		expect(changes.slice(-2)).toEqual(["connecting", "error"]);
		gate.start = Promise.withResolvers<void>();
		gate.outcome = "ready";
		await manager.reconnect("docs");
		const settling = manager.waitForReady();
		await manager.removeServer("docs");
		gate.start.resolve();
		await settling;
		expect(changes.slice(-2)).toEqual(["connecting", "absent"]);
		expect(manager.offeredServers()).toEqual([]);
	} finally {
		await manager.close();
	}
});

const docsServer = { transport: "http", url: "https://docs.example.test/mcp" } as const;

it("distinguishes connecting, empty, challenged and reconnecting with existing tools", async () => {
	const dir = directory();
	const gate = connectionGate();
	const empty = new Set(["docs"]);
	const manager = new McpManager({
		configPath: join(dir, "mcp.json"),
		authPath: join(dir, "auth.json"),
		disableWatch: true,
		transportFactory: fakeTransportFactory([], empty, gate),
	});
	const namespace = () => createMcpExtension(manager).namespaces?.[0];
	try {
		await manager.start();
		await manager.upsertServer("docs", docsServer);
		expect(namespace()?.pending).toBe(true);
		expect(namespace()?.description).not.toContain("/mcp");
		gate.start.resolve();
		gate.list.resolve();
		await manager.waitForReady();
		expect(namespace()?.pending).toBeUndefined();
		expect(namespace()?.description).not.toContain("/mcp");
		gate.outcome = "auth";
		await manager.reconnect("docs");
		await manager.waitForReady();
		expect(namespace()?.pending).toBeUndefined();
		expect(namespace()?.description).toContain("Web /settings/mcp or TUI /mcp");
		gate.outcome = "ready";
		empty.clear();
		await manager.reconnect("docs");
		await manager.waitForReady();
		gate.start = Promise.withResolvers<void>();
		await manager.reconnect("docs");
		expect(createMcpExtension(manager).tools?.[0]?.namespace?.pending).toBe(true);
		gate.start.resolve();
		await manager.waitForReady();
		expect(createMcpExtension(manager).tools?.[0]?.namespace?.pending).toBeUndefined();
	} finally {
		gate.start.resolve();
		gate.list.resolve();
		await manager.close();
	}
});

it.each(["on", "only"] as const)("discovers a connecting namespace without blocking other tools (%s)", async (mode) => {
	const gate = connectionGate();
	const faux = fauxProvider();
	const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
	const contexts: TranscriptContext[] = [];
	faux.setResponses([
		(ctx) => {
			contexts.push(ctx);
			return call("codemode", {
				code: `
const docs=await api("mcp__docs");
const search=await api({query:"read_doc"});
const other=await tools.mcp__archive.read_doc({id:"ok"});
return JSON.stringify({docs,search,body:other.structuredContent.body});`,
			});
		},
		fauxAssistantMessage("done"),
	]);
	const runtime = await openRuntime(faux.provider, mode, fakeTransportFactory(calls, new Set(), gate));
	try {
		await runtime.upsertMcpServer("archive", { transport: "stdio", command: "fake" });
		await runtime.waitForMcpReady();
		await runtime.upsertMcpServer("docs", docsServer);
		gate.start.resolve();
		await runtime.waitAnswer(await runtime.submit("discover"));
		expect(getCurrentSystemMessage(contexts[0]!.messages)?.sections?.codemode).toContain("mcp__docs (connecting");
		const [result] = await toolResults(runtime);
		const data = parseCodemodeJson<{ docs: string; search: string; body: string }>(resultText(result!));
		expect(data.docs).toContain("connecting");
		expect(data.docs).not.toContain("read_doc");
		expect(data.search).toContain("still connecting: mcp__docs");
		expect(data.body).toBe("doc:ok");
		expect(calls).toHaveLength(1);
	} finally {
		gate.list.resolve();
		await runtime.close();
	}
});

describe("MCP Durable tools integration", () => {
	it.skipIf(process.platform === "win32").each(["disable", "shutdown"] as const)(
		"finishes MCP %s when a detached helper holds the launcher pipes",
		async (operation) => {
			const runtime = await openRuntime(fauxProvider().provider, "off");
			const pidFile = join(directory(), "helper.pid");
			const launcher = fileURLToPath(new URL("fixtures/mcp-stdio-launcher.mjs", import.meta.url));
			let timer: ReturnType<typeof setTimeout> | undefined;
			try {
				await runtime.upsertMcpServer("launcher", {
					transport: "stdio",
					command: process.execPath,
					args: [launcher, pidFile],
				});
				await runtime.waitForMcpReady();
				expect(runtime.mcpSnapshot().servers[0]?.status).toBe("connected");
				const closed = operation === "disable" ? runtime.setMcpServerEnabled("launcher", false) : runtime.close();
				await Promise.race([
					closed,
					new Promise<never>((_, reject) => {
						timer = setTimeout(() => reject(new Error("MCP stdio shutdown exceeded its deadline")), 5_000);
					}),
				]);
				if (operation === "disable") expect(runtime.mcpSnapshot().servers[0]?.status).toBe("disabled");
			} finally {
				clearTimeout(timer);
				try {
					stopFixtureHelper(pidFile);
				} finally {
					await runtime.close();
				}
			}
		},
		15_000,
	);

	it("adds zero tool_search or mcp_servers overhead when no MCP servers are enabled", async () => {
		const contexts: TranscriptContext[] = [];
		const faux = fauxProvider();
		faux.setResponses([
			(ctx) => {
				contexts.push(ctx);
				return fauxAssistantMessage("ok");
			},
		]);
		const runtime = await openRuntime(faux.provider, "off");
		try {
			const agent = await runtime.conversation.agent(runtime.context);
			expect(agent.tools.map((t) => t.name)).not.toContain("tool_search");
			await runtime.waitAnswer(await runtime.submit("hello"));
			const sections = getCurrentSystemMessage(contexts[0]!.messages)?.sections ?? {};
			expect(sections.mcp_servers).toBeUndefined();
			const modelTools = (contexts[0] as { tools?: readonly { name: string }[] } | undefined)?.tools ?? [];
			expect(modelTools.map((t) => t.name)).not.toContain("tool_search");
		} finally {
			await runtime.close();
		}
	}, 30_000);

	it("discovers and calls MCP tools via tool_search in codemode: off and preserves loaded tools across plan mode", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const contexts: TranscriptContext[] = [];
		const faux = fauxProvider();
		faux.setResponses([
			(ctx) => {
				contexts.push(ctx);
				return call("tool_search", { query: "read documentation" });
			},
			call("mcp__docs__read_doc", { id: "huge" }),
			fauxAssistantMessage("done"),
		]);
		const runtime = await openRuntime(faux.provider, "off", fakeTransportFactory(calls));
		try {
			await runtime.upsertMcpServer("docs", { transport: "stdio", command: "fake", description: "Product docs" });
			await runtime.waitForMcpReady();

			const agentBefore = await runtime.conversation.agent(runtime.context);
			expect(agentBefore.tools.map((t) => t.name)).toContain("tool_search");
			expect(agentBefore.tools.map((t) => t.name)).not.toContain("mcp__docs__read_doc");

			await runtime.waitAnswer(await runtime.submit("read huge doc"));
			const sections = getCurrentSystemMessage(contexts[0]!.messages)?.sections ?? {};
			expect(sections.mcp_servers).toContain("mcp__docs");
			expect(calls).toEqual([{ tool: "read_doc", args: { id: "huge" } }]);

			const [, mcpResult] = await toolResults(runtime);
			expect(mcpResult?.isError).toBe(false);
			expect(resultText(mcpResult as never)).toContain("Warning: truncated output");

			// Entering and leaving plan mode preserves the tool_search-loaded MCP tool.
			await runtime.root.setPlanMode("plan");
			expect((await runtime.conversation.agent(runtime.context)).tools.map((t) => t.name)).toContain(
				"mcp__docs__read_doc",
			);
			await runtime.root.setPlanMode("normal");
			expect((await runtime.conversation.agent(runtime.context)).tools.map((t) => t.name)).toContain(
				"mcp__docs__read_doc",
			);
		} finally {
			await runtime.close();
		}
	}, 30_000);

	it.each(["on", "only"] as const)(
		"discovers separate MCP namespaces in codemode: %s and returns full results",
		async (mode) => {
			const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
			const contexts: TranscriptContext[] = [];
			const faux = fauxProvider();
			faux.setResponses([
				(ctx) => {
					contexts.push(ctx);
					return call("codemode", {
						code: `
const found = await searchTools("read documentation");
const ns = await describeNamespace("mcp__docs");
const docs = await api("mcp__docs");
const archive = await api("mcp__archive");
const hidden = await api("ask_user");
const res = await tools.mcp__docs__read_doc({ id: "huge" });
const other = await tools.mcp__archive.read_doc({ id: "archive" });
return JSON.stringify({ found: found.map((t) => t.name), hasInstructions: JSON.stringify(ns).includes("Demo MCP server"), docs, archive, hidden, len: res.structuredContent.body.length, other: other.structuredContent.body });
`,
					});
				},
				fauxAssistantMessage("done"),
			]);
			const runtime = await openRuntime(faux.provider, mode, fakeTransportFactory(calls));
			try {
				await runtime.upsertMcpServer("docs", { transport: "stdio", command: "fake", description: "Product docs" });
				await runtime.upsertMcpServer("archive", { transport: "stdio", command: "fake", description: "Archive" });
				await runtime.waitForMcpReady();

				const agent = await runtime.conversation.agent(runtime.context);
				expect(agent.tools.map((t) => t.name)).not.toContain("tool_search");

				await runtime.waitAnswer(await runtime.submit("inspect docs"));
				const sections = getCurrentSystemMessage(contexts[0]!.messages)?.sections ?? {};
				expect(sections.codemode).toContain("mcp__docs");
				expect(sections.codemode).toContain("mcp__archive");
				expect(sections.mcp_servers).toBeUndefined();

				const [res] = await toolResults(runtime);
				expect(res?.isError).toBe(false);
				const parsed = parseCodemodeJson<{
					found: string[];
					hasInstructions: boolean;
					docs: string;
					archive: string;
					hidden: string;
					len: number;
					other: string;
				}>(resultText(res as never));
				expect(parsed.found).toContain("mcp__docs__read_doc");
				expect(parsed.hasInstructions).toBe(true);
				expect(parsed.docs).toContain("read_doc");
				expect(parsed.docs).not.toContain("mcp__archive");
				expect(parsed.archive).toContain("read_doc");
				expect(parsed.archive).not.toContain("mcp__docs");
				expect(parsed.hidden).not.toContain("function ask_user");
				expect(parsed.len).toBe(MCP_OUTPUT_MAX_BYTES + 4096);
				expect(parsed.other).toBe("doc:archive");
			} finally {
				await runtime.close();
			}
		},
		30_000,
	);

	it.each(["on", "only"] as const)(
		"keeps the namespace of a server without tools visible to scripts in codemode: %s",
		async (mode) => {
			const contexts: TranscriptContext[] = [];
			const faux = fauxProvider();
			faux.setResponses([
				(ctx) => {
					contexts.push(ctx);
					return call("codemode", {
						code: `
const ns = await describeNamespace("mcp__pending");
const listed = await api("mcp__pending");
return JSON.stringify({ ns: ns ?? null, listed: String(listed) });
`,
					});
				},
				fauxAssistantMessage("done"),
			]);
			const runtime = await openRuntime(faux.provider, mode, fakeTransportFactory([], new Set(["pending"])));
			try {
				await runtime.upsertMcpServer("pending", { transport: "stdio", command: "fake", description: "Pending docs" });
				await runtime.waitForMcpReady();

				await runtime.waitAnswer(await runtime.submit("inspect pending"));
				const sections = getCurrentSystemMessage(contexts[0]!.messages)?.sections ?? {};
				expect(sections.codemode).toContain("mcp__pending");

				const [res] = await toolResults(runtime);
				expect(res?.isError).toBe(false);
				const parsed = parseCodemodeJson<{ ns: unknown; listed: string }>(resultText(res as never));
				expect(parsed.ns).not.toBeNull();
				expect(JSON.stringify(parsed.ns)).toContain("Pending docs");
				expect(parsed.listed).toContain("mcp__pending");
			} finally {
				await runtime.close();
			}
		},
		30_000,
	);

	it("declares tools upfront for exposure: direct servers", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const faux = fauxProvider();
		faux.setResponses([call("mcp__docs__read_doc", { id: "1" }), fauxAssistantMessage("done")]);
		const runtime = await openRuntime(faux.provider, "off", fakeTransportFactory(calls));
		try {
			await runtime.upsertMcpServer("docs", { transport: "stdio", command: "fake", exposure: "direct" });
			await runtime.waitForMcpReady();

			const offered = (await runtime.conversation.agent(runtime.context)).tools.map((t) => t.name);
			expect(offered).toContain("mcp__docs__read_doc");
			expect(offered).not.toContain("tool_search");
			await runtime.waitAnswer(await runtime.submit("read 1"));
			expect(calls).toEqual([{ tool: "read_doc", args: { id: "1" } }]);
		} finally {
			await runtime.close();
		}
	}, 30_000);

	it("checks permission approval for the registered tool when a script uses a namespace alias", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const faux = fauxProvider();
		faux.setResponses([
			call("codemode", { code: 'return await tools.mcp__docs.DeleteDoc({ id: "1" });' }),
			fauxAssistantMessage("done"),
		]);
		const runtime = await openRuntime(faux.provider, "on", fakeTransportFactory(calls));
		try {
			await runtime.upsertMcpServer("docs", { transport: "stdio", command: "fake" });
			await runtime.waitForMcpReady();
			await runtime.root.setPermissionMode("ask");
			const submit = await runtime.submit("Delete a doc");
			await expect
				.poll(() => runtime.root.approvals())
				.toMatchObject([{ toolName: "mcp__docs__delete_doc", status: "pending", viaCodemode: true }]);
			const [approval] = await runtime.root.approvals();
			expect(calls).toEqual([]);
			await runtime.root.decideApproval({ id: approval!.id, version: approval!.version, decision: "deny" });
			await runtime.waitAnswer(submit);
			expect(calls).toEqual([]);
		} finally {
			await runtime.close();
		}
	}, 30_000);

	it("blocks non-readOnly MCP tools in plan mode (direct and in codemode) while allowing readOnlyHint: true", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const faux = fauxProvider();
		faux.setResponses([
			call("codemode", {
				code: `
let writeErr = "";
try { await tools.mcp__docs.DeleteDoc({ id: "1" }); } catch (e) { writeErr = String(e.message ?? e); }
const ok = await tools.mcp__docs__read_doc({ id: "2" });
return JSON.stringify({ writeErr, ok: ok.structuredContent.body });
`,
			}),
			fauxAssistantMessage("planned"),
		]);
		const runtime = await openRuntime(faux.provider, "on", fakeTransportFactory(calls));
		try {
			await runtime.upsertMcpServer("docs", { transport: "stdio", command: "fake" });
			await runtime.waitForMcpReady();
			await runtime.root.setPlanMode("plan");

			await runtime.waitAnswer(await runtime.submit("check plan guards"));
			expect(calls).toEqual([{ tool: "read_doc", args: { id: "2" } }]);
			const [res] = await toolResults(runtime);
			const parsed = parseCodemodeJson<{ writeErr: string; ok: string }>(resultText(res as never));
			expect(parsed.writeErr).toContain("Plan mode is read-only");
			expect(parsed.ok).toBe("doc:2");
		} finally {
			await runtime.close();
		}
	}, 30_000);

	it("gives coder subagents MCP access while keeping explore and plan subagents isolated", async () => {
		const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
		const faux = fauxProvider();
		faux.setResponses([
			// Main delegates explore first, then coder.
			call("subagent", { action: "create", type: "explore", title: "Explore", task: "try mcp" }),
			// Explore child attempts to call mcp tool via codemode.
			call("codemode", {
				code: `
const hasTool = typeof tools.mcp__docs__read_doc === "function";
return "explore_has_mcp=" + hasTool;
`,
			}),
			fauxAssistantMessage("explore done"),
			// Main delegates coder.
			call("subagent", { action: "create", type: "coder", title: "Coder", task: "call mcp" }),
			// Coder child calls mcp tool via codemode.
			call("codemode", {
				code: `
const res = await tools.mcp__docs__read_doc({ id: "coder-1" });
return res.structuredContent.body;
`,
			}),
			fauxAssistantMessage("coder done"),
			fauxAssistantMessage("all done"),
		]);
		const runtime = await openRuntime(faux.provider, "on", fakeTransportFactory(calls));
		try {
			await runtime.upsertMcpServer("docs", { transport: "stdio", command: "fake" });
			await runtime.waitForMcpReady();

			await runtime.waitAnswer(await runtime.submit("delegate"));
			expect(calls).toEqual([{ tool: "read_doc", args: { id: "coder-1" } }]);
		} finally {
			await runtime.close();
		}
	}, 30_000);
});

async function pendingToolState(runtime: NekoRuntime) {
	const { tasks } = await runtime.harness.inspect(runtime.context);
	return tasks.find((task) => {
		const input = task.record.input as ToolTaskInput;
		return input?.kind === "nested" && input.namespace === "mcp__docs";
	})?.state;
}

async function waitForPendingTool(runtime: NekoRuntime) {
	await expect.poll(() => pendingToolState(runtime), { timeout: 3000 }).toMatchObject({ kind: "sleeping" });
}

type PendingOptions = {
	code: string;
	mode?: "on" | "only";
	policy?: "ask" | "plan";
};

async function withPendingCall(
	{ code, mode = "on", policy }: PendingOptions,
	check: (state: {
		runtime: NekoRuntime;
		gate: ReturnType<typeof connectionGate>;
		calls: Array<{ tool: string; args: Record<string, unknown> }>;
		finish: () => Promise<string>;
	}) => Promise<void>,
) {
	const gate = connectionGate();
	const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
	const faux = fauxProvider();
	faux.setResponses([call("codemode", { code }), fauxAssistantMessage("done")]);
	const runtime = await openRuntime(faux.provider, mode, fakeTransportFactory(calls, new Set(), gate));
	try {
		await runtime.upsertMcpServer("docs", docsServer);
		if (policy === "ask") await runtime.root.setPermissionMode("ask");
		if (policy === "plan") await runtime.root.setPlanMode("plan");
		const job = await runtime.submit("call while connecting");
		await waitForPendingTool(runtime);
		expect(calls).toEqual([]);
		await check({
			runtime,
			gate,
			calls,
			finish: async () => {
				await runtime.waitAnswer(job);
				return resultText((await toolResults(runtime))[0]!);
			},
		});
	} finally {
		gate.start.resolve();
		gate.list.resolve();
		await runtime.close();
	}
}

it.each([
	["on", "mcp__docs__read_doc"],
	["only", "MCP.Docs.ReadDoc"],
] as const)("resolves a delayed tool once with its full structured value (%s)", async (mode, name) => {
	await withPendingCall(
		{ mode, code: `const r=await tools.${name}({id:"huge"});return r.structuredContent.body.length;` },
		async ({ gate, calls, finish }) => {
			gate.start.resolve();
			gate.list.resolve();
			expect(await finish()).toContain(String(MCP_OUTPUT_MAX_BYTES + 4096));
			expect(calls).toEqual([{ tool: "read_doc", args: { id: "huge" } }]);
		},
	);
});

const pendingRead = 'return await tools.mcp__docs.read_doc({id:"1"}).catch(e=>e.message);';

it.each(["missing", "auth", "error", "remove"] as const)(
	"ends a pending call when discovery settles: %s",
	async (outcome) => {
		const code = outcome === "missing" ? pendingRead.replace("read_doc", "unknown") : pendingRead;
		await withPendingCall({ code }, async ({ runtime, gate, calls, finish }) => {
			if (outcome === "remove") await runtime.removeMcpServer("docs");
			if (outcome === "error" || outcome === "auth") gate.outcome = outcome;
			gate.start.resolve();
			gate.list.resolve();
			expect(await finish()).toContain(outcome === "missing" ? "has no such tool" : "has no tools");
			expect(calls).toEqual([]);
		});
	},
);

it.each(["abort", "deadline"])("does not dispatch after %s", async (outcome) => {
	const code = outcome === "abort" ? pendingRead : `// @options: {"timeout_ms": 1000}\n${pendingRead}`;
	await withPendingCall({ code }, async ({ runtime, gate, calls, finish }) => {
		if (outcome === "abort") await runtime.abort();
		else expect(await finish()).toMatch(/timed out|timeout/i);
		gate.start.resolve();
		gate.list.resolve();
		await runtime.waitForMcpReady();
		expect(runtime.mcpSnapshot().servers[0]?.status).toBe("connected");
		expect(calls).toEqual([]);
	});
});

it("keeps the original one-minute deadline across registry changes", async () => {
	const start = Date.now();
	const clock = vi.spyOn(Date, "now").mockReturnValue(start);
	try {
		await withPendingCall({ code: pendingRead }, async ({ runtime, calls, finish }) => {
			const deadline = { kind: "sleeping", until: start + 60_000 };
			expect(await pendingToolState(runtime)).toMatchObject(deadline);
			clock.mockReturnValue(start + 30_000);
			await runtime.upsertMcpServer("other", { transport: "stdio", command: "fake" });
			await expect.poll(() => runtime.mcpSnapshot().servers.find((s) => s.name === "other")?.status).toBe("connected");
			await expect.poll(() => pendingToolState(runtime)).toMatchObject(deadline);
			clock.mockReturnValue(start + 60_000);
			await runtime.removeMcpServer("other");
			expect(await finish()).toContain("still connecting after a minute");
			expect(calls).toEqual([]);
		});
	} finally {
		clock.mockRestore();
	}
});

it.each(["allow_once", "deny", "plan"] as const)("applies %s to a late-bound destructive alias", async (decision) => {
	await withPendingCall(
		{
			policy: decision === "plan" ? "plan" : "ask",
			code: 'return await tools.MCP.Docs.DeleteDoc({id:"1"}).catch(e=>e.message);',
		},
		async ({ runtime, gate, calls, finish }) => {
			gate.start.resolve();
			gate.list.resolve();
			if (decision === "plan") expect(await finish()).toContain("Plan mode is read-only");
			else {
				await expect
					.poll(() => runtime.root.approvals())
					.toMatchObject([
						{ toolName: "mcp__docs__delete_doc", viaCodemode: true, status: "pending", risk: ["mcp_destructive"] },
					]);
				const { id, version } = (await runtime.root.approvals())[0]!;
				expect(calls).toEqual([]);
				await runtime.root.decideApproval({ id, version, decision });
				await finish();
			}
			expect(calls).toEqual(decision === "allow_once" ? [{ tool: "delete_doc", args: { id: "1" } }] : []);
		},
	);
});

it.each(["coder", "explore", "plan"] as const)("filters pending namespaces for %s children", async (role) => {
	const gate = connectionGate();
	const faux = fauxProvider();
	faux.setResponses([
		call("subagent", { action: "create", type: role, title: "Inspect", task: "list tools" }),
		call("codemode", {
			code: 'return (await api("mcp__docs")).includes("mcp__docs (connecting:") ? "visible" : "hidden";',
		}),
		fauxAssistantMessage("child done"),
		fauxAssistantMessage("done"),
	]);
	const runtime = await openRuntime(faux.provider, "on", fakeTransportFactory([], new Set(), gate));
	try {
		await runtime.upsertMcpServer("docs", docsServer);
		await runtime.waitAnswer(await runtime.submit("delegate"));
		const [round] = await listDelegations(runtime.harness, runtime.conversation.id, runtime.context);
		const [result] = await toolResults(runtime, round!.childId);
		expect(result?.isError).toBe(false);
		expect(resultText(result!)).toContain(role === "coder" ? "visible" : "hidden");
	} finally {
		gate.start.resolve();
		gate.list.resolve();
		await runtime.close();
	}
});

it("frees the only worker when a pending MCP call is aborted", async () => {
	const faux = fauxProvider();
	const gate = connectionGate();
	const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
	const runtime = await openRuntime(faux.provider, "on", fakeTransportFactory(calls, new Set(), gate), {
		maxWorkers: 1,
		waitMs: 500,
	});
	try {
		await runtime.upsertMcpServer("docs", docsServer);
		const other = await runtime.createConversation();
		faux.setResponses([call("codemode", { code: pendingRead })]);
		await runtime.submit("wait for docs");
		await waitForPendingTool(runtime);
		const runOther = async () => {
			faux.setResponses([call("codemode", { code: 'return "worker available";' }), fauxAssistantMessage("done")]);
			await other.waitAnswer(await other.submit("run"));
			return (await toolResults(runtime, other.id)).at(-1)!;
		};
		const busy = await runOther();
		expect(busy.isError).toBe(true);
		expect(resultText(busy)).toContain(SANDBOX_BUSY);
		await runtime.abort();
		const resumed = await runOther();
		expect(resumed.isError).toBe(false);
		expect(resultText(resumed)).toContain("worker available");
		expect(calls).toEqual([]);
	} finally {
		gate.start.resolve();
		gate.list.resolve();
		await runtime.close();
	}
}, 15000);
