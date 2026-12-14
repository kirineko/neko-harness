import {
	type BypassOrigin,
	NETWORK_PROXY_LIMITS,
	NETWORK_PROXY_MODES,
	type NetworkProxyInputProblem,
	type NetworkProxyMode,
	type ProxyErrorCode,
	type ProxySource,
	type ProxyUrlProblem,
} from "@neko-harness/core/network-proxy-mode";
import { type ReactNode, useId, useRef, useState } from "react";
import type { NekoNetworkProxyInput, NekoNetworkProxyState } from "../lib/contract.ts";
import { formatDateTime } from "../lib/i18n/format.ts";
import { type PlainKey, type Translate, useT } from "../lib/i18n/index.ts";
import {
	buildCustomInput,
	formFromState,
	type NetworkForm,
	type NetworkFormField,
	type NetworkFormProblem,
} from "../lib/network-proxy.ts";
import { Icon } from "./primitives";

const CARD_CLASS = "rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft";

const INPUT_CLASS =
	"focus-neko w-full min-w-0 rounded-xl border border-sakura-200 bg-base px-3.5 py-2.5 text-sm text-ink-900 placeholder:text-ink-400 disabled:opacity-60 aria-invalid:border-(--diff-del)";

const PRIMARY_BTN =
	"btn-primary btn-lift focus-neko inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-50";

const SECONDARY_BTN =
	"focus-neko inline-flex items-center justify-center gap-1.5 rounded-full border border-sakura-200 bg-surface px-4 py-2 text-sm font-medium text-ink-700 hover:bg-sakura-50 disabled:opacity-50";

const LINK_BTN =
	"focus-neko rounded text-xs font-medium text-sakura-700 underline hover:text-sakura-900 disabled:opacity-50";

const MODE_TEXT: Record<NetworkProxyMode, { label: PlainKey; description: PlainKey }> = {
	system: { label: "network.mode.system.label", description: "network.mode.system.description" },
	direct: { label: "network.mode.direct.label", description: "network.mode.direct.description" },
	custom: { label: "network.mode.custom.label", description: "network.mode.custom.description" },
};

const MODE_SOURCE_TEXT: Record<NekoNetworkProxyState["modeSource"], PlainKey> = {
	default: "network.modeSource.default",
	saved: "network.modeSource.saved",
};

const ROUTE_TEXT: Record<"proxy" | "direct", PlainKey> = {
	proxy: "network.route.proxy",
	direct: "network.route.direct",
};

const SOURCE_TEXT: Record<ProxySource, PlainKey> = {
	environment: "network.source.environment",
	system: "network.source.system",
	saved: "network.source.saved",
	none: "network.source.none",
};

const BYPASS_ORIGIN_TEXT: Record<BypassOrigin, PlainKey> = {
	builtin: "network.bypassOrigin.builtin",
	environment: "network.bypassOrigin.environment",
	system: "network.bypassOrigin.system",
	saved: "network.bypassOrigin.saved",
};

const ERROR_CODE_TEXT: Record<ProxyErrorCode, PlainKey> = {
	"connection-refused": "network.errorCode.connection-refused",
	timeout: "network.errorCode.timeout",
	dns: "network.errorCode.dns",
	tls: "network.errorCode.tls",
	"proxy-auth": "network.errorCode.proxy-auth",
	"proxy-unreachable": "network.errorCode.proxy-unreachable",
	unknown: "network.errorCode.unknown",
};

const URL_PROBLEM_TEXT: Record<ProxyUrlProblem, PlainKey> = {
	empty: "network.error.url.empty",
	invalid: "network.error.url.invalid",
	protocol: "network.error.url.protocol",
	credentials: "network.error.url.credentials",
	path: "network.error.url.path",
};

