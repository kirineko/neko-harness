import type { ComputerUseDriverStatus, ComputerUsePermissionAction } from "@neko-harness/core/computer-use";
import { useEffect, useRef, useState } from "react";
import type { NekoComputerUseState, WireComputerUsePermissionActionResult } from "../lib/contract";
import { localizeCoreError } from "../lib/i18n/core-text.ts";
import { type PlainKey, useT } from "../lib/i18n/index.ts";
import { Icon, Modal } from "./primitives";

const DRIVER_STATUS_KEY: Record<ComputerUseDriverStatus, PlainKey> = {
	ready: "settings.computerUse.driverStatus.ready",
	not_installed: "settings.computerUse.driverStatus.not_installed",
	unsupported_version: "settings.computerUse.driverStatus.unsupported_version",
	permissions_missing: "settings.computerUse.driverStatus.permissions_missing",
	boundary_check_failed: "settings.computerUse.driverStatus.boundary_check_failed",
	unsupported_platform: "settings.computerUse.driverStatus.unsupported_platform",
};

function statusBadgeClass(status: ComputerUseDriverStatus): string {
	switch (status) {
		case "ready":
			return "bg-tianyi-50 text-tianyi-800 border-tianyi-200";
		case "permissions_missing":
		case "unsupported_version":
			return "bg-sakura-50 text-sakura-800 border-sakura-200";
		default:
			return "bg-ink-100 text-ink-700 border-ink-200";
	}
}

const PRIMARY_BTN =
	"btn-primary btn-lift focus-neko inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-50";

const PRIMARY_BTN_SM =
	"btn-primary btn-lift focus-neko inline-flex items-center justify-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50";

const SECONDARY_BTN =
	"focus-neko inline-flex items-center justify-center gap-1.5 rounded-full border border-sakura-200 bg-surface px-4 py-2 text-sm font-medium text-ink-700 hover:bg-sakura-50 disabled:opacity-50";

const SECONDARY_BTN_SM =
	"focus-neko inline-flex items-center justify-center gap-1.5 rounded-full border border-sakura-200 bg-surface px-3 py-1.5 text-xs font-medium text-ink-700 hover:bg-sakura-50 disabled:opacity-50";

const DANGER_BTN_SM =
	"btn-danger focus-neko inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50";

function RiskAcknowledgementModal(props: { busy: boolean; onCancel: () => void; onConfirm: () => void }) {
	const t = useT();
	const cancelRef = useRef<HTMLButtonElement>(null);

	// Initial focus MUST NOT land on the confirm button.
	useEffect(() => {
		cancelRef.current?.focus();
	}, []);

	return (
		<Modal title={t("settings.computerUse.riskDialogTitle")} onClose={props.onCancel} locked={props.busy}>
			<div className="space-y-4 px-5 pt-4 pb-5 text-sm text-ink-700">
				<p>{t("settings.computerUse.riskDialogIntro")}</p>
				<ul className="list-disc space-y-2 pl-5 text-xs leading-relaxed text-ink-700">
					<li>{t("settings.computerUse.riskPoint1")}</li>
					<li>{t("settings.computerUse.riskPoint2")}</li>
					<li>{t("settings.computerUse.riskPoint3")}</li>
					<li>{t("settings.computerUse.riskPoint4")}</li>
				</ul>
				<div className="flex flex-wrap items-center justify-end gap-2 pt-2">
					<button
						ref={cancelRef}
						type="button"
						disabled={props.busy}
						onClick={props.onCancel}
						className={SECONDARY_BTN}
					>
						{t("settings.computerUse.riskCancel")}
					</button>
					<button type="button" disabled={props.busy} onClick={props.onConfirm} className={PRIMARY_BTN}>
						{t("settings.computerUse.riskConfirm")}
					</button>
				</div>
			</div>
		</Modal>
	);
}

