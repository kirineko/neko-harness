import { APPLICATION_PROTOCOL } from "@neko-harness/core/application-version";
import { JSDOM } from "jsdom";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", { url: "http://localhost/" });

Object.assign(globalThis, {
	window: dom.window,
	document: dom.window.document,
	navigator: dom.window.navigator,
	localStorage: dom.window.localStorage,
	sessionStorage: dom.window.sessionStorage,
	HTMLElement: dom.window.HTMLElement,
	IS_REACT_ACT_ENVIRONMENT: true,
});

vi.doMock("@tanstack/react-router", () => ({
	Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) =>
		React.createElement("a", { href: to, className }, children),
}));

const { createRoot } = await import("react-dom/client");
const { act } = React;
const { storeActions } = await import("../src/client/lib/store.ts");
const { UpdateNotice } = await import("../src/client/components/update-notice.tsx");
const { UpdateProgressOverlay } = await import("../src/client/components/update-progress-overlay.tsx");

async function mount(element: React.ReactElement) {
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => root.render(element));
	return { host, unmount: () => act(async () => root.unmount()) };
}

function resetStore() {
	storeActions.setUpdates(null);
	storeActions.setDesktopUpdate(null);
	storeActions.setWebInfo(null);
	storeActions.clearNotice();
}

describe("desktop update UI integration", () => {
	beforeEach(() => {
		document.body.innerHTML = "";
		delete window.nekoDesktop;
		resetStore();
	});

	afterEach(() => {
		delete window.nekoDesktop;
		resetStore();
	});

	it("shows desktop update button, hides neko update CLI copy, and keeps incompatible notice in desktop host", async () => {
		const startUpdate = vi.fn(async () => {});
		window.nekoDesktop = {
			getUpdateState: async () => ({
				checkState: "available",
				currentVersion: "0.5.9",
				latestVersion: "0.6.0",
				notes: null,
				phase: "idle",
				downloadedBytes: 0,
				totalBytes: null,
				error: null,
				errorCode: null,
			}),
			subscribeUpdateState: () => () => {},
			checkForUpdates: async () => ({
				checkState: "available",
				currentVersion: "0.5.9",
				latestVersion: "0.6.0",
				notes: null,
				phase: "idle",
				downloadedBytes: 0,
				totalBytes: null,
				error: null,
				errorCode: null,
			}),
			startUpdate,
		};

		// Case 1: External CLI gateway reports npm update, but desktop updater is up-to-date -> hidden (no neko update!)
		storeActions.setWebInfo({
			serverId: "srv",
			webVersion: "0.5.9",
			installedVersion: null,
			gatewaySpawned: false,
			launchRoot: "/work",
		});
		storeActions.setUpdates({
			runningVersion: "0.5.9",
			installedVersion: "0.5.9",
			protocolVersion: APPLICATION_PROTOCOL,
			latestVersion: "0.6.0",
			checkedAt: 1,
			checkState: "ok",
		});
		storeActions.setDesktopUpdate({
			checkState: "up-to-date",
			currentVersion: "0.5.9",
			latestVersion: null,
			notes: null,
			phase: "idle",
			downloadedBytes: 0,
			totalBytes: null,
			error: null,
			errorCode: null,
		});
		const hidden = await mount(<UpdateNotice />);
		expect(hidden.host.textContent).toBe("");
		await hidden.unmount();

		// Case 2: Desktop updater pushes signed 0.6.0 -> shows v0.6.0 & Update & Restart button
		storeActions.setDesktopUpdate({
			checkState: "available",
			currentVersion: "0.5.9",
			latestVersion: "0.6.0",
			notes: "Notes",
			phase: "idle",
			downloadedBytes: 0,
			totalBytes: null,
			error: null,
			errorCode: null,
		});
		const desktopAvail = await mount(<UpdateNotice />);
		expect(desktopAvail.host.textContent).toContain("0.6.0");
		expect(desktopAvail.host.textContent).not.toContain("neko update");
		const btn = desktopAvail.host.querySelector("button");
		expect(btn).not.toBeNull();
		await act(async () => {
			btn?.click();
		});
		expect(startUpdate).toHaveBeenCalledTimes(1);
		await desktopAvail.unmount();

		// Case 3: Incompatible external gateway -> shows incompatible prompt in desktop host
		storeActions.setWebInfo({
			serverId: "srv",
			webVersion: "0.6.0",
			installedVersion: null,
			gatewaySpawned: false,
			launchRoot: "/work",
			gatewayIncompatible: true,
		});
		const incompatible = await mount(<UpdateNotice />);
		expect(incompatible.host.querySelector('a[href="/about"]')).not.toBeNull();
		await incompatible.unmount();
	});

	it("keeps browser neko update notice unchanged when window.nekoDesktop is absent", async () => {
		storeActions.setWebInfo({
			serverId: "srv",
			webVersion: "0.5.9",
			installedVersion: "0.5.9",
			gatewaySpawned: true,
			launchRoot: "/work",
		});
		storeActions.setUpdates({
			runningVersion: "0.5.9",
			installedVersion: "0.5.9",
			protocolVersion: APPLICATION_PROTOCOL,
			latestVersion: "0.6.0",
			checkedAt: 1,
			checkState: "ok",
		});
		const browser = await mount(<UpdateNotice />);
		expect(browser.host.textContent).toContain("neko update");
		await browser.unmount();
	});

	it("renders UpdateProgressOverlay with percentage, indeterminate spinner, installing state, and hides on error", async () => {
		// Deterministic progress
		storeActions.setDesktopUpdate({
			checkState: "available",
			currentVersion: "0.5.9",
			latestVersion: "0.6.0",
			notes: null,
			phase: "downloading",
			downloadedBytes: 50,
			totalBytes: 100,
			error: null,
			errorCode: null,
		});
		const mounted = await mount(<UpdateProgressOverlay />);
		expect(mounted.host.querySelector("[data-update-progress-overlay]")).not.toBeNull();
		expect(mounted.host.textContent).toContain("50%");
		expect(mounted.host.textContent).toContain("0.6.0");

		// Missing totalBytes -> no NaN%
		await act(async () => {
			storeActions.setDesktopUpdate({
				checkState: "available",
				currentVersion: "0.5.9",
				latestVersion: "0.6.0",
				notes: null,
				phase: "downloading",
				downloadedBytes: 1234,
				totalBytes: null,
				error: null,
				errorCode: null,
			});
		});
		expect(mounted.host.textContent).not.toContain("NaN");
		expect(mounted.host.querySelector("svg.animate-spin")).not.toBeNull();

		// Extracting phase with percentage
		await act(async () => {
			storeActions.setDesktopUpdate({
				checkState: "available",
				currentVersion: "0.5.9",
				latestVersion: "0.6.0",
				notes: null,
				phase: "extracting",
				downloadedBytes: 100,
				totalBytes: 100,
				extractPercent: 64,
				error: null,
				errorCode: null,
			});
		});
		expect(mounted.host.querySelector("[data-update-progress-overlay]")).not.toBeNull();
		expect(mounted.host.textContent).toContain("64%");
		expect(mounted.host.textContent).toContain("0.6.0");
		expect(mounted.host.querySelector("svg.animate-spin")).toBeNull();

		// Extracting phase without percentage -> indeterminate spinner
		await act(async () => {
			storeActions.setDesktopUpdate({
				checkState: "available",
				currentVersion: "0.5.9",
				latestVersion: "0.6.0",
				notes: null,
				phase: "extracting",
				downloadedBytes: 100,
				totalBytes: 100,
				extractPercent: null,
				error: null,
				errorCode: null,
			});
		});
		expect(mounted.host.textContent).not.toContain("NaN");
		expect(mounted.host.querySelector("svg.animate-spin")).not.toBeNull();

		// Installing phase
		await act(async () => {
			storeActions.setDesktopUpdate({
				checkState: "available",
				currentVersion: "0.5.9",
				latestVersion: "0.6.0",
				notes: null,
				phase: "installing",
				downloadedBytes: 100,
				totalBytes: 100,
				error: null,
				errorCode: null,
			});
		});
		expect(mounted.host.querySelector("[data-update-progress-overlay]")).not.toBeNull();

		// Error phase closes overlay immediately
		await act(async () => {
			storeActions.setDesktopUpdate({
				checkState: "available",
				currentVersion: "0.5.9",
				latestVersion: "0.6.0",
				notes: null,
				phase: "error",
				downloadedBytes: 50,
				totalBytes: 100,
				error: "signature mismatch",
				errorCode: "signature-invalid",
			});
		});
		expect(mounted.host.querySelector("[data-update-progress-overlay]")).toBeNull();
		await mounted.unmount();
	});
	it("makes the page inert while the overlay is shown and refreshes the saved draft when installing starts", async () => {
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		const state = (phase: "idle" | "downloading" | "installing") => ({
			checkState: "available" as const,
			currentVersion: "0.5.9",
			latestVersion: "0.6.0",
			notes: null,
			phase,
			downloadedBytes: 0,
			totalBytes: null,
			error: null,
			errorCode: null,
		});
		localStorage.setItem(
			"neko.upgrade-draft.v1",
			JSON.stringify({
				version: 1,
				serverId: "srv",
				workspace: "/work",
				session: "s1",
				text: "kept",
				requestId: "r1",
				savedAt: 1,
			}),
		);
		storeActions.setDesktopUpdate(state("downloading"));
		// Mirrors main.tsx: the routed page and the overlay are siblings under the root container.
		await act(async () =>
			root.render(
				<>
					<main data-page />
					<UpdateProgressOverlay />
				</>,
			),
		);
		const page = host.querySelector<HTMLElement>("[data-page]")!;
		expect(page.inert).toBe(true);
		await act(async () => storeActions.setDesktopUpdate(state("installing")));
		const refreshed = JSON.parse(localStorage.getItem("neko.upgrade-draft.v1") ?? "null");
		expect(refreshed.text).toBe("kept");
		expect(refreshed.savedAt).toBeGreaterThan(Date.now() - 60_000);
		await act(async () => storeActions.setDesktopUpdate(state("idle")));
		expect(page.inert).toBeFalsy();
		await act(async () => root.unmount());
		localStorage.clear();
	});

	it("drops the persistent draft and shows a localized reason when the desktop update fails", async () => {
		const { triggerDesktopUpdate } = await import("../src/client/components/composer.tsx");
		window.nekoDesktop = {
			getUpdateState: async () => ({
				checkState: "available",
				currentVersion: "0.5.9",
				latestVersion: "0.6.0",
				notes: null,
				phase: "error",
				downloadedBytes: 0,
				totalBytes: null,
				error: "Update package failed Ed25519 signature verification",
				errorCode: "signature-invalid",
			}),
			subscribeUpdateState: () => () => {},
			checkForUpdates: async () => {
				throw new Error("unused");
			},
			startUpdate: async () => {
				savedDuringUpdate = localStorage.getItem("neko.upgrade-draft.v1");
				throw new Error("Error invoking remote method 'neko-desktop:start-update': Error: boom");
			},
		};
		let savedDuringUpdate: string | null = null;
		storeActions.setWebInfo({
			serverId: "srv",
			webVersion: "0.5.9",
			installedVersion: null,
			gatewaySpawned: true,
			launchRoot: "/work",
		});
		await triggerDesktopUpdate();
		expect(savedDuringUpdate).not.toBeNull();
		expect(localStorage.getItem("neko.upgrade-draft.v1")).toBeNull();
		const { getState } = await import("../src/client/lib/store.ts");
		const notice = getState().notice?.text ?? "";
		expect(notice).toContain("签名校验失败");
		expect(notice).not.toContain("Error invoking remote method");
	});
});
