import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../lib/i18n/index.ts";
import { MOBILE_QUERY } from "../lib/layout";

export function Icon({
	name,
	size = 18,
	className,
}: {
	name:
		| "folder"
		| "folder-plus"
		| "plus"
		| "chevron"
		| "panel"
		| "panel-right"
		| "search"
		| "more"
		| "chat"
		| "close"
		| "settings"
		| "archive"
		| "up"
		| "bolt"
		| "check"
		| "clock"
		| "spinner"
		| "sparkles"
		| "store"
		| "info"
		| "key"
		| "download"
		| "copy"
		| "trash"
		| "eye"
		| "phone"
		| "palette"
		| "globe"
		| "layers"
		| "code"
		| "plug"
		| "network"
		| "expand"
		| "minus"
		| "reset"
		| "alert"
		| "shield"
		| "fork"
		| "filter"
		| "pencil"
		| "monitor";
	size?: number;
	className?: string;
}) {
	const paths = {
		folder: "M3 6h6l2 2h10v11H3z",
		"folder-plus": "M3 6h6l2 2h10v11H3zM12 11v6M9 14h6",
		plus: "M12 5v14M5 12h14",
		chevron: "m8 10 4 4 4-4",
		panel: "M3 4h18v16H3zM9 4v16",
		"panel-right": "M3 4h18v16H3zM15 4v16",
		search: "M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
		more: "M5 12h.01M12 12h.01M19 12h.01",
		chat: "M4 4h16v12H9l-5 4z",
		close: "m6 6 12 12M6 18 18 6",
		settings:
			"M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0",
		archive: "M3 4h18v4H3zM5 8v12h14V8M10 12h4",
		up: "m5 12 7-7 7 7M12 5v14",
		bolt: "M13 2 4 14h6l-1 8 9-12h-6l1-8z",
		check: "M5 12.5l4.5 4.5L19 7.5",
		clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2",
		spinner: "M21 12a9 9 0 1 1-9-9",
		store: "M4 9.5 5.6 4.5h12.8L20 9.5M4 9.5V20h16V9.5M4 9.5h16M9.5 20v-5.5h5V20",
		info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 12v4M12 8h.01",
		key: "M12.7 11.3 21 3m-4.2 1.8 3 3M8 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
		download: "M12 4v10m0 0-4-4m4 4 4-4M5 20h14",
		copy: "M9 9h11v11H9zM5 15H4V4h11v1",
		trash: "M4.5 7h15M9.5 7V4.5h5V7m-7.5 0 .8 13h8.4l.8-13",
		eye: "M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Zm9.5 2.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8Z",
		phone:
			"M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3Zm2.5 14.5h3",
		code: "m8 8-5 4 5 4M16 8l5 4-5 4M14 5l-4 14",
		plug: "M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z",
		network:
			"M12 3a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM5 17a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM19 17a2 2 0 1 1 0 4 2 2 0 0 1 0-4ZM12 7v4M12 11l-6 6M12 11l6 6",
		layers: "M12 3 3 8l9 5 9-5-9-5ZM3 12.5l9 5 9-5M3 17l9 5 9-5",
		palette:
			"M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.9 1.4-1.9-.4-1 .2-2.1 1.4-2.1H17a4 4 0 0 0 4-4c0-5-4-10-9-10ZM7.5 11h.01M10 7.5h.01M14.5 7.5h.01",
		globe:
			"M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3Z",
		sparkles:
			"M12 4l1.8 4.7L18.5 10.5l-4.7 1.8L12 17l-1.8-4.7L5.5 10.5l4.7-1.8zM18.5 3l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8zM5 16l.7 1.8 1.8.7-1.8.7L5 21l-.7-1.8-1.8-.7 1.8-.7z",
		expand: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
		minus: "M5 12h14",
		reset: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5",
		alert: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
		shield: "M12 3 5 6v6c0 5 3.4 8.3 7 9 3.6-.7 7-4 7-9V6l-7-3Z",
		pencil: "M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4",
		fork: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 9a9 9 0 0 1-9 9",
		filter: "M4 5h16l-6 7v7l-4 2v-9L4 5Z",
		monitor: "M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM8 21h8M12 17v4",
	};
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={name === "more" ? 3 : 1.6}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			className={className}
		>
			<path d={paths[name]} />
		</svg>
	);
}

