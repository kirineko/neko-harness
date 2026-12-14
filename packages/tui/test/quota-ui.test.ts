import { ProcessTerminal, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { NekoCredentialState } from "@neko-harness/gateway";
import type { QuotaEntry, QuotaState } from "@neko-harness/gateway/client-session";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StatusFooter, usageText } from "../src/components/footer.ts";
import { LoginPanel } from "../src/components/login.ts";
import { setLanguage } from "../src/i18n/index.ts";
import { FocusTerminal, QuotaView, quotaDetails, quotaSummaries } from "../src/quota-ui.ts";
import { setActiveTheme } from "../src/theme/index.ts";

const now = Date.UTC(2026, 11, 13);

const subscription: QuotaEntry = {
	updatedAt: now,
	quota: {
		kind: "subscription",
		plan: "plus",
		windows: [
			{ durationMs: 18_000_000, remainingPercent: 0, resetAt: now + 120_000 },
			{ durationMs: 604_800_000, remainingPercent: 20 },
		],
	},
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	setLanguage("en");
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	setActiveTheme("light");
	setLanguage("zh");
});

function setup() {
	const oauth = {
		mode: "oauth",
		oauthConfigured: true,
		enabled: true,
		source: "oauth",
		savedConfigured: false,
		environmentConfigured: false,
	} as const;
	const credentials: NekoCredentialState = {
		revision: 1,
		statuses: { openai: oauth, "kimi-coding": oauth, openrouter: oauth },
	};
	let publish!: (state: QuotaState) => void;
	const request = vi.fn();
	const terminal = new FocusTerminal();
	const quota = new QuotaView(
		{
			request,
			subscribe(fn) {
				publish = fn;
				fn({ revision: 0, items: {} });
				return vi.fn();
			},
		},
		() => credentials,
		() => terminal.foreground,
	);
	const changed = vi.fn();
	const stop = quota.subscribe(changed);
	const panel = new LoginPanel({
		quota,
		client: () => ({ login: vi.fn(), selectAuth: vi.fn() }),
		changed,
		closed: vi.fn(),
		save: vi.fn(),
		remove: vi.fn(),
		toggle: vi.fn(),
	});
	const show = () => panel.show(credentials, () => () => {});
	return { credentials, quota, publish, request, stop, terminal, panel, show };
}

it("only hints on a foreground main run ending or provider change; focus, tools and background updates are inert", () => {
	const { credentials, terminal, quota, request, publish, stop } = setup();
	const start = vi.spyOn(ProcessTerminal.prototype, "start").mockImplementation(() => {});
	terminal.start(vi.fn(), vi.fn());
	const input = start.mock.calls[0]![0];
	const idle = { busy: false, agent: { model: { provider: "openai", modelId: "test" }, thinkingLevel: null } };
	const run = { ...idle, busy: true };
	quota.activity(idle, idle);
	quota.activity(idle, run);
	for (const status of ["tool", "title", "compaction", "subagent"]) {
		const next = { ...run, status };
		quota.activity(run, next);
	}
	input("\x1b[O");
	quota.activity(run, idle);
	input("\x1b[I");
	vi.advanceTimersByTime(600_000);
	expect(request).not.toHaveBeenCalled();
	quota.activity(run, idle);
	const kimi = { ...idle, agent: { ...idle.agent, model: { provider: "kimi-coding", modelId: "test" } } };
	quota.activity(idle, kimi);
	credentials.statuses.openai = { ...credentials.statuses.openai!, mode: "key" };
	quota.activity(kimi, idle);
	quota.activity(run, idle);
	publish({ revision: 1, items: { openai: subscription } });
	expect(quota.entry("openai")).toBeUndefined();
	expect(request.mock.calls).toEqual([
		["openai", false],
		["kimi-coding", false],
	]);
	stop();
});

