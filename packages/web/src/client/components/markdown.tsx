import { type MouseEvent, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileLinkContext, isLocalFileHref } from "../lib/file-link.ts";
import { type DiagramSlot, parseMarkdownSegments } from "../lib/markdown-html";
import { MermaidBlock } from "./mermaid-block";
import { SvgBlock } from "./svg-block";

interface MountedSlot {
	readonly slot: DiagramSlot;
	readonly container: HTMLElement;
}

function HtmlSegment({ html, slots, streaming }: { html: string; slots: readonly DiagramSlot[]; streaming: boolean }) {
	const hostRef = useRef<HTMLDivElement>(null);
	const [mounted, setMounted] = useState<MountedSlot[]>([]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: html triggers fresh DOM nodes that require re-resolving slot elements.
	useLayoutEffect(() => {
		if (slots.length === 0 || !hostRef.current) {
			setMounted((prev) => (prev.length === 0 ? prev : []));
			return;
		}
		const found: MountedSlot[] = [];
		for (const slot of slots) {
			const attr = slot.kind === "mermaid" ? "data-mermaid-slot" : "data-svg-slot";
			const el = hostRef.current.querySelector<HTMLElement>(`[${attr}="${slot.id}"]`);
			if (el) found.push({ slot, container: el });
		}
		setMounted(found);
	}, [html, slots]);

	return (
		<>
			<div
				ref={hostRef}
				className="md-fragment"
				// biome-ignore lint/security/noDangerouslySetInnerHtml: Markdown 已经过 DOMPurify.sanitize 消毒（无脚本/事件属性），公式经 KaTeX（trust:false）渲染并单独消毒。
				dangerouslySetInnerHTML={{ __html: html }}
			/>
			{mounted.map(({ slot, container }) =>
				createPortal(
					slot.kind === "mermaid" ? (
						<MermaidBlock code={slot.code} streaming={streaming} closed={slot.closed} />
					) : (
						<SvgBlock code={slot.code} streaming={streaming} closed={slot.closed} />
					),
					container,
					slot.id,
				),
			)}
		</>
	);
}

/** Markdown 渲染：marked 解析（含代码块语法高亮、公式、Mermaid 与 SVG 图表）+ DOMPurify 消毒（spec：模型输出必须消毒）。 */
export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
	const segments = useMemo(() => parseMarkdownSegments(text), [text]);
	const openFileLink = useContext(FileLinkContext);
	// A local path is not a page of this app: following it would only reach "not found".
	const onLinkClick = (event: MouseEvent) => {
		const href = (event.target as Element).closest("a[href]")?.getAttribute("href");
		if (!href || !isLocalFileHref(href)) return;
		event.preventDefault();
		openFileLink?.(href);
	};
	const onLinkAuxClick = (event: MouseEvent) => {
		if (event.button === 1) onLinkClick(event);
	};
	const single = segments.length === 1 ? segments[0] : undefined;
	if (single?.type === "html" && single.slots.length === 0) {
		return (
			// biome-ignore lint/a11y/noStaticElementInteractions: Delegates the clicks of the links inside; keyboard activation of a link fires click too.
			// biome-ignore lint/a11y/useKeyWithClickEvents: Same as above.
			<div
				className="md"
				onClick={onLinkClick}
				onAuxClick={onLinkAuxClick}
				// biome-ignore lint/security/noDangerouslySetInnerHtml: Markdown 已经过 DOMPurify.sanitize 消毒（无脚本/事件属性），公式经 KaTeX（trust:false）渲染并单独消毒。
				dangerouslySetInnerHTML={{ __html: single.html }}
			/>
		);
	}
	let htmlIndex = 0;
	let mermaidIndex = 0;
	let svgIndex = 0;
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Delegates the clicks of the links inside; keyboard activation of a link fires click too.
		// biome-ignore lint/a11y/useKeyWithClickEvents: Same as above.
		<div className="md" onClick={onLinkClick} onAuxClick={onLinkAuxClick}>
			{segments.map((segment) => {
				if (segment.type === "mermaid") {
					const key = `m-${mermaidIndex++}`;
					return <MermaidBlock key={key} code={segment.code} streaming={streaming} closed={segment.closed} />;
				}
				if (segment.type === "svg") {
					const key = `s-${svgIndex++}`;
					return <SvgBlock key={key} code={segment.code} streaming={streaming} closed={segment.closed} />;
				}
				const key = `h-${htmlIndex++}`;
				return <HtmlSegment key={key} html={segment.html} slots={segment.slots} streaming={streaming} />;
			})}
		</div>
	);
}
