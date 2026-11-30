import { useEffect, useRef, useState } from "react";
import { useAppearance } from "../lib/appearance.ts";
import { writeClipboard } from "../lib/clipboard.ts";
import { useT } from "../lib/i18n/index.ts";
import {
	getCachedMermaidSvg,
	MERMAID_MAX_CHARS,
	type MermaidRenderResult,
	renderMermaidDiagram,
} from "../lib/mermaid.ts";
import { downloadFile } from "../lib/session-export.ts";
import { Icon, Modal } from "./primitives";

const ZOOM_MIN = 25;
const ZOOM_MAX = 400;
const ZOOM_STEP = 25;
const COPY_STATUS_MS = 1500;

const clampZoom = (value: number): number => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value)));

type RenderState =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly svg: string }
	| {
			readonly status: "error";
			readonly reason: "too-large" | "load-error" | "syntax-error";
			readonly message?: string;
	  };

function MermaidModal({ svg, onClose }: { svg: string; onClose: () => void }) {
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
		<Modal title={t("mermaid.modalTitle")} wide onClose={onClose}>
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
					<span data-testid="mermaid-zoom-level" className="min-w-12 text-center font-mono text-xs text-ink-700">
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
					onClick={() => downloadFile("mermaid-diagram.svg", svg, "image/svg+xml;charset=utf-8")}
				>
					<Icon name="download" size={14} />
					<span>{t("mermaid.downloadSvg")}</span>
				</button>
			</div>
			<section
				ref={viewportRef}
				aria-label={t("mermaid.canvasAria")}
				data-testid="mermaid-modal-viewport"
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
					data-testid="mermaid-modal-canvas"
					className="mermaid-modal-canvas"
					style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom / 100})` }}
					// biome-ignore lint/security/noDangerouslySetInnerHtml: SVG is rendered under Mermaid strict mode and sanitized via sanitizeMermaidSvg (DOMPurify).
					dangerouslySetInnerHTML={{ __html: svg }}
				/>
			</section>
		</Modal>
	);
}

/**
 * 内联 Mermaid 图表卡片：支持流式未闭合保护、三套主题自动重绘、图表/源码切换、
 * 复制源码、异常降级与宽画布放大预览弹窗。
 */
export function MermaidBlock({
	code,
	streaming = false,
	closed = true,
}: {
	code: string;
	streaming?: boolean;
	closed?: boolean;
}) {
	const t = useT();
	const { theme } = useAppearance();
	const waitingForClose = streaming && !closed;

	const [view, setView] = useState<"diagram" | "source">("diagram");
	const [modalOpen, setModalOpen] = useState(false);
	const [retryCount, setRetryCount] = useState(0);
	const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
	const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

	const [state, setState] = useState<RenderState>(() => {
		if (waitingForClose) return { status: "loading" };
		const hit = getCachedMermaidSvg(code, theme);
		return hit !== undefined ? { status: "ready", svg: hit } : { status: "loading" };
	});

	useEffect(() => () => clearTimeout(copyTimer.current), []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: retryCount intentionally triggers a fresh render attempt.
	useEffect(() => {
		if (waitingForClose) return;
		const hit = getCachedMermaidSvg(code, theme);
		if (hit !== undefined) {
			setState({ status: "ready", svg: hit });
			return;
		}
		let cancelled = false;
		setState((previous) => (previous.status === "ready" ? previous : { status: "loading" }));
		void renderMermaidDiagram(code, theme).then((result: MermaidRenderResult) => {
			if (cancelled) return;
			if (result.ok) {
				setState({ status: "ready", svg: result.svg });
			} else {
				setState({ status: "error", reason: result.reason, message: result.message });
			}
		});
		return () => {
			cancelled = true;
		};
	}, [code, theme, waitingForClose, retryCount]);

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

	const readySvg = !waitingForClose && state.status === "ready" ? state.svg : null;
	const actionBtn =
		"focus-neko inline-flex items-center gap-1 rounded-md border border-tianyi-200 bg-surface px-2 py-0.5 text-xs text-ink-700 hover:bg-tianyi-100 hover:text-tianyi-900";
	const activeBtn =
		"focus-neko inline-flex items-center gap-1 rounded-md border border-tianyi-400 bg-tianyi-100 px-2 py-0.5 text-xs font-medium text-tianyi-900";

	const errorTitle =
		state.status === "error"
			? state.reason === "too-large"
				? t("mermaid.tooLarge", { limit: MERMAID_MAX_CHARS })
				: state.reason === "load-error"
					? t("mermaid.loadError")
					: t("mermaid.syntaxError")
			: null;

	return (
		<div className="mermaid-card" data-testid="mermaid-block" data-state={waitingForClose ? "streaming" : state.status}>
			<div className="mermaid-header">
				<div className="flex min-w-0 items-center gap-2">
					<span className="font-mono font-medium text-tianyi-800">{t("mermaid.label")}</span>
					{waitingForClose && <span className="text-ink-600">{t("mermaid.streaming")}</span>}
					{!waitingForClose && state.status === "loading" && (
						<span className="text-ink-600">{t("mermaid.rendering")}</span>
					)}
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
						aria-label={t("mermaid.copySource")}
						title={t("mermaid.copySource")}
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

			{!waitingForClose && state.status === "error" && errorTitle !== null && (
				<div
					role="alert"
					data-testid="mermaid-error"
					className="flex flex-wrap items-center justify-between gap-2 border-b border-sakura-200 bg-sakura-50 px-3 py-2 text-xs text-sakura-800"
				>
					<div className="flex min-w-0 items-start gap-1.5">
						<Icon name="alert" size={14} className="mt-0.5 shrink-0" />
						<div className="min-w-0 break-words">
							<p className="font-medium">{errorTitle}</p>
							{state.reason === "syntax-error" && state.message && (
								<p className="mt-0.5 text-ink-600">{state.message}</p>
							)}
						</div>
					</div>
					{state.reason === "load-error" && (
						<button
							type="button"
							className="focus-neko shrink-0 rounded-md border border-sakura-300 bg-surface px-2.5 py-1 text-xs font-medium text-sakura-800 hover:bg-sakura-100"
							onClick={() => setRetryCount((n) => n + 1)}
						>
							{t("common.retry")}
						</button>
					)}
				</div>
			)}

			{readySvg !== null && view === "diagram" ? (
				<div
					className="mermaid-stage"
					data-testid="mermaid-svg"
					// biome-ignore lint/security/noDangerouslySetInnerHtml: SVG is rendered under Mermaid strict mode and sanitized via sanitizeMermaidSvg (DOMPurify).
					dangerouslySetInnerHTML={{ __html: readySvg }}
				/>
			) : (
				<pre className="mermaid-source">
					<code className="hljs">{code}</code>
				</pre>
			)}

			{modalOpen && readySvg !== null && <MermaidModal svg={readySvg} onClose={() => setModalOpen(false)} />}
		</div>
	);
}
