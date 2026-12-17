import { spawnProcess } from "../../../../test/process.ts";
import { COMPUTER_USE_ALL_TOOLS, type ComputerUseDriverToolName } from "../../src/computer-use/types.ts";

export type ToolContract = {
	required?: string[];
	properties: Record<string, { type?: string | string[]; minimum?: number; maximum?: number; enum?: string[] }>;
};

export async function describeMacTool(tool: ComputerUseDriverToolName): Promise<ToolContract> {
	const proc = spawnProcess(["cua-driver", "describe", tool]);
	const [code, stdout, stderr] = await Promise.all([proc.exited, proc.stdout, proc.stderr]);
	if (code !== 0) throw new Error(`describe ${tool} failed: ${stderr}`);
	const raw = JSON.parse(stdout.split("input_schema:").at(-1)!.trim()) as ToolContract;
	// Retain top-level constraints only. No installation details, examples or help text.
	const properties = Object.fromEntries(
		Object.entries(raw.properties).map(([key, { type, minimum, maximum, enum: values }]) => [
			key,
			{ type, minimum, maximum, enum: values },
		]),
	);
	return { required: raw.required ?? [], properties };
}

if (import.meta.main) {
	if (process.platform !== "darwin") throw new Error("Generate the macOS fixture on a Mac.");
	const tools: Record<string, ToolContract> = {};
	for (const name of COMPUTER_USE_ALL_TOOLS) tools[name] = await describeMacTool(name);
	console.log(
		JSON.stringify(tools, null, 2).replace(/\{\n +"type": [^{}]+?\n +\}/g, (field) =>
			JSON.stringify(JSON.parse(field)),
		),
	);
}
