import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import type { ChatView } from "@neko-harness/core";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { rm } from "../../../test/temp-dir.ts";
import { startGateway } from "../src/index.ts";
import { connectTestClient, connectTestWsClient, testSocketPath, waitFor as wait } from "./helpers.ts";

const waitFor = (predicate: () => boolean) => wait(predicate, "context settings synchronization");

it("restores the scheduled compaction retry on reconnect", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-compaction-gateway-"));
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1_000_000 }] });
	faux.setResponses(Array.from({ length: 8 }, () => fauxAssistantMessage([fauxText("ok")])));
	const gateway = await startGateway({
		storage: "memory",
		storagePath: join(dir, "neko.sqlite"),
		credentialsPath: join(dir, "credentials.json"),
		socketPath: testSocketPath(dir),
		port: 0,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "compact" },
		timings: { retryBaseDelayMs: 30_000 },
	});
	try {
		const runtime = gateway.runtime;
		await runtime.waitAnswer(await runtime.submit("a".repeat(90000)));
		await runtime.waitAnswer(await runtime.submit("b".repeat(90000)));
		faux.setResponses([fauxAssistantMessage([], { stopReason: "error", errorMessage: "503 service unavailable" })]);
		const client = await connectTestWsClient(gateway);
		const id = String(runtime.root.id);
		const retry = await (async () => {
			try {
				const chat = await client.attach(id);
				await chat.compact({});
				await wait(() => chat.view.value?.compaction?.active[0]?.retry !== undefined, "compaction backoff");
				expect(notices(chat.view.value!)).toEqual([]);
				return chat.view.value!.compaction!.active[0]!.retry!;
			} finally {
				await client.close();
			}
		})();
		expect(retry.at).toBeGreaterThan(retry.from!);
		const reconnected = await connectTestWsClient(gateway);
		try {
			const chat = await reconnected.attach(id);
			expect(chat.view.value?.compaction?.active[0]?.retry).toEqual(retry);
		} finally {
			await reconnected.close();
		}
	} finally {
		await gateway.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 15_000);

function notices(view: ChatView) {
	return view.items.filter((item) => item.type === "system").filter((item) => item.text === "[context compacted]");
}

