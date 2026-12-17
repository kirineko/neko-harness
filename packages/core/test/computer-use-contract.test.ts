import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { curatedCuaToolSpec } from "../src/computer-use/tool-schemas.ts";
import { COMPUTER_USE_ALL_TOOLS, type ComputerUseDriverToolName } from "../src/computer-use/types.ts";
import { describeMacTool, type ToolContract } from "./fixtures/cua-macos-contract.ts";

const frozen = JSON.parse(readFileSync(new URL("./fixtures/cua-macos-0.73.7.json", import.meta.url), "utf8")) as Record<
	ComputerUseDriverToolName,
	ToolContract
>;

function checkContract(name: ComputerUseDriverToolName, driver: ToolContract) {
	const spec = curatedCuaToolSpec(name, "darwin").inputSchema as ToolContract;
	const props = { ...spec.properties };
	const required = new Set(spec.required);
	// Model-only fields, injected arguments and dispatch mappings are exercised by the fake-driver integration tests.
	if (name === "list_apps") {
		delete props.query;
		delete props.limit;
	}
	if (name === "launch_app") delete props.app_name;
	if (name === "move_cursor") {
		delete props.window_id;
		delete props.pid;
	}
	if (name === "start_recording") required.add("output_dir");
	if (name === "set_window_frame") for (const key of ["x", "y", "width", "height"]) required.add(key);
	if (required.has("window_id")) required.add("pid");
	if (name === "set_value") props.value = { type: "string" };
	if (["click", "right_click", "drag"].includes(name)) {
		props.modifier = props.modifiers!;
		delete props.modifiers;
	}
	// The 0.73.7 pixel paths consume from_zoom even though describe omits it.
	if ((name === "double_click" || name === "type_text") && !driver.properties.from_zoom) delete props.from_zoom;
	for (const field of driver.required ?? []) expect(required.has(field), `${name} requires ${field}`).toBe(true);
	for (const [key, field] of Object.entries(props)) {
		const actual = driver.properties[key];
		const label = `${name}.${key}`;
		expect(actual, label).toBeDefined();
		expect(field.type, label).toEqual(actual!.type);
		if (actual!.minimum !== undefined) expect(field.minimum, label).toBeGreaterThanOrEqual(actual!.minimum);
		if (actual!.maximum !== undefined) expect(field.maximum, label).toBeLessThanOrEqual(actual!.maximum);
		if (actual!.enum) expect(actual!.enum, label).toEqual(expect.arrayContaining(field.enum!));
	}
}

it.each(COMPUTER_USE_ALL_TOOLS)("matches the macOS 0.73.7 %s input contract", (name) => {
	checkContract(name, frozen[name]);
});

it.skipIf(process.platform !== "darwin")(
	"checks the installed macOS driver without controlling any app",
	async ({ skip }) => {
		for (const name of COMPUTER_USE_ALL_TOOLS) {
			try {
				checkContract(name, await describeMacTool(name));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return skip("cua-driver is not installed on PATH");
				throw error;
			}
		}
	},
	20000,
);
