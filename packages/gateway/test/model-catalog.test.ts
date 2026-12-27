import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinProviders, getBuiltinModelDataGeneratedAt } from "@earendil-works/pi-ai/providers/all";
import { expect, it, vi } from "vitest";
import { removeDir } from "../../../test/temp-dir.ts";
import { NekoModelCatalog, startGateway } from "../src/index.ts";
import { MaintenanceGate } from "../src/maintenance.ts";
import { connectTestClient, connectTestWsClient, testSocketPath, waitFor } from "./helpers.ts";

it("shares a local catalog before attach and restores it on reconnect without exposing errors", async () => {
	const dir = await mkdtemp(join(tmpdir(), "catalog-"));
	const provider = "kimi-coding";
	const model = {
		...builtinProviders()
			.find((p) => p.id === provider)!
			.getModels()[0],
		id: "test-remote-flash",
	};
	const transport = vi
		.fn<typeof fetch>()
		.mockRejectedValueOnce(new Error("private"))
		.mockResolvedValueOnce(
			Response.json([model], {
				headers: { "last-modified": new Date(getBuiltinModelDataGeneratedAt()! + 5000).toUTCString() },
			}),
		);
	let factory: ((input: object, principal: object) => unknown) | undefined;
	const guard = vi.spyOn(MaintenanceGate.prototype, "guard").mockImplementation(
		(host) =>
			new Proxy(host, {
				get(target, key) {
					const member = Reflect.get(target, key);
					if (key !== "serve") return member;
					return (...args: unknown[]) => {
						if (args[0] === NekoModelCatalog) factory = args[1] as typeof factory;
						return Reflect.apply(member, target, args);
					};
				},
			}),
	);
	const gateway = await startGateway({
		storage: "memory",
		storagePath: join(dir, "neko.sqlite"),
		serverId: crypto.randomUUID(),
		port: 0,
		socketPath: testSocketPath(dir),
		providers: [builtinProviders().find((p) => p.id === "deepseek")!],
		catalogTransport: transport,
	}).finally(() => guard.mockRestore());
	try {
		expect(() => factory!({}, { kind: "mobile" })).toThrow("Local connection required");
		const web = await connectTestWsClient(gateway);
		const tui = await connectTestClient(gateway);
		await expect(web.modelCatalog.refresh({ provider: "custom" })).rejects.toThrow();
		await web.credentials.save({ provider, key: "fixture" });
		await web.credentials.setEnabled({ provider, enabled: true });
		await waitFor(() => tui.modelCatalog.snapshot.value.items[0]?.state === "failed", "failure", 3000);
		expect(JSON.stringify(tui.modelCatalog.snapshot.value)).not.toContain("private");
		await web.modelCatalog.refresh({ provider });
		await waitFor(() => tui.modelCatalog.snapshot.value.items[0]?.state === "updated", "update", 3000);
		await web.close();
		const again = await connectTestWsClient(gateway);
		expect(again.modelCatalog.snapshot.value).toEqual(tui.modelCatalog.snapshot.value);
		for (const client of [tui, again]) {
			expect((await client.models.list()).some((m) => m.provider === provider && m.modelId === model.id)).toBe(true);
			await client.close();
		}
		expect(transport).toHaveBeenCalledTimes(2);
	} finally {
		await gateway.close();
		await removeDir(dir);
	}
});

it("takes two clients through discovery, inference, offline restart and delisting", async () => {
	const dir = await mkdtemp(join(tmpdir(), "catalog-flow-"));
	const provider = "kimi-coding";
	const ref = { provider, modelId: "test-remote-flash" };
	const base = builtinProviders()
		.find((p) => p.id === provider)!
		.getModels()[0]!;
	const flash = { ...base, id: ref.modelId, name: "Test Remote Flash" };
	const headers = { "last-modified": new Date(getBuiltinModelDataGeneratedAt()! + 5000).toUTCString() };
	const transport = vi
		.fn<typeof fetch>()
		.mockResolvedValueOnce(Response.json([flash], { headers }))
		.mockResolvedValueOnce(Response.json([{ ...flash, contextWindow: 65536 }], { headers }))
		.mockResolvedValueOnce(Response.json([base], { headers }));
	const options = {
		serverId: crypto.randomUUID(),
		storagePath: join(dir, "neko.sqlite"),
		credentialsPath: join(dir, "credentials.json"),
		cwd: dir,
		port: 0,
		socketPath: testSocketPath(dir),
		catalogTransport: transport,
		providers: [builtinProviders().find((p) => p.id === "deepseek")!],
	};
	const inference = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
		const chunk = {
			id: "test",
			object: "chat.completion.chunk",
			created: 1,
			model: ref.modelId,
			choices: [{ index: 0, delta: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
		};
		return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
			headers: { "content-type": "text/event-stream" },
		});
	});
	let gateway = await startGateway(options);
	try {
		const web = await connectTestWsClient(gateway);
		const tui = await connectTestClient(gateway);
		const has = async (client: typeof web) =>
			(await client.models.list()).some((m) => m.provider === provider && m.modelId === ref.modelId);
		await web.credentials.setEnabled({ provider, enabled: true });
		await web.credentials.save({ provider, key: "private-fixture" });
		await waitFor(() => tui.modelCatalog.snapshot.value.items.some((i) => i.state === "updated"), "discovered", 5000);
		expect(await has(tui)).toBe(true);
		await tui.defaultModel.set(ref);
		const chat = await web.attach("1");
		await chat.configure({ model: ref, thinkingLevel: "high" });
		await waitFor(() => chat.view.value.contextUsage?.window === flash.contextWindow, "initial window", 5000);
		await tui.modelCatalog.refresh({ provider });
		await waitFor(() => chat.view.value.contextUsage?.window === 65536, "idle window update", 5000);
		await chat.submit({ content: "fixture-question" });
		await waitFor(() => chat.view.value.items.some((m) => m.type === "assistant" && m.text === "pong"), "answer", 5000);
		await Promise.all([web.close(), tui.close()]);
		await gateway.close();
		vi.stubEnv("NEKO_MODEL_CATALOG_OFFLINE", "1");
		gateway = await startGateway(options);
		const offline = await connectTestClient(gateway);
		expect(await has(offline)).toBe(true);
		expect(offline.defaultModel.snapshot.value.effective).toEqual(ref);
		await expect(offline.modelCatalog.refresh({ provider })).rejects.toThrow();
		await offline.close();
		await gateway.close();
		vi.unstubAllEnvs();
		gateway = await startGateway(options);
		const a = await connectTestClient(gateway);
		const b = await connectTestWsClient(gateway);
		expect(transport).toHaveBeenCalledTimes(2);
		await b.modelCatalog.refresh({ provider });
		await waitFor(() => a.modelCatalog.snapshot.value.items.some((i) => i.state === "updated"), "removed", 5000);
		expect(await has(a)).toBe(false);
		expect(await has(b)).toBe(false);
		const restored = await a.attach("1");
		expect(restored.view.value.agent.model).toEqual(ref);
		await expect(restored.submit({ content: "retry" })).rejects.toThrow(/PROVIDER_NOT_FOUND/);
		expect(await readFile(join(dir, "models-store.json"), "utf8")).not.toMatch(/private-fixture|fixture-question/);
		await Promise.all([a.close(), b.close()]);
	} finally {
		vi.unstubAllEnvs();
		inference.mockRestore();
		await gateway.close();
		await removeDir(dir);
	}
});
