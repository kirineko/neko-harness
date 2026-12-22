import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryLinkPair } from "@earendil-works/chord";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ConversationId } from "@earendil-works/pi-durable";
import { APPLICATION_PROTOCOL } from "@neko-harness/core/application-version";
import { afterEach, describe, expect, it } from "vitest";
import { fauxProvider } from "../../../test/faux.ts";
import { removeDirSync } from "../../../test/temp-dir.ts";
import { systemDriverHost } from "../../core/src/computer-use/driver.ts";
import { createFakeCuaDriverBinary } from "../../core/test/fixtures/fake-cua-driver.ts";
import { connectNekoGatewayLink } from "../src/client.ts";
import { startGateway } from "../src/gateway.ts";
import { subscribeState } from "../src/watch.ts";

const dirs: string[] = [];

function makeTempDir(prefix = "neko-gw-cua-"): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of dirs.splice(0)) removeDirSync(dir);
});

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 15_000): Promise<T> {
	const start = Date.now();
	while (Date.now() - start < timeoutMs) {
		const val = fn();
		if (val) return val;
		await new Promise((r) => setTimeout(r, 25));
	}
	throw new Error("Timed out waiting for condition");
}

function makeFakeHost(exe: string, platform: NodeJS.Platform = "darwin", extraEnv?: Record<string, string>) {
	const base = systemDriverHost();
	const openedActions: string[] = [];
	return {
		openedActions,
		host: {
			...base,
			platform,
			env: { ...process.env, ...extraEnv },
			exists: (p: string) => p === exe || p === "/Applications/CuaDriver.app" || base.exists(p),
			exec: async (
				file: string,
				args: readonly string[],
				options?: { readonly timeoutMs?: number; readonly env?: NodeJS.ProcessEnv },
			) => {
				if (file === "open" || file === "explorer.exe" || file === "powershell.exe") {
					openedActions.push(`${file} ${args.join(" ")}`);
					return { stdout: "", stderr: "", exitCode: 0 };
				}
				return base.exec(file, args, options);
			},
			spawnDetached: async (file: string, args: readonly string[]) => {
				openedActions.push(`${file} ${args.join(" ")}`);
			},
		},
	};
}

