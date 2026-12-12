import { expect, it, vi } from "vitest";
import { cleanup, connectTestClient, connectTestWsClient, makeGateway, waitFor } from "./helpers.ts";

it("binds model prompts to one connection and broadcasts only status", async () => {
	const target = await makeGateway();
	const other = await connectTestClient(target);
	const web = await connectTestWsClient(target);
	const provider = "openrouter";
	const status = () => other.credentials.snapshot.value?.statuses.openrouter;
	try {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => Response.json({ key: "temporary-fixture-key" })),
		);
		await expect(web.credentials.login({ provider: "anthropic", action: "start" })).rejects.toThrow();
		await web.credentials.save({ provider, key: "saved-fixture" });
		const { flowId } = await web.credentials.login({ provider, action: "start" });
		await waitFor(() => status()?.loginPending === true, "login pending");
		const poll = { provider, action: "poll", flowId } as const;
		await expect(other.credentials.login(poll)).rejects.toThrow();
		await expect(other.credentials.login({ ...poll, action: "answer", value: "private-fixture" })).rejects.toThrow();
		await vi.waitFor(async () => expect((await web.credentials.login(poll)).manual).toBe(true));
		expect(JSON.stringify(other.credentials.snapshot.value)).not.toMatch(
			/code_challenge|private-fixture|saved-fixture/,
		);
		await web.credentials.login({ ...poll, action: "answer", value: "private-fixture" });
		await waitFor(() => status()?.source === "oauth", "login complete");
		expect(JSON.stringify(other.credentials.snapshot.value)).not.toContain("temporary-fixture-key");
		const beforeLogout = other.credentials.snapshot.value!.revision;
		// Hold the first snapshot read so an early RPC reply is observable even on fast machines.
		const runtime = target.gateway.runtime;
		const read = runtime.credentialStatus.bind(runtime);
		const gate = Promise.withResolvers<void>();
		const snapshot = vi.spyOn(runtime, "credentialStatus").mockImplementationOnce(async (id) => {
			await gate.promise;
			return read(id);
		});
		let returned = false;
		const logout = other.credentials.selectAuth({ provider, action: "logout" }).then(() => {
			returned = true;
		});
		try {
			await waitFor(() => snapshot.mock.calls.length > 0, "credential refresh");
			await other.models.list();
			expect(returned).toBe(false);
		} finally {
			gate.resolve();
			snapshot.mockRestore();
			await logout;
		}
		await waitFor(() => status()?.source === "none", "logout");
		expect(other.credentials.snapshot.value!.revision).toBe(beforeLogout + 1);
		await web.credentials.selectAuth({ provider, action: "key" });
		await waitFor(() => status()?.source === "saved", "switch");
		expect(other.credentials.snapshot.value!.revision).toBe(beforeLogout + 2);
		await web.credentials.login({ provider, action: "start" });
		await waitFor(() => status()?.loginPending === true, "pending before disconnect");
		await web.close();
		await waitFor(() => status()?.loginPending === false, "cancel on disconnect", 3000);
		const again = await connectTestWsClient(target);
		try {
			await waitFor(() => again.credentials.snapshot.value?.statuses.openrouter?.source === "saved", "reconnect");
		} finally {
			await again.close();
		}
	} finally {
		vi.unstubAllGlobals();
		await other.close();
		await web.close();
		await cleanup(target);
	}
});
