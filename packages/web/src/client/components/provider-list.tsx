import { useEffect, useRef, useState } from "react";
import { useT } from "../lib/i18n/index.ts";
import { filterProviderOptions, type ProviderOption } from "../lib/providers";
import { Icon } from "./primitives";

const DOT = { on: "bg-tianyi-500", warn: "bg-sakura-500", off: "bg-ink-300" } as const;
const TEXT = { on: "text-tianyi-800", warn: "text-sakura-800", off: "text-ink-500" } as const;

/**
 * Searchable list of providers with a status dot per row, so every provider's state is visible without
 * opening anything. Arrow keys / Home / End move focus between rows (only one row is a tab stop).
 */
export function ProviderList(props: {
	label: string;
	summary: string;
	options: readonly ProviderOption[];
	value: string;
	onChange: (id: string) => void;
	className?: string;
}) {
	const { options, value } = props;
	const t = useT();
	const [query, setQuery] = useState("");
	const listRef = useRef<HTMLUListElement>(null);
	const shown = filterProviderOptions(options, query);
	const tabStop = shown.some((option) => option.id === value) ? value : shown[0]?.id;

	// biome-ignore lint/correctness/useExhaustiveDependencies: the effect reads the row marked by `value`, not `value` itself
	useEffect(() => {
		listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
	}, [value]);

	function rows(): HTMLButtonElement[] {
		return [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
	}
	function onListKeyDown(event: React.KeyboardEvent<HTMLUListElement>) {
		if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
		const items = rows();
		const index = items.indexOf(event.target as HTMLButtonElement);
		if (index < 0) return;
		event.preventDefault();
		const next =
			event.key === "Home"
				? 0
				: event.key === "End"
					? items.length - 1
					: Math.min(Math.max(index + (event.key === "ArrowDown" ? 1 : -1), 0), items.length - 1);
		items[next]?.focus();
	}
	function onSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
		if (event.key === "ArrowDown") {
			event.preventDefault();
			rows()[0]?.focus();
		} else if (event.key === "Enter") {
			event.preventDefault();
			const first = shown[0];
			if (first) props.onChange(first.id);
		} else if (event.key === "Escape" && query) {
			event.preventDefault();
			event.stopPropagation();
			setQuery("");
		}
	}

	return (
		<section
			aria-label={props.label}
			className={`min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-sakura-200 bg-surface shadow-soft md:sticky md:top-20 md:max-h-[calc(100dvh-14rem)] md:min-h-72 ${props.className ?? "flex"}`}
		>
			<div className="space-y-2 border-b border-sakura-100 p-3">
				<div className="flex items-center justify-between gap-2 text-xs text-ink-500">
					<span className="font-semibold text-ink-700">{props.label}</span>
					<span>{props.summary}</span>
				</div>
				<div className="relative">
					<span
						aria-hidden="true"
						className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-400"
					>
						<Icon name="search" size={14} />
					</span>
					<input
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={onSearchKeyDown}
						aria-label={t("settings.credentials.search")}
						placeholder={t("settings.credentials.search")}
						autoComplete="off"
						spellCheck={false}
						className="focus-neko w-full min-w-0 rounded-lg border border-sakura-200 bg-base py-1.5 pr-2 pl-8 text-sm"
					/>
				</div>
			</div>
			{shown.length === 0 ? (
				<p className="px-3 py-4 text-xs text-ink-500">{t("providerCombo.empty")}</p>
			) : (
				<ul ref={listRef} onKeyDown={onListKeyDown} className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-1.5">
					{shown.map((option) => {
						const selected = option.id === value;
						const tone = option.tone ?? "off";
						return (
							<li key={option.id}>
								<button
									type="button"
									aria-current={selected ? "true" : undefined}
									tabIndex={option.id === tabStop ? 0 : -1}
									onClick={() => props.onChange(option.id)}
									className={`focus-neko flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm ${
										selected ? "bg-sakura-100 font-semibold text-sakura-800" : "text-ink-700 hover:bg-sakura-50"
									}`}
								>
									<span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${DOT[tone]}`} />
									<span className="min-w-0 flex-1 truncate" title={option.name}>
										{option.name}
									</span>
									{option.detail && (
										<span className={`shrink-0 text-xs font-normal ${TEXT[tone]}`}>{option.detail}</span>
									)}
								</button>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}
