/**
 * MCP tool result formatting built directly on `@earendil-works/pi-mcp`'s
 * `toMcpModelContent` and `limitMcpContent`.
 */

import {
	type CallToolResult,
	type LlmContent,
	limitMcpContent,
	type McpOutputSaver,
	toMcpModelContent,
} from "@earendil-works/pi-mcp";

/**
 * Produce both the bounded model-facing content (20KB middle truncation + optional full-text spill)
 * and the untruncated structured output for programmatic callers (without `_meta`).
 */
export async function formatMcpCallResult(
	server: string,
	toolName: string,
	result: CallToolResult,
	saveOutput?: McpOutputSaver,
): Promise<{
	output: LlmContent[];
	fullOutputPath?: string;
	structuredOutput: Record<string, unknown>;
	isError: boolean;
}> {
	const content = await toMcpModelContent(server, result, saveOutput ? { saveOutput } : {});
	if (result.isError && !content.some((block) => block.type === "text" && block.text.trim() !== "")) {
		content.push({ type: "text", text: `MCP tool ${server}/${toolName} returned an error` });
	}
	const limited = await limitMcpContent(content, saveOutput);
	const { _meta: _dropped, ...whole } = result;
	return {
		output: limited.content,
		...(limited.fullOutputPath ? { fullOutputPath: limited.fullOutputPath } : {}),
		structuredOutput: whole as Record<string, unknown>,
		isError: result.isError === true,
	};
}
