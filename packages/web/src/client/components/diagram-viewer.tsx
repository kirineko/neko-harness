import { useEffect, useRef, useState } from "react";
import { writeClipboard } from "../lib/clipboard.ts";
import { useT } from "../lib/i18n/index.ts";
import { downloadFile } from "../lib/session-export.ts";
import { Icon, Modal } from "./primitives";

const ZOOM_MIN = 25;
const ZOOM_MAX = 400;
const ZOOM_STEP = 25;
const COPY_STATUS_MS = 1500;

const clampZoom = (value: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value)));

export type DiagramStatus = "streaming" | "loading" | "ready" | "error";

export interface DiagramErrorInfo {
	readonly title: string;
	readonly detail?: string;
	readonly onRetry?: () => void;
}

export interface DiagramCardProps {
	readonly label: string;
	readonly code: string;
	readonly status: DiagramStatus;
	readonly svg: string | null;
	readonly error?: DiagramErrorInfo | null;
	readonly paperCanvas?: boolean;
	readonly copyAriaLabel: string;
	readonly modalTitle: string;
	readonly canvasAriaLabel: string;
	readonly downloadFileName: string;
	readonly testIdPrefix: string;
}

export function DiagramModal({
	title,
	canvasAriaLabel,
	downloadFileName,
	svg,
	paperCanvas = false,
	testIdPrefix,
	onClose,
}: {
	title: string;
	canvasAriaLabel: string;
	downloadFileName: string;
	svg: string;
	paperCanvas?: boolean;
	testIdPrefix: string;
	onClose: () => void;
}) {
	const t = useT();
	const [zoom, setZoom] = useState(100);
	const [offset, setOffset] = useState({ x: 0, y: 0 });
	const [dragging, setDragging] = useState(false);
	const viewportRef = useRef<HTMLElement>(null);
	const dragRef = useRef<{
		pointerId: number;
		startX: number;
		startY: number;
		originX: number;
		originY: number;
	} | null>(null);

	const adjustZoom = (delta: number): void => {
		setZoom((current) => clampZoom(current + delta));
	};

	const resetView = (): void => {
		setZoom(100);
		setOffset({ x: 0, y: 0 });
	};

	useEffect(() => {
		const el = viewportRef.current;
		if (!el) return;
		const onWheel = (event: WheelEvent): void => {
			event.preventDefault();
			setZoom((current) => clampZoom(current + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP)));
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, []);

	const toolButton =
		"focus-neko inline-flex items-center gap-1 rounded-lg border border-sakura-300 bg-surface px-2 py-1 text-xs text-sakura-800 hover:bg-sakura-50 disabled:opacity-50";

	return (
		<Modal title={title} wide onClose={onClose}>
			<div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-sakura-200 bg-surface px-4 py-2 text-xs">
				<fieldset aria-label={t("mermaid.zoomControls")} className="flex flex-wrap items-center gap-1.5">
					<button
						type="button"
						className={toolButton}
						aria-label={t("mermaid.zoomOut")}
						title={t("mermaid.zoomOut")}
						disabled={zoom <= ZOOM_MIN}
						onClick={() => adjustZoom(-ZOOM_STEP)}
					>
						<Icon name="minus" size={14} />
					</button>
					<span
						data-testid={`${testIdPrefix}-zoom-level`}
						className="min-w-12 text-center font-mono text-xs text-ink-700"
					>
						{zoom}%
					</span>
					<button
						type="button"
						className={toolButton}
						aria-label={t("mermaid.zoomIn")}
						title={t("mermaid.zoomIn")}
						disabled={zoom >= ZOOM_MAX}
						onClick={() => adjustZoom(ZOOM_STEP)}
					>
						<Icon name="plus" size={14} />
					</button>
					<button
						type="button"
						className={toolButton}
						aria-label={t("mermaid.zoomReset")}
						title={t("mermaid.zoomReset")}
						onClick={resetView}
					>
						<Icon name="reset" size={14} />
						<span>{t("mermaid.zoomReset")}</span>
					</button>
				</fieldset>
				<button
					type="button"
					className={toolButton}
					onClick={() => downloadFile(downloadFileName, svg, "image/svg+xml;charset=utf-8")}
				>
					<Icon name="download" size={14} />
					<span>{t("mermaid.downloadSvg")}</span>
				</button>
			</div>
			<section
				ref={viewportRef}
				aria-label={canvasAriaLabel}
				data-testid={`${testIdPrefix}-modal-viewport`}
				data-dragging={dragging ? "true" : undefined}
				className="mermaid-modal-viewport"
				onDoubleClick={resetView}
				onPointerDown={(event) => {
					if (event.button !== 0) return;
					dragRef.current = {
						pointerId: event.pointerId,
						startX: event.clientX,
						startY: event.clientY,
						originX: offset.x,
						originY: offset.y,
					};
					setDragging(true);
					event.currentTarget.setPointerCapture?.(event.pointerId);
				}}
				onPointerMove={(event) => {
					const active = dragRef.current;
					if (!active || active.pointerId !== event.pointerId) return;
					setOffset({
						x: active.originX + (event.clientX - active.startX),
						y: active.originY + (event.clientY - active.startY),
					});
				}}
				onPointerUp={(event) => {
					if (dragRef.current?.pointerId !== event.pointerId) return;
					dragRef.current = null;
					setDragging(false);
					event.currentTarget.releasePointerCapture?.(event.pointerId);
				}}
				onPointerCancel={(event) => {
					if (dragRef.current?.pointerId !== event.pointerId) return;
					dragRef.current = null;
					setDragging(false);
				}}
			>
				<div
					data-testid={`${testIdPrefix}-modal-canvas`}
					className={`mermaid-modal-canvas${paperCanvas ? " diagram-modal-canvas-paper" : ""}`}
					style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom / 100})` }}
					// biome-ignore lint/security/noDangerouslySetInnerHtml: SVG is sanitized via svg-sanitize (DOMPurify + DOM tree scrub).
					dangerouslySetInnerHTML={{ __html: svg }}
				/>
			</section>
		</Modal>
	);
}

/** 共享矢量图内联卡片（Mermaid 与原始 SVG 共用）：图表/源码切换、复制、错误降级与宽画布弹窗。 */
export function DiagramCard({
	label,
	code,
	status,
	svg,
	error = null,
	paperCanvas = false,
	copyAriaLabel,
	modalTitle,
	canvasAriaLabel,
	downloadFileName,
	testIdPrefix,
}: DiagramCardProps) {
	const t = useT();
	const [view, setView] = useState<"diagram" | "source">("diagram");
	const [modalOpen, setModalOpen] = useState(false);
	const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
	const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

	useEffect(() => () => clearTimeout(copyTimer.current), []);

	const copySource = (): void => {
		const flash = (next: "copied" | "failed") => {
			setCopyState(next);
			clearTimeout(copyTimer.current);
			copyTimer.current = setTimeout(() => setCopyState("idle"), COPY_STATUS_MS);
		};
		writeClipboard(code).then(
			() => flash("copied"),
			() => flash("failed"),
		);
	};

	const readySvg = status === "ready" ? svg : null;
	const actionBtn =
		"focus-neko inline-flex items-center gap-1 rounded-md border border-tianyi-200 bg-surface px-2 py-0.5 text-xs text-ink-700 hover:bg-tianyi-100 hover:text-tianyi-900";
	const activeBtn =
		"focus-neko inline-flex items-center gap-1 rounded-md border border-tianyi-400 bg-tianyi-100 px-2 py-0.5 text-xs font-medium text-tianyi-900";

	return (
		<div className="mermaid-card" data-testid={`${testIdPrefix}-block`} data-state={status}>
			<div className="mermaid-header">
				<div className="flex min-w-0 items-center gap-2">
					<span className="font-mono font-medium text-tianyi-800">{label}</span>
					{status === "streaming" && <span className="text-ink-600">{t("mermaid.streaming")}</span>}
					{status === "loading" && <span className="text-ink-600">{t("mermaid.rendering")}</span>}
				</div>
				<div className="mermaid-actions">
					{readySvg !== null && (
						<fieldset aria-label={t("mermaid.viewMode")} className="inline-flex items-center gap-1">
							<button
								type="button"
								className={view === "diagram" ? activeBtn : actionBtn}
								aria-pressed={view === "diagram"}
								onClick={() => setView("diagram")}
							>
								{t("mermaid.diagram")}
							</button>
							<button
								type="button"
								className={view === "source" ? activeBtn : actionBtn}
								aria-pressed={view === "source"}
								onClick={() => setView("source")}
							>
								{t("mermaid.source")}
							</button>
						</fieldset>
					)}
					<button
						type="button"
						className={actionBtn}
						aria-label={copyAriaLabel}
						title={copyAriaLabel}
						onClick={copySource}
					>
						<Icon name={copyState === "copied" ? "check" : "copy"} size={13} />
					</button>
					<output className="text-xs text-ink-600" aria-live="polite">
						{copyState === "copied" ? t("copy.copied") : copyState === "failed" ? t("copy.failed") : ""}
					</output>
					{readySvg !== null && (
						<button
							type="button"
							className={actionBtn}
							aria-label={t("mermaid.expand")}
							title={t("mermaid.expand")}
							onClick={() => setModalOpen(true)}
						>
							<Icon name="expand" size={13} />
						</button>
					)}
				</div>
			</div>

			{status === "error" && error !== null && (
				<div
					role="alert"
					data-testid={`${testIdPrefix}-error`}
					className="flex flex-wrap items-center justify-between gap-2 border-b border-sakura-200 bg-sakura-50 px-3 py-2 text-xs text-sakura-800"
				>
					<div className="flex min-w-0 items-start gap-1.5">
						<Icon name="alert" size={14} className="mt-0.5 shrink-0" />
						<div className="min-w-0 break-words">
							<p className="font-medium">{error.title}</p>
							{error.detail && <p className="mt-0.5 text-ink-600">{error.detail}</p>}
						</div>
					</div>
					{error.onRetry && (
						<button
							type="button"
							className="focus-neko shrink-0 rounded-md border border-sakura-300 bg-surface px-2.5 py-1 text-xs font-medium text-sakura-800 hover:bg-sakura-100"
							onClick={error.onRetry}
						>
							{t("common.retry")}
						</button>
					)}
				</div>
			)}

			{readySvg !== null && view === "diagram" ? (
				<div
					className={`mermaid-stage${paperCanvas ? " diagram-stage-paper" : ""}`}
					data-testid={`${testIdPrefix}-svg`}
					// biome-ignore lint/security/noDangerouslySetInnerHtml: SVG is sanitized via svg-sanitize (DOMPurify + DOM tree scrub).
					dangerouslySetInnerHTML={{ __html: readySvg }}
				/>
			) : (
				<pre className="mermaid-source">
					<code className="hljs">{code}</code>
				</pre>
			)}

			{modalOpen && readySvg !== null && (
				<DiagramModal
					title={modalTitle}
					canvasAriaLabel={canvasAriaLabel}
					downloadFileName={downloadFileName}
					svg={readySvg}
					paperCanvas={paperCanvas}
					testIdPrefix={testIdPrefix}
					onClose={() => setModalOpen(false)}
				/>
			)}
		</div>
	);
}
