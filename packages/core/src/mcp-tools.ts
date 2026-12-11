import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	type Agent,
	defineExtension,
	type Extension,
	section,
	type ToolExecutionApi,
	type ToolNamespace,
	type ToolRegistration,
	wrapSection,
	wrapTool,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { createToolSearchExtension } from "@earendil-works/pi-durable/tool-search";
import {
	createMcpResultSchema,
	type McpOutputSaver,
	mcpNamespace,
	normalizeMcpInputSchema,
} from "@earendil-works/pi-mcp";
import { CODEMODE_NAME } from "./codemode-mode.ts";
import type { McpManager, OfferedMcpServer, OfferedMcpTool } from "./mcp-manager.ts";
import { formatMcpCallResult } from "./mcp-result.ts";
import { blockedMcpTool } from "./plan.ts";
import { PlanDoc } from "./plan-doc.ts";

export const MCP_EXTENSION_NAME = "neko-mcp";
export const TOOL_SEARCH_EXTENSION_NAME = "tool-search";

/**
 * Install `tool_search` only when at least one deferred MCP server is enabled.
 * When empty, the extension carries no tools so zero-MCP sessions pay zero overhead.
 */
export function createMcpToolSearchExtension(hasDeferredMcp: boolean): Extension {
	return hasDeferredMcp ? createToolSearchExtension() : defineExtension({ name: TOOL_SEARCH_EXTENSION_NAME });
}

function outputSaver(api: ToolExecutionApi, context: Context): McpOutputSaver | undefined {
	const env = api.env;
	if (!env) return undefined;
	return async (data, extension) => {
		const dir = await env.createTempDir("neko-mcp-", context);
		if (!dir.ok) throw new Error(dir.error.message);
		const filePath = `${dir.value}/output${extension}`;
		const written = await env.writeFile(filePath, data, context);
		if (!written.ok) throw new Error(written.error.message);
		return filePath;
	};
}

function namespaceOf(server: OfferedMcpServer): ToolNamespace {
	const name = mcpNamespace(server.name);
	const summary = server.summary?.split(/\r?\n/, 1)[0] || `Tools of the MCP server "${server.name}".`;
	const signInHint =
		server.status === "auth_required" || (server.oauthSupported && server.tools.length === 0)
			? " Ask the user to sign in from Web /settings/mcp or TUI /mcp."
			: "";
	return {
		name,
		description: `${summary}${signInHint}`,
		...(server.instructions !== undefined ? { instructions: server.instructions } : {}),
	};
}

/**
 * Durable derives namespaces from the tools an extension brings, so a server without callable tools has to be added to
 * the agent by hand wherever `codemode` reads it: the prompt section and the script's own `api.agent()` lookups.
 */
function withEmptyServers(agent: Agent, emptyServers: readonly Extension[]): Agent {
	return { ...agent, extensions: [...agent.extensions, ...emptyServers] };
}

function withAgent(api: ToolExecutionApi, agent: ToolExecutionApi["agent"]): ToolExecutionApi {
	const descriptors = { ...Object.getOwnPropertyDescriptors(api), agent: { value: agent, enumerable: true } };
	return Object.defineProperties({}, descriptors) as ToolExecutionApi;
}

type McpAuthGuard = (
	toolName: string,
	args: Record<string, unknown>,
	api: ToolExecutionApi,
	context: Context,
) => Promise<void>;

function createToolRegistration(
	manager: McpManager,
	server: OfferedMcpServer,
	item: OfferedMcpTool,
	namespace: ToolNamespace,
	assertAuthorized?: McpAuthGuard,
): ToolRegistration {
	const title = item.tool.title ?? item.tool.annotations?.title;
	return {
		name: item.registeredName,
		namespace,
		description: item.tool.description?.trim() || title || `MCP tool ${item.tool.name} from server ${server.name}`,
		parameters: normalizeMcpInputSchema(item.tool.inputSchema),
		...(server.exposure === "direct" ? {} : { deferred: true as const }),
		replay: "unsafe",
		structuredOutputSchema: createMcpResultSchema(item.tool.outputSchema),
		async execute(args, api, context) {
			if ((await api.snapshot(PlanDoc, api.conversationId, context))?.mode === "plan" && !item.readOnly) {
				throw new Error(blockedMcpTool(item.registeredName));
			}
			if (assertAuthorized) {
				await assertAuthorized(item.registeredName, args as Record<string, unknown>, api, context);
			}
			const result = await manager.callTool(server.name, item.tool.name, args as Record<string, unknown>, {
				...(context.abortSignal ? { signal: context.abortSignal } : {}),
			});
			const formatted = await formatMcpCallResult(server.name, item.tool.name, result, outputSaver(api, context));
			return {
				output: formatted.output,
				isError: formatted.isError,
				details: {
					server: server.name,
					tool: item.tool.name,
					...(formatted.fullOutputPath ? { fullOutputPath: formatted.fullOutputPath } : {}),
				},
				structuredOutput: formatted.structuredOutput as JsonValue,
			};
		},
	};
}

/**
 * Single hot-swappable Durable extension (`neko-mcp`) exposing all enabled global MCP servers:
 * - Tools named `mcp__<server>__<tool>` (deferred by default, or direct when `exposure: "direct"`).
 * - Native per-tool namespaces; servers with no tools yet get a virtual namespace in `codemode` (prompt and script).
 * - `mcp_servers` prompt section rendered only when `codemode` is off and deferred servers exist.
 */
export function createMcpExtension(manager: McpManager, assertAuthorized?: McpAuthGuard): Extension {
	const offered = manager.offeredServers();
	if (offered.length === 0) return defineExtension({ name: MCP_EXTENSION_NAME });

	const tools: ToolRegistration[] = [];
	const emptyServers: Extension[] = [];
	for (const server of offered) {
		const namespace = namespaceOf(server);
		for (const item of server.tools) {
			tools.push(createToolRegistration(manager, server, item, namespace, assertAuthorized));
		}
		if (server.tools.length === 0) emptyServers.push({ name: `mcp:${server.name}`, namespace });
	}

	const codemodeToolRef = { name: CODEMODE_TOOL_NAME } as ToolRegistration;
	const deferredServers = offered.filter((server) => server.exposure !== "direct");
	const serversSection = section("mcp_servers", (input) => {
		if (deferredServers.length === 0) return undefined;
		if (input.agent.extensions.some((ext) => ext.name === CODEMODE_NAME)) return undefined;
		const lines = deferredServers.map((server) => {
			const head = `- ${mcpNamespace(server.name)} (tool_search)`;
			const signIn = server.status === "auth_required" ? " [sign-in required: Web /settings/mcp or TUI /mcp]" : "";
			return server.summary ? `${head}: ${server.summary}${signIn}` : `${head}${signIn}`;
		});
		return [
			"MCP servers whose tools are not declared upfront. Use `tool_search` to load matching tools before calling them.",
			...lines,
		].join("\n");
	});

	return defineExtension({
		name: MCP_EXTENSION_NAME,
		tools,
		sections: [serversSection],
		...(emptyServers.length > 0 && {
			wraps: [
				wrapSection("codemode", (base) => ({
					...base,
					render: (input, context) =>
						base.render({ ...input, agent: withEmptyServers(input.agent, emptyServers) }, context),
				})),
				wrapTool(codemodeToolRef, (base) => ({
					...base,
					execute: (args, api, context) =>
						base.execute(
							args,
							withAgent(api, async (inner) => withEmptyServers(await api.agent(inner), emptyServers)),
							context,
						),
				})),
			],
		}),
	});
}
