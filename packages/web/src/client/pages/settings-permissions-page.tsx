import { PermissionSettingsPanel } from "../components/permission-settings-panel";
import { SettingsShell } from "../components/settings-shell";
import { appActions } from "../lib/bootstrap";
import { useT } from "../lib/i18n/index.ts";
import { useNekoState } from "../lib/store";

export function SettingsPermissionsPage() {
	const { permissions, phase } = useNekoState();
	const t = useT();
	return (
		<SettingsShell active="permissions">
			<div className="mx-auto w-full max-w-4xl px-5 pt-6 pb-3">
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<h1 className="text-xl font-bold text-ink-900">{t("settings.permissions.title")}</h1>
					<span className="ml-auto text-xs text-ink-500">
						{phase === "ready" ? t("common.connected") : t("common.connecting")}
					</span>
				</div>
				<p className="mt-1 text-sm text-ink-500">{t("settings.permissions.intro")}</p>
			</div>
			<main className="mx-auto w-full max-w-4xl px-5 pb-8">
				<PermissionSettingsPanel
					settings={permissions}
					ready={phase === "ready"}
					onSetDefaultMode={(mode) => appActions.setPermissionDefaultMode(mode)}
					onAddRule={(list, rule) => appActions.addPermissionRule(list, rule)}
					onRemoveRule={(list, rule) => appActions.removePermissionRule(list, rule)}
					onReset={() => appActions.resetPermissionSettings()}
				/>
			</main>
		</SettingsShell>
	);
}
