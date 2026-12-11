import { MANUAL_TITLE_MAX_CHARS, normalizeTitleInput } from "@neko-harness/core/session-display";
import { useEffect, useId, useRef, useState } from "react";
import { localizeCoreError } from "../lib/i18n/core-text.ts";
import { useT } from "../lib/i18n/index.ts";
import { Modal } from "./primitives";

/**
 * Asks for a new session name. It stays open while the request runs and shows the server's refusal in place, so a
 * rejected name can be fixed without losing what was typed. Counting is by characters, like the server does.
 */
export function RenameDialog({
	initial,
	onSubmit,
	onClose,
}: {
	initial: string;
	onSubmit: (title: string) => Promise<void>;
	onClose: () => void;
}) {
	const t = useT();
	const [value, setValue] = useState(initial);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const input = useRef<HTMLInputElement>(null);
	const hintId = useId();
	const errorId = useId();
	useEffect(() => {
		input.current?.focus();
		input.current?.select();
	}, []);
	// A disabled input drops focus, so a refused name returns it to the field.
	useEffect(() => {
		if (!busy) input.current?.focus();
	}, [busy]);
	// The server counts the normalized title, so the counter and the check do too.
	const title = normalizeTitleInput(value);
	const length = [...title].length;
	const submit = async () => {
		if (busy) return;
		if (title === "") return setError(t("sessions.renameEmpty"));
		if ([...title].length > MANUAL_TITLE_MAX_CHARS)
			return setError(t("sessions.renameTooLong", { max: MANUAL_TITLE_MAX_CHARS }));
		setBusy(true);
		setError("");
		try {
			await onSubmit(title);
			onClose();
		} catch (e) {
			setError(localizeCoreError(e instanceof Error ? e.message : String(e)));
			setBusy(false);
		}
	};
	return (
		<Modal title={t("sessions.renameTitle")} locked={busy} onClose={onClose}>
			<form
				className="confirm-body"
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<label className="block text-sm font-medium text-ink-700" htmlFor="rename-session-input">
					{t("sessions.renameLabel")}
				</label>
				<input
					id="rename-session-input"
					ref={input}
					type="text"
					value={value}
					disabled={busy}
					aria-invalid={error !== ""}
					aria-describedby={error ? `${hintId} ${errorId}` : hintId}
					onChange={(event) => {
						setValue(event.target.value);
						setError("");
					}}
					className="focus-neko mt-2 w-full min-w-0 rounded-lg border border-sakura-200 bg-base px-3 py-2 text-sm text-ink-900 disabled:opacity-60"
				/>
				<p className="mt-1.5 flex justify-between gap-3 text-xs text-ink-500" id={hintId}>
					<span>{t("sessions.renameLimit", { max: MANUAL_TITLE_MAX_CHARS })}</span>
					<span>{t("sessions.renameCount", { count: length, max: MANUAL_TITLE_MAX_CHARS })}</span>
				</p>
				{error && (
					<p role="alert" id={errorId} className="error-text">
						{error}
					</p>
				)}
				<div className="actions">
					<button type="button" className="btn-outline" disabled={busy} onClick={onClose}>
						{t("common.cancel")}
					</button>
					<button type="submit" className="btn-primary" disabled={busy}>
						{t("sessions.renameSave")}
					</button>
				</div>
			</form>
		</Modal>
	);
}
