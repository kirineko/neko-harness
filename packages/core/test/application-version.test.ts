import { describe, expect, it } from "vitest";
import {
	APPLICATION_PROTOCOL,
	type DesktopUpdateState,
	desktopUpdateAction,
	type UpdateState,
} from "../src/application-version.ts";

function gatewayState(overrides: Partial<UpdateState> = {}): UpdateState {
	return {
		runningVersion: "0.5.9",
		installedVersion: "0.5.9",
		protocolVersion: APPLICATION_PROTOCOL,
		latestVersion: null,
		checkedAt: 1,
		checkState: "ok",
		...overrides,
	};
}

function desktopState(overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState {
	return {
		checkState: "up-to-date",
		currentVersion: "0.5.9",
		latestVersion: null,
		notes: null,
		phase: "idle",
		downloadedBytes: 0,
		totalBytes: null,
		error: null,
		errorCode: null,
		...overrides,
	};
}

describe("desktopUpdateAction", () => {
	it("prioritizes protocol incompatibility over everything else", () => {
		expect(
			desktopUpdateAction({
				gateway: null,
				gatewayIncompatible: true,
				frontend: "0.6.0",
				desktop: desktopState({ checkState: "available", latestVersion: "0.6.1" }),
			}),
		).toBe("incompatible");

		expect(
			desktopUpdateAction({
				gateway: gatewayState({ protocolVersion: APPLICATION_PROTOCOL - 1 }),
				gatewaySpawned: false,
				frontend: "0.6.0",
				desktop: desktopState({ checkState: "available", latestVersion: "0.6.1" }),
			}),
		).toBe("incompatible");
	});

	it("reports restart-service when desktop is newer than an externally spawned CLI gateway", () => {
		expect(
			desktopUpdateAction({
				gateway: gatewayState({ runningVersion: "0.5.9", latestVersion: "0.6.0" }),
				gatewaySpawned: false,
				frontend: "0.6.0",
				desktop: desktopState({ currentVersion: "0.6.0", checkState: "up-to-date" }),
			}),
		).toBe("restart-service");

		// Self-spawned gateway does not falsely report external gateway restart.
		expect(
			desktopUpdateAction({
				gateway: gatewayState({ runningVersion: "0.5.9" }),
				gatewaySpawned: true,
				frontend: "0.6.0",
				desktop: desktopState({ currentVersion: "0.6.0", checkState: "up-to-date" }),
			}),
		).toBe("none");
	});

	it("suppresses CLI npm update prompts and triggers desktop-install only from verified desktop manifest", () => {
		// External CLI gateway reports npm 0.6.0 available, but desktop manifest has no update -> none (no neko update)
		expect(
			desktopUpdateAction({
				gateway: gatewayState({ runningVersion: "0.5.9", installedVersion: "0.5.9", latestVersion: "0.6.0" }),
				gatewaySpawned: false,
				frontend: "0.5.9",
				desktop: desktopState({ currentVersion: "0.5.9", checkState: "up-to-date" }),
			}),
		).toBe("none");

		// Desktop updater pushes 0.6.0 > 0.5.9 -> desktop-install
		expect(
			desktopUpdateAction({
				gateway: gatewayState({ runningVersion: "0.5.9", installedVersion: null }),
				gatewaySpawned: true,
				frontend: "0.5.9",
				desktop: desktopState({
					currentVersion: "0.5.9",
					checkState: "available",
					latestVersion: "0.6.0",
				}),
			}),
		).toBe("desktop-install");

		// Equal or older desktop manifest -> none
		expect(
			desktopUpdateAction({
				gateway: gatewayState({ runningVersion: "0.6.0" }),
				gatewaySpawned: true,
				frontend: "0.6.0",
				desktop: desktopState({
					currentVersion: "0.6.0",
					checkState: "available",
					latestVersion: "0.6.0",
				}),
			}),
		).toBe("none");

		// Development build does not offer desktop-install
		expect(
			desktopUpdateAction({
				gateway: gatewayState({ runningVersion: "development" }),
				gatewaySpawned: true,
				frontend: "development",
				desktop: desktopState({
					currentVersion: "development",
					checkState: "available",
					latestVersion: "0.6.0",
				}),
			}),
		).toBe("none");
	});
});
