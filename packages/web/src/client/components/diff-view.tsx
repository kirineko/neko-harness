import DOMPurify from "dompurify";
import { useMemo } from "react";
import { type DiffFormat, languageFromPath, renderDiffRows } from "../lib/diff-highlight.ts";

/**
 * Display diff as layered coloured rows (syntax tokens + add/remove background + left accent bar + intra-line marks).
 * `format` selects line parsing: `"edit"` (upstream line numbers), `"write"` (plain `"+ "` additions),
 * or `"git"` (standard unified Git diff with dual old/new line numbers and `@@ ... @@` hunk headers).
 */
export function DiffView(props: {
	diff: string;
	/** Target file path, used to pick the syntax language. */
	path: string | null;
	format: DiffFormat;
	className?: string;
}) {
	const rows = useMemo(
		() =>
			renderDiffRows(props.diff, languageFromPath(props.path), props.format, {
				wordDiff: props.format !== "write",
			}).rows.map((row) => ({
				...row,
				// Same DOMPurify pass as the Markdown component (hljs output is escaped already; defence in depth).
				html: DOMPurify.sanitize(row.html, { USE_PROFILES: { html: true } }),
			})),
		[props.diff, props.path, props.format],
	);
	const dualGutter = props.format === "git";
	return (
		<div className={props.className} data-diff-format={props.format}>
			<div className="diff-surface">
				{rows.map((row, index) => {
					if (row.kind === "hunk") {
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: rows derive from the memoised diff, so their order is fixed and they have no id.
								key={index}
								className="diff-row diff-line-hunk"
								data-diff-kind="hunk"
							>
								{/* biome-ignore lint/security/noDangerouslySetInnerHtml: row HTML went through DOMPurify.sanitize above. */}
								<span className="whitespace-pre" dangerouslySetInnerHTML={{ __html: row.html }} />
							</div>
						);
					}
					if (row.kind === "meta") {
						return (
							<div
								// biome-ignore lint/suspicious/noArrayIndexKey: rows derive from the memoised diff, so their order is fixed and they have no id.
								key={index}
								className="diff-row diff-line-meta"
								data-diff-kind="meta"
							>
								{/* biome-ignore lint/security/noDangerouslySetInnerHtml: row HTML went through DOMPurify.sanitize above. */}
								<span className="whitespace-pre" dangerouslySetInnerHTML={{ __html: row.html }} />
							</div>
						);
					}
					const lineClass = row.kind === "added" ? "diff-line-add" : row.kind === "removed" ? "diff-line-del" : "";
					return (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: rows derive from the memoised diff, so their order is fixed and they have no id.
							key={index}
							className={`diff-row ${lineClass}`}
							data-diff-kind={row.kind}
						>
							{dualGutter ? (
								<>
									<span className="diff-gutter-dual" aria-hidden="true">
										<span className="diff-line-num">{row.oldLine ?? ""}</span>
										<span className="diff-line-num">{row.newLine ?? ""}</span>
										<span className="diff-sign">{row.sign ?? " "}</span>
									</span>
									{/* biome-ignore lint/security/noDangerouslySetInnerHtml: row HTML went through DOMPurify.sanitize above. */}
									<span className="diff-code" dangerouslySetInnerHTML={{ __html: row.html }} />
								</>
							) : (
								<>
									<span className="diff-gutter">{row.gutter}</span>
									{/* biome-ignore lint/security/noDangerouslySetInnerHtml: row HTML went through DOMPurify.sanitize above. */}
									<span dangerouslySetInnerHTML={{ __html: row.html }} />
								</>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}