function problemText(t: Translate, problem: NetworkProxyInputProblem): string {
	switch (problem.code) {
		case "url":
			return t(URL_PROBLEM_TEXT[problem.detail]);
		case "username":
			return t("network.error.username");
		case "password":
			return t("network.error.password");
		case "bypass":
			return t("network.error.bypass", { entry: problem.detail });
		case "bypass-count":
			return t("network.error.bypassCount", { max: NETWORK_PROXY_LIMITS.bypassEntries });
		case "custom-required":
			return t("network.error.url.empty");
	}
}

/** The gateway's own rejections carry a `CODE:` prefix; anything else is treated as a failed request. */
function failureText(t: Translate, error: unknown): string {
	const message = error instanceof Error ? error.message : "";
	if (message.includes("NETWORK_PROXY_STORAGE")) return t("network.storageFailed");
	if (message.includes("NETWORK_PROXY_INVALID")) return t("network.rejected");
	return t("network.saveFailed");
}

export type NetworkSettingsPanelProps = {
	state: NekoNetworkProxyState | null;
	ready: boolean;
	onSet: (input: NekoNetworkProxyInput) => Promise<void>;
	onReset: () => Promise<void>;
	onTest: () => Promise<void>;
};

export function NetworkSettingsPanel(props: NetworkSettingsPanelProps) {
	const t = useT();
	const { state } = props;
	if (!state) return <p className="text-sm text-ink-500">{t("common.loading")}</p>;
	return (
		<div className="flex flex-col gap-4">
			<StatusCard state={state} />
			<ModeCard state={state} ready={props.ready} onSet={props.onSet} onReset={props.onReset} />
			<TestCard state={state} ready={props.ready} onTest={props.onTest} />
		</div>
	);
}

function Row(props: { label: string; children: ReactNode }) {
	return (
		<div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
			<dt className="w-28 shrink-0 text-xs text-ink-500">{props.label}</dt>
			<dd className="m-0 min-w-0 flex-1 text-sm break-all text-ink-900">{props.children}</dd>
		</div>
	);
}

