import { describe, expect, it } from "vitest";
import { classifyComputerUseApp, normalizeAppId } from "../src/computer-use/apps.ts";
import { ComputerUseAppCatalog } from "../src/computer-use/catalog.ts";
import { driverLaunchAppTarget, extractLaunchAppRawId } from "../src/computer-use/types.ts";
import { resolveWindowsPackage } from "../src/computer-use/windows-package.ts";
import { STORE_CALCULATOR } from "./fixtures/fake-cua-driver.ts";

describe("computer-use app normalization, classification, and catalog", () => {
	it("normalizes macOS bundle ids and Windows executable paths", () => {
		expect(normalizeAppId("  com.apple.TextEdit ", "darwin")).toBe("com.apple.textedit");
		expect(normalizeAppId("C:/Program Files//App\\MyApp.EXE ", "win32")).toBe("c:\\program files\\app\\myapp.exe");
	});

	it("maps the model-facing launch target to the argument the driver reads on each platform", () => {
		const exe = "C:\\Windows\\System32\\calc.exe";
		expect(extractLaunchAppRawId("win32", { executable: ` ${exe} ` })).toBe(exe);
		expect(driverLaunchAppTarget("win32", exe)).toEqual({ path: exe });
		expect(driverLaunchAppTarget("darwin", "com.apple.calculator")).toEqual({ bundle_id: "com.apple.calculator" });
	});

	it("classifies normal, sensitive, and forbidden apps on macOS and Windows", () => {
		// Forbidden
		expect(classifyComputerUseApp({ id: "com.kirineko.neko-harness", platform: "darwin" })).toBe("forbidden");
		expect(classifyComputerUseApp({ id: "com.trycua.driver", platform: "darwin" })).toBe("forbidden");
		expect(
			classifyComputerUseApp({
				id: "C:\\Custom\\Host\\my-electron.exe",
				platform: "win32",
				hostExecutablePath: "c:/custom/host/my-electron.exe",
			}),
		).toBe("forbidden");

		// Sensitive
		expect(classifyComputerUseApp({ id: "com.apple.Terminal", platform: "darwin" })).toBe("sensitive");
		expect(classifyComputerUseApp({ id: "com.jetbrains.intellij", platform: "darwin" })).toBe("sensitive");
		expect(classifyComputerUseApp({ id: "com.apple.finder", platform: "darwin" })).toBe("sensitive");
		expect(classifyComputerUseApp({ id: "com.1password.1password", platform: "darwin" })).toBe("sensitive");
		expect(classifyComputerUseApp({ id: "com.google.Chrome", platform: "darwin" })).toBe("sensitive");
		expect(classifyComputerUseApp({ id: "com.apple.systempreferences", platform: "darwin" })).toBe("sensitive");
		expect(classifyComputerUseApp({ id: "C:\\Windows\\System32\\powershell.exe", platform: "win32" })).toBe(
			"sensitive",
		);
		expect(classifyComputerUseApp({ id: "C:\\Windows\\explorer.exe", platform: "win32" })).toBe("sensitive");

		// Normal
		expect(classifyComputerUseApp({ id: "com.apple.calculator", platform: "darwin" })).toBe("normal");
		expect(classifyComputerUseApp({ id: "C:\\Windows\\System32\\calc.exe", platform: "win32" })).toBe("normal");
	});

	it("distinguishes a Store activation ID from an executable, bare family or shared host", () => {
		const { aumid } = STORE_CALCULATOR;
		expect(extractLaunchAppRawId("win32", { aumid })).toBe(aumid);
		expect(driverLaunchAppTarget("win32", aumid)).toEqual({ aumid });
		expect(extractLaunchAppRawId("win32", { aumid, executable: "C:\\Windows\\System32\\calc.exe" })).toBe("");
		expect(extractLaunchAppRawId("win32", { executable: aumid.split("!")[0] })).toBe("");
		expect(classifyComputerUseApp({ platform: "win32", id: aumid })).toBe("sensitive");
		expect(classifyComputerUseApp({ platform: "win32", id: "C:\\Windows\\System32\\ApplicationFrameHost.exe" })).toBe(
			"forbidden",
		);
	});

	it.each([
		{ aumid: "Example.StoreApp_8wekyb3d8bbwe!App" },
		{ binary: "..\\other.exe" },
		{ binary: "C:\\Windows\\System32\\ApplicationFrameHost.exe" },
		{ binary: "ApplicationFrameHost.exe" },
		{ binary: "" },
	])("rejects unverified Store metadata %j", async (override) => {
		const host = {
			platform: "win32" as const,
			home: "C:\\Users\\neko",
			env: {},
			exists: () => true,
			spawnDetached: async () => {},
			exec: async () => ({ exitCode: 0, stderr: "", stdout: JSON.stringify({ ...STORE_CALCULATOR, ...override }) }),
		};
		await expect(resolveWindowsPackage(host, STORE_CALCULATOR.aumid)).rejects.toThrow("Cannot verify");
	});

	it("caches catalog results for 30s, strips window info, filters by query, and enforces max limit", async () => {
		let calls = 0;
		let now = 1_000;
		const manyApps = Array.from({ length: 210 }, (_, idx) => ({
			name: idx === 0 ? "Calculator" : idx === 1 ? "Terminal" : idx === 2 ? "neko harness" : `SampleApp ${idx}`,
			bundle_id:
				idx === 0
					? "com.apple.calculator"
					: idx === 1
						? "com.apple.Terminal"
						: idx === 2
							? "com.kirineko.neko-harness"
							: `com.example.app${idx}`,
			running: idx % 2 === 0,
			windows: [{ title: "SECRET WINDOW TITLE THAT MUST NOT LEAK", window_id: 999 }],
		}));

		const catalog = new ComputerUseAppCatalog({
			now: () => now,
			fetchListApps: async () => {
				calls += 1;
				return {
					content: [{ type: "text", text: "ok" }],
					structuredContent: { apps: manyApps },
				};
			},
		});

		const res1 = await catalog.list({
			platform: "darwin",
			authorizedAppIds: new Set(["com.apple.calculator"]),
		});
		expect(calls).toBe(1);
		expect(res1.apps).toHaveLength(200);
		expect(res1.totalMatched).toBe(210);
		expect(res1.omittedCount).toBe(10);
		expect(res1.apps[0]).toEqual({
			id: "com.apple.calculator",
			displayId: "com.apple.calculator",
			name: "Calculator",
			running: true,
			authStatus: "authorized",
		});
		expect(res1.apps[1]!.authStatus).toBe("sensitive");
		expect(res1.apps[2]!.authStatus).toBe("forbidden");
		expect(JSON.stringify(res1)).not.toContain("SECRET WINDOW TITLE");

		// Within 30s -> uses cache + query filter
		now += 5_000;
		const filtered = await catalog.list({
			platform: "darwin",
			authorizedAppIds: new Set(),
			query: "calc",
		});
		expect(calls).toBe(1);
		expect(filtered.apps).toHaveLength(1);
		expect(filtered.apps[0]!.authStatus).toBe("requires_approval");

		// After 30s -> re-fetches
		now += 30_000;
		await catalog.list({ platform: "darwin", authorizedAppIds: new Set() });
		expect(calls).toBe(2);
	});

	it("classifies Windows sensitive/forbidden apps even when .exe suffix is omitted", () => {
		expect(classifyComputerUseApp({ id: "powershell", platform: "win32" })).toBe("sensitive");
		expect(classifyComputerUseApp({ id: "C:\\Windows\\System32\\cmd", platform: "win32" })).toBe("sensitive");
		expect(classifyComputerUseApp({ id: "cua-driver", platform: "win32" })).toBe("forbidden");
	});

	it("decouples shared in-flight list_apps fetch from an individual caller's AbortSignal", async () => {
		let resolveFetch!: (value: { content: Array<{ type: "text"; text: string }> }) => void;
		const catalog = new ComputerUseAppCatalog({
			fetchListApps: () =>
				new Promise((resolve) => {
					resolveFetch = resolve;
				}),
		});

		const abortA = new AbortController();
		const callA = catalog.list({
			platform: "darwin",
			authorizedAppIds: new Set(),
			signal: abortA.signal,
		});
		const callB = catalog.list({
			platform: "darwin",
			authorizedAppIds: new Set(),
		});

		abortA.abort();
		await expect(callA).rejects.toThrow();

		resolveFetch({
			content: [
				{ type: "text", text: JSON.stringify({ apps: [{ name: "Calculator", bundle_id: "com.apple.calculator" }] }) },
			],
		});
		const resB = await callB;
		expect(resB.apps).toHaveLength(1);
		expect(resB.apps[0]!.name).toBe("Calculator");
	});
});
