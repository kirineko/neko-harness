import type { ComponentProps, ReactNode } from "react";
import type { NekoStorage } from "../lib/contract";
import { useT } from "../lib/i18n/index.ts";
import { Icon } from "./primitives";

export type StorageApi = Pick<NekoStorage, "summary" | "list" | "preview" | "page" | "restore" | "purge" | "vacuum">;

type IconName = ComponentProps<typeof Icon>["name"];

const BUTTON =
	"focus-neko inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors disabled:cursor-default disabled:opacity-50";

/** Neutral action. */
export const BTN = `${BUTTON} border-sakura-200 bg-surface text-ink-700 enabled:hover:bg-sakura-50`;

/** Destructive action: outlined in the diff-deletion colour so it never competes with the primary gradient. */
export const BTN_DANGER = `${BUTTON} border-[color-mix(in_oklab,var(--diff-del)_50%,var(--mix-base))] bg-(--diff-del-bg) text-(--diff-del) enabled:hover:bg-[color-mix(in_oklab,var(--diff-del)_16%,transparent)]`;

export const FIELD =
	"focus-neko h-10 min-w-0 rounded-xl border border-sakura-200 bg-surface px-3 py-2 text-sm text-ink-900 placeholder:text-ink-400";

export const CARD = "rounded-2xl border border-sakura-200 bg-surface shadow-soft";

const PILL_TONES = {
	neutral: "bg-ink-100 text-ink-700",
	accent: "bg-sakura-100 text-sakura-800",
	info: "bg-tianyi-100 text-tianyi-800",
	danger: "bg-(--diff-del-bg) text-(--diff-del)",
} as const;

export function Pill({
	tone = "neutral",
	icon,
	title,
	children,
}: {
	tone?: keyof typeof PILL_TONES;
	icon?: IconName;
	title?: string;
	children: ReactNode;
}) {
	return (
		<span
			title={title}
			className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ${PILL_TONES[tone]}`}
		>
			{icon && <Icon name={icon} size={11} />}
			{children}
		</span>
	);
}

const NOTICE_TONES = {
	success: "border-tianyi-300 bg-tianyi-50 text-ink-800",
	error: "border-(--diff-del) bg-(--diff-del-bg) text-(--diff-del)",
} as const;

export function Notice({
	tone,
	children,
	onDismiss,
}: {
	tone: keyof typeof NOTICE_TONES;
	children: ReactNode;
	onDismiss?: () => void;
}) {
	const t = useT();
	const className = `flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm ${NOTICE_TONES[tone]}`;
	const content = (
		<>
			<Icon name={tone === "error" ? "alert" : "check"} size={16} className="mt-0.5" />
			<span className="min-w-0 flex-1 break-words">{children}</span>
			{onDismiss && (
				<button
					type="button"
					className="focus-neko -m-1 inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-500 hover:bg-ink-100"
					aria-label={t("common.close")}
					title={t("common.close")}
					onClick={onDismiss}
				>
					<Icon name="close" size={14} />
				</button>
			)}
		</>
	);
	return tone === "error" ? (
		<div role="alert" className={className}>
			{content}
		</div>
	) : (
		<output className={className}>{content}</output>
	);
}

/** Paths have no natural break points; offering one after every separator keeps segments whole when they wrap. */
export function PathText({ path }: { path: string }) {
	return path.split(/(?<=[\\/])/).map((part, i) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: static, never reordered
		<span key={i}>
			{part}
			<wbr />
		</span>
	));
}

export function Loading({ label }: { label: string }) {
	return (
		<output className={`${CARD} flex items-center gap-2.5 p-5 text-ink-500`}>
			<Icon name="spinner" size={16} className="animate-spin" />
			{label}
		</output>
	);
}

/** A native select drawn like the text fields: same height, the arrow pinned to the right edge instead of hugging the label. */
export function SelectField({
	label,
	value,
	onChange,
	children,
	className = "",
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	children: ReactNode;
	className?: string;
}) {
	return (
		<span className={`relative block min-w-0 ${className}`}>
			<select
				className={`${FIELD} w-full cursor-pointer appearance-none truncate pr-7 pl-2.5 sm:pr-8 sm:pl-3`}
				aria-label={label}
				value={value}
				onChange={(e) => onChange(e.target.value)}
			>
				{children}
			</select>
			<Icon
				name="chevron"
				size={16}
				className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-ink-500 sm:right-2.5"
			/>
		</span>
	);
}

export function Pager({
	label,
	total,
	offset,
	size,
	move,
}: {
	label: string;
	total: number;
	offset: number;
	size: number;
	move: (offset: number) => void;
}) {
	const t = useT();
	if (total <= size) return null;
	const last = Math.min(total, offset + size);
	return (
		<nav aria-label={label} className="flex flex-wrap items-center justify-end gap-3 text-xs text-ink-500">
			<button type="button" className={BTN} disabled={!offset} onClick={() => move(offset - size)}>
				{t("storage.previous")}
			</button>
			<span className="tabular-nums">
				{offset + 1}–{last} / {total}
			</span>
			<button type="button" className={BTN} disabled={last >= total} onClick={() => move(offset + size)}>
				{t("storage.next")}
			</button>
		</nav>
	);
}