function Notice(props: { children: ReactNode; tone?: "warning" | "error" }) {
	const tone =
		props.tone === "error"
			? "border-(--diff-del) bg-(--diff-del-bg) text-(--diff-del)"
			: "border-sakura-300 bg-sakura-50 text-ink-800";
	return (
		<p className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${tone}`}>
			<Icon name="alert" size={14} className="mt-0.5 shrink-0" />
			<span className="min-w-0 flex-1">{props.children}</span>
		</p>
	);
}

function StatusCard({ state }: { state: NekoNetworkProxyState }) {
	const t = useT();
	const effective = state.effective;
	const { lastProxyError } = state;
	return (
		<section className={CARD_CLASS} aria-labelledby="network-status">
			<h2 id="network-status" className="mb-3 text-base font-bold text-ink-900">
				{t("network.status.title")}
			</h2>
			<dl className="m-0 flex flex-col gap-2">
				<Row label={t("network.status.mode")}>
					{t(MODE_TEXT[state.mode].label)} · {t(MODE_SOURCE_TEXT[state.modeSource])}
				</Row>
				<Row label={t("network.status.route")}>{t(ROUTE_TEXT[effective.route])}</Row>
				<Row label={t("network.status.source")}>{t(SOURCE_TEXT[effective.source])}</Row>
				{effective.proxyUrl !== undefined && (
					<Row label={t("network.status.proxy")}>
						<code className="font-mono text-[13px]">{effective.proxyUrl}</code>
					</Row>
				)}
				{effective.httpProxyUrl !== undefined && (
					<Row label={t("network.status.httpProxy")}>
						<code className="font-mono text-[13px]">{effective.httpProxyUrl}</code>
					</Row>
				)}
				<Row label={t("network.status.bypass")}>
					<details>
						<summary className="focus-neko cursor-pointer rounded text-xs text-sakura-700">
							{effective.bypass.length === 0
								? t("network.status.bypassEmpty")
								: t("network.status.bypassCount", { count: effective.bypass.length })}
						</summary>
						<ul className="m-0 mt-2 flex max-h-40 list-none flex-wrap gap-1.5 overflow-auto p-0">
							{effective.bypass.map((item) => (
								<li
									key={`${item.origin}:${item.entry}`}
									className="inline-flex items-center gap-1 rounded-full bg-ink-100 px-2.5 py-0.5 text-xs text-ink-700"
								>
									<code className="font-mono">{item.entry}</code>
									<span className="text-ink-500">{t(BYPASS_ORIGIN_TEXT[item.origin])}</span>
								</li>
							))}
						</ul>
					</details>
				</Row>
			</dl>
			<p className="mt-2 text-[11px] text-ink-400">{t("network.status.bypassNote")}</p>
			<div className="mt-3 flex flex-col gap-2">
				{effective.unsupported !== undefined && (
					<Notice>
						{t(effective.unsupported === "pac" ? "network.unsupported.pac" : "network.unsupported.socks")}
					</Notice>
				)}
				{effective.credentialsUnavailable === true && <Notice>{t("network.credentialsUnavailable")}</Notice>}
				{lastProxyError !== null && (
					<Notice tone="error">
						<span className="font-semibold">{t("network.status.lastError")}</span>
						{": "}
						{t("network.status.lastErrorValue", {
							error: t(ERROR_CODE_TEXT[lastProxyError.code]),
							host: lastProxyError.host,
							time: formatDateTime(lastProxyError.at),
						})}
					</Notice>
				)}
			</div>
		</section>
	);
}

function ModeCard(props: {
	state: NekoNetworkProxyState;
	ready: boolean;
	onSet: NetworkSettingsPanelProps["onSet"];
	onReset: NetworkSettingsPanelProps["onReset"];
}) {
	const { state, ready, onSet, onReset } = props;
	const t = useT();
	const ids = { url: useId(), username: useId(), password: useId(), bypass: useId(), error: useId() };
	const pending = useRef(false);
	const [busy, setBusy] = useState(false);
	const [picked, setPicked] = useState<NetworkProxyMode | null>(null);
	const [form, setForm] = useState<NetworkForm>(() => formFromState(state.custom));
	const [dirty, setDirty] = useState(false);
	const [problem, setProblem] = useState<NetworkFormProblem | null>(null);
	const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
	const [confirmReset, setConfirmReset] = useState(false);

	// A change made elsewhere replaces what the form shows, unless the user is in the middle of editing it.
	const customKey = JSON.stringify(state.custom);
	const [seenCustom, setSeenCustom] = useState(customKey);
	if (seenCustom !== customKey) {
		setSeenCustom(customKey);
		if (!dirty) setForm(formFromState(state.custom));
	}
	const [seenMode, setSeenMode] = useState(state.mode);
	if (seenMode !== state.mode) {
		setSeenMode(state.mode);
		setPicked(null);
	}

	const mode = picked ?? state.mode;
	const disabled = busy || !ready;
	const hasSavedPassword = state.custom?.hasPassword === true;
	const resettable = state.modeSource === "saved" || state.custom !== null;

	async function run(work: () => Promise<void>, done: string, after?: () => void, failed?: () => void) {
		if (pending.current) return;
		pending.current = true;
		setBusy(true);
		setMessage(null);
		try {
			await work();
			after?.();
			setMessage({ tone: "ok", text: done });
		} catch (error) {
			failed?.();
			setMessage({ tone: "error", text: failureText(t, error) });
		} finally {
			pending.current = false;
			setBusy(false);
		}
	}

	function pick(next: NetworkProxyMode) {
		if (next === mode) return;
		setMessage(null);
		if (next === "custom") {
			setPicked("custom");
			return;
		}
		if (next === state.mode) {
			setPicked(null);
			return;
		}
		// The radio follows the click until the gateway's state arrives (which clears "picked") or the save fails.
		setPicked(next);
		void run(
			() => onSet({ mode: next }),
			t("network.saved"),
			undefined,
			() => setPicked(null),
		);
	}

	function edit(patch: Partial<NetworkForm>) {
		setDirty(true);
		setForm((current) => ({ ...current, ...patch }));
		setProblem(null);
		setMessage(null);
	}

	function save() {
		const built = buildCustomInput(form, hasSavedPassword);
		if (!built.ok) {
			setProblem(built.problem);
			setMessage(null);
			return;
		}
		setProblem(null);
		void run(
			() => onSet({ mode: "custom", custom: built.input }),
			t("network.saved"),
			() => {
				setDirty(false);
				setForm(built.form);
			},
		);
	}

	function restore() {
		setConfirmReset(false);
		void run(onReset, t("network.restored"), () => {
			setPicked(null);
			setDirty(false);
			setProblem(null);
			setForm(formFromState(null));
		});
	}

	const fieldError = (field: NetworkFormField) => (problem?.field === field ? problemText(t, problem.problem) : null);
	const invalid = (field: NetworkFormField) => (problem?.field === field ? true : undefined);
	const describedBy = (field: NetworkFormField, base: string) =>
		problem?.field === field ? `${ids.error}-${field} ${base}` : base;
	const urlError = fieldError("url");
	const usernameError = fieldError("username");
	const passwordError = fieldError("password");
	const bypassError = fieldError("bypass");

	return (
		<section className={CARD_CLASS} aria-labelledby="network-mode">
			<h2 id="network-mode" className="mb-1 text-base font-bold text-ink-900">
				{t("network.modeTitle")}
			</h2>
			<p className="mb-3 text-xs text-ink-500">{t("network.scopeNote")}</p>
			<fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" disabled={disabled}>
				<legend className="sr-only">{t("network.modeTitle")}</legend>
				{NETWORK_PROXY_MODES.map((item) => (
					<label
						key={item}
						className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 text-sm ${
							item === mode ? "border-sakura-400 bg-sakura-50" : "border-sakura-100"
						} ${disabled ? "opacity-60" : ""}`}
					>
						<input
							type="radio"
							name="network-mode"
							value={item}
							checked={item === mode}
							onChange={() => pick(item)}
							className="mt-1"
						/>
						<span className="min-w-0 flex-1">
							<span className="font-semibold text-ink-900">{t(MODE_TEXT[item].label)}</span>
							<span className="block text-xs text-ink-500">{t(MODE_TEXT[item].description)}</span>
						</span>
					</label>
				))}
			</fieldset>

			{mode === "custom" && (
				<form
					className="mt-4 flex flex-col gap-3 border-t border-sakura-100 pt-4"
					aria-label={t("network.form.title")}
					noValidate
					onSubmit={(event) => {
						event.preventDefault();
						if (!disabled) save();
					}}
				>
					<div>
						<label htmlFor={ids.url} className="mb-1 block text-xs font-semibold text-ink-700">
							{t("network.form.url")}
						</label>
						<input
							id={ids.url}
							type="text"
							inputMode="url"
							autoComplete="off"
							spellCheck={false}
							value={form.url}
							disabled={disabled}
							placeholder={t("network.form.urlPlaceholder")}
							aria-invalid={invalid("url")}
							aria-describedby={describedBy("url", `${ids.url}-hint`)}
							onChange={(event) => edit({ url: event.target.value })}
							className={`${INPUT_CLASS} font-mono`}
						/>
						<p id={`${ids.url}-hint`} className="mt-1 text-[11px] text-ink-400">
							{t("network.form.urlHint")}
						</p>
						{urlError !== null && (
							<p id={`${ids.error}-url`} role="alert" className="mt-1 text-xs text-(--diff-del)">
								{urlError}
							</p>
						)}
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<div>
							<label htmlFor={ids.username} className="mb-1 block text-xs font-semibold text-ink-700">
								{t("network.form.username")}
							</label>
							<input
								id={ids.username}
								type="text"
								autoComplete="off"
								spellCheck={false}
								value={form.username}
								disabled={disabled}
								aria-invalid={invalid("username")}
								aria-describedby={problem?.field === "username" ? `${ids.error}-username` : undefined}
								onChange={(event) => edit({ username: event.target.value })}
								className={INPUT_CLASS}
							/>
							{usernameError !== null && (
								<p id={`${ids.error}-username`} role="alert" className="mt-1 text-xs text-(--diff-del)">
									{usernameError}
								</p>
							)}
						</div>
						<div>
							<label htmlFor={ids.password} className="mb-1 block text-xs font-semibold text-ink-700">
								{t("network.form.password")}
							</label>
							<input
								id={ids.password}
								type="password"
								autoComplete="new-password"
								value={form.password}
								disabled={disabled}
								placeholder={hasSavedPassword ? t("network.form.passwordKeepPlaceholder") : undefined}
								aria-invalid={invalid("password")}
								aria-describedby={problem?.field === "password" ? `${ids.error}-password` : undefined}
								onChange={(event) => edit({ password: event.target.value, clearPassword: false })}
								className={INPUT_CLASS}
							/>
							{passwordError !== null && (
								<p id={`${ids.error}-password`} role="alert" className="mt-1 text-xs text-(--diff-del)">
									{passwordError}
								</p>
							)}
							{hasSavedPassword && (
								<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-600">
									<span className="rounded-full bg-tianyi-50 px-2.5 py-0.5 text-tianyi-800">
										{t("network.form.passwordSaved")}
									</span>
									{form.password === "" &&
										(form.clearPassword ? (
											<>
												<span>{t("network.form.passwordClearPending")}</span>
												<button
													type="button"
													disabled={disabled}
													onClick={() => edit({ clearPassword: false })}
													className={LINK_BTN}
												>
													{t("network.form.passwordClearUndo")}
												</button>
											</>
										) : (
											<button
												type="button"
												disabled={disabled}
												onClick={() => edit({ clearPassword: true })}
												className={LINK_BTN}
											>
												{t("network.form.passwordClear")}
											</button>
										))}
								</div>
							)}
						</div>
					</div>
					<div>
						<label htmlFor={ids.bypass} className="mb-1 block text-xs font-semibold text-ink-700">
							{t("network.form.bypass")}
						</label>
						<textarea
							id={ids.bypass}
							rows={4}
							spellCheck={false}
							value={form.bypass}
							disabled={disabled}
							placeholder={t("network.form.bypassPlaceholder")}
							aria-invalid={invalid("bypass")}
							aria-describedby={describedBy("bypass", `${ids.bypass}-hint`)}
							onChange={(event) => edit({ bypass: event.target.value })}
							className={`${INPUT_CLASS} resize-y font-mono`}
						/>
						<p id={`${ids.bypass}-hint`} className="mt-1 text-[11px] text-ink-400">
							{t("network.form.bypassHint")}
						</p>
						{bypassError !== null && (
							<p id={`${ids.error}-bypass`} role="alert" className="mt-1 text-xs text-(--diff-del)">
								{bypassError}
							</p>
						)}
					</div>
					<div className="flex flex-wrap items-center gap-3">
						<button type="submit" disabled={disabled} className={PRIMARY_BTN}>
							{busy ? t("network.form.saving") : t("network.form.save")}
						</button>
					</div>
				</form>
			)}

			<div className="mt-4 flex flex-wrap items-center gap-3 border-t border-sakura-100 pt-4">
				{confirmReset ? (
					<>
						<span className="text-xs text-ink-600">{t("network.restoreHint")}</span>
						<button type="button" disabled={disabled} onClick={restore} className={PRIMARY_BTN}>
							{t("network.restoreConfirm")}
						</button>
						<button type="button" onClick={() => setConfirmReset(false)} className={SECONDARY_BTN}>
							{t("network.restoreCancel")}
						</button>
					</>
				) : (
					<button
						type="button"
						disabled={disabled || !resettable}
						onClick={() => setConfirmReset(true)}
						className={SECONDARY_BTN}
					>
						{t("network.restore")}
					</button>
				)}
				<output
					aria-live="polite"
					className={`min-h-4 text-xs ${message?.tone === "error" ? "text-(--diff-del)" : "text-tianyi-800"}`}
				>
					{message?.text ?? ""}
				</output>
			</div>
		</section>
	);
}

