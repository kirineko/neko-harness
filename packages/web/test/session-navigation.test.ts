import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { cleanup, makeGateway, waitFor } from "../../gateway/test/helpers.ts";
import { GatewayConnection, type GatewayEvents, type NekoSessionSummary } from "../src/client/lib/gateway.ts";

it("opens sessions across workspaces and creates them in a chosen workspace", async () => {
	const target = await makeGateway();
	const dir = await realpath(target.dir);
	const b = join(dir, "B");
	const c = join(dir, "C");
	const unregistered = join(dir, "D");
	for (const path of [b, c, unregistered]) await mkdir(path);
	let directory: readonly NekoSessionSummary[] = [];
	const workspaces: string[] = [];
	const attached: (string | null)[] = [];
	const events: GatewayEvents = {
		onPhase: () => {},
		onError: () => {},
		onDirectory: (state) => {
			directory = state.sessions;
		},
		onWorkspaces: () => {},
		onWorkspace: (path) => workspaces.push(path),
		onOperation: () => {},
		onModels: () => {},
		onSessionChange: (id) => attached.push(id),
		onView: () => {},
	};
	const web = new GatewayConnection({
		url: target.wsUrl,
		serverId: target.serverId,
		workspaceRoot: b,
		events,
		retryBaseMs: 20,
	});
	const listed = (id: string) => directory.some((session) => session.id === id);
	try {
		await web.start();
		await web.addWorkspace(c);
		expect(web.workspaceRoot).toBe(c);

		// Creating elsewhere enters that workspace together with the new session.
		await web.createSession(b);
		const firstInB = web.currentSessionId!;
		expect(web.workspaceRoot).toBe(b);
		expect(workspaces.at(-1)).toBe(b);
		await waitFor(() => listed(firstInB), "first B session listed");
		expect(directory.find((s) => s.id === firstInB)?.workspaceRoot).toBe(b);

		// Without a path the current workspace is used, as before.
		await web.createSession();
		const secondInB = web.currentSessionId!;
		expect(secondInB).not.toBe(firstInB);
		expect(web.workspaceRoot).toBe(b);
		await web.createSession(c);
		const inC = web.currentSessionId!;
		expect(web.workspaceRoot).toBe(c);
		await waitFor(() => listed(secondInB) && listed(inC), "sessions listed");

		// Opening a session of another workspace switches to it; one in the same workspace only attaches.
		await web.openSession(firstInB);
		expect(web.currentSessionId).toBe(firstInB);
		expect(web.workspaceRoot).toBe(b);
		expect(workspaces.at(-1)).toBe(b);
		const enteredBefore = workspaces.length;
		await web.openSession(secondInB);
		expect(web.currentSessionId).toBe(secondInB);
		expect(workspaces).toHaveLength(enteredBefore);
		await web.openSession(inC);
		expect(web.currentSessionId).toBe(inC);
		expect(web.workspaceRoot).toBe(c);

		// Refusals change nothing: neither the open session, the workspace nor the attachment history.
		const attachments = attached.length;
		await expect(web.openSession("no-such-session")).rejects.toThrow(/.+/);
		await expect(web.createSession(unregistered)).rejects.toThrow(/.+/);
		expect(web.currentSessionId).toBe(inC);
		expect(web.workspaceRoot).toBe(c);
		expect(attached).toHaveLength(attachments);
		expect(web.managementReady).toBe(true);
		expect(directory.some((s) => s.workspaceRoot === unregistered)).toBe(false);
	} finally {
		web.dispose();
		await cleanup(target);
	}
}, 30000);
