import { autoUpdate, FloatingPortal, flip, offset, shift, size, useFloating } from "@floating-ui/react";
import { Fragment, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useRef } from "react";
import { useT } from "../lib/i18n/index.ts";

export type Suggestion = {
	readonly key: string;
	readonly label: string;
	readonly description: string;
	readonly badge?: string;
	readonly group?: string;
	readonly labelMatches?: readonly number[];
	readonly descriptionMatches?: readonly number[];
};

export type SuggestionSearch = {
	readonly value: string;
	readonly label: string;
	readonly placeholder: string;
	readonly onChange: (value: string) => void;
	readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
	readonly onClose: () => void;
	/** Optional trigger element excluded from outside-pointer dismissal so clicking it toggles cleanly. */
	readonly triggerRef?: RefObject<HTMLElement | null>;
};

function renderHighlighted(text: string, matches?: readonly number[]): ReactNode {
	if (!matches || matches.length === 0) return text;
	const sorted = [...new Set(matches)].filter((i) => i >= 0 && i < text.length).sort((a, b) => a - b);
	if (sorted.length === 0) return text;

	const nodes: ReactNode[] = [];
	let cursor = 0;
	let i = 0;
	while (i < sorted.length) {
		const start = sorted[i]!;
		let end = start + 1;
		while (i + 1 < sorted.length && sorted[i + 1]! === end) {
			i++;
			end++;
		}
		if (start > cursor) nodes.push(text.slice(cursor, start));
		nodes.push(
			<mark
				key={start}
				className="bg-transparent font-semibold text-sakura-800 underline decoration-sakura-400 decoration-2 underline-offset-2"
			>
				{text.slice(start, end)}
			</mark>,
		);
		cursor = end;
		i++;
	}
	if (cursor < text.length) nodes.push(text.slice(cursor));
	return nodes;
}

export function ComposerSuggestions({
	anchor,
	id,
	title,
	hint,
	items,
	selected,
	onSelect,
	onAccept,
	message,
	onRetry,
	groupLabels,
	search,
}: {
	/** 定位参照（输入卡片容器），面板宽度与之对齐 */
	anchor: RefObject<HTMLElement | null>;
	id: string;
	title: string;
	hint?: string;
	items: readonly Suggestion[];
	selected: number;
	onSelect: (index: number) => void;
	onAccept: (index: number) => void;
	message?: string;
	onRetry?: () => void;
	groupLabels?: Readonly<Record<string, string>>;
	search?: SuggestionSearch;
}) {
	const t = useT();
	const floatingNode = useRef<HTMLDivElement | null>(null);
	const searchInput = useRef<HTMLInputElement | null>(null);
	const { refs, floatingStyles, isPositioned } = useFloating({
		elements: { reference: anchor.current },
		placement: "top-start",
		whileElementsMounted: autoUpdate,
		middleware: [
			offset(8),
			flip(),
			shift({ padding: 12 }),
			size({
				padding: 12,
				apply({ availableHeight, availableWidth, rects, elements }) {
					Object.assign(elements.floating.style, {
						maxHeight: `${Math.max(0, Math.min(360, availableHeight))}px`,
						width: `${Math.min(rects.reference.width, availableWidth)}px`,
					});
				},
			}),
		],
	});
	useEffect(() => {
		document.getElementById(`${id}-${selected}`)?.scrollIntoView?.({ block: "nearest" });
	}, [id, selected]);
	const hasSearch = search !== undefined;
	useEffect(() => {
		if (hasSearch && isPositioned) searchInput.current?.focus({ preventScroll: true });
	}, [hasSearch, isPositioned]);
	useEffect(() => {
		if (!search) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (floatingNode.current?.contains(target)) return;
			if (search.triggerRef?.current?.contains(target)) return;
			search.onClose();
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [search]);

	const activeOptionId = items[selected] ? `${id}-${selected}` : undefined;

	return (
		<FloatingPortal>
			<div
				ref={(node) => {
					floatingNode.current = node;
					refs.setFloating(node);
				}}
				style={{ ...floatingStyles, visibility: isPositioned ? "visible" : "hidden" }}
				className="z-50 flex flex-col overflow-hidden rounded-xl border border-sakura-200 bg-base p-1.5 shadow-soft"
			>
				<div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-xs text-ink-500">
					<span>{title}</span>
					<span>{hint ?? t("suggest.hint")}</span>
				</div>
				{search && (
					<div className="shrink-0 px-2 pb-1.5">
						<input
							ref={searchInput}
							type="search"
							role="combobox"
							aria-label={search.label}
							aria-expanded={true}
							aria-controls={id}
							aria-autocomplete="list"
							aria-activedescendant={activeOptionId}
							autoComplete="off"
							spellCheck={false}
							value={search.value}
							placeholder={search.placeholder}
							onChange={(event) => search.onChange(event.target.value)}
							onKeyDown={search.onKeyDown}
							className="focus-neko w-full min-w-0 rounded-lg border border-sakura-200 bg-surface px-2.5 py-1.5 text-sm text-ink-900 placeholder:text-ink-400"
						/>
					</div>
				)}
				<div className="min-h-0 overflow-y-auto">
					<div id={id} role="listbox" tabIndex={-1} aria-label={title}>
						{items.map((item, index) => {
							const prevGroup = index > 0 ? items[index - 1]?.group : undefined;
							const showHeader = item.group !== undefined && item.group !== prevGroup;
							return (
								<Fragment key={item.key}>
									{showHeader && (
										<div
											role="presentation"
											className={`px-3 pb-1 text-xs font-medium text-ink-500 ${index > 0 ? "pt-2.5" : "pt-1"}`}
										>
											{groupLabels?.[item.group] ?? item.group}
										</div>
									)}
									<button
										type="button"
										role="option"
										id={`${id}-${index}`}
										aria-selected={index === selected}
										tabIndex={-1}
										title={item.description}
										onMouseDown={(e) => e.preventDefault()}
										onPointerMove={(e) => {
											// Do not select a row moved beneath a stationary pointer.
											if (e.pointerType === "mouse" && (e.movementX !== 0 || e.movementY !== 0)) onSelect(index);
										}}
										onClick={() => onAccept(index)}
										className={`block w-full rounded-lg px-3 py-2 text-left ${index === selected ? "bg-sakura-100" : ""}`}
									>
										<span className="flex min-w-0 items-center gap-1.5">
											<span className="truncate text-sm text-ink-900">
												{renderHighlighted(item.label, item.labelMatches)}
											</span>
											{item.badge && (
												<span className="shrink-0 rounded-md bg-ink-100 px-1.5 py-0.5 text-xs text-ink-600">
													{item.badge}
												</span>
											)}
										</span>
										<span className="block truncate text-xs text-ink-500">
											{renderHighlighted(item.description, item.descriptionMatches)}
										</span>
									</button>
								</Fragment>
							);
						})}
					</div>
					{message && <output className="block break-words px-3 py-2 text-sm text-ink-500">{message}</output>}
					{onRetry && (
						<button
							type="button"
							className="px-3 py-2 text-sm text-ink-900 underline"
							onMouseDown={(event) => event.preventDefault()}
							onClick={onRetry}
						>
							{t("suggest.retryFiles")}
						</button>
					)}
				</div>
			</div>
		</FloatingPortal>
	);
}
