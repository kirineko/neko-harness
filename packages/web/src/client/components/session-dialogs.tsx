import { sessionName } from "@neko-harness/core/session-display";
import { useState } from "react";
import { appActions } from "../lib/bootstrap";
import { workspaceSessions } from "../lib/gateway";
import { localizeCoreError } from "../lib/i18n/core-text.ts";
import { useT } from "../lib/i18n/index.ts";
import { useSidebarState } from "../lib/sidebar-state.ts";
import { useNekoState } from "../lib/store";
import { folderName, Modal } from "./primitives";

export function ArchiveDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
	const t = useT();
	const { operating, sessions } = useNekoState();
	const [error, setError] = useState("");
	const session = sessions.find((s) => s.id === sessionId) ?? { title: "", firstPromptPreview: "" };
	return (
		<Modal title={t("sessions.archive")} locked={operating} onClose={onClose}>
			<div className="confirm-body">
				<p>{t("sessions.archiveConfirm", { name: sessionName(session, t("common.newSession")) })}</p>
				{error && (
					<p role="alert" className="error-text">
						{error}
					</p>
				)}
				<div className="actions">
					<button type="button" className="btn-outline" disabled={operating} onClick={onClose}>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						className="btn-primary"
						disabled={operating}
						onClick={() => {
							void appActions
								.archiveSession(sessionId)
								.then(onClose)
								.catch((e: unknown) => setError(String(e)));
						}}
					>
						{t("sessions.confirmArchive")}
					</button>
				</div>
			</div>
		</Modal>
	);
}

export function RemoveWorkspaceDialog({ path, onClose }: { path: string; onClose: () => void }) {
	const t = useT();
	const { operating, sessions } = useNekoState();
	const { forget } = useSidebarState();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	return (
		<Modal title={t("sessions.removeWorkspace")} locked={operating || busy} onClose={onClose}>
			<div className="confirm-body">
				<p>
					<strong>{folderName(path)}</strong>
				</p>
				<p className="path-text" title={path}>
					{path}
				</p>
				<ul className="confirm-notes">
					<li>{t("sessions.removeWorkspaceNoFiles")}</li>
					<li>{t("sessions.removeWorkspaceHidden", { count: workspaceSessions(sessions, path).length })}</li>
					<li>{t("sessions.removeWorkspaceRestore")}</li>
				</ul>
				{error && (
					<p role="alert" className="error-text">
						{error}
					</p>
				)}
				<div className="actions">
					<button type="button" className="btn-outline" disabled={operating || busy} onClick={onClose}>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						className="btn-danger"
						disabled={operating || busy}
						onClick={() => {
							setBusy(true);
							setError("");
							void appActions
								.removeWorkspace(path)
								.then(() => {
									forget(path);
									onClose();
								})
								.catch((e: unknown) => setError(localizeCoreError(e instanceof Error ? e.message : String(e))))
								.finally(() => setBusy(false));
						}}
					>
						{t("sessions.confirmRemoveWorkspace")}
					</button>
				</div>
			</div>
		</Modal>
	);
}
