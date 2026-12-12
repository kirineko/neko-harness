import { mkdtemp, realpath, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { startGateway } from "@neko-harness/gateway";
import { expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDir } from "../../../test/temp-dir.ts";
import { waitFor } from "../../gateway/test/helpers.ts";
import { GatewayConnection } from "../src/client/lib/gateway.ts";

it("reconnects Web after deleting the current fork tree, compacting and restarting", async () => {
	const dir = await realpath(await mkdtemp(join(tmpdir(), "web-store-")));
	const storagePath = join(dir, "history.db");
	const faux = fauxProvider();
	faux.setResponses([fauxAssistantMessage("Preserved answer"), fauxAssistantMessage("History")]);
	const options = {
		cwd: dir,
		storagePath,
		credentialsPath: join(dir, "credentials.json"),
		providers: [faux.provider],
		model: { provider: "faux", modelId: "faux-1" },
		socketPath: null,
		port: 0,
	};
	let gateway = await startGateway(options);
	let generation = 0;
	const web = new GatewayConnection({
		workspaceRoot: dir,
		url: gateway.wsUrl!,
		serverId: gateway.serverId,
		retryBaseMs: 30,
		events: {
			onPhase: (p) => {
				if (p === "ready") generation++;
			},
			onError() {},
			onDirectory() {},
			onWorkspace() {},
			onWorkspaces() {},
			onOperation() {},
			onModels() {},
			onSessionChange() {},
			onView() {},
		},
	});
	try {
		await web.start();
		const kept = web.currentSessionId!;
		await gateway.runtime.renameConversation(gateway.runtime.root.id, "Kept");
		await gateway.runtime.waitAnswer(await gateway.runtime.submit("Preserved question"));
		await web.createSession();
		const id = Number(web.currentSessionId);
		const session = (await gateway.runtime.getConversation(id as never))!;
		await gateway.runtime.renameConversation(session.id, "Source");
		await session.waitAnswer(await session.submit("History"));
		const child = await gateway.runtime.forkConversation(session.id);
		await web.archiveSession(String(child.id));
		await web.storage().restore({ id: child.id });
		await gateway.runtime.setCodemodeMode("on");
		const { revision } = await web.storage().summary();
		const blocked = await web.storage().preview({ ids: [id], revision });
		expect(blocked.canSubmit).toBe(false);
		const group = await web.storage().preview({ ids: [id], includeForks: true, revision });
		expect(group.count).toBe(2);
		await web.storage().purge({ token: group.token });
		await waitFor(() => generation === 2 && web.ready, "reopen after purge");
		expect(web.currentSessionId).toBe(kept);
		const sizes = await web.storage().vacuum({});
		await waitFor(() => generation === 3 && web.ready, "reopen after vacuum");
		expect(sizes.after.main).toBe((await stat(storagePath)).size);
		web.dispose();
		await gateway.close();
		gateway = await startGateway(options);
		expect((await gateway.runtime.listConversations()).map((c) => String(c.id))).toEqual([kept]);
		const view = await gateway.runtime.follow();
		try {
			expect(JSON.stringify(view.value.entries)).toContain("Preserved answer");
		} finally {
			view.dispose();
		}
		expect((await gateway.runtime.codemodeSettings()).effective.mode).toBe("on");
		expect((await gateway.runtime.listWorkspaces())[0]?.path).toBe(dir);
	} finally {
		web.dispose();
		await gateway.close();
		await removeDir(dir);
	}
}, 30000);
