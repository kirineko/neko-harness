import { type ReactNode, useId } from "react";
import { useT } from "../lib/i18n/index.ts";

export type SourceTone = "on" | "warn" | "off";

export const SOURCE_TONE_TEXT: Record<SourceTone, string> = {
	on: "text-tianyi-800",
	warn: "text-sakura-800",
	off: "text-ink-500",
};

export const sourceButton =
	"focus-neko rounded-lg border border-sakura-200 bg-surface px-3 py-1.5 text-sm text-ink-800 hover:bg-tianyi-50 disabled:opacity-50";

export const primaryButton =
	"focus-neko rounded-full bg-sakura-100 px-4 py-1.5 text-sm font-semibold text-sakura-800 disabled:opacity-50";

/**
 * One way a provider can authenticate (OAuth sign-in or API key). The card in use carries a badge; the
 * other one offers `switchControl` so the active source is always visible and changed in one place.
 */
export function CredentialSourceCard(props: {
	title: string;
	state: string;
	tone: SourceTone;
	active: boolean;
	switchControl?: ReactNode;
	children: ReactNode;
}) {
	const t = useT();
	const titleId = useId();
	return (
		<section
			aria-labelledby={titleId}
			data-active={props.active ? "true" : undefined}
			className={`rounded-xl border p-4 ${props.active ? "border-tianyi-300 bg-tianyi-50" : "border-sakura-200 bg-base"}`}
		>
			<div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1.5">
				<h3 id={titleId} className="text-sm font-semibold text-ink-900">
					{props.title}
				</h3>
				<span className={`text-xs ${SOURCE_TONE_TEXT[props.tone]}`}>{props.state}</span>
				<span className="ml-auto">
					{props.active ? (
						<span className="rounded-full bg-tianyi-100 px-2.5 py-0.5 text-xs font-semibold text-tianyi-800">
							{t("credential.inUse")}
						</span>
					) : (
						props.switchControl
					)}
				</span>
			</div>
			<div className="mt-3 space-y-3">{props.children}</div>
		</section>
	);
}
