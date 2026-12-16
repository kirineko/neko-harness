import type { SessionComputerUseView } from "@neko-harness/core/computer-use";
import { useState } from "react";
import { useT } from "../lib/i18n/index.ts";
import { Icon } from "./primitives";

/** Passive desktop-control status bar above the composer; never steals focus. */
export function ComputerUseBar({
	computerUse,
	onStop,
}: {
	computerUse: SessionComputerUseView | undefined;
	onStop: () => unknown;
}) {
	const t = useT();
	const [stopping, setStopping] = useState(false);

	if (!computerUse?.holdingControl) return null;

	const handleStop = () => {
		if (stopping) return;
		setStopping(true);
		void Promise.resolve(onStop()).finally(() => {
			setStopping(false);
		});
	};

	return (
		<div
			role="status"
			data-computer-use-bar
			className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sakura-300 bg-sakura-50 px-3 py-2 text-xs text-ink-900 shadow-soft"
		>
			<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
				<Icon name="monitor" size={14} className="shrink-0 text-sakura-700" />
				<span className="font-semibold text-sakura-900">{t("cua.bar.label")}</span>
				<span className="min-w-0 truncate text-ink-700">
					{t("cua.bar.controlling", {
						app: computerUse.appName ?? t("settings.computerUse.activeControlUnknownApp"),
					})}
				</span>
				{computerUse.recordingActive && (
					<span className="shrink-0 rounded-full bg-sakura-200 px-2 py-0.5 text-[11px] font-semibold text-sakura-900">
						{t("cua.bar.recording")}
					</span>
				)}
			</div>
			<button
				type="button"
				disabled={stopping}
				title={t("cua.bar.stopTitle")}
				onClick={handleStop}
				className="btn-danger focus-neko shrink-0 rounded-full px-3 py-1 text-xs font-semibold disabled:opacity-50"
			>
				{stopping ? t("settings.computerUse.stopping") : t("cua.bar.stop")}
			</button>
		</div>
	);
}
