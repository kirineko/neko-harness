import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { localizeCoreError, localizeCoreText } from "../src/client/lib/i18n/core-text.ts";
import { DICTIONARIES, translator } from "../src/client/lib/i18n/index.ts";

type Fixture = {
	status: { id: string; text: string; params?: Record<string, string> }[];
	systemRows: { id: string; text: string }[];
	toolNotes: { id: string; text: string }[];
	answerNotes: { id: string; text: string; params?: Record<string, string> }[];
	errors: { code: string; text: string }[];
	webErrors: { code: string; text: string }[];
	webTuiErrors: { code: string; text: string }[];
	runFailureReasons: string[];
};

const fixture = JSON.parse(
	readFileSync(new URL("../../core/test/fixtures/core-ui-strings.json", import.meta.url), "utf8"),
) as Fixture;

const zh = translator("zh");
const en = translator("en");

const byId = <T extends { id: string }>(items: T[], id: string): T => {
	const item = items.find((entry) => entry.id === id);
	if (!item) throw new Error(`fixture entry missing: ${id}`);
	return item;
};

it("maps every status line, system row and tool note of the core fixture, keeping params verbatim", () => {
	const thinking = byId(fixture.status, "thinking").text;
	const running = byId(fixture.status, "running");
	const retrying = byId(fixture.status, "retrying");
	const compacted = byId(fixture.systemRows, "compacted").text;
	const newContext = byId(fixture.systemRows, "newContext").text;
	const notRun = byId(fixture.toolNotes, "notRun").text;

	expect(localizeCoreText(thinking, zh)).toBe(zh("core.status.thinking"));
	expect(localizeCoreText(thinking, en)).toBe(en("core.status.thinking"));
	expect(localizeCoreText(running.text, zh)).toBe(zh("core.status.running", { tool: running.params?.tool ?? "" }));
	expect(localizeCoreText(running.text, en)).toBe("Running bash…");
	expect(localizeCoreText(retrying.text, zh)).toBe("重试中（第 2 次）…");
	expect(localizeCoreText(retrying.text, en)).toBe("Retrying (attempt 2)…");
	expect(localizeCoreText(compacted, zh)).toBe(zh("core.row.compacted"));
	expect(localizeCoreText(compacted, en)).toBe(en("core.row.compacted"));
	expect(localizeCoreText(newContext, zh)).toBe(zh("core.row.newContext"));
	expect(localizeCoreText(newContext, en)).toBe(en("core.row.newContext"));
	expect(localizeCoreText(notRun, zh)).toBe(zh("core.note.notRun"));
	expect(localizeCoreText(notRun, en)).toBe(en("core.note.notRun"));
});

it("maps the note under a stopped, truncated or failed answer, keeping the provider message", () => {
	const note = (id: string) => byId(fixture.answerNotes, id).text;
	expect(localizeCoreText(note("stopped"), zh)).toBe("已停止。");
	expect(localizeCoreText(note("truncated"), zh)).toBe(zh("core.note.truncated"));
	expect(localizeCoreText(note("error"), zh)).toBe("出错：503 service unavailable");
	expect(localizeCoreText(note("stopped"), en)).toBe(en("core.note.stopped"));
	expect(localizeCoreText(note("truncated"), en)).toBe(en("core.note.truncated"));
	expect(localizeCoreText(note("error"), en)).toBe(note("error"));
});

it("keeps tool names with unusual characters intact", () => {
	expect(localizeCoreText("Running mcp__fs.read-file...", en)).toBe("Running mcp__fs.read-file…");
});

