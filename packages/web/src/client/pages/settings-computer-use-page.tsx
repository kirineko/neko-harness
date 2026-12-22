import { stopDesktopControl } from "../components/composer";
import { ComputerUseSettingsPanel } from "../components/computer-use-settings-panel";
import { SettingsShell } from "../components/settings-shell";
import { appActions } from "../lib/bootstrap";
import { useT } from "../lib/i18n/index.ts";
import { useNekoState } from "../lib/store";

export function SettingsComputerUsePage() {
	const { computerUse, phase } = useNekoState();
	const t = useT();
	return (
		<SettingsShell active="computer-use">
			<div className="mx-auto w-full max-w-4xl px-5 pt-6 pb-3">
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<h1 className="text-xl font-bold text-ink-900">{t("settings.computerUse.title")}</h1>
					<span className="rounded-full border border-sakura-200 bg-sakura-50 px-2.5 py-0.5 text-xs font-semibold text-sakura-800">
						{t("settings.computerUse.experimentalBadge")}
					</span>
					<span className="ml-auto text-xs text-ink-500">
						{phase === "ready" ? t("common.connected") : t("common.connecting")}
					</span>
				</div>
				<p className="mt-1 text-sm text-ink-500">{t("settings.computerUse.intro")}</p>
			</div>
			<main className="mx-auto w-full max-w-4xl px-5 pb-8">
				<ComputerUseSettingsPanel
					state={computerUse}
					ready={phase === "ready"}
					onSetEnabled={(enabled, acknowledgeRisk) => appActions.setComputerUseEnabled(enabled, acknowledgeRisk)}
					onSetCapabilities={(patch) => appActions.setComputerUseCapabilities(patch)}
					onRecheck={(checkUpdates) => appActions.recheckComputerUse(checkUpdates)}
					onInstallDriver={() => appActions.installComputerUseDriver()}
					onConfigurePermissions={(action) => appActions.configureComputerUsePermissions(action)}
					onRemoveApp={(id) => appActions.removeComputerUseApp(id)}
					onStopControl={stopDesktopControl}
				/>
			</main>
		</SettingsShell>
	);
}
