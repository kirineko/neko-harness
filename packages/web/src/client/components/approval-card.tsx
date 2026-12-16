import type { NormalizedToolApproval } from "@neko-harness/core";
import {
	type ApprovalDecision,
	type ApprovalRisk,
	allowedDecisionsForApproval,
	isHighRisk,
	PERMISSION_LIMITS,
} from "@neko-harness/core/permissions";
import { useRef, useState } from "react";
import { localizeCoreError } from "../lib/i18n/core-text.ts";
import { type PlainKey, useT } from "../lib/i18n/index.ts";
import { DiffView } from "./diff-view";
import { Icon } from "./primitives";

const display = (text: string) =>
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

const RISK_KEY: Record<ApprovalRisk, PlainKey> = {
	outside_workspace: "approval.risk.outside_workspace",
	protected_path: "approval.risk.protected_path",
	destructive_command: "approval.risk.destructive_command",
	mcp_destructive: "approval.risk.mcp_destructive",
	sensitive_app: "approval.risk.sensitive_app",
};

function toolBadgeLabel(item: NormalizedToolApproval): string {
	switch (item.preview.kind) {
		case "bash":
			return "Bash";
		case "job":
			return "Job";
		case "edit":
			return "Edit";
		case "write":
			return "Write";
		case "mcp":
			return `MCP · ${item.preview.server}:${item.preview.tool}`;
		case "computer_app":
			return item.preview.appName;
	}
}

