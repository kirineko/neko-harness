import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { memoryLinkPair } from "@earendil-works/chord";
import { expect, it, vi } from "vitest";
import { connectNekoGatewayLink, type NekoGatewayClient, startGateway } from "../src/index.ts";
import { type GatewayLink, observableLink } from "../src/link.ts";
import { MobileGateway } from "../src/mobile/listener.ts";

async function setup(storage: "sqlite" | "memory" = "sqlite") {
	const dir = mkdtempSync(join(tmpdir(), "store-"));
	const gateway = await startGateway({
		storage,
		cwd: dir,
		storagePath: join(dir, "sample.db"),
		credentialsPath: join(dir, "credentials.json"),
		port: null,
		socketPath: null,
	});
	const clients: NekoGatewayClient[] = [];
	const links: GatewayLink[] = [];
	const connect = async () => {
		const [a, b] = memoryLinkPair();
		gateway.accept(a);
		const link = observableLink(b);
		links.push(link);
		const client = await connectNekoGatewayLink(link, gateway.serverId);
		clients.push(client);
		return client;
	};
	return {
		dir,
		links,
		gateway,
		connect,
		async close() {
			await Promise.all(clients.map((c) => c.close()));
			await gateway.close();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

it("keeps optional storage out of handshake and rejects memory storage", async ({ onTestFinished }) => {
	const store = await setup("memory");
	onTestFinished(store.close);
	const client = await store.connect();
	await expect(client.storage.summary()).rejects.toThrow();
	expect(await client.models.list()).toBeDefined();
});

it("binds previews to a connection, time and revision", async ({ onTestFinished }) => {
	const store = await setup();
	onTestFinished(store.close);
	const a = await store.connect(),
		b = await store.connect();
	const { revision } = await a.storage.summary();
	const preview = () => a.storage.preview({ revision, ids: [1] });
	const { token } = await preview();
	await expect(b.storage.purge({ token })).rejects.toThrow("STORAGE_STALE");
	const time = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 130000);
	try {
		await expect(a.storage.purge({ token })).rejects.toThrow("STORAGE_STALE");
	} finally {
		time.mockRestore();
	}
	const next = await preview();
	await b.management.fork("1");
	await expect(a.storage.purge({ token: next.token })).rejects.toThrow("STORAGE_STALE");
	await expect(a.storage.purge({ token: next.token })).rejects.toThrow();
	expect(await store.gateway.runtime.listConversations()).toHaveLength(2);
});

it("invalidates another client's cached storage list immediately after restore", async ({ onTestFinished }) => {
	const store = await setup();
	onTestFinished(store.close);
	const a = await store.connect();
	const b = await store.connect();
	const { id } = await a.management.create({});
	await a.management.archive(id);
	const { revision } = await b.storage.summary();
	expect(await b.storage.list({ revision, archived: true })).toMatchObject({ total: 1, items: [{ id: Number(id) }] });
	await a.storage.restore({ id: Number(id) });
	await expect(b.storage.list({ revision, archived: true })).rejects.toThrow("STORAGE_STALE");
	const fresh = await b.storage.summary();
	expect(fresh.revision).not.toBe(revision);
	expect(fresh.groups[0]?.archived).toBe(0);
	expect((await b.storage.list({ revision: fresh.revision, archived: true })).total).toBe(0);
});

it("broadcasts restore, rejects stale handles and reloads the directory after maintenance", async ({
	onTestFinished,
}) => {
	const store = await setup();
	onTestFinished(store.close);
	const a = await store.connect(),
		b = await store.connect();
	const { id } = await a.management.create({});
	await a.management.archive(id);
	await a.storage.restore({ id: Number(id) });
	await vi.waitFor(() => expect(b.directory.snapshot.value?.sessions.some((s) => s.id === id)).toBe(true));
	const chat = await b.attach(id);
	const { revision } = await a.storage.summary();
	const { token } = await a.storage.preview({ revision, ids: [Number(id)] });
	await a.storage.purge({ token });
	await expect(chat.abort()).rejects.toThrow();
	const c = await store.connect();
	expect(c.directory.snapshot.value?.sessions.map((x) => x.id)).toEqual(["1"]);
	await expect(c.attach(id)).rejects.toThrow();
	await c.attach("1");
	const result = await c.storage.vacuum({});
	expect(result.after.main).toBeGreaterThan(0);
	const d = await store.connect();
	expect((await d.storage.summary()).groups[0]?.count).toBe(1);
});

it("keeps the launch workspace removed across vacuum and purge", async ({ onTestFinished }) => {
	const store = await setup();
	onTestFinished(store.close);
	const { runtime } = store.gateway;
	const [launch] = await runtime.listWorkspaces();
	const other = await runtime.addWorkspace(mkdtempSync(join(store.dir, "other-")));
	const session = await runtime.createConversation({ cwd: other.path });
	await runtime.removeWorkspace(launch!.path);
	const a = await store.connect();
	await a.storage.vacuum({});
	expect(await store.gateway.runtime.listWorkspaces()).toEqual([other]);
	const stale = await store.connect();
	const preview = await stale.storage.preview({
		revision: (await stale.storage.summary()).revision,
		ids: [session.id],
	});
	const active = store.gateway.runtime;
	const close = active.close.bind(active);
	vi.spyOn(active, "close").mockImplementationOnce(async () => {
		await active.renameConversation(session.id, "Changed before close");
		await close();
	});
	await expect(stale.storage.purge({ token: preview.token })).rejects.toThrow("STORAGE_STALE");
	expect(store.gateway.runtime).not.toBe(active);
	expect(await store.gateway.runtime.listWorkspaces()).toEqual([other]);
	const b = await store.connect();
	const { revision } = await b.storage.summary();
	const { token } = await b.storage.preview({ revision, ids: [session.id] });
	await b.storage.purge({ token });
	expect(await store.gateway.runtime.listWorkspaces()).toEqual([other]);
	expect(await store.gateway.runtime.listConversations()).toEqual([]);
});

it("reports uncommitted maintenance and shuts down when close fails", async ({ onTestFinished }) => {
	const store = await setup();
	onTestFinished(store.close);
	const a = await store.connect();
	const close = vi.spyOn(store.gateway, "close");
	vi.spyOn(store.gateway.runtime, "close").mockRejectedValueOnce(Error("close failed"));
	await expect(a.storage.vacuum({})).rejects.toThrow("STORAGE_CLOSE_FAILED");
	await vi.waitFor(() => expect(close).toHaveBeenCalled());
	await store.gateway.close();
	await expect(a.models.list()).rejects.toThrow();
});

it("reports incompatible SQLite schemas without exposing details", async ({ onTestFinished }) => {
	const store = await setup();
	onTestFinished(store.close);
	const a = await store.connect();
	const db = new DatabaseSync(join(store.dir, "sample.db"));
	try {
		db.exec("CREATE TABLE unexpected (id INTEGER)");
	} finally {
		db.close();
	}
	await expect(a.storage.summary()).rejects.toThrow(/STORAGE_UNSUPPORTED(?!:)/);
});

it("gates mobile reads while closing and routes them to the reopened runtime", async ({ onTestFinished }) => {
	const create = vi.spyOn(MobileGateway, "create");
	onTestFinished(() => create.mockRestore());
	const store = await setup();
	onTestFinished(store.close);
	const mobile = create.mock.calls[0]![0].runtime!;
	const client = await store.connect();
	const closing = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const runtime = store.gateway.runtime;
	const close = runtime.close.bind(runtime);
	vi.spyOn(runtime, "close").mockImplementationOnce(async () => {
		closing.resolve();
		await resume.promise;
		await close();
	});
	const job = client.storage.vacuum({});
	await closing.promise;
	try {
		await expect(mobile.listApprovals("1")).rejects.toThrow("STORAGE_BUSY");
		await expect(mobile.submissionAccepted("1", "missing")).rejects.toThrow("STORAGE_BUSY");
	} finally {
		resume.resolve();
		await job;
	}
	expect(await mobile.listApprovals("1")).toEqual([]);
	expect(await mobile.submissionAccepted("1", "missing")).toBe(false);
});

it.for([1, 2])(
	"closes retired links before returning from shutdown after %i maintenance operations",
	async (count, { onTestFinished }) => {
		const store = await setup();
		onTestFinished(store.close);
		for (let i = 0; i < count; i++) await (await store.connect()).storage.vacuum({});
		await store.gateway.close();
		expect(store.links.every((link) => link.closed)).toBe(true);
	},
);
