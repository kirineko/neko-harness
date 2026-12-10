import { NetworkSettingsPanel } from "../components/network-settings-panel";
import { SettingsShell } from "../components/settings-shell";
import { appActions } from "../lib/bootstrap";
import { useT } from "../lib/i18n/index.ts";
import { useNekoState } from "../lib/store";

export function SettingsNetworkPage() {
	const { networkProxy, phase } = useNekoState();
	const t = useT();
	return (
		<SettingsShell active="network">
			<div className="mx-auto w-full max-w-4xl px-5 pt-6 pb-3">
				<div className="flex flex-wrap items-center gap-x-3 gap-y-2">
					<h1 className="text-xl font-bold text-ink-900">{t("settings.network.title")}</h1>
					<span className="ml-auto text-xs text-ink-500">
						{phase === "ready" ? t("common.connected") : t("common.connecting")}
					</span>
				</div>
				<p className="mt-1 text-sm text-ink-500">{t("settings.network.intro")}</p>
			</div>
			<main className="mx-auto w-full max-w-4xl px-5 pb-8">
				<NetworkSettingsPanel
					state={networkProxy}
					ready={phase === "ready"}
					onSet={(input) => appActions.setNetworkProxy(input)}
					onReset={() => appActions.resetNetworkProxy()}
					onTest={() => appActions.testNetworkProxy()}
				/>
			</main>
		</SettingsShell>
	);
}
