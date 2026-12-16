import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
	defineExtension,
	type Extension,
	section,
	type ToolExecutionApi,
	type ToolNamespace,
	type ToolRegistration,
} from "@earendil-works/pi-durable";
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

export function createMcpOutputSaver(
	api: ToolExecutionApi,
	context: Context,
	prefix = "neko-mcp-",
): McpOutputSaver | undefined {
	const env = api.env;
	if (!env) return undefined;
	return async (data, extension) => {
		const dir = await env.createTempDir(prefix, context);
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
		server.status === "auth_required" ? " Ask the user to sign in from Web /settings/mcp or TUI /mcp." : "";
	return {
		name,
		description: `${summary}${signInHint}`,
		...(server.status === "connecting" && { pending: true }),
		...(server.instructions !== undefined ? { instructions: server.instructions } : {}),
	};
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
			const formatted = await formatMcpCallResult(
				server.name,
				item.tool.name,
				result,
				createMcpOutputSaver(api, context),
			);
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
 * - Declare empty namespaces too so prompts and script discovery retain sign-in instructions.
 * - `mcp_servers` prompt section rendered only when `codemode` is off and deferred servers exist.
 */
export function createMcpExtension(manager: McpManager, assertAuthorized?: McpAuthGuard): Extension {
	const offered = manager.offeredServers();
	if (offered.length === 0) return defineExtension({ name: MCP_EXTENSION_NAME });

	const tools: ToolRegistration[] = [];
	const namespaces: ToolNamespace[] = [];
	for (const server of offered) {
		const namespace = namespaceOf(server);
		for (const item of server.tools) {
			tools.push(createToolRegistration(manager, server, item, namespace, assertAuthorized));
		}
		if (server.tools.length === 0) namespaces.push(namespace);
	}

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
		namespaces,
	});
}