it("maps every error code of the core fixture and keeps the code prefix", () => {
	for (const { code, text } of [...fixture.errors, ...fixture.webErrors, ...fixture.webTuiErrors]) {
		for (const t of [zh, en]) {
			const mapped = localizeCoreError(text, t);
			expect(mapped.startsWith(`${code}: `)).toBe(true);
			expect(mapped).not.toBe(text);
		}
	}
	const disabled = byId(
		fixture.errors.map((e) => ({ ...e, id: e.code })),
		"PROVIDER_DISABLED",
	).text;
	expect(localizeCoreError(disabled, en)).toBe(en("core.error.providerDisabled", { provider: "OpenRouter" }));
	expect(localizeCoreError(disabled, zh)).toContain("OpenRouter");
	const loginRequired = fixture.errors.find((e) => e.text.startsWith("PROVIDER_KEY_REQUIRED: Sign in"))?.text ?? "";
	expect(localizeCoreError(loginRequired, zh)).toBe(zh("core.error.providerLoginRequired", { provider: "OpenRouter" }));
	const keyRequired = fixture.errors.find((e) => e.code === "PROVIDER_KEY_REQUIRED")?.text ?? "";
	expect(localizeCoreError(keyRequired, zh)).toBe(zh("core.error.providerKeyRequired", { provider: "DeepSeek" }));
	const busy = fixture.errors.find((e) => e.code === "PLAN_BUSY")?.text ?? "";
	expect(localizeCoreError(busy, zh)).toBe(zh("core.error.planBusy"));
});

it("falls back to the original text when nothing matches", () => {
	for (const text of ["", "plain", "Thinking... more", "任意中文", "[context compacted] extra"]) {
		expect(localizeCoreText(text, en)).toBe(text);
		expect(localizeCoreText(text, zh)).toBe(text);
	}
	for (const text of [
		"boom",
		"UNKNOWN_CODE: Something happened.",
		"PROVIDER_DISABLED: totally different wording",
		"PROVIDER_KEY_REQUIRED: unexpected",
		"lowercase: text",
	]) {
		expect(localizeCoreError(text, en)).toBe(text);
		expect(localizeCoreError(text, zh)).toBe(text);
	}
});

it("has a dictionary entry in both languages for every run failure reason core lists", () => {
	for (const reason of fixture.runFailureReasons)
		for (const dictionary of [DICTIONARIES.zh, DICTIONARIES.en])
			expect(`runFailure.reason.${reason}` in dictionary).toBe(true);
});

it("localizes every Computer Use driver reason and install error code in zh and en", () => {
	const samples = [
		"CUA_UNSUPPORTED_PLATFORM: Computer Use is currently available on macOS and Windows only.",
		"CUA_CHECKING_DRIVER: Checking Cua Driver status...",
		"CUA_DRIVER_NOT_INSTALLED: Cua Driver is not installed.",
		"CUA_DRIVER_PATH_MISSING: Configured computerUse.driverPath does not exist: /bad/path",
		"CUA_MAC_APP_BUNDLE_MISSING: CuaDriver.app is missing from /Applications (required for macOS TCC permissions).",
		"CUA_DRIVER_VERSION_UNKNOWN: Unable to determine cua-driver version (exit 1).",
		"CUA_DRIVER_OUTDATED: Detected cua-driver 0.72.0; minimum required version is 0.73.7.",
		"CUA_MAC_PERMISSIONS_MISSING: Missing macOS system permissions for CuaDriver.app: Accessibility.",
		"CUA_WIN_DESKTOP_UNAVAILABLE: Cua Driver must run inside an interactive Windows user desktop session (not Session 0).",
		"CUA_WIN_DOCTOR_FAILED: doctor reported an unhealthy environment.",
		"CUA_BOUNDARY_FAILED: Unlisted tool 'get_desktop_state' was not rejected.",
		"CUA_INSTALL_DOWNLOAD_FAILED: HTTP 503",
		"CUA_INSTALL_FAILED: installer exited with code 1",
	];
	for (const raw of samples) {
		const code = raw.slice(0, raw.indexOf(":"));
		for (const t of [zh, en]) {
			const mapped = localizeCoreError(raw, t);
			expect(mapped.startsWith(`${code}: `)).toBe(true);
			expect(mapped).not.toBe(raw);
		}
	}
});

it("directs missing role models to role settings", () => {
	const raw =
		"PROVIDER_NOT_FOUND: kimi-coding/k3.2-flash named by this subagent role does not exist. Change the role's model in Web settings.";
	expect(localizeCoreError(raw, zh)).toContain("Web 设置中更改该角色的模型");
});
