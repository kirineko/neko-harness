import { sessionName } from "@neko-harness/core/session-display";
import type { NekoGatewayClient } from "@neko-harness/gateway";
import type { NoticeLevel } from "./components/notice.ts";
import { localizeError } from "./i18n/core-text.ts";
import { t } from "./i18n/index.ts";

export type RenameNotice = { text: string; level: NoticeLevel; wrap?: boolean };

/**
 * `/rename <title>`: sets a manual title on `sessionId` and returns the notice to show; the result is only a notice, the
 * conversation record is untouched. Without a title it explains the usage and names the current one. The server
 * validates the title (`RENAME_INVALID:`) and a refusal leaves the old title in place.
 */
export async function renameSession(
	client: Pick<NekoGatewayClient, "management" | "directory">,
	sessionId: string,
	title: string,
): Promise<RenameNotice> {
	if (title === "") {
		const current = client.directory.snapshot.value.sessions.find((s) => s.id === sessionId);
		const name = current ? sessionName(current, "") : "";
		return { text: name ? t("rename.usage", { title: name }) : t("rename.usageNoTitle"), level: "info" };
	}
	try {
		const renamed = await client.management.rename({ sessionId, title });
		return { text: t("rename.done", { title: renamed.title || title }), level: "info" };
	} catch (error) {
		const message = localizeError(error instanceof Error ? error.message : String(error));
		return { text: t("session.operationFailed", { message }), level: "warning", wrap: true };
	}
}