export function ApprovalCard({
	item,
	decide,
}: {
	item: NormalizedToolApproval;
	decide: (input: { decision: ApprovalDecision; reason?: string }) => Promise<unknown>;
}) {
	const t = useT();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [showReason, setShowReason] = useState(false);
	const [reason, setReason] = useState("");
	const sending = useRef(false);
	const highRisk = isHighRisk(item.risk);
	const isComputerApp = item.preview.kind === "computer_app";
	const allowedDecisions = allowedDecisionsForApproval(item.preview, item.risk, item.suggestedRule);
	const canAllowSession = allowedDecisions.includes("allow_session");
	const canAllowAlways = allowedDecisions.includes("allow_always");
	const canRemember = !isComputerApp && canAllowSession && item.suggestedRule !== null;
	const sourceLabel =
		item.scope === "main"
			? t("approval.source.main")
			: item.subagentTitle
				? item.subagentRole
					? `${item.subagentTitle} (${item.subagentRole})`
					: item.subagentTitle
				: (item.subagentRole ?? t("approval.source.main"));

	const submit = async (decision: ApprovalDecision, denyReason?: string) => {
		if (sending.current || item.status !== "pending") return;
		sending.current = true;
		setBusy(true);
		setError("");
		try {
			const trimmed = denyReason?.trim();
			await decide({ decision, ...(trimmed ? { reason: trimmed } : {}) });
		} catch (e) {
			setError(localizeCoreError(e instanceof Error ? e.message : String(e)));
		} finally {
			sending.current = false;
			setBusy(false);
		}
	};

	return (
		<section
			aria-label={t("approval.section")}
			data-approval-card={item.id}
			className={`min-w-0 rounded-xl border bg-surface p-3 text-sm ${
				highRisk ? "border-sakura-400" : "border-sakura-200"
			}`}
		>
			<div className="flex flex-wrap items-center gap-1.5">
				<output className="font-medium text-sakura-800">
					{display(sourceLabel)} · {display(toolBadgeLabel(item))} · {t(`approval.status.${item.status}`)}
				</output>
				{item.viaCodemode && (
					<span className="rounded-full border border-tianyi-200 bg-tianyi-50 px-2 py-0.5 text-[11px] text-tianyi-800">
						{t("approval.viaCodemode")}
					</span>
				)}
			</div>

			{highRisk && (
				<div
					role="alert"
					data-approval-high-risk
					className="mt-2 flex items-start gap-2 rounded-lg border border-sakura-300 bg-sakura-50 px-2.5 py-2 text-xs text-sakura-800"
				>
					<Icon name="alert" size={15} className="mt-0.5 shrink-0" />
					<div className="min-w-0 flex-1">
						{!isComputerApp && <p className="font-semibold">{t("approval.riskHeading")}</p>}
						<ul className={!isComputerApp ? "mt-0.5 list-disc pl-4" : "space-y-0.5"}>
							{item.risk.map((risk) => (
								<li key={risk}>{t(RISK_KEY[risk])}</li>
							))}
						</ul>
					</div>
				</div>
			)}

			{(item.preview.kind === "bash" || item.preview.kind === "job") && (
				<>
					<p className="mt-1 break-all text-xs text-ink-500">
						{display(item.preview.cwd)} ·{" "}
						{t("approval.timeout", { value: item.preview.timeout ?? t("approval.timeoutDefault") })}
						{item.preview.kind === "job" && item.preview.title ? ` · ${display(item.preview.title)}` : ""}
					</p>
					<textarea
						readOnly
						rows={Math.min(6, Math.max(1, item.preview.command.split("\n").length))}
						aria-label={t("approval.command")}
						value={display(item.preview.command)}
						className="focus-neko my-2 w-full resize-y whitespace-pre-wrap break-all rounded-lg bg-base p-2 font-mono text-xs text-ink-900"
					/>
				</>
			)}

			{item.preview.kind === "edit" && (
				<div className="my-2">
					<p className="mb-1 break-all font-mono text-xs text-ink-600">{display(item.preview.resolvedPath)}</p>
					<div className="max-h-52 overflow-auto rounded-lg border border-sakura-100 bg-base p-2 font-mono text-xs">
						<DiffView diff={display(item.preview.diff)} path={display(item.preview.resolvedPath)} format="edit" />
					</div>
					{item.preview.truncated && <p className="mt-1 text-[11px] text-ink-500">{t("approval.truncated")}</p>}
				</div>
			)}

			{item.preview.kind === "write" && (
				<div className="my-2">
					<p className="break-all font-mono text-xs text-ink-600">{display(item.preview.resolvedPath)}</p>
					<p className="mt-0.5 text-[11px] text-ink-500">
						{t("approval.writeMeta", {
							action: t(item.preview.overwrite ? "approval.writeOverwrite" : "approval.writeCreate"),
							lines: item.preview.lines,
							bytes: item.preview.bytes,
						})}
					</p>
					<textarea
						readOnly
						rows={Math.min(6, Math.max(2, item.preview.contentPreview.split("\n").length))}
						aria-label={t("approval.writePreview")}
						value={display(item.preview.contentPreview)}
						className="focus-neko mt-1.5 w-full resize-y whitespace-pre-wrap break-all rounded-lg bg-base p-2 font-mono text-xs text-ink-900"
					/>
					{item.preview.truncated && <p className="mt-0.5 text-[11px] text-ink-500">{t("approval.truncated")}</p>}
				</div>
			)}

			{item.preview.kind === "mcp" && (
				<div className="my-2">
					<textarea
						readOnly
						rows={Math.min(6, Math.max(2, item.preview.argsJson.split("\n").length))}
						aria-label={t("approval.mcpArgs")}
						value={display(item.preview.argsJson)}
						className="focus-neko w-full resize-y whitespace-pre-wrap break-all rounded-lg bg-base p-2 font-mono text-xs text-ink-900"
					/>
					{item.preview.truncated && <p className="mt-0.5 text-[11px] text-ink-500">{t("approval.truncated")}</p>}
				</div>
			)}

			{item.preview.kind === "computer_app" && (
				<div className="my-2 space-y-1.5 rounded-lg border border-sakura-100 bg-base/50 p-2.5 text-xs">
					<div className="flex flex-wrap items-center gap-1.5 font-semibold text-ink-900">
						<Icon name="monitor" size={14} className="shrink-0 text-sakura-700" />
						<span>{t("approval.computerApp.title")}:</span>
						<span>{display(item.preview.appName)}</span>
					</div>
					<p className="break-all font-mono text-[11px] text-ink-600">
						{t("approval.computerApp.idLabel", { id: display(item.preview.displayId) })}
					</p>
					<p className="text-ink-600">{t("approval.computerApp.scope")}</p>
					<p className="text-[11px] text-ink-500">{t("approval.computerApp.yoloNotice")}</p>
				</div>
			)}

			{item.status === "pending" && (
				<div className="space-y-2">
					<div className="flex flex-wrap items-center gap-2">
						<button
							type="button"
							disabled={busy}
							data-approval-action="allow_once"
							className="focus-neko rounded-lg bg-tianyi-100 px-3 py-1 font-medium text-tianyi-800 hover:bg-tianyi-200 disabled:opacity-50"
							onClick={() => void submit("allow_once")}
						>
							{isComputerApp ? t("approval.computerApp.allowOnce") : t("approval.allow")}
						</button>
						{isComputerApp && (
							<>
								{canAllowSession && (
									<button
										type="button"
										disabled={busy}
										data-approval-action="allow_session"
										className="focus-neko rounded-lg border border-tianyi-300 bg-tianyi-50 px-3 py-1 text-tianyi-800 hover:bg-tianyi-100 disabled:opacity-50"
										onClick={() => void submit("allow_session")}
									>
										{t("approval.computerApp.allowSession")}
									</button>
								)}
								{canAllowAlways && (
									<button
										type="button"
										disabled={busy}
										data-approval-action="allow_always"
										className="focus-neko rounded-lg border border-ink-200 bg-base px-3 py-1 text-ink-700 hover:bg-sakura-50 disabled:opacity-50"
										onClick={() => void submit("allow_always")}
									>
										{t("approval.computerApp.allowAlways")}
									</button>
								)}
							</>
						)}
						{canRemember && item.suggestedRule && (
							<>
								<button
									type="button"
									disabled={busy}
									data-approval-action="allow_session"
									title={t("approval.rulePreview", { rule: display(item.suggestedRule) })}
									className="focus-neko rounded-lg border border-tianyi-300 bg-tianyi-50 px-3 py-1 text-tianyi-800 hover:bg-tianyi-100 disabled:opacity-50"
									onClick={() => void submit("allow_session")}
								>
									{t("approval.allowSession")}
								</button>
								<button
									type="button"
									disabled={busy}
									data-approval-action="allow_always"
									title={t("approval.rulePreview", { rule: display(item.suggestedRule) })}
									className="focus-neko rounded-lg border border-ink-200 bg-base px-3 py-1 text-ink-700 hover:bg-sakura-50 disabled:opacity-50"
									onClick={() => void submit("allow_always")}
								>
									{t("approval.allowAlways")}
								</button>
							</>
						)}
						<button
							type="button"
							disabled={busy}
							data-approval-action="deny"
							className="focus-neko rounded-lg border border-sakura-300 px-3 py-1 text-sakura-800 hover:bg-sakura-50 disabled:opacity-50"
							onClick={() => void submit("deny", showReason ? reason : undefined)}
						>
							{t("approval.deny")}
						</button>
						{!showReason && (
							<button
								type="button"
								disabled={busy}
								className="focus-neko ml-auto text-xs text-ink-500 underline hover:text-ink-700 disabled:opacity-50"
								onClick={() => setShowReason(true)}
							>
								{t("approval.denyWithReason")}
							</button>
						)}
					</div>
					{canRemember && item.suggestedRule && (
						<p className="break-all font-mono text-[11px] text-ink-500">
							{t("approval.rulePreview", { rule: display(item.suggestedRule) })}
						</p>
					)}
					{showReason && (
						<form
							className="flex flex-wrap items-center gap-2"
							onSubmit={(e) => {
								e.preventDefault();
								void submit("deny", reason);
							}}
						>
							<input
								type="text"
								value={reason}
								maxLength={PERMISSION_LIMITS.maxReasonChars}
								disabled={busy}
								placeholder={t("approval.denyReasonPlaceholder")}
								aria-label={t("approval.denyWithReason")}
								onChange={(e) => setReason(e.target.value)}
								className="focus-neko min-w-0 flex-1 rounded-lg border border-sakura-200 bg-base px-2.5 py-1 text-xs text-ink-900"
							/>
							<button
								type="submit"
								disabled={busy}
								className="focus-neko rounded-lg border border-sakura-300 bg-sakura-50 px-2.5 py-1 text-xs font-medium text-sakura-800 hover:bg-sakura-100 disabled:opacity-50"
							>
								{t("approval.denyConfirm")}
							</button>
						</form>
					)}
				</div>
			)}

			{error && (
				<p role="alert" className="mt-1.5 break-all text-xs text-sakura-800">
					{error}
				</p>
			)}
		</section>
	);
}
