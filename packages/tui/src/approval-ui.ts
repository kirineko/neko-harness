import type { ToolApproval } from "@neko-harness/core";
import { type ApprovalRisk, isHighRisk } from "@neko-harness/core/permissions";
import { type PlainKey, t } from "./i18n/index.ts";

const RISK_KEY: Partial<Record<ApprovalRisk, PlainKey>> = {
	outside_workspace: "approval.risk.outside_workspace",
	protected_path: "approval.risk.protected_path",
	destructive_command: "approval.risk.destructive_command",
	mcp_destructive: "approval.risk.mcp_destructive",
};

export const approvalText = (text: string) =>
	[...text]
		.map((c) => {
			const n = c.charCodeAt(0);
			return (n < 32 && n !== 9 && n !== 10) ||
				(n >= 127 && n <= 159) ||
				(n >= 8234 && n <= 8238) ||
				(n >= 8294 && n <= 8297)
				? `\\u${n.toString(16).padStart(4, "0")}`
				: c;
		})
		.join("");

export function approvalSourceTitle(item: ToolApproval): string {
	const isMain = item.scope === "main" || (item.scope === undefined && item.childId === 0);
	const source = isMain
		? t("approval.source.main")
		: item.subagentTitle
			? item.subagentRole
				? `${item.subagentTitle} (${item.subagentRole})`
				: item.subagentTitle
			: (item.subagentRole ?? t("approval.source.main"));
	const preview = item.preview;
	const toolLabel = !preview
		? (item.toolName ?? "Bash")
		: preview.kind === "bash"
			? "Bash"
			: preview.kind === "job"
				? "Job"
				: preview.kind === "edit"
					? "Edit"
					: preview.kind === "write"
						? "Write"
						: preview.kind === "mcp"
							? `MCP ${preview.server}:${preview.tool}`
							: (item.toolName ?? "Tool");
	return `${source} · ${toolLabel}${item.viaCodemode ? ` · ${t("approval.viaCodemode")}` : ""}`;
}

export function formatApprovalBody(item: ToolApproval, error = ""): string {
	const lines: string[] = [];
	const risks = item.risk ?? [];
	if (isHighRisk(risks)) {
		lines.push(`! ${t("approval.riskHeading")}`);
		for (const risk of risks) {
			const key = RISK_KEY[risk];
			if (key) lines.push(`  - ${t(key)}`);
		}
	}
	const preview = item.preview;
	if (!preview || preview.kind === "bash" || preview.kind === "job") {
		const command = preview ? preview.command : item.command;
		const cwd = preview ? preview.cwd : item.cwd;
		const timeout = (preview ? preview.timeout : item.timeout) ?? t("approval.timeoutDefault");
		lines.push(command);
		lines.push(t("approval.cwd", { cwd }));
		lines.push(
			`${t("approval.timeout", { timeout })}${preview?.kind === "job" && preview.title ? ` · ${preview.title}` : ""}`,
		);
	} else if (preview.kind === "edit") {
		lines.push(preview.resolvedPath);
		lines.push(preview.diff);
		if (preview.truncated) lines.push(t("approval.truncated"));
	} else if (preview.kind === "write") {
		lines.push(preview.resolvedPath);
		lines.push(
			t("approval.writeMeta", {
				action: t(preview.overwrite ? "approval.writeOverwrite" : "approval.writeCreate"),
				lines: preview.lines,
				bytes: preview.bytes,
			}),
		);
		lines.push(preview.contentPreview);
		if (preview.truncated) lines.push(t("approval.truncated"));
	} else if (preview.kind === "mcp") {
		lines.push(`${preview.server}:${preview.tool}`);
		lines.push(preview.argsJson);
		if (preview.truncated) lines.push(t("approval.truncated"));
	}
	if (error) lines.push(error);
	return approvalText(lines.join("\n"));
}
