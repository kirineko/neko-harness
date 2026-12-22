import { readFileSync } from "node:fs";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ConversationView } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { InMemoryCredentialStore } from "../src/credentials.ts";
import { FORK_POINT_INVALID } from "../src/fork-point.ts";
import { createNekoRuntime } from "../src/index.ts";
import { PLAN_BUSY } from "../src/plan.ts";
import { projectChatView } from "../src/projection.ts";
import { CONTINUE_BUSY, CONTINUE_UNAVAILABLE, RUN_FAILURE_REASONS } from "../src/run-failure.ts";
import { RENAME_INVALID } from "../src/session-metadata.ts";
import { WORKSPACE_BUSY, WORKSPACE_LAST, WORKSPACE_UNKNOWN } from "../src/workspace.ts";

interface Sample {
	id: string;
	text: string;
	params?: Record<string, string>;
}

const fixture = JSON.parse(readFileSync(new URL("./fixtures/core-ui-strings.json", import.meta.url), "utf8")) as {
	status: Sample[];
	systemRows: Sample[];
	toolNotes: Sample[];
	answerNotes: Sample[];
	errors: { code: string; text: string }[];
	webErrors: { code: string; text: string }[];
	webTuiErrors: { code: string; text: string }[];
	runFailureReasons: string[];
};

const USAGE = { totalTokens: 10, input: 8, output: 2, cacheRead: 0, cacheWrite: 0 };

function view(entries: unknown[], docs: Record<string, unknown> = {}): ConversationView {
	return { docs: { "pi.agent": { cwd: "/work/demo" }, ...docs }, entries } as unknown as ConversationView;
}

function status(live: Record<string, unknown>): string | null {
	return projectChatView(view([], { "pi.live": live }), "test/model").status;
}

/**
 * Pins the exact English strings core sends to the frontends. Web, TUI and Mobile map them to the UI language
 * (see ui-language); when a wording changes here, update this fixture and the three mapping tables together.
 */
describe("core UI strings contract", () => {
	it("keeps run status strings", () => {
		expect(status({ run: {}, generation: { attempt: 0 } })).toBe(fixture.status[0]?.text ?? null);
		expect(
			status({ run: {}, tools: [{ callId: "c1", name: "bash", status: "running" }], generation: { attempt: 0 } }),
		).toBe(fixture.status[1]?.text ?? null);
		expect(status({ run: {}, generation: { attempt: 1, retry: {} } })).toBe(fixture.status[2]?.text ?? null);
	});

	it("keeps system row strings", () => {
		const items = projectChatView(
			view([
				{ id: 1, kind: "pi.compaction" },
				{ id: 2, kind: "pi.reset" },
			]),
			"test/model",
		).items;
		expect(items.map((item) => (item.type === "system" ? item.text : null))).toEqual(
			fixture.systemRows.map((row) => row.text),
		);
	});

	it("keeps the tool note string", () => {
		const entries = [
			{
				id: 1,
				kind: "pi.assistant",
				model: [
					{
						role: "assistant",
						content: [{ type: "toolCall", id: "c7", name: "write", arguments: { path: "a.ts", content: "x" } }],
						stopReason: "stop",
						usage: USAGE,
					},
				],
			},
		];
		const tool = projectChatView(view(entries), "test/model").items.find((item) => item.type === "tool");
		expect(tool?.type === "tool" ? tool.note : undefined).toBe(fixture.toolNotes[0]?.text);
	});

	it("keeps the notes under an answer that did not end normally", () => {
		const answer = (id: number, stopReason: string, errorMessage?: string) => ({
			id,
			kind: "pi.assistant",
			model: [{ role: "assistant", content: [], stopReason, errorMessage, usage: USAGE }],
		});
		const items = projectChatView(
			view([answer(1, "aborted"), answer(2, "length"), answer(3, "error", fixture.answerNotes[2]?.params?.message)]),
			"test/model",
		).items;
		expect(items.map((item) => (item.type === "assistant" ? item.note : null))).toEqual(
			fixture.answerNotes.map((note) => note.text),
		);
	});

	it("keeps error strings and their code prefixes", async () => {
		const original = process.env.DEEPSEEK_API_KEY;
		delete process.env.DEEPSEEK_API_KEY;
		const messages = new Set<string>();
		try {
			const keyless = await createNekoRuntime({ credentials: new InMemoryCredentialStore(), storage: "memory" });
			await keyless.submit("hello").catch((error: Error) => messages.add(error.message));
			await keyless.close();
		} finally {
			if (original !== undefined) process.env.DEEPSEEK_API_KEY = original;
		}
		const modelId = builtinProviders()
			.find((p) => p.id === "openrouter")!
			.getModels()[0]!.id;
		const router = await createNekoRuntime({
			storage: "memory",
			credentials: new InMemoryCredentialStore(),
			model: { provider: "openrouter", modelId },
		});
		const originalRouter = process.env.OPENROUTER_API_KEY;
		delete process.env.OPENROUTER_API_KEY;
		try {
			await router.submit("hi").catch((error: Error) => messages.add(error.message));
			await router.setProviderEnabled("openrouter", true);
			await router.submit("hi").catch((error: Error) => messages.add(error.message));
		} finally {
			if (originalRouter !== undefined) process.env.OPENROUTER_API_KEY = originalRouter;
			await router.close();
		}
		const missing = await createNekoRuntime({
			storage: "memory",
			credentials: new InMemoryCredentialStore(),
		});
		try {
			await missing.upsertCustomProvider({
				id: "ollama",
				config: {
					name: "Ollama",
					api: "openai-completions",
					baseUrl: "http://127.0.0.1:11434/v1",
					auth: "none",
					models: [{ id: "qwen2.5-coder:32b" }],
				},
			});
			const session = await missing.createConversation({
				model: { provider: "ollama", modelId: "qwen2.5-coder:32b" },
			});
			await missing.removeCustomProvider("ollama");
			await session.submit("hi").catch((error: Error) => messages.add(error.message));
		} finally {
			await missing.close();
		}
		messages.add(PLAN_BUSY);
		messages.add(CONTINUE_BUSY);
		messages.add(CONTINUE_UNAVAILABLE);
		messages.add(WORKSPACE_UNKNOWN);
		messages.add(WORKSPACE_LAST);
		messages.add(WORKSPACE_BUSY);
		messages.add(FORK_POINT_INVALID);
		messages.add(RENAME_INVALID);
		for (const { code, text } of [...fixture.errors, ...fixture.webErrors, ...fixture.webTuiErrors]) {
			expect(messages).toContain(text);
			expect(text.startsWith(`${code}:`)).toBe(true);
		}
	});

	it("lists every run failure reason frontends localize", () => {
		expect(fixture.runFailureReasons).toEqual([...RUN_FAILURE_REASONS]);
	});
});
