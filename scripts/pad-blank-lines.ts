import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

/**
 * Inserts the blank lines that the Biome plugin `scripts/biome/padding-between-statements.js` asks for.
 * The plugin API cannot rewrite whitespace, so detection stays in Biome and this script only moves lines apart.
 *
 *   node scripts/pad-blank-lines.ts [--write] [path...]
 *
 * Without `--write` it only reports what it would change.
 */
const MESSAGE = "Add a blank line between this declaration and the previous one.";

type Diagnostic = { category?: string; message?: string; location?: { path?: string; start?: { line: number } } };

function collect(paths: readonly string[]): Map<string, number[]> {
	const command = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
	const args = ["exec", "biome", "lint", "--only=plugin", "--reporter=json", "--max-diagnostics=1000000", ...paths];
	const run = spawnSync(command, args, {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
		shell: process.platform === "win32",
	});
	const start = run.stdout.indexOf("{");
	if (run.error || start < 0) throw new Error(`biome did not produce a report: ${run.error?.message ?? run.stderr}`);
	const report = JSON.parse(run.stdout.slice(start)) as { diagnostics: Diagnostic[] };
	const byFile = new Map<string, Set<number>>();
	for (const item of report.diagnostics) {
		const path = item.location?.path;
		const line = item.location?.start?.line;
		if (item.category !== "plugin" || item.message !== MESSAGE || path === undefined || line === undefined) continue;
		byFile.set(path, (byFile.get(path) ?? new Set()).add(line));
	}
	return new Map([...byFile].map(([path, lines]) => [path, [...lines].sort((a, b) => b - a)]));
}

function pad(path: string, lines: readonly number[], write: boolean): number {
	const original = readFileSync(path, "utf8");
	const out = original.split("\n");
	let inserted = 0;
	for (const line of lines) {
		const index = line - 1;
		if (index <= 0 || out[index]?.trim() === "" || out[index - 1]?.trim() === "") continue;
		out.splice(index, 0, "");
		inserted++;
	}
	const next = out.join("\n");
	if (next.replace(/\s+/g, "") !== original.replace(/\s+/g, ""))
		throw new Error(`${path}: refusing to change more than whitespace`);
	if (write && inserted > 0) writeFileSync(path, next);
	return inserted;
}

const args = process.argv.slice(2);
const write = args.includes("--write");
const paths = args.filter((arg) => arg !== "--write");
let total = 0;

for (const [path, lines] of collect(paths.length > 0 ? paths : ["."])) {
	const inserted = pad(path, lines, write);
	total += inserted;
	console.log(`${String(inserted).padStart(4)}  ${path}`);
}

console.log(`${write ? "Inserted" : "Would insert"} ${total} blank line(s).`);