it("replays manual and automatic compactions once each, without a success notice for failure", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-compact-history-"));
	const faux = fauxProvider({ models: [{ id: "compact", contextWindow: 1_000_000 }] });
	const options = {
		storagePath: join(dir, "neko.sqlite"),
		credentialsPath: join(dir, "credentials.json"),
		socketPath: testSocketPath(dir),
		port: 0,
		providers: [faux.provider],
		model: { provider: "faux", modelId: "compact" },
	};
	let gateway = await startGateway(options);
	try {
		const { runtime } = gateway;
		const id = String(runtime.root.id);
		const client = await connectTestWsClient(gateway);
		const chat = await client.attach(id);
		const answer = (text: string) => fauxAssistantMessage([fauxText(text)]);
		const turn = async (letter: string) => {
			faux.setResponses([answer("ok")]);
			await runtime.waitAnswer(await runtime.submit(letter.repeat(90_000)));
		};
		await turn("a");
		await turn("b");
		const manual = "## Manual\n\n- first";
		faux.setResponses([answer(manual)]);
		await chat.compact({});
		await wait(() => chat.view.value?.compaction?.latest?.phase === "applied", "manual compaction");
		const first = notices(chat.view.value!);
		expect(first).toMatchObject([{ compactionSummary: manual }]);

		await turn("c");
		const automatic = "## Automatic\n\n- second";
		faux.setResponses([
			fauxAssistantMessage([], { stopReason: "error", errorMessage: "maximum context length exceeded" }),
			answer(automatic),
			answer("retried answer"),
		]);
		expect((await runtime.waitAnswer(await runtime.submit("continue"))).status).toBe("done");
		await wait(() => notices(chat.view.value!).length === 2, "automatic overflow compaction");
		const live = notices(chat.view.value!);
		expect(live).toMatchObject([first[0]!, { compactionSummary: automatic }]);
		expect(live[0]!.id).not.toBe(live[1]!.id);
		for (const item of live) expect(item.key).toBe(`e${item.id}`);

		await turn("d");
		faux.setResponses([fauxAssistantMessage([], { stopReason: "error", errorMessage: "invalid summary" })]);
		await chat.compact({});
		await wait(() => chat.view.value?.compaction?.latest?.phase === "failed", "failed compaction");
		const checkHistory = (view: ChatView) => {
			expect(notices(view)).toEqual(live);
			expect(view.items.filter((item) => item.type === "user").map((item) => item.text)).toEqual([
				"a".repeat(90_000),
				"b".repeat(90_000),
				"c".repeat(90_000),
				"continue",
				"d".repeat(90_000),
			]);
			expect(view.compaction?.failure?.error).toContain("invalid summary");
		};
		checkHistory(chat.view.value!);
		await client.close();

		const reconnect = await connectTestWsClient(gateway);
		checkHistory((await reconnect.attach(id)).view.value!);
		await reconnect.close();
		await gateway.close();
		gateway = await startGateway(options);
		const reopened = await connectTestClient(gateway);
		checkHistory((await reopened.attach(id)).view.value!);
		await reopened.close();
	} finally {
		await gateway.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 15_000);

async function start(dir: string) {
	return startGateway({
		storage: "memory",
		storagePath: join(dir, "neko.sqlite"),
		credentialsPath: join(dir, "credentials.json"),
		socketPath: testSocketPath(dir),
		port: 0,
		serverId: crypto.randomUUID(),
	});
}

it("synchronizes context settings across clients and restores defaults", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-context-gateway-"));
	const gateway = await start(dir);
	const unix = await connectTestClient(gateway);
	const web = await connectTestWsClient(gateway);
	try {
		await waitFor(() => !!web.contextSettings.snapshot.value && !!unix.contextSettings.snapshot.value);
		const initial = web.contextSettings.snapshot.value!;
		expect(initial.effective.compaction.triggerPercent).toBeNull();
		expect(initial.effective.pruning.enabled).toBe(false);
		expect(initial.sources.pruning.enabled).toBe("default");

		await unix.contextSettings.set({ compaction: { triggerPercent: 50 }, pruning: { enabled: true } });
		await waitFor(() => web.contextSettings.snapshot.value?.effective.compaction.triggerPercent === 50);
		expect(unix.contextSettings.snapshot.value).toEqual(web.contextSettings.snapshot.value);
		expect(web.contextSettings.snapshot.value!.sources.compaction.triggerPercent).toBe("saved");
		expect(web.contextSettings.snapshot.value!.revision).toBeGreaterThan(initial.revision);
		expect((await gateway.runtime.contextSettings()).effective.pruning.enabled).toBe(true);

		await web.contextSettings.set({ compaction: { triggerPercent: null } });
		await waitFor(() => unix.contextSettings.snapshot.value?.sources.compaction.triggerPercent === "default");
		expect(unix.contextSettings.snapshot.value!.effective.pruning.enabled).toBe(true);

		await unix.contextSettings.reset({});
		await waitFor(() => web.contextSettings.snapshot.value?.sources.pruning.enabled === "default");
		expect(web.contextSettings.snapshot.value!.effective.pruning.enabled).toBe(false);
	} finally {
		await unix.close();
		await web.close();
		await gateway.close();
		await rm(dir, { recursive: true, force: true });
	}
});

it("rejects invalid patches and does not publish when persistence fails", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-context-gateway-"));
	const gateway = await start(dir);
	const client = await connectTestClient(gateway);
	try {
		await waitFor(() => !!client.contextSettings.snapshot.value);
		const revision = client.contextSettings.snapshot.value!.revision;
		await expect(client.contextSettings.set({ compaction: { triggerPercent: 100 } })).rejects.toThrow();

		const runtime = gateway.runtime as { setContextSettings: (patch: unknown) => Promise<unknown> };
		const original = runtime.setContextSettings;
		runtime.setContextSettings = async () => {
			throw new Error("storage unavailable");
		};
		try {
			await expect(client.contextSettings.set({ pruning: { enabled: true } })).rejects.toThrow();
		} finally {
			runtime.setContextSettings = original;
		}
		await sleep(50);
		expect(client.contextSettings.snapshot.value!.revision).toBe(revision);
		expect(client.contextSettings.snapshot.value!.effective.pruning.enabled).toBe(false);
	} finally {
		await client.close();
		await gateway.close();
		await rm(dir, { recursive: true, force: true });
	}
});

it("restores the saved state after a reconnect", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-context-gateway-"));
	const gateway = await start(dir);
	const first = await connectTestClient(gateway);
	try {
		await waitFor(() => !!first.contextSettings.snapshot.value);
		await first.contextSettings.set({ pruning: { keepRecent: 3 } });
		await first.close();
		const second = await connectTestClient(gateway);
		try {
			await waitFor(() => second.contextSettings.snapshot.value?.effective.pruning.keepRecent === 3);
		} finally {
			await second.close();
		}
	} finally {
		await gateway.close();
		await rm(dir, { recursive: true, force: true });
	}
});
