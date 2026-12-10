import { describe, expect, it } from "vitest";
import {
	DEFAULT_PERMISSION_MODE,
	emptySavedPermissionSettings,
	isBroadRule,
	isPermissionMode,
	matchMcpRule,
	matchPathRule,
	normalizeRuleList,
	PERMISSION_LIMITS,
	parsePermissionMode,
	parsePermissionRule,
	parsePermissionSettings,
	resolvePermissionSettings,
} from "../src/permissions.ts";

describe("permissions pure module", () => {
	it("defaults to yolo and validates modes", () => {
		expect(DEFAULT_PERMISSION_MODE).toBe("yolo");
		expect(isPermissionMode("ask")).toBe(true);
		expect(isPermissionMode("auto-edit")).toBe(true);
		expect(isPermissionMode("yolo")).toBe(true);
		expect(isPermissionMode("full")).toBe(false);
		expect(() => parsePermissionMode("invalid")).toThrow();
	});

	it("parses and normalizes bash/job/edit/write/mcp rules", () => {
		expect(parsePermissionRule("bash(pnpm   test  *)")).toEqual({
			tool: "bash",
			pattern: "pnpm test *",
			raw: "bash(pnpm test *)",
		});
		expect(parsePermissionRule("job(pnpm dev *)")).toEqual({
			tool: "job",
			pattern: "pnpm dev *",
			raw: "job(pnpm dev *)",
		});
		expect(parsePermissionRule("edit")).toEqual({
			tool: "edit",
			scope: "workspace",
			raw: "edit(workspace)",
		});
		expect(parsePermissionRule("write(src\\**\\*.ts)")).toEqual({
			tool: "write",
			scope: "src/**/*.ts",
			raw: "write(src/**/*.ts)",
		});
		expect(parsePermissionRule("mcp(github:create_comment)")).toEqual({
			tool: "mcp",
			server: "github",
			toolPattern: "create_comment",
			raw: "mcp(github:create_comment)",
		});
		expect(isBroadRule(parsePermissionRule("bash(pnpm test *)"))).toBe(true);
		expect(isBroadRule(parsePermissionRule("mcp(github:create_comment)"))).toBe(false);
		expect(isBroadRule(parsePermissionRule("mcp(github:*)"))).toBe(true);
	});

	it("rejects empty, overly broad, control-char, or unknown rules", () => {
		for (const bad of [
			"",
			"   ",
			"bash(*)",
			"bash(* *)",
			"job(*)",
			"bash()",
			"unknown(foo)",
			"mcp(github)",
			"mcp(:tool)",
			"mcp(github:)",
			"bash(foo\nbar)",
			`bash(${"a".repeat(PERMISSION_LIMITS.maxRuleChars)})`,
		]) {
			expect(() => parsePermissionRule(bad)).toThrow();
		}
	});

	it("deduplicates normalized rules and enforces list limits", () => {
		expect(normalizeRuleList(["bash(pnpm  test *)", "bash(pnpm test *)", "edit"])).toEqual([
			"bash(pnpm test *)",
			"edit(workspace)",
		]);
		const tooMany = Array.from({ length: 4 }, (_, i) => `bash(cmd${i} *)`);
		expect(() => normalizeRuleList(tooMany, 3)).toThrow();
	});

	it("matches path rules safely without allowing workspace to swallow protected files", () => {
		const insideNormal = { relativePath: "src/app.ts", resolvedPath: "/w/src/app.ts", insideWorkspace: true };
		const insideEnv = { relativePath: ".env", resolvedPath: "/w/.env", insideWorkspace: true };
		const outside = { relativePath: null, resolvedPath: "/etc/hosts", insideWorkspace: false };

		expect(matchPathRule("workspace", insideNormal, { isProtected: false, forDeny: false })).toBe(true);
		expect(matchPathRule("workspace", insideEnv, { isProtected: true, forDeny: false })).toBe(false);
		expect(matchPathRule("workspace", insideEnv, { isProtected: true, forDeny: true })).toBe(true);
		expect(matchPathRule("workspace", outside, { isProtected: false, forDeny: false })).toBe(false);
		expect(matchPathRule("**/.env*", insideEnv, { isProtected: true, forDeny: true })).toBe(true);
		expect(matchPathRule("src/**", insideNormal, { isProtected: false, forDeny: false })).toBe(true);

		// Round 2 P3: multi-`*` user glob patterns stay linear (zero ReDoS)
		const t0 = performance.now();
		const manyStars = `${"a*".repeat(12)}b`;
		const longInput = "a".repeat(80);
		expect(
			matchPathRule(
				manyStars,
				{ relativePath: longInput, resolvedPath: `/w/${longInput}`, insideWorkspace: true },
				{ isProtected: false, forDeny: true },
			),
		).toBe(false);
		expect(performance.now() - t0).toBeLessThan(100);
	});

	it("prevents broad wildcard mcp rules from swallowing destructive tools", () => {
		const wild = parsePermissionRule("mcp(github:*)");
		const prefixWild = parsePermissionRule("mcp(github:delete_*)");
		if (wild.tool !== "mcp" || prefixWild.tool !== "mcp") throw new Error("expected mcp");
		expect(matchMcpRule(wild, "github", "add_comment", { isDestructive: false, forDeny: false })).toBe(true);
		expect(matchMcpRule(wild, "github", "delete_repo", { isDestructive: true, forDeny: false })).toBe(false);
		expect(matchMcpRule(wild, "github", "delete_repo", { isDestructive: true, forDeny: true })).toBe(true);
		expect(matchMcpRule(prefixWild, "github", "delete_repo", { isDestructive: true, forDeny: false })).toBe(false);
		expect(matchMcpRule(prefixWild, "github", "delete_repo", { isDestructive: true, forDeny: true })).toBe(true);
	});

	it("resolves saved > config > default permission settings", () => {
		const def = resolvePermissionSettings(emptySavedPermissionSettings(), undefined);
		expect(def.source).toBe("default");
		expect(def.effective).toEqual({ defaultMode: "yolo", allow: [], deny: [] });

		const cfg = parsePermissionSettings({
			defaultMode: "auto-edit",
			allow: ["bash(pnpm test *)"],
			deny: ["write(**/.env*)"],
		});
		const fromCfg = resolvePermissionSettings(emptySavedPermissionSettings(), cfg);
		expect(fromCfg.source).toBe("config");
		expect(fromCfg.effective.defaultMode).toBe("auto-edit");

		const fromSaved = resolvePermissionSettings({ defaultMode: "ask", allow: null, deny: [] }, cfg);
		expect(fromSaved.source).toBe("saved");
		expect(fromSaved.effective).toEqual({
			defaultMode: "ask",
			allow: ["bash(pnpm test *)"],
			deny: [],
		});
	});
});
