import type { CredentialStatus } from "@neko-harness/core";
import { type LoginStep, startModelLogin } from "@neko-harness/gateway/client-session";
import { useEffect, useRef, useState } from "react";
import { appActions } from "../lib/bootstrap";
import { useT } from "../lib/i18n/index.ts";
import { missingCredentialLabel } from "../lib/providers";
import { CredentialSourceCard, primaryButton, sourceButton } from "./credential-source-card";
import { QuotaCard, usePanelQuota } from "./model-quota.tsx";

export type ModelAuthAction = "key" | "oauth" | "logout";

/**
 * The OAuth source of a provider: sign-in flow, saved-login state and sign-out. `disabled` only locks the
 * actions that change what is saved (sign in, sign out, switch); cancelling a running flow, copying the
 * device code and pasting the callback stay available while the rest of the card is busy.
 */
export function ModelLoginControls({
	provider,
	status,
	disabled,
	onSelect,
}: {
	provider: string;
	status: CredentialStatus;
	disabled: boolean;
	onSelect: (action: ModelAuthAction) => Promise<void>;
}) {
	const t = useT();
	const flow = useRef<ReturnType<typeof startModelLogin> | null>(null);
	const [step, setStep] = useState<LoginStep>();
	const [value, setValue] = useState("");
	const [message, setMessage] = useState("");
	useEffect(() => () => flow.current?.cancel(), []);
	usePanelQuota(provider);
	function cancel() {
		flow.current?.cancel();
		flow.current = null;
		setStep(undefined);
		setValue("");
		setMessage("");
	}
	function start() {
		cancel();
		try {
			flow.current = startModelLogin(appActions.modelLoginClient(), provider, (next) => {
				if (next.phase === "waiting") {
					setStep(next);
					return;
				}
				flow.current = null;
				setStep(undefined);
				setValue("");
				setMessage(t(`modelLogin.${next.phase}`));
			});
			setStep({ flowId: "", phase: "waiting" });
		} catch {
			setMessage(t("modelLogin.failed"));
		}
	}
	const url = step?.url && /^https:\/\//i.test(step.url) ? step.url : undefined;
	const configured = Boolean(status.oauthConfigured);
	return (
		<CredentialSourceCard
			title={provider === "openai" ? "ChatGPT" : "OAuth"}
			state={configured ? t("modelLogin.saved") : missingCredentialLabel(status, t("modelLogin.notSignedIn"))}
			tone={configured ? "on" : status.mode === "oauth" ? "warn" : "off"}
			active={status.mode === "oauth"}
			switchControl={
				configured && (
					<button type="button" className={sourceButton} disabled={disabled} onClick={() => void onSelect("oauth")}>
						{t("modelLogin.oauth")}
					</button>
				)
			}
		>
			{step ? (
				<>
					<div className="flex flex-wrap items-center gap-2" aria-live="polite">
						{url ? (
							<a href={url} target="_blank" rel="noopener noreferrer" className="text-sm text-tianyi-800 underline">
								{t("modelLogin.link")}
							</a>
						) : (
							<span className="text-sm text-ink-700">{t("modelLogin.wait")}</span>
						)}
						{step.code && (
							<>
								<code className="select-all rounded-md bg-surface px-2 py-1 font-mono text-sm font-bold">
									{step.code}
								</code>
								<button
									className={sourceButton}
									type="button"
									onClick={async () => {
										try {
											await navigator.clipboard.writeText(step.code!);
											setMessage(t("modelLogin.copied"));
										} catch {
											setMessage(t("credential.failed"));
										}
									}}
								>
									{t("modelLogin.copy")}
								</button>
							</>
						)}
						<button className={sourceButton} type="button" onClick={cancel}>
							{t("modelLogin.cancel")}
						</button>
					</div>
					{step.manual && (
						<form
							className="flex flex-wrap gap-2"
							onSubmit={(event) => {
								event.preventDefault();
								flow.current?.answer(value);
								setValue("");
							}}
						>
							<input
								className="focus-neko min-w-0 flex-1 rounded-lg border border-sakura-200 bg-surface px-2.5 py-1.5 text-sm"
								autoComplete="off"
								type="password"
								aria-label={t("modelLogin.paste")}
								placeholder={t("modelLogin.paste")}
								value={value}
								onChange={(event) => setValue(event.target.value)}
							/>
							<button className={sourceButton} type="submit" disabled={!value.trim()}>
								{t("modelLogin.submit")}
							</button>
						</form>
					)}
				</>
			) : (
				<div className="flex flex-wrap items-center gap-2">
					<button
						type="button"
						className={configured ? sourceButton : primaryButton}
						disabled={disabled || status.loginPending}
						onClick={start}
					>
						{t(status.loginPending ? "modelLogin.other" : configured ? "modelLogin.again" : "modelLogin.start")}
					</button>
					{configured && (
						<button type="button" className={sourceButton} disabled={disabled} onClick={() => void onSelect("logout")}>
							{t("modelLogin.logout")}
						</button>
					)}
				</div>
			)}
			{configured && status.mode === "oauth" && <QuotaCard provider={provider} />}
			{message && (
				<p aria-live="polite" className="text-xs text-ink-700">
					{message}
				</p>
			)}
		</CredentialSourceCard>
	);
}