function TestCard(props: { state: NekoNetworkProxyState; ready: boolean; onTest: () => Promise<void> }) {
	const { state, ready, onTest } = props;
	const t = useT();
	const pending = useRef(false);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const test = state.test;
	const running = busy || test.state === "running";

	async function run() {
		if (pending.current) return;
		pending.current = true;
		setBusy(true);
		setFailed(false);
		try {
			await onTest();
		} catch {
			setFailed(true);
		} finally {
			pending.current = false;
			setBusy(false);
		}
	}

	return (
		<section className={CARD_CLASS} aria-labelledby="network-test">
			<div className="mb-1 flex flex-wrap items-center justify-between gap-2">
				<h2 id="network-test" className="text-base font-bold text-ink-900">
					{t("network.test.title")}
				</h2>
				<button type="button" disabled={!ready || running} onClick={() => void run()} className={SECONDARY_BTN}>
					{running && <Icon name="spinner" size={14} className="animate-spin" />}
					{running ? t("network.test.running") : t("network.test.run")}
				</button>
			</div>
			<p className="mb-3 text-xs text-ink-500">{t("network.test.intro")}</p>
			{failed && (
				<p role="alert" className="mb-2 text-xs text-(--diff-del)">
					{t("network.test.failed")}
				</p>
			)}
			{test.state === "done" && (
				<div>
					{test.results.length === 0 ? (
						<p className="text-xs text-ink-500">{t("network.test.empty")}</p>
					) : (
						<div className="overflow-x-auto">
							<table className="w-full min-w-96 border-collapse text-left text-xs">
								<thead>
									<tr className="text-ink-500">
										<th scope="col" className="py-1 pr-3 font-medium">
											{t("network.test.host")}
										</th>
										<th scope="col" className="py-1 pr-3 font-medium">
											{t("network.test.route")}
										</th>
										<th scope="col" className="py-1 pr-3 font-medium">
											{t("network.test.result")}
										</th>
										<th scope="col" className="py-1 font-medium">
											{t("network.test.time")}
										</th>
									</tr>
								</thead>
								<tbody>
									{test.results.map((item, index) => (
										<tr key={`${item.host}-${index}`} className="border-t border-sakura-100 align-top">
											<td className="py-1.5 pr-3 font-mono break-all text-ink-900">{item.host}</td>
											<td className="py-1.5 pr-3 text-ink-700">{t(ROUTE_TEXT[item.via])}</td>
											<td className={`py-1.5 pr-3 ${item.ok ? "text-tianyi-800" : "text-(--diff-del)"}`}>
												{item.ok ? t("network.test.reachable") : t("network.test.unreachable")}
												{item.ok &&
													item.status !== undefined &&
													` · ${t("network.test.status", { status: item.status })}`}
												{!item.ok && item.error !== undefined && ` · ${t(ERROR_CODE_TEXT[item.error])}`}
											</td>
											<td className="py-1.5 text-ink-700">{t("network.test.ms", { ms: Math.round(item.ms) })}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
					<p className="mt-2 text-[11px] text-ink-400">
						{test.at !== undefined && `${t("network.test.at", { time: formatDateTime(test.at) })} · `}
						{t("network.test.scope")}
					</p>
				</div>
			)}
		</section>
	);
}
