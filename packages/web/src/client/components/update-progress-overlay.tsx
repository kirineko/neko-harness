import { useT } from "../lib/i18n/index.ts";
import { useNekoState } from "../lib/store";

const RING_RADIUS = 22;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * 桌面宿主全局更新进度遮罩：
 * - downloading 且 totalBytes > 0：确定性圆环进度 + 百分比
 * - downloading 且无 totalBytes：旋转圆环 + 正在下载文案（不显示 NaN%）
 * - installing：旋转圆环 + 正在安装即将重启文案
 * - 其余状态立即卸载，不阻断交互
 */
export function UpdateProgressOverlay() {
	const { desktopUpdate } = useNekoState();
	const t = useT();
	if (desktopUpdate === null || (desktopUpdate.phase !== "downloading" && desktopUpdate.phase !== "installing")) {
		return null;
	}

	const hasTotal =
		desktopUpdate.phase === "downloading" &&
		desktopUpdate.totalBytes !== null &&
		Number.isFinite(desktopUpdate.totalBytes) &&
		desktopUpdate.totalBytes > 0;
	const percent = hasTotal
		? Math.min(100, Math.max(0, Math.round((desktopUpdate.downloadedBytes / desktopUpdate.totalBytes!) * 100)))
		: null;
	const dashOffset = percent !== null ? RING_CIRCUMFERENCE * (1 - percent / 100) : RING_CIRCUMFERENCE * 0.72;

	const statusText =
		desktopUpdate.phase === "installing"
			? t("update.overlay.installing")
			: percent !== null
				? t("update.overlay.downloadingPercent", {
						version: desktopUpdate.latestVersion ?? "",
						percent: String(percent),
					})
				: t("update.overlay.downloading");

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-live="polite"
			aria-label={t("update.overlay.title")}
			data-update-progress-overlay
			className="fixed inset-0 z-[60] flex items-center justify-center bg-ink-900/45 p-4 backdrop-blur-xs"
		>
			<div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-2xl border border-sakura-200 bg-surface px-6 py-7 text-center shadow-soft">
				<div className="relative flex h-14 w-14 items-center justify-center">
					<svg
						viewBox="0 0 56 56"
						width="56"
						height="56"
						aria-hidden="true"
						className={percent === null ? "animate-spin" : "-rotate-90"}
					>
						<circle cx="28" cy="28" r={RING_RADIUS} fill="none" strokeWidth="4" className="stroke-sakura-100" />
						<circle
							cx="28"
							cy="28"
							r={RING_RADIUS}
							fill="none"
							strokeWidth="4"
							strokeLinecap="round"
							strokeDasharray={RING_CIRCUMFERENCE}
							strokeDashoffset={dashOffset}
							className="stroke-sakura-600 transition-[stroke-dashoffset] duration-150"
						/>
					</svg>
					{percent !== null && (
						<span className="absolute font-mono text-xs font-semibold text-ink-800">{percent}%</span>
					)}
				</div>
				<div className="flex flex-col gap-1">
					<h2 className="text-sm font-bold text-ink-900">{t("update.overlay.title")}</h2>
					<p className="text-xs text-ink-600">{statusText}</p>
				</div>
			</div>
		</div>
	);
}
