import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { APPLICATION_PROTOCOL } from "@neko-harness/core/application-version";
import { expect, it, vi } from "vitest";
import type { QuotaState } from "../src/client-session.ts";
import { NekoModelQuota } from "../src/contract.ts";
import { MaintenanceGate } from "../src/maintenance.ts";
import { cleanup, connectTestClient, connectTestWsClient, makeGateway, waitFor } from "./helpers.ts";

it("keeps the protocol usable when the gateway has no quota contract", async () => {
	// Serve exactly the pre-quota set of services, with the real Chord missing-contract response.
	const guard = vi.spyOn(MaintenanceGate.prototype, "guard").mockImplementation(
		(host) =>
			new Proxy(host, {
				get(target, key) {
					const member = Reflect.get(target, key);
					if (key !== "serve") return member;
					return (...args: unknown[]) => {
						if (args[0] !== NekoModelQuota) return Reflect.apply(member, target, args);
					};
				},
			}),
	);
	const target = await makeGateway().finally(() => guard.mockRestore());
	const web = await connectTestWsClient(target);
	try {
		expect(web.application.info.value.protocolVersion).toBe(APPLICATION_PROTOCOL);
		const receive = vi.fn();
		web.modelQuota!.subscribe(receive);
		expect(receive).toHaveBeenCalledWith({ revision: 0, items: {} });
		web.modelQuota!.request("openrouter", true);
		await web.credentials.save({ provider: "openrouter", key: "fixture" });
		const chat = await web.attach("1");
		await chat.submit({ content: "ping" });
		await waitFor(() => chat.view.value.items.some((item) => item.type === "assistant"), "reply");
		expect(receive).toHaveBeenCalledTimes(1);
		expect(web.credentials.snapshot.value.statuses.openrouter?.source).toBe("saved");
	} finally {
		await web.close();
		await cleanup(target);
	}
});

it("binds only on demand, rejects malformed hints, ignores stale revisions and clears on disconnect", async () => {
	const target = await makeGateway();
	const listeners = new Set<(state: QuotaState) => void>();
	const request = vi.fn();
	const initial: QuotaState = {
		revision: 3,
		items: {
			openai: { quota: { kind: "subscription", windows: [{ durationMs: 1000, remainingPercent: 20 }] } },
			"kimi-coding": { failed: true, reason: "proxy" },
		},
	};
	const snapshot = vi.fn(() => initial);
	Object.assign(target.gateway.runtime, {
		modelQuota: {
			snapshot,
			request,
			subscribe(fn: (state: QuotaState) => void) {
				listeners.add(fn);
				return () => listeners.delete(fn);
			},
		},
	});
	const legacy = await connectTestClient(target);
	const web = await connectTestWsClient(target);
	try {
		expect(legacy.application.info.value.protocolVersion).toBe(APPLICATION_PROTOCOL);
		await legacy.credentials.save({ provider: "openrouter", key: "fixture" });
		await legacy.models.list();
		expect(snapshot).not.toHaveBeenCalled();
		const receive = vi.fn<(state: QuotaState) => void>();
		web.modelQuota!.subscribe(receive);
		await waitFor(() => receive.mock.lastCall?.[0].revision === 3, "first quota");
		const second = vi.fn();
		const stop = web.modelQuota!.subscribe(second);
		expect(second).toHaveBeenCalledWith(initial);
		stop();
		const ref = await web.host.get(NekoModelQuota, {}, BACKGROUND_CONTEXT);
		for (const input of [
			{ provider: "unknown", manual: false },
			{ provider: "openai", manual: "yes" },
			{ provider: "openai", manual: true, url: "private" },
		]) {
			await expect(ref.request(input as never, BACKGROUND_CONTEXT)).rejects.toMatchObject({ code: "invalid" });
		}
		expect(request).not.toHaveBeenCalled();
		for (const fn of listeners) fn({ revision: 2, items: {} });
		await waitFor(() => ref.snapshot.value.revision === 2, "out-of-order frame");
		expect(receive).toHaveBeenLastCalledWith(initial);
		ref.release();
		web.modelQuota!.request("openai", true);
		await waitFor(() => request.mock.calls.length === 1, "manual request");
		expect(request).toHaveBeenCalledWith("openai", true);
		await target.gateway.close();
		await waitFor(() => receive.mock.lastCall?.[0].revision === 0, "disconnect");
		expect(receive).toHaveBeenLastCalledWith({ revision: 0, items: {} });
		expect(second).toHaveBeenCalledTimes(1);
		web.modelQuota!.request("openai");
		expect(request).toHaveBeenCalledTimes(1);
		expect(listeners.size).toBe(0);
	} finally {
		await legacy.close();
		await web.close();
		await cleanup(target);
	}
});
