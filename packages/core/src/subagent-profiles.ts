import { createHash, randomUUID } from "node:crypto";
import { link, lstat, mkdir, readdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { arr, bool, compile, int, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import { parse, stringify } from "yaml";
import { SUBAGENT_BASE_TOOLS } from "./subagent-tools.ts";
import {
	ORCHESTRATION_DEFAULTS,
	type Orchestration,
	OrchestrationDoc,
	ROLE_DESCRIPTIONS,
	ROLE_PROMPTS,
	releaseAndWakeSlots,
	type SubagentRole,
} from "./subagents.ts";

const schema = obj({
	base: oneOf(["explore", "plan", "coder"]),
	enabled: bool(),
	description: str({ maxLength: 512 }),
	prompt: str({ maxLength: 32768 }),
	tools: opt(arr(str({ maxLength: 256 }), { maxItems: 256 })),
	maxTurns: opt(int({ minimum: 1 })),
	model: opt(obj({ provider: str({ minLength: 1 }), modelId: str({ minLength: 1 }) })),
	thinking: opt(oneOf(["off", "minimal", "low", "medium", "high", "xhigh", "max"])),
	isolation: opt(oneOf(["shared", "worktree"])),
});

const valid = compile(schema).check;

export type Profile = Static<typeof schema>;
export type RoleEntry = { id: string; profile: Profile; version: string; trusted: boolean };
export type Policy = Pick<Orchestration, "enabled" | "mode" | "limit">;

export type RoleChange = {
	id: string;
	version: string;
	action: "save" | "delete" | "trust" | "revoke";
	profile?: Profile;
};

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const validName = /^[a-zA-Z0-9_-]{1,64}$/;
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

function validate(input: unknown): Profile {
	if (!valid(input)) throw new Error("Invalid role definition");
	if (input.base !== "coder" && input.tools?.some((t) => !SUBAGENT_BASE_TOOLS[input.base].includes(t)))
		throw new Error("Tool exceeds role permissions");
	if (input.base !== "coder" && input.isolation === "worktree")
		throw new Error("Worktree isolation is only available for coder roles");
	if (input.tools?.some((t) => ["subagent", "submit_plan", "ask_user", "todo"].includes(t)))
		throw new Error("Main-only tool");
	return input;
}

async function directory(root: string, project: boolean, create: boolean) {
	if (create && !project) await mkdir(root, { recursive: true });
	let dir = await realpath(root);
	for (const part of project ? [".agents", "agents"] : ["agents"]) {
		dir = join(dir, part);
		if (create)
			await mkdir(dir).catch((e) => {
				if (e.code !== "EEXIST") throw e;
			});
		if (!(await lstat(dir)).isDirectory()) throw new Error("Unsafe role directory");
	}
	return dir;
}

async function readRole(path: string) {
	const stat = await lstat(path);
	if (!stat.isFile() || stat.size > 65536) throw new Error("Unsafe role file");
	const source = await readFile(path, "utf8");
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(source);
	if (!match) throw new Error("Invalid role file");
	const data = parse(match[1]!, { maxAliasCount: 0 });
	return { profile: validate({ ...data, prompt: match[2] }), version: hash(source) };
}

export class RoleStore {
	readonly home: string;
	readonly harness: () => Harness;
	readonly context: Context;

	constructor(home: string, harness: () => Harness, context: Context) {
		this.home = home;
		this.harness = harness;
		this.context = context;
	}

	async settings() {
		const doc = await this.harness().snapshot(OrchestrationDoc, this.context);
		const { enabled, mode, limit } = { ...ORCHESTRATION_DEFAULTS, ...doc };
		return { enabled, mode, limit, revision: doc?.revision ?? 0 };
	}

	async policy(input: Policy, revision: number) {
		if (!Number.isSafeInteger(input.limit) || input.limit < 1) throw new Error("Invalid concurrency");
		await this.harness().commit(async (tx) => {
			const doc = await tx.doc(OrchestrationDoc);
			if ((doc.revision ?? 0) !== revision) throw new Error("Settings changed");
			Object.assign(doc, { enabled: input.enabled, limit: input.limit, mode: input.mode, revision: revision + 1 });
			await releaseAndWakeSlots(tx);
		}, this.context);
	}

	async list(cwd?: string) {
		const doc = await this.harness().snapshot(OrchestrationDoc, this.context);
		const entries: RoleEntry[] = (Object.keys(ROLE_PROMPTS) as SubagentRole[]).map((base) => {
			const profile = doc?.overrides?.[base] ?? {
				base,
				enabled: true,
				description: ROLE_DESCRIPTIONS[base],
				prompt: ROLE_PROMPTS[base],
			};
			return { id: base, profile, version: hash(JSON.stringify(profile)), trusted: true };
		});
		for (const project of [false, true]) {
			const root = project ? cwd : this.home;
			if (!root) continue;
			try {
				const dir = await directory(root, project, false);
				for (const file of (await readdir(dir)).sort()) {
					if (!file.endsWith(".md") || !validName.test(file.slice(0, -3))) continue;
					const path = join(dir, file);
					try {
						const entry = await readRole(path);
						entries.push({
							...entry,
							id: (project ? "project:" : "user:") + file.slice(0, -3),
							trusted: !project || doc?.trust?.[hash(path)] === entry.version,
						});
					} catch {
						/* A malformed file cannot disable unrelated roles. */
					}
				}
			} catch {
				/* Missing or unsafe trees are unavailable. */
			}
		}
		return entries;
	}

	async change({ action, id, version, profile }: RoleChange, cwd?: string) {
		const old = (await this.list(cwd)).find((r) => r.id === id);
		if ((old?.version ?? "") !== version) throw new Error("Role changed, reload before saving");
		const next = action === "save" ? validate(profile) : undefined;
		if (Object.hasOwn(ROLE_PROMPTS, id)) {
			if ((next && next.base !== id) || (!next && action !== "delete")) throw new Error("Invalid built-in override");
			await this.harness().commit(async (tx) => {
				const doc = await tx.doc(OrchestrationDoc);
				doc.overrides ??= {};
				if (next) doc.overrides[id] = next;
				else delete doc.overrides[id];
			}, this.context);
			return;
		}
		const [scope, name, ...extra] = id.split(":");
		const project = scope === "project";
		const root = project ? cwd : this.home;
		if (!root || (!project && scope !== "user") || !name || !validName.test(name) || extra.length)
			throw new Error("Invalid role path");
		const path = join(await directory(root, project, !!next), `${name}.md`);
		const current = await readRole(path).catch((e) => {
			if (!missing(e)) throw e;
		});
		if ((current?.version ?? "") !== version) throw new Error("Role changed");
		if (action === "trust" || action === "revoke") {
			if (!project || !current) throw new Error("Invalid trust scope");
			await this.harness().commit(async (tx) => {
				const doc = await tx.doc(OrchestrationDoc);
				doc.trust ??= {};
				if (action === "trust") doc.trust[hash(path)] = version;
				else delete doc.trust[hash(path)];
			}, this.context);
		} else if (next) {
			const { prompt, ...fields } = next;
			const content = `---\n${stringify(fields)}---\n${prompt}`;
			if (Buffer.byteLength(content) > 65536) throw new Error("Role file too large");
			const temporary = `${path}.${randomUUID()}`;
			await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
			try {
				if (current) await rename(temporary, path);
				else await link(temporary, path);
			} finally {
				await unlink(temporary).catch(() => {});
			}
		} else if (action === "delete" && current) await unlink(path);
		else throw new Error("Invalid role operation");
	}
}