export function useMobile(): boolean {
	const [mobile, setMobile] = useState(() =>
		typeof window.matchMedia === "function" ? window.matchMedia(MOBILE_QUERY).matches : false,
	);
	useEffect(() => {
		if (typeof window.matchMedia !== "function") return;
		const query = window.matchMedia(MOBILE_QUERY);
		const update = () => setMobile(query.matches);
		query.addEventListener("change", update);
		return () => query.removeEventListener("change", update);
	}, []);
	return mobile;
}

let modalCount = 0;
let bodyOverflow = "";

export function Modal(props: {
	title: string;
	children: ReactNode;
	onClose: () => void;
	locked?: boolean;
	drawer?: boolean;
	wide?: boolean;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const id = useId();
	const t = useT();
	useEffect(() => {
		const previous = document.activeElement as HTMLElement | null;
		const dialog = ref.current!;
		if (modalCount === 0) bodyOverflow = document.body.style.overflow;
		modalCount += 1;
		document.body.style.overflow = "hidden";
		dialog.showModal();
		return () => {
			dialog.close();
			modalCount -= 1;
			if (modalCount === 0) document.body.style.overflow = bodyOverflow;
			if (previous?.isConnected) previous.focus();
		};
	}, []);
	return createPortal(
		<dialog
			ref={ref}
			className={`chrome dialog ${props.drawer ? "drawer" : ""}${props.wide ? " dialog-wide" : ""}`}
			aria-labelledby={id}
			onCancel={(e) => {
				e.preventDefault();
				if (!props.locked) props.onClose();
			}}
			onKeyDown={(e) => {
				if (e.key !== "Tab") return;
				const items = [
					...e.currentTarget.querySelectorAll<HTMLElement>(
						"button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex='0']",
					),
				].filter((item) => item.getClientRects().length > 0);
				const first = items[0];
				const last = items.at(-1);
				if (e.shiftKey && document.activeElement === first) {
					e.preventDefault();
					last?.focus();
				} else if (!e.shiftKey && document.activeElement === last) {
					e.preventDefault();
					first?.focus();
				}
			}}
		>
			<div className="dialog-heading">
				<h2 id={id}>{props.title}</h2>
				<button
					type="button"
					className="icon-btn"
					aria-label={t("common.close")}
					title={t("common.close")}
					disabled={props.locked}
					onClick={props.onClose}
				>
					<Icon name="close" />
				</button>
			</div>
			{props.children}
		</dialog>,
		document.body,
	);
}

export function Popover(props: { anchor: HTMLElement; label: string; onClose: () => void; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);
	const close = useRef(props.onClose);
	close.current = props.onClose;
	const [position, setPosition] = useState({ left: 8, top: 8 });
	useLayoutEffect(() => {
		const panel = ref.current!;
		const place = () => {
			const rect = props.anchor.getBoundingClientRect();
			const top =
				rect.bottom + 4 + panel.offsetHeight > window.innerHeight
					? Math.max(8, rect.top - panel.offsetHeight - 4)
					: rect.bottom + 4;
			setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8)), top });
		};
		place();
		panel.querySelector<HTMLElement>("button:not(:disabled), input, a")?.focus();
		const outside = (e: PointerEvent) => {
			if (!panel.contains(e.target as Node) && !props.anchor.contains(e.target as Node)) close.current();
		};
		document.addEventListener("pointerdown", outside);
		window.addEventListener("resize", place);
		return () => {
			document.removeEventListener("pointerdown", outside);
			window.removeEventListener("resize", place);
			if (props.anchor.isConnected) props.anchor.focus();
		};
	}, [props.anchor]);
	return createPortal(
		<div
			ref={ref}
			className="chrome popover"
			role="dialog"
			aria-label={props.label}
			style={position}
			onKeyDown={(e) => {
				if (e.key === "Escape") {
					e.preventDefault();
					e.stopPropagation();
					props.onClose();
				}
				if (e.key === "Tab") {
					props.onClose();
					return;
				}
				if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
				e.preventDefault();
				const items = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), a")];
				const index = items.indexOf(document.activeElement as HTMLElement);
				items[(index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
			}}
		>
			{props.children}
		</div>,
		props.anchor.closest("dialog") ?? document.body,
	);
}

export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** The folder holding `path`, cut to its last two segments: what tells two same-named folders apart. */
export const parentHint = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(0, -1).slice(-2).join("/");

/** 条幅右侧的小关闭按钮。 */
export function DismissButton(props: { label: string; onClick: () => void }) {
	return (
		<button
			type="button"
			className="icon-btn focus-neko rounded hover:bg-ink-900/5"
			aria-label={props.label}
			title={props.label}
			onClick={props.onClick}
		>
			<Icon name="close" size={14} />
		</button>
	);
}
