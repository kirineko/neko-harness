import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { expect, it, vi } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDir } from "../../../test/temp-dir.ts";
import { exportConversation } from "../../core/src/conversation-export.ts";
import { FileCredentialStore } from "../../core/src/credentials.ts";
import { ModelAuth, modelProvider } from "../../core/src/model-auth.ts";
import { parseOpenRouterQuota } from "../../core/src/model-quota.ts";
import { createModelQuota } from "../../core/src/model-quota-service.ts";
import type { QuotaState } from "../src/client-session.ts";
import { startGateway } from "../src/index.ts";
import { connectTestClient, connectTestWsClient, testSocketPath, waitFor } from "./helpers.ts";

it("shares quota across workspaces without gating OAuth chat or persisting provider data", async () => {
	const dir = await mkdtemp(join(tmpdir(), "neko-quota-"));
	const credentialsPath = join(dir, "credentials.json");
	const store = new FileCredentialStore(credentialsPath);
	await store.modify("openrouter", async () => ({ type: "api_key", key: "fallback-fixture" }));
	await store.updateLogin("openrouter", async (record) => ({
		...record,
		mode: "oauth",
		credential: { type: "oauth", access: "oauth-fixture", refresh: "", expires: Number.MAX_SAFE_INTEGER },
	}));
	const faux = fauxProvider();
	faux.setResponses(Array.from({ length: 4 }, () => fauxAssistantMessage([fauxText("pong")])));
	const router = modelProvider(builtinProviders().find((p) => p.id === "openrouter")!);
	const errors: string[] = [];
	const options = {
		storagePath: join(dir, "neko.sqlite"),
		credentialsPath,
		socketPath: testSocketPath(dir),
		port: 0,
		cwd: dir,
		model: { provider: router.id, modelId: router.getModels()[0]!.id },
		providers: [{ ...router, streamSimple: faux.provider.streamSimple }],
		onError: (error: Error) => errors.push(error.message),
	};
	const pending = Promise.withResolvers<Response>();
	const fetch = vi
		.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("unexpected network request"))
		.mockReturnValueOnce(pending.promise)
		.mockRejectedValueOnce(new DOMException("private-timeout", "TimeoutError"))
		.mockResolvedValueOnce(new Response("private-rate-limit", { status: 429, headers: { "Retry-After": "900" } }));
	let elapsed = 0;
	const start = async () => {
		const gateway = await startGateway(options);
		Object.assign(gateway.runtime, {
			modelQuota: createModelQuota(new ModelAuth(store), { openrouter: parseOpenRouterQuota }, () => elapsed),
		});
		return gateway;
	};
	let gateway = await start();
	try {
		const web = await connectTestWsClient(gateway);
		const tui = await connectTestClient(gateway);
		await web.credentials.setEnabled({ provider: "openrouter", enabled: true });
		const chat = await web.attach("1");
		const other = await tui.management.create({ cwd: tmpdir() });
		await tui.attach(other.id);
		expect(other.workspaceRoot).not.toBe(chat.view.value.cwd);
		const states: QuotaState[] = [];
		const peer: QuotaState[] = [];
		web.modelQuota!.subscribe((s) => states.push(s));
		tui.modelQuota!.subscribe((s) => peer.push(s));
		const hint = vi.spyOn(gateway.runtime.modelQuota, "request");
		expect(fetch).not.toHaveBeenCalled();
		web.modelQuota!.request("openrouter");
		tui.modelQuota!.request("openrouter");
		await waitFor(() => hint.mock.calls.length === 2 && fetch.mock.calls.length > 0, "merged requests");
		const send = async (count: number) => {
			await chat.submit({ content: "ping" });
			await waitFor(
				() =>
					!chat.view.value.busy && chat.view.value.items.filter((item) => item.type === "assistant").length === count,
				"completed chat",
				3000,
			);
			expect(web.credentials.snapshot.value.statuses.openrouter?.source).toBe("oauth");
		};
		await send(1);
		expect(fetch).toHaveBeenCalledTimes(1);
		pending.resolve(Response.json({ data: { limit: 20, limit_remaining: 0, label: "private-label" } }));
		const exhausted = { kind: "usd", limit: 20, remaining: 0 };
		await vi.waitFor(() => {
			expect(states.at(-1)?.items.openrouter?.quota).toEqual(exhausted);
			expect(peer.at(-1)?.items.openrouter?.quota).toEqual(exhausted);
		});
		tui.modelQuota!.request("openrouter", true);
		await waitFor(() => hint.mock.calls.length === 3, "manual refresh");
		await send(2);
		expect(fetch).toHaveBeenCalledTimes(1);

		await tui.close();
		expect(peer.at(-1)?.items).toEqual({});
		const again = await connectTestClient(gateway);
		again.modelQuota!.subscribe((s) => peer.push(s));
		await vi.waitFor(() => expect(peer.at(-1)?.items.openrouter?.quota).toEqual(exhausted));
		for (const count of [3, 4]) {
			elapsed += 16000;
			const revision = states.at(-1)!.revision;
			again.modelQuota!.request("openrouter", true);
			await waitFor(() => {
				const last = states.at(-1)!;
				const entry = last.items.openrouter;
				return last.revision > revision && !!entry?.failed && !entry.refreshing;
			}, "safe failure");
			expect(states.at(-1)?.items.openrouter?.quota).toEqual(exhausted);
			await send(count);
		}
		elapsed += 300000;
		web.modelQuota!.request("openrouter", true);
		await waitFor(() => hint.mock.calls.length === 6, "retry-after hint");
		expect(fetch).toHaveBeenCalledTimes(3);
		const { items, model, cwd } = chat.view.value;
		const { content } = await exportConversation(
			"json",
			{ items, model, cwd, sessionId: "1", title: "test", exportedAt: new Date() },
			{ includeThinking: true },
		);
		expect(
			JSON.stringify([states, peer, errors, content, chat.view.value, web.credentials.snapshot.value]),
		).not.toMatch(/private-|oauth-fixture|fallback-fixture/);
		await web.close();
		await again.close();
		await gateway.close();
		for (const path of [options.storagePath, credentialsPath]) {
			expect(await readFile(path, "utf8")).not.toMatch(/private-|limit_remaining|modelQuota/);
		}
		gateway = await start();
		const restarted = await connectTestWsClient(gateway);
		const fresh: QuotaState[] = [];
		restarted.modelQuota!.subscribe((s) => fresh.push(s));
		await waitFor(() => fresh.length === 2, "fresh quota subscription");
		expect(fresh.at(-1)?.items).toEqual({});
		expect(fetch).toHaveBeenCalledTimes(3);
		await restarted.close();
	} finally {
		vi.restoreAllMocks();
		await gateway.close();
		await removeDir(dir);
	}
}, 15000);
