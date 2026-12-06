import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { useT } from "../lib/i18n/index.ts";
import {
	clampSidebarWidth,
	clampSidePanelWidth,
	MAIN_COLUMN_MIN_WIDTH,
	SIDE_PANEL_MAX_VIEWPORT,
	SIDE_PANEL_WIDTH,
	SIDEBAR_MAX_VIEWPORT,
	SIDEBAR_WIDTH,
} from "../lib/layout.ts";

const RESIZING_CLASS = "is-resizing-panel";

/**
 * 面板/侧栏边缘的宽度调整柄（只在桌面端显示）。容器根元素必须是定位元素（`relative`）：
 * - `side="right"`（默认）：右侧面板左边缘，拖拽宽度 = 视口宽度 − 指针 x；
 * - `side="left"`：左侧会话栏右边缘，拖拽宽度 = 指针 x。
 * 拖拽中只调用 `onChange`，结束（松手 / 取消 / 丢失捕获 / 卸载）才 `onCommit`。
 */
export function ResizeHandle({
	width,
	onChange,
	onCommit,
	onReset,
	side = "right",
	reserveWidth = 0,
	label,
}: {
	width: number;
	onChange: (width: number) => void;
	onCommit: () => void;
	onReset: () => void;
	side?: "left" | "right";
	/** 另一侧已展开面板占据的宽度，仅用于指针拖拽时为中间聊天主列保留最小空间。 */
	reserveWidth?: number;
	label?: string;
}) {
	const t = useT();
	const isLeft = side === "left";
	const bounds = isLeft ? SIDEBAR_WIDTH : SIDE_PANEL_WIDTH;
	const maxViewport = isLeft ? SIDEBAR_MAX_VIEWPORT : SIDE_PANEL_MAX_VIEWPORT;
	const clamp = isLeft ? clampSidebarWidth : clampSidePanelWidth;
	const drag = useRef<number | null>(null);
	const [dragging, setDragging] = useState(false);
	const commit = useRef(onCommit);
	commit.current = onCommit;

	const end = () => {
		if (drag.current === null) return;
		drag.current = null;
		document.body.classList.remove(RESIZING_CLASS);
		setDragging(false);
		commit.current();
	};
	const endRef = useRef(end);
	endRef.current = end;
	useEffect(() => () => endRef.current(), []);

	const onKeyDown = (event: KeyboardEvent) => {
		const widenKey = isLeft ? "ArrowRight" : "ArrowLeft";
		const narrowKey = isLeft ? "ArrowLeft" : "ArrowRight";
		const next =
			event.key === widenKey
				? width + bounds.step
				: event.key === narrowKey
					? width - bounds.step
					: event.key === "Home"
						? bounds.min
						: event.key === "End"
							? bounds.max
							: null;
		if (next === null) return;
		event.preventDefault();
		event.stopPropagation();
		onChange(clamp(next));
		onCommit();
	};
	const onPointerDown = (event: PointerEvent) => {
		if (event.button !== 0 || drag.current !== null) return;
		drag.current = event.pointerId;
		event.currentTarget.setPointerCapture?.(event.pointerId);
		document.body.classList.add(RESIZING_CLASS);
		setDragging(true);
	};
	const onPointerMove = (event: PointerEvent) => {
		if (drag.current !== event.pointerId) return;
		const byViewport = window.innerWidth * maxViewport;
		const byMain = Math.max(bounds.min, window.innerWidth - MAIN_COLUMN_MIN_WIDTH - reserveWidth);
		const available = Math.min(byViewport, byMain);
		const raw = isLeft ? event.clientX : window.innerWidth - event.clientX;
		onChange(clamp(Math.min(raw, available)));
	};

	return (
		// biome-ignore lint/a11y/useSemanticElements: A focusable window splitter is the ARIA pattern for a resize handle.
		<div
			role="separator"
			aria-orientation="vertical"
			aria-label={label ?? (isLeft ? t("sessions.resize") : t("panel.resize"))}
			aria-valuemin={bounds.min}
			aria-valuemax={bounds.max}
			aria-valuenow={width}
			tabIndex={0}
			data-dragging={dragging}
			data-resize-side={side}
			className={isLeft ? "resize-handle resize-handle-right" : "resize-handle hidden lg:block"}
			onKeyDown={onKeyDown}
			onDoubleClick={onReset}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={end}
			onPointerCancel={end}
			onLostPointerCapture={end}
		/>
	);
}
