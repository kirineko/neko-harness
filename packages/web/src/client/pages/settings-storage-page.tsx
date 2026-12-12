import { SettingsShell } from "../components/settings-shell";
import { StoragePanel } from "../components/storage-panel";
import { appActions } from "../lib/bootstrap";
import { useNekoState } from "../lib/store";

export function SettingsStoragePage() {
	const { phase } = useNekoState();
	return (
		<SettingsShell active="storage">
			<StoragePanel ready={phase === "ready"} connect={appActions.storage} />
		</SettingsShell>
	);
}