it("does not fan out on /login filtering, and removes quota on a key switch or disconnect", () => {
	const { panel, show, request, publish, credentials, quota, stop } = setup();
	show();
	panel.handleInput("openai");
	expect(request).not.toHaveBeenCalled();
	panel.handleInput("\r");
	expect(request.mock.calls).toEqual([["openai", false]]);
	const text = () => stripTerminalSequences(panel.render(100).join("\n"));
	expect(text()).not.toContain("Ctrl+G");
	panel.height = 18;
	publish({ revision: 1, items: { openai: subscription } });
	expect(text()).toContain("Ctrl+G");
	credentials.statuses.openai = { ...credentials.statuses.openai!, mode: "key" };
	expect(text()).not.toContain("Ctrl+G");
	panel.handleInput("\x07");
	expect(request).toHaveBeenCalledOnce();
	publish({ revision: 0, items: {} });
	credentials.statuses.openai = { ...credentials.statuses.openai!, mode: "oauth" };
	expect(text()).not.toContain("Ctrl+G");
	expect(quota.entry("openai")).toBeUndefined();
	stop();
});

it("keeps credential actions available while quota is pending and hides the shortcut after disconnect", () => {
	const { panel, show, publish, request, stop } = setup();
	request.mockReturnValue(new Promise(() => {}));
	show();
	panel.height = 18;
	panel.handleInput("openai");
	panel.handleInput("\r");
	publish({ revision: 1, items: { openai: { refreshing: true } } });
	const text = () => stripTerminalSequences(panel.render(100).join("\n"));
	expect(text()).toContain("Refreshing");
	panel.handleInput("\x07");
	expect(request).toHaveBeenCalledOnce();
	panel.handleInput("\r");
	expect(text()).toContain("Enter an API key.");
	publish({ revision: 0, items: {} });
	expect(text()).not.toContain("Ctrl+G");
	panel.handleInput("\x1b");
	expect(text()).toContain("Model providers");
	stop();
});

for (const language of ["zh", "en"] as const)
	for (const mode of ["dark", "light"] as const) {
		it(`keeps quota and actions readable in ${language} / ${mode} at 40 and 100 columns`, () => {
			setLanguage(language);
			setActiveTheme(mode);
			const { panel, show, request, publish, stop } = setup();
			publish({ revision: 1, items: { openai: subscription } });
			show();
			panel.handleInput("openai");
			panel.handleInput("\r");
			panel.height = 18;
			const render = (width = 100) => {
				const lines = panel.render(width);
				expect(lines).toHaveLength(panel.height);
				expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
				return stripTerminalSequences(lines.join("\n"));
			};
			const initial = render();
			for (const word of [
				"Ctrl+G",
				"Ctrl+T",
				"plus",
				language === "zh" ? "5小时" : "5h",
				"0%",
				language === "zh" ? "每周" : "Weekly",
				"20%",
				language === "zh" ? "更新于" : "Updated",
				language === "zh" ? "2分钟" : "2m",
			])
				expect(initial).toContain(word);
			vi.advanceTimersByTime(60_000);
			expect(render()).toContain(language === "zh" ? "1分钟" : "1m");
			expect(request).not.toHaveBeenCalled();
			panel.handleInput("\x07");
			expect(request.mock.calls).toEqual([["openai", true]]);
			publish({ revision: 2, items: { openai: { ...subscription, refreshing: true } } });
			const refreshing = render();
			expect(refreshing).toContain(language === "zh" ? "刷新中" : "Refreshing");
			expect(refreshing.split("\n").findIndex((row) => row.includes("20%"))).toEqual(
				initial.split("\n").findIndex((row) => row.includes("20%")),
			);
			publish({ revision: 3, items: { openai: { ...subscription, failed: true } } });
			expect(render()).toContain(language === "zh" ? "已过期" : "Stale");
			panel.height = 7;
			let all = render(40);
			for (let i = 0; i < 20; i++) {
				panel.handleInput("\x1b[B");
				all += render(40);
			}
			for (const word of ["Ctrl+G", "Ctrl+T", "Ctrl+X", "20%", "Enter"]) expect(all).toContain(word);
			expect(request).toHaveBeenCalledOnce();
			stop();
		});
		it(`fits quota after identity and before status without touching the usage line in ${language} / ${mode}`, () => {
			setLanguage(language);
			setActiveTheme(mode);
			const footer = new StatusFooter();
			const stats = {
				cwd: "/tmp/neko-workspace",
				model: "openai/example",
				thinkingLevel: "high",
				busy: undefined,
				contextUsage: { tokens: 123, window: 1230, percent: 10 },
				usageText: usageText(30, 40, 50, 0.0123),
			};
			const span = language === "zh" ? "5小时" : "5h";
			const states = new Set<string>();
			for (let width = 40; width <= 150; width++) {
				footer.setStats(stats);
				const baseline = footer.render(width);
				footer.setStats({ ...stats, quota: subscription });
				const lines = footer.render(width);
				expect(lines).toHaveLength(2);
				expect(lines[1]).toBe(baseline[1]);
				expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
				const first = stripTerminalSequences(lines[0]!);
				states.add(
					first.includes(language === "zh" ? "5小时剩余 0%" : "5h 0% left")
						? "full"
						: first.includes(`${span} 0%`)
							? "compact"
							: "hidden",
				);
			}
			expect(states).toEqual(new Set(["hidden", "compact", "full"]));
			vi.advanceTimersByTime(301_000);
			expect(stripTerminalSequences(footer.render(150)[0]!)).not.toContain(span);
		});
	}

