import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "rolldown/experimental";
import { expect, it } from "vitest";
import { globalKinds, localKinds, piKinds } from "../packages/core/src/storage-maintenance.ts";

// Include private tokens (e.g. todo receipts) and Pi's unexported codemode documents.
// Both packages declare their document tokens as module-level constants.
function documentKinds(root: string, pattern: string) {
	const kinds: string[] = [];
	for (const file of globSync(pattern, { cwd: root })) {
		const source = readFileSync(join(root, file), "utf8");
		if (!source.includes("defineDoc")) continue;
		const { program, errors } = parseSync(file, source);
		expect(errors, file).toEqual([]);
		for (const statement of program.body) {
			const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : statement;
			if (declaration?.type !== "VariableDeclaration") continue;
			for (const { init } of declaration.declarations) {
				if (init?.type !== "CallExpression" || init.callee.type !== "Identifier") continue;
				if (!["defineDoc", "defineDocFamily"].includes(init.callee.name)) continue;
				const token = init.arguments[0];
				if (token?.type !== "ObjectExpression") throw Error(`Review document token in ${file}`);
				const fields = new Map<string, string>();
				for (const property of token.properties) {
					if (
						property.type === "Property" &&
						property.key.type === "Identifier" &&
						property.value.type === "Literal" &&
						typeof property.value.value === "string"
					)
						fields.set(property.key.name, property.value.value);
				}
				const kind = fields.get("kind");
				const scope = fields.get("scope");
				if (!kind || !scope) throw Error(`Review document kind and scope in ${file}`);
				if (scope !== "session") kinds.push(kind);
			}
		}
	}
	return kinds.sort();
}

it("classifies every conversation and task document before permitting permanent deletion", () => {
	const core = join(import.meta.dirname, "../packages/core");
	expect(documentKinds(join(core, "src"), "**/*.ts")).toEqual([...globalKinds, ...localKinds].sort());
	expect(documentKinds(join(core, "node_modules/@earendil-works/pi-durable/dist"), "**/*.js")).toEqual(
		[...piKinds].sort(),
	);
});