describe.skipIf(process.platform === "win32")("Gateway NekoComputerUse service", () => {
	it("synchronizes enablement, capabilities, install, and permission actions across clients", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const { host, openedActions } = makeFakeHost(exe, "darwin");
		let installRuns = 0;
		let releaseInstall: (() => void) | undefined;

		const gw = await startGateway({
			storage: "memory",
			port: null,
			socketPath: null,
			providers: [fauxProvider().provider],
			model: { provider: "faux", modelId: "faux-1" },
			computerUse: {
				driverPath: exe,
				socketDir: dir,
				host,
				installerFetchScript: async () => "#!/bin/sh\necho ok\n",
				installerRunner: async (_cmd, _args, opts) => {
					installRuns += 1;
					opts.onChunk("Installing driver...\n");
					await new Promise<void>((resolve) => {
						releaseInstall = resolve;
					});
					opts.onChunk("Done.\n");
					return { exitCode: 0, output: "Installing driver...\nDone.\n" };
				},
			},
		});

		const [linkA, peerA] = memoryLinkPair();
		const [linkB, peerB] = memoryLinkPair();
		gw.accept(peerA);
		gw.accept(peerB);
		const clientA = await connectNekoGatewayLink(linkA, gw.serverId, undefined, { computerUseUi: true });
		const clientB = await connectNekoGatewayLink(linkB, gw.serverId, undefined, { computerUseUi: true });

		try {
			expect(clientA.application.info.value.protocolVersion).toBe(APPLICATION_PROTOCOL);
			expect(clientA.computerUse.snapshot.value.enabled).toBe(false);
			expect(clientA.computerUse.snapshot.value.driver.status).toBe("ready");

			// Unacknowledged risk is rejected
			await expect(clientA.computerUse.setEnabled({ enabled: true })).rejects.toMatchObject({
				code: "invalid",
				reason: "args",
			});

			// Client A enables with risk acknowledgement & toggles capabilities; Client B sees live broadcast
			const enabledState = await clientA.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			expect(enabledState.enabled).toBe(true);
			expect(enabledState.riskAcknowledged).toBe(true);

			await clientA.computerUse.setCapabilities({ allowRecording: true, allowClipboard: true });
			await waitFor(
				() =>
					clientB.computerUse.snapshot.value.enabled &&
					clientB.computerUse.snapshot.value.capabilities.allowRecording &&
					clientB.computerUse.snapshot.value.capabilities.allowClipboard,
			);

			// Permission action works without blocking other gateway services
			const [permRes, models] = await Promise.all([
				clientA.computerUse.configurePermissions({ action: "open_accessibility" }),
				clientB.models.list(),
			]);
			expect(permRes.ok).toBe(true);
			expect(models.length).toBeGreaterThan(0);
			expect(openedActions.some((cmd) => cmd.includes("Privacy_Accessibility"))).toBe(true);

			// Recheck returns updated snapshot
			const rechecked = await clientA.computerUse.recheck({ checkUpdates: true });
			expect(rechecked.driver.status).toBe("ready");

			// Install/update enforces concurrency mutex & broadcasts progress
			const firstInstall = clientA.computerUse.installDriver({});
			await waitFor(() => clientB.computerUse.snapshot.value.install.status !== "idle");
			await expect(clientB.computerUse.installDriver({})).rejects.toMatchObject({
				code: "invalid",
				reason: "args",
			});
			releaseInstall?.();
			const afterInstall = await firstInstall;
			expect(afterInstall.install.status).toBe("idle");
			expect(installRuns).toBe(1);

			// stopControl is idempotent when idle
			const idleStop = await clientA.computerUse.stopControl({});
			expect(idleStop.activeControl).toBeNull();
			expect(idleStop.withdrawn).toBeUndefined();
		} finally {
			await clientA.close();
			await clientB.close();
			await gw.close();
		}
	});

	it("surfaces computer_app approvals, session computerUse view, removeApp, stopControl, and clean gateway shutdown", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const { host } = makeFakeHost(exe, "darwin");
		const provider = fauxProvider({
			models: [
				{
					id: "faux-1",
					name: "Faux 1",
					reasoning: false,
					input: ["text", "image"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 128000,
					maxTokens: 4096,
				},
			],
		});

		const gw = await startGateway({
			storage: "memory",
			port: null,
			socketPath: null,
			providers: [provider.provider],
			model: { provider: "faux", modelId: "faux-1" },
			computerUse: {
				driverPath: exe,
				socketDir: dir,
				host,
			},
		});

		const [link, peer] = memoryLinkPair();
		gw.accept(peer);
		const client = await connectNekoGatewayLink(link, gw.serverId, undefined, { computerUseUi: true });

		try {
			await client.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });
			const created = await client.management.create({});
			const chat = await client.attach(created.id);

			const stopSub = subscribeState(chat.view, () => {});
			try {
				await waitFor(() => chat.view.value.computerUse?.available === true);

				provider.setResponses([
					fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
					fauxAssistantMessage([fauxToolCall("cua__launch_app", { bundle_id: "com.apple.calculator" })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("Calculator launched."),
				]);

				await chat.submit({ content: "Launch Calculator" });

				// Wait for pending computer_app approval & directory awaitingApproval flag
				const pending = await waitFor(() =>
					chat.view.value.approvals?.find((a) => a.status === "pending" && a.preview.kind === "computer_app"),
				);
				expect(pending.preview).toMatchObject({
					kind: "computer_app",
					appId: "com.apple.calculator",
					sensitive: false,
				});
				await waitFor(() =>
					client.directory.snapshot.value.sessions.some((s) => s.id === created.id && s.awaitingApproval === true),
				);

				// Approve always -> app added to global allowedApps, run completes
				await chat.decideApproval({ id: pending.id, version: pending.version, decision: "allow_always" });
				await waitFor(
					() => chat.view.value.busy === false && chat.view.value.items.some((i) => i.type === "assistant"),
				);

				expect(client.computerUse.snapshot.value.allowedApps.some((a) => a.id === "com.apple.calculator")).toBe(true);
				expect(gw.runtime.computerUse.runtimeManager.isControlRunning).toBe(true);

				// Remove always-allowed app invalidates control runtime
				const afterRemove = await client.computerUse.removeApp({ id: "com.apple.calculator" });
				expect(afterRemove.allowedApps).toHaveLength(0);
				expect(gw.runtime.computerUse.runtimeManager.isControlRunning).toBe(false);

				// Stopping from the desktop control surfaces hands the holder's queued inputs back to the caller
				let active!: () => void;
				const running = new Promise<void>((resolve) => {
					active = resolve;
				});
				provider.setResponses([
					async (_context, options) => {
						active();
						await new Promise<void>((resolve) =>
							options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
						);
						return fauxAssistantMessage("stopped");
					},
				]);
				await chat.submit({ content: "keep working" });
				await running;
				await chat.submit({ content: "queued while controlling" });
				gw.runtime.computerUse.acquireControl(Number(created.id) as ConversationId, {
					appId: "com.apple.calculator",
					appName: "Calculator",
				});
				const stopped = await client.computerUse.stopControl({});
				expect(stopped.activeControl).toBeNull();
				expect(stopped.withdrawn).toEqual({
					conversationId: created.id,
					items: [{ text: "queued while controlling", images: 0 }],
				});
			} finally {
				stopSub();
			}
		} finally {
			await client.close();
			await gw.close();
		}
		expect(gw.runtime.computerUse.runtimeManager.isControlRunning).toBe(false);
	});

	it("does not count TUI-only connections as approval UI and fails fast on computer_app approvals", async () => {
		const dir = makeTempDir();
		const exe = createFakeCuaDriverBinary(join(dir, "bin"));
		const { host } = makeFakeHost(exe, "darwin");
		const provider = fauxProvider({
			models: [
				{
					id: "faux-1",
					name: "Faux 1",
					reasoning: false,
					input: ["text", "image"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 128000,
					maxTokens: 4096,
				},
			],
		});

		const gw = await startGateway({
			storage: "memory",
			port: null,
			socketPath: null,
			providers: [provider.provider],
			model: { provider: "faux", modelId: "faux-1" },
			computerUse: { driverPath: exe, socketDir: dir, host },
		});

		await gw.runtime.computerUse.setEnabled({ enabled: true, acknowledgeRisk: true });

		// Connect a TUI-like client (default computerUseUi: false; never accesses client.computerUse)
		const [link, peer] = memoryLinkPair();
		gw.accept(peer);
		const tuiClient = await connectNekoGatewayLink(link, gw.serverId);

		try {
			expect(gw.runtime.computerUse.canPromptApproval()).toBe(false);
			const created = await tuiClient.management.create({});
			const chat = await tuiClient.attach(created.id);
			const stopSub = subscribeState(chat.view, () => {});
			try {
				provider.setResponses([
					fauxAssistantMessage([fauxToolCall("tool_search", { query: "cua", limit: 30 })], { stopReason: "toolUse" }),
					fauxAssistantMessage([fauxToolCall("cua__launch_app", { bundle_id: "com.apple.calculator" })], {
						stopReason: "toolUse",
					}),
					fauxAssistantMessage("Need Web or Desktop UI to approve."),
				]);

				await chat.submit({ content: "Open Calculator from TUI" });
				await waitFor(
					() => chat.view.value.busy === false && chat.view.value.items.some((i) => i.type === "assistant"),
				);
				expect(chat.view.value.approvals?.filter((a) => a.status === "pending") ?? []).toHaveLength(0);
			} finally {
				stopSub();
			}
		} finally {
			await tuiClient.close();
			await gw.close();
		}
	});
});