export function ComputerUseSettingsPanel(props: {
	state: NekoComputerUseState | null;
	ready: boolean;
	onSetEnabled: (enabled: boolean, acknowledgeRisk?: boolean) => Promise<unknown>;
	onSetCapabilities: (patch: {
		allowForeground?: boolean;
		allowClipboard?: boolean;
		allowRecording?: boolean;
	}) => Promise<unknown>;
	onRecheck: (checkUpdates?: boolean) => Promise<unknown>;
	onInstallDriver: () => Promise<unknown>;
	onConfigurePermissions: (action: ComputerUsePermissionAction) => Promise<WireComputerUsePermissionActionResult>;
	onRemoveApp: (id: string) => Promise<unknown>;
	onStopControl: () => Promise<unknown>;
}) {
	const {
		state,
		ready,
		onSetEnabled,
		onSetCapabilities,
		onRecheck,
		onInstallDriver,
		onConfigurePermissions,
		onRemoveApp,
		onStopControl,
	} = props;
	const t = useT();
	const [busyAction, setBusyAction] = useState<string | null>(null);
	const [stopping, setStopping] = useState(false);
	const [showRiskModal, setShowRiskModal] = useState(false);
	const [message, setMessage] = useState("");
	const [error, setError] = useState("");
	const [showLog, setShowLog] = useState(false);

	// Do not render default values or allow submission before gateway state arrives.
	if (!state) return <p className="text-sm text-ink-500">{t("common.loading")}</p>;

	const unsupported = state.driver.platform === "unsupported" || state.driver.status === "unsupported_platform";
	const installBusy = state.install.status === "installing" || state.install.status === "updating";
	const disabled = !ready || busyAction !== null;

	const runAction = async (tag: string, work: () => Promise<string | undefined>) => {
		if (busyAction !== null) return;
		setBusyAction(tag);
		setMessage("");
		setError("");
		try {
			const done = await work();
			if (done) setMessage(done);
		} catch (e) {
			const detail = e instanceof Error ? localizeCoreError(e.message) : String(e);
			setError(t("settings.computerUse.actionFailed", { error: detail }));
		} finally {
			setBusyAction(null);
		}
	};

	const handleStopControl = async () => {
		if (!ready || stopping) return;
		setStopping(true);
		setError("");
		try {
			await onStopControl();
			setMessage(t("settings.computerUse.stopped"));
		} catch (e) {
			const detail = e instanceof Error ? localizeCoreError(e.message) : String(e);
			setError(t("settings.computerUse.actionFailed", { error: detail }));
		} finally {
			setStopping(false);
		}
	};

	const handleToggleMaster = () => {
		if (disabled || unsupported) return;
		if (state.enabled) {
			void runAction("toggle", async () => {
				await onSetEnabled(false);
				return t("settings.computerUse.disabledSaved");
			});
			return;
		}
		if (!state.riskAcknowledged) {
			setShowRiskModal(true);
			return;
		}
		void runAction("toggle", async () => {
			await onSetEnabled(true);
			return t("settings.computerUse.enabledSaved");
		});
	};

	const handleConfirmRisk = () => {
		void runAction("toggle", async () => {
			await onSetEnabled(true, true);
			setShowRiskModal(false);
			return t("settings.computerUse.enabledSaved");
		});
	};

	const handleToggleCap = (key: "allowForeground" | "allowClipboard" | "allowRecording") => {
		if (disabled || unsupported) return;
		void runAction(`cap:${key}`, async () => {
			await onSetCapabilities({ [key]: !state.capabilities[key] });
			return t("settings.computerUse.capabilitiesSaved");
		});
	};

	const handlePermissionAction = (action: ComputerUsePermissionAction) => {
		if (disabled || unsupported) return;
		void runAction(`perm:${action}`, async () => {
			const res = await onConfigurePermissions(action);
			return res.detail
				? t("settings.computerUse.permActionDone", { detail: res.detail })
				: t("settings.computerUse.permActionSent");
		});
	};

	const canInstallOrUpdate =
		!unsupported &&
		(state.driver.status === "not_installed" ||
			state.driver.status === "unsupported_version" ||
			state.driver.updateAvailable);

	const installButtonLabel = installBusy
		? state.install.status === "updating"
			? t("settings.computerUse.driverUpdating")
			: t("settings.computerUse.driverInstalling")
		: state.driver.updateAvailable && state.driver.status !== "not_installed"
			? t("settings.computerUse.driverUpdate")
			: t("settings.computerUse.driverInstall");

	return (
		<div className="space-y-5">
			{unsupported && (
				<section
					role="status"
					className="rounded-2xl border border-sakura-200 bg-sakura-50 p-4 text-sm text-sakura-900"
				>
					<div className="flex items-start gap-2.5">
						<Icon name="alert" size={18} className="mt-0.5 shrink-0 text-sakura-700" />
						<div className="min-w-0 flex-1">
							<h2 className="font-bold text-ink-900">{t("settings.computerUse.unsupportedTitle")}</h2>
							<p className="mt-1 text-xs text-ink-700">{t("settings.computerUse.unsupportedBody")}</p>
						</div>
					</div>
				</section>
			)}

			{state.activeControl !== null && (
				<section
					role="status"
					className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sakura-300 bg-sakura-50 p-4 shadow-soft"
				>
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-sm font-bold text-ink-900">{t("settings.computerUse.activeControlTitle")}</span>
							{state.activeControl.recordingActive && (
								<span className="rounded-full bg-sakura-200 px-2 py-0.5 text-[11px] font-semibold text-sakura-900">
									{t("settings.computerUse.activeControlRecording")}
								</span>
							)}
						</div>
						<p className="mt-0.5 truncate text-xs text-ink-700">
							{t("settings.computerUse.activeControlBody", {
								sessionId: state.activeControl.sessionId,
								app: state.activeControl.appName ?? t("settings.computerUse.activeControlUnknownApp"),
							})}
						</p>
					</div>
					<button
						type="button"
						disabled={!ready || stopping}
						onClick={() => void handleStopControl()}
						className={DANGER_BTN_SM}
					>
						{stopping ? t("settings.computerUse.stopping") : t("settings.computerUse.stopNow")}
					</button>
				</section>
			)}

			{/* Master switch */}
			<section
				className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft"
				aria-labelledby="cua-master-heading"
			>
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center gap-2">
							<h2 id="cua-master-heading" className="text-base font-bold text-ink-900">
								{t("settings.computerUse.masterTitle")}
							</h2>
							<span className="rounded-full border border-sakura-200 bg-sakura-50 px-2 py-0.5 text-[11px] font-semibold text-sakura-800">
								{t("settings.computerUse.experimentalBadge")}
							</span>
						</div>
						<p className="mt-1 text-xs text-ink-500">{t("settings.computerUse.masterHint")}</p>
					</div>
					<button
						type="button"
						role="switch"
						aria-checked={state.enabled}
						aria-label={t("settings.computerUse.masterAria")}
						disabled={disabled || unsupported}
						onClick={handleToggleMaster}
						className={`focus-neko relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
							state.enabled ? "border-sakura-500 bg-sakura-500" : "border-ink-300 bg-ink-200"
						} ${disabled || unsupported ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
					>
						<span
							className={`inline-block h-4 w-4 rounded-full bg-surface shadow-sm transition-transform ${
								state.enabled ? "translate-x-5" : "translate-x-1"
							}`}
						/>
					</button>
				</div>
			</section>

			{/* Sub-capabilities */}
			<section
				className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft"
				aria-labelledby="cua-capabilities-heading"
			>
				<h2 id="cua-capabilities-heading" className="text-base font-bold text-ink-900">
					{t("settings.computerUse.capabilitiesTitle")}
				</h2>
				<p className="mt-1 mb-3 text-xs text-ink-500">{t("settings.computerUse.capabilitiesHint")}</p>
				<div className="space-y-2.5">
					{(
						[
							{
								key: "allowForeground",
								label: "settings.computerUse.cap.foreground.label",
								desc: "settings.computerUse.cap.foreground.desc",
							},
							{
								key: "allowClipboard",
								label: "settings.computerUse.cap.clipboard.label",
								desc: "settings.computerUse.cap.clipboard.desc",
							},
							{
								key: "allowRecording",
								label: "settings.computerUse.cap.recording.label",
								desc: "settings.computerUse.cap.recording.desc",
							},
						] as const
					).map((item) => {
						const checked = state.capabilities[item.key];
						return (
							<div
								key={item.key}
								className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-sakura-100 bg-base/40 px-3.5 py-3"
							>
								<div className="min-w-0 flex-1">
									<div className="text-sm font-semibold text-ink-900">{t(item.label)}</div>
									<p className="mt-0.5 text-xs text-ink-500">{t(item.desc)}</p>
								</div>
								<button
									type="button"
									role="switch"
									aria-checked={checked}
									aria-label={t(item.label)}
									disabled={disabled || unsupported}
									onClick={() => handleToggleCap(item.key)}
									className={`focus-neko relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
										checked ? "border-sakura-500 bg-sakura-500" : "border-ink-300 bg-ink-200"
									} ${disabled || unsupported ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
								>
									<span
										className={`inline-block h-4 w-4 rounded-full bg-surface shadow-sm transition-transform ${
											checked ? "translate-x-5" : "translate-x-1"
										}`}
									/>
								</button>
							</div>
						);
					})}
				</div>
			</section>

			{/* Driver status & install/update */}
			<section
				className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft"
				aria-labelledby="cua-driver-heading"
			>
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h2 id="cua-driver-heading" className="text-base font-bold text-ink-900">
						{t("settings.computerUse.driverTitle")}
					</h2>
					<span
						className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(state.driver.status)}`}
					>
						{t(DRIVER_STATUS_KEY[state.driver.status])}
					</span>
				</div>

				<div className="mt-3 space-y-1.5 text-xs text-ink-600">
					<div className="flex flex-wrap items-center gap-x-4 gap-y-1">
						<span>
							{state.driver.version
								? t("settings.computerUse.driverVersion", { version: state.driver.version })
								: t("settings.computerUse.driverNotInstalled")}
						</span>
						<span>{t("settings.computerUse.driverMinVersion", { version: state.driver.minVersion })}</span>
						{state.driver.updateAvailable && state.driver.latestVersion && (
							<span className="font-semibold text-sakura-800">
								{t("settings.computerUse.driverUpdateAvailable", { version: state.driver.latestVersion })}
							</span>
						)}
					</div>
					{state.driver.unverifiedVersion && (
						<p className="text-sakura-800">{t("settings.computerUse.driverUnverified")}</p>
					)}
					{state.driver.executablePath && (
						<p className="break-all font-mono text-[11px] text-ink-500">{state.driver.executablePath}</p>
					)}
					{state.driver.reason && <p className="text-ink-700">{localizeCoreError(state.driver.reason, t)}</p>}
				</div>

				<div className="mt-4 flex flex-wrap items-center gap-2">
					{(canInstallOrUpdate || installBusy) && (
						<button
							type="button"
							disabled={!ready || unsupported || installBusy || busyAction !== null}
							onClick={() =>
								void runAction("install", async () => {
									await onInstallDriver();
									return t("settings.computerUse.driverInstalled");
								})
							}
							className={PRIMARY_BTN_SM}
						>
							<Icon name="download" size={14} />
							{installButtonLabel}
						</button>
					)}
					<button
						type="button"
						disabled={!ready || unsupported || installBusy || busyAction !== null}
						onClick={() =>
							void runAction("recheck", async () => {
								await onRecheck(true);
								return t("settings.computerUse.driverRechecked");
							})
						}
						className={SECONDARY_BTN_SM}
					>
						<Icon name="reset" size={14} />
						{busyAction === "recheck"
							? t("settings.computerUse.driverRechecking")
							: t("settings.computerUse.driverRecheck")}
					</button>
				</div>

				{state.install.error && (
					<div
						role="alert"
						className="mt-3 rounded-xl border border-sakura-300 bg-sakura-50 p-3 text-xs text-sakura-900"
					>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="min-w-0 flex-1 break-words">{localizeCoreError(state.install.error, t)}</span>
							{!unsupported && !installBusy && (
								<button
									type="button"
									disabled={!ready || busyAction !== null}
									onClick={() =>
										void runAction("install", async () => {
											await onInstallDriver();
											return t("settings.computerUse.driverInstalled");
										})
									}
									className={`${SECONDARY_BTN_SM} shrink-0`}
								>
									{t("common.retry")}
								</button>
							)}
						</div>
					</div>
				)}

				{state.install.logTail && (
					<div className="mt-3">
						<button
							type="button"
							onClick={() => setShowLog((v) => !v)}
							className="focus-neko text-xs font-medium text-sakura-700 hover:underline"
						>
							{t("settings.computerUse.driverLogToggle")}
						</button>
						{(showLog || installBusy || state.install.status === "failed") && (
							<pre className="mt-2 max-h-44 overflow-auto rounded-xl border border-sakura-100 bg-base p-3 font-mono text-[11px] whitespace-pre-wrap break-all text-ink-700">
								{state.install.logTail}
							</pre>
						)}
					</div>
				)}
			</section>

			{/* Platform permissions & environment */}
			{!unsupported && (
				<section
					className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft"
					aria-labelledby="cua-permissions-heading"
				>
					<h2 id="cua-permissions-heading" className="text-base font-bold text-ink-900">
						{t("settings.computerUse.permissionsTitle")}
					</h2>

					{state.driver.platform === "darwin" && (
						<div className="mt-3 space-y-3">
							<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
								<div className="flex items-center justify-between gap-2 rounded-xl border border-sakura-100 bg-base/40 px-3.5 py-2.5 text-xs">
									<span className="min-w-0 font-medium text-ink-900">
										{t("settings.computerUse.mac.accessibility")}
									</span>
									<span
										className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-semibold ${
											state.driver.macPermissions?.accessibility
												? "bg-tianyi-50 text-tianyi-800"
												: "bg-sakura-100 text-sakura-800"
										}`}
									>
										{state.driver.macPermissions?.accessibility
											? t("settings.computerUse.permGranted")
											: t("settings.computerUse.permMissing")}
									</span>
								</div>
								<div className="flex items-center justify-between gap-2 rounded-xl border border-sakura-100 bg-base/40 px-3.5 py-2.5 text-xs">
									<span className="min-w-0 font-medium text-ink-900">
										{t("settings.computerUse.mac.screenRecording")}
									</span>
									<span
										className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-semibold ${
											state.driver.macPermissions?.screenRecording
												? "bg-tianyi-50 text-tianyi-800"
												: "bg-sakura-100 text-sakura-800"
										}`}
									>
										{state.driver.macPermissions?.screenRecording
											? t("settings.computerUse.permGranted")
											: t("settings.computerUse.permMissing")}
									</span>
								</div>
							</div>
							<p className="text-xs text-ink-500">{t("settings.computerUse.mac.hint")}</p>
							<div className="flex flex-wrap gap-2">
								<button
									type="button"
									disabled={disabled}
									onClick={() => handlePermissionAction("grant_guide")}
									className={PRIMARY_BTN_SM}
								>
									{t("settings.computerUse.mac.grantGuide")}
								</button>
								<button
									type="button"
									disabled={disabled}
									onClick={() => handlePermissionAction("open_accessibility")}
									className={SECONDARY_BTN_SM}
								>
									{t("settings.computerUse.mac.openAccessibility")}
								</button>
								<button
									type="button"
									disabled={disabled}
									onClick={() => handlePermissionAction("open_screen_recording")}
									className={SECONDARY_BTN_SM}
								>
									{t("settings.computerUse.mac.openScreenRecording")}
								</button>
								<button
									type="button"
									disabled={disabled}
									onClick={() => handlePermissionAction("reveal_driver")}
									className={SECONDARY_BTN_SM}
								>
									{t("settings.computerUse.mac.revealDriver")}
								</button>
							</div>
						</div>
					)}

					{state.driver.platform === "win32" && (
						<div className="mt-3 space-y-3">
							<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
								<div className="flex items-center justify-between gap-2 rounded-xl border border-sakura-100 bg-base/40 px-3.5 py-2.5 text-xs">
									<span className="min-w-0 font-medium text-ink-900">
										{t("settings.computerUse.win.interactiveDesktop")}
									</span>
									<span
										className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-semibold ${
											state.driver.winPermissions?.interactiveDesktop
												? "bg-tianyi-50 text-tianyi-800"
												: "bg-sakura-100 text-sakura-800"
										}`}
									>
										{state.driver.winPermissions?.interactiveDesktop
											? t("settings.computerUse.permOk")
											: t("settings.computerUse.permIssue")}
									</span>
								</div>
								<div className="flex items-center justify-between gap-2 rounded-xl border border-sakura-100 bg-base/40 px-3.5 py-2.5 text-xs">
									<span className="min-w-0 font-medium text-ink-900">{t("settings.computerUse.win.doctor")}</span>
									<span
										className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-semibold ${
											state.driver.winPermissions?.doctorOk
												? "bg-tianyi-50 text-tianyi-800"
												: "bg-sakura-100 text-sakura-800"
										}`}
									>
										{state.driver.winPermissions?.doctorOk
											? t("settings.computerUse.permOk")
											: t("settings.computerUse.permIssue")}
									</span>
								</div>
								<div className="flex items-center justify-between gap-2 rounded-xl border border-sakura-100 bg-base/40 px-3.5 py-2.5 text-xs">
									<span className="min-w-0 font-medium text-ink-900">{t("settings.computerUse.win.elevation")}</span>
									<span className="shrink-0 whitespace-nowrap rounded-full bg-ink-100 px-2 py-0.5 font-semibold text-ink-700">
										{state.driver.winPermissions?.elevated
											? t("settings.computerUse.win.elevated")
											: t("settings.computerUse.win.standard")}
									</span>
								</div>
							</div>
							<p className="text-xs text-ink-500">{t("settings.computerUse.win.uipiHint")}</p>
							<div className="flex flex-wrap gap-2">
								<button
									type="button"
									disabled={disabled}
									onClick={() => handlePermissionAction("reveal_driver")}
									className={SECONDARY_BTN_SM}
								>
									{t("settings.computerUse.win.revealDriver")}
								</button>
								<button
									type="button"
									disabled={disabled}
									onClick={() => handlePermissionAction("run_self_test")}
									className={SECONDARY_BTN_SM}
								>
									{t("settings.computerUse.win.runSelfTest")}
								</button>
							</div>
						</div>
					)}
				</section>
			)}

			{/* Always-allowed apps */}
			<section
				className="rounded-2xl border border-sakura-200 bg-surface p-5 shadow-soft"
				aria-labelledby="cua-allowed-apps-heading"
			>
				<h2 id="cua-allowed-apps-heading" className="text-base font-bold text-ink-900">
					{t("settings.computerUse.allowedAppsTitle")}
				</h2>
				<p className="mt-1 mb-3 text-xs text-ink-500">{t("settings.computerUse.allowedAppsHint")}</p>
				{state.allowedApps.length === 0 ? (
					<p className="text-xs text-ink-500">{t("settings.computerUse.allowedAppsEmpty")}</p>
				) : (
					<ul className="space-y-2">
						{state.allowedApps.map((app) => (
							<li
								key={app.id}
								className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sakura-100 bg-base/40 px-3.5 py-2.5"
							>
								<div className="min-w-0 flex-1">
									<div className="truncate text-sm font-semibold text-ink-900">{app.name}</div>
									<div className="break-all font-mono text-[11px] text-ink-500">{app.id}</div>
								</div>
								<button
									type="button"
									aria-label={t("settings.computerUse.removeAppAria", { name: app.name })}
									disabled={disabled}
									onClick={() =>
										void runAction(`remove:${app.id}`, async () => {
											await onRemoveApp(app.id);
											return t("settings.computerUse.appRemoved");
										})
									}
									className={`${SECONDARY_BTN_SM} shrink-0`}
								>
									{t("settings.computerUse.removeApp")}
								</button>
							</li>
						))}
					</ul>
				)}
			</section>

			{message && (
				<p role="status" className="text-xs font-medium text-tianyi-800">
					{message}
				</p>
			)}
			{error && (
				<p role="alert" className="text-xs font-medium text-sakura-800">
					{error}
				</p>
			)}

			{showRiskModal && (
				<RiskAcknowledgementModal
					busy={busyAction === "toggle"}
					onCancel={() => setShowRiskModal(false)}
					onConfirm={handleConfirmRisk}
				/>
			)}
		</div>
	);
}
