import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

// The detached helper keeps the launcher pipes open until the test terminates it.
const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
	detached: true,
	stdio: ["ignore", "inherit", "inherit"],
});
writeFileSync(process.argv[2], String(helper.pid));
helper.unref();

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
	const { id, method } = JSON.parse(line);
	if (id === undefined) return;
	const result =
		method === "initialize"
			? { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } }
			: { tools: [] };
	process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
});
lines.on("close", () => process.exit(0));