it("lists the 5-hour, weekly and monthly windows with local countdowns and says why a refresh failed", () => {
	const month = 2_592_000_000;
	const entry: QuotaEntry = {
		updatedAt: now,
		quota: {
			kind: "subscription",
			windows: [
				{ durationMs: 18_000_000, remainingPercent: 56, resetAt: now + 9_000_000 },
				{ durationMs: month, remainingPercent: 21.2, resetAt: now + 100_800_000 },
			],
		},
	};
	const text = quotaDetails(entry, now).join("\n");
	for (const word of ["5h · Left 56% · Resets in 2h 30m", "Monthly · Left 21.2% · Resets in 1d 4h"])
		expect(text).toContain(word);
	expect(quotaSummaries(entry)).toEqual(["Monthly 21.2% left", "Monthly 21.2%"]);
	setLanguage("zh");
	expect(quotaDetails(entry, now).join("\n")).toContain("每月 · 剩余 21.2% · 1天4小时后重置");
	expect(quotaSummaries(entry)).toEqual(["每月剩余 21.2%", "每月 21.2%"]);
	setLanguage("en");
	expect(quotaDetails({ failed: true, reason: "proxy" }, now).join(" ")).toContain("Cannot reach the network proxy");
	expect(quotaDetails({ ...entry, failed: true, reason: "denied" }, now).join(" ")).toMatch(/Stale.*refused.*5h/s);
});

it("explains an unsupported login with where to read usage instead of offering a refresh", () => {
	const rows = quotaDetails({ failed: true, reason: "unsupported" }, now, "openai").join("\n");
	expect(rows).toContain("offers no usage API");
	expect(rows).toContain("https://chatgpt.com/settings/usage");
	expect(rows).not.toContain("Ctrl+G");
	expect(quotaDetails({ failed: true, reason: "unsupported" }, now, "kimi-coding").join("\n")).toContain("Ctrl+G");
});

it("distinguishes a Key budget, no limit, and unavailable data", () => {
	const usd = (limit: number | null, remaining: number | null): QuotaEntry => ({
		quota: { kind: "usd", limit, remaining },
		updatedAt: now,
	});
	expect(quotaDetails(usd(20, 15), now).join(" ")).toMatch(/Key budget.*15.*20/);
	expect(quotaDetails(usd(null, null), now)).toContain("No Key limit");
	expect(quotaSummaries(usd(null, null))).toEqual(["No Key limit"]);
	expect(quotaSummaries(undefined)).toEqual([]);
	expect(quotaSummaries({ ...subscription, failed: true })).toEqual([]);
	expect(quotaDetails({ failed: true }, now).join(" ")).toContain("unavailable");
	expect(quotaDetails({ busy: true }, now).join(" ")).toContain("Busy");
	expect(quotaDetails(subscription, now + 121_000).join(" ")).toContain("Reset time passed");
});
