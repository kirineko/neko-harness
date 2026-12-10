import { appActions } from "../lib/bootstrap";
import { useT } from "../lib/i18n/index.ts";
import { storeActions, useNekoState } from "../lib/store";
import { ApprovalCard } from "./approval-card";

/** Unified session-level approval inbox: reads `ChatView.approvals` directly for main session, Codemode, and subagents. */
export function ApprovalInbox() {
	const t = useT();
	const { phase, operating, currentSessionId, view } = useNekoState();
	const ready = phase === "ready" && !operating && view !== null && currentSessionId !== null;
	if (!ready) return null;
	const pending = (view.approvals ?? [])
		.filter((item) => item.status === "pending")
		.sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
	if (!pending.length) return null;
	return (
		<section aria-label={t("approval.inbox")} className="max-h-[40dvh] shrink-0 space-y-2 overflow-auto px-3 py-2">
			{pending.map((item) => (
				<ApprovalCard
					key={`${item.id}:${item.version}`}
					item={item}
					decide={async ({ decision, reason }) => {
						const result = await appActions.decideApproval(currentSessionId, {
							id: item.id,
							version: item.version,
							decision,
							...(reason !== undefined ? { reason } : {}),
						});
						if (result.cascadedCount > 0) {
							storeActions.notice({
								level: "info",
								text: t("approval.cascadedNotice", { count: result.cascadedCount }),
							});
						}
					}}
				/>
			))}
		</section>
	);
}
