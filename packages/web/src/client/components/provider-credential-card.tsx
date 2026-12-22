import type { CredentialStatus } from "@neko-harness/core";
import type { CredentialProviderSpec } from "@neko-harness/core/credential-providers";
import { useRef, useState } from "react";
import { appActions } from "../lib/bootstrap";
import { formatUpdated } from "../lib/i18n/format.ts";
import { type PlainKey, useT } from "../lib/i18n/index.ts";
import { useNekoState } from "../lib/store.ts";
import { CredentialSourceCard, primaryButton, sourceButton } from "./credential-source-card";
import { type ModelAuthAction, ModelLoginControls } from "./model-login-controls";
import { requestQuota } from "./model-quota.tsx";

export const credentialSources: Record<CredentialStatus["source"], PlainKey> = {
	oauth: "credential.source.oauth",
	saved: "credential.source.saved",
	environment: "credential.source.environment",
	runtime: "credential.source.runtime",
	keyless: "credential.source.keyless",
	none: "credential.source.none",
};

export type EnableControl = {
	enabled: boolean;
	/** DeepSeek is the default model and search fallback, so it cannot be turned off. */
	locked: boolean;
	onChange: (enabled: boolean) => Promise<void>;
};

export function ProviderCredentialCard(props: {
	spec: CredentialProviderSpec;
	status: (CredentialStatus & { enabled?: boolean }) | undefined;
	ready: boolean;
	enable?: EnableControl;
	/** Extra explanation appended to the env-var line, e.g. that the key is shared with another page. */
	note?: string;
}) {
	const { spec, status, ready, enable, note } = props;
	const name = spec.name;
	const { catalog } = useNekoState();
	const check = catalog?.items.find((i) => i.provider === spec.id);
	const t = useT();
	const [key, setKey] = useState("");
	const [busy, setBusy] = useState(false);
	const pending = useRef(false);
	const [message, setMessage] = useState("");
	async function run(action: () => Promise<void>, done: string) {
		if (pending.current) return;
		pending.current = true;
		setBusy(true);
		setMessage("");
		try {
			await action();
			setMessage(done);
		} catch {
			setMessage(t("credential.failed"));
		} finally {
			pending.current = false;
			setBusy(false);
		}
	}
	async function update(remove: boolean) {
		await run(
			async () => {
				if (remove) await appActions.removeCredential(spec.id);
				else await appActions.saveCredential(spec.id, key);
				setKey("");
			},
			remove ? t("credential.removed") : t("credential.saved"),
		);
	}
	const select = (action: ModelAuthAction) =>
		run(async () => {
			await appActions.modelLoginClient().selectAuth({ provider: spec.id, action });
			if (action === "oauth") requestQuota(spec.id);
		}, "");
	const disabled = busy || !ready || !status;
	const blocked = catalog?.offline
		? t("catalog.offline")
		: !enable?.enabled
			? t("catalog.disabled")
			: status?.source === "none"
				? t("catalog.missing")
				: "";
	const hasLogin = status?.mode !== undefined;
	const keyConfigured = Boolean(status?.savedConfigured || status?.environmentConfigured);

	const keySection = (
		<div className="space-y-3">
			<p className="text-xs text-ink-500">
				{t("credential.envVar", {
					state: status
						? status.environmentConfigured
							? t("credential.envConfigured")
							: t("credential.envMissing")
						: t("common.loading"),
					envVar: spec.envVar,
				})}
				{spec.keyless ? t("credential.keylessNote") : ""}
				{note ? ` · ${note}` : ""}
			</p>
			<form
				onSubmit={(event) => {
					event.preventDefault();
					void update(false);
				}}
			>
				<label className="sr-only" htmlFor={`${spec.id}-key`}>
					{t("credential.keyLabel", { name })}
				</label>
				<input
					id={`${spec.id}-key`}
					type="password"
					autoComplete="off"
					spellCheck={false}
					value={key}
					maxLength={4096}
					disabled={disabled}
					onChange={(event) => setKey(event.target.value)}
					placeholder={status?.savedConfigured ? t("credential.placeholderReplace") : t("credential.placeholderNew")}
					className={`focus-neko w-full min-w-0 rounded-xl border border-sakura-200 px-3 py-2.5 text-sm ${hasLogin ? "bg-surface" : "bg-base"}`}
				/>
				<div className="mt-3 flex flex-wrap items-center gap-3">
					<button type="submit" disabled={disabled || !key.trim()} className={primaryButton}>
						{busy ? t("credential.working") : t("credential.save")}
					</button>
					{status?.savedConfigured && (
						<button
							type="button"
							disabled={disabled}
							onClick={() => void update(true)}
							className="focus-neko rounded-full px-3 py-1.5 text-sm text-ink-500 disabled:opacity-50"
						>
							{t("credential.remove")}
						</button>
					)}
					<a
						href={spec.signupUrl}
						target="_blank"
						rel="noreferrer"
						className="focus-neko ml-auto inline-block rounded text-xs text-sakura-700"
					>
						{t("credential.getKey", { name })}
					</a>
				</div>
			</form>
		</div>
	);

	return (
		<section id={`credential-${spec.id}`} className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft">
			<div className="mb-4 flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0">
					<h2 className="text-base font-bold text-ink-900">{name}</h2>
					{enable && !enable.enabled && <p className="mt-1 text-xs text-ink-500">{t("credential.disabledHint")}</p>}
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{enable && (
						<label
							className={`inline-flex items-center gap-1.5 rounded-full border border-sakura-200 px-3 py-1 text-xs ${
								enable.locked ? "text-ink-500" : "cursor-pointer text-ink-700"
							}`}
						>
							<input
								type="checkbox"
								checked={enable.enabled}
								disabled={disabled || enable.locked}
								aria-label={t("credential.enableAria", { name })}
								onChange={(event) =>
									void run(
										() => enable.onChange(event.target.checked),
										event.target.checked ? t("credential.enabledDone") : t("credential.disabledDone"),
									)
								}
							/>
							{enable.locked ? t("credential.alwaysOn") : t("credential.enable")}
						</label>
					)}
					<span
						className={`rounded-full px-3 py-1 text-xs ${
							status?.source === "none" ? "bg-sakura-50 text-sakura-800" : "bg-tianyi-50 text-tianyi-800"
						}`}
					>
						{status ? t(credentialSources[status.source]) : t("common.loading")}
					</span>
				</div>
			</div>
			{enable && catalog && (
				<div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-500">
					<button
						type="button"
						className={sourceButton}
						disabled={disabled || !!blocked || check?.state === "refreshing"}
						onClick={() =>
							void run(async () => {
								await appActions.refreshCatalog(spec.id);
							}, "")
						}
					>
						{t("catalog.refresh")}
					</button>
					<span aria-live="polite">{blocked || (check ? t(`catalog.${check.state}`) : t("catalog.ready"))}</span>
					{check?.checkedAt ? <span>{t("catalog.checked", { time: formatUpdated(check.checkedAt) })}</span> : null}
				</div>
			)}
			{status && hasLogin ? (
				<div className="space-y-3">
					<ModelLoginControls key={spec.id} provider={spec.id} status={status} disabled={disabled} onSelect={select} />
					<CredentialSourceCard
						title={t("credential.keyTitle")}
						state={
							status.savedConfigured
								? t("credential.keyStateSaved")
								: status.environmentConfigured
									? t("credential.source.environment")
									: t("credential.source.none")
						}
						tone={keyConfigured ? "on" : status.mode === "key" ? "warn" : "off"}
						active={status.mode === "key"}
						switchControl={
							keyConfigured && (
								<button type="button" className={sourceButton} disabled={disabled} onClick={() => void select("key")}>
									{t("modelLogin.key")}
								</button>
							)
						}
					>
						{keySection}
					</CredentialSourceCard>
					<p className="text-xs text-ink-500">{t("modelLogin.billing")}</p>
				</div>
			) : (
				keySection
			)}
			<output className="mt-2 block min-h-4 text-xs text-tianyi-800">{message}</output>
		</section>
	);
}
