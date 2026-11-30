import { useEffect, useState } from "react";
import { useAppearance } from "../lib/appearance.ts";
import { useT } from "../lib/i18n/index.ts";
import {
	getCachedMermaidSvg,
	MERMAID_MAX_CHARS,
	type MermaidRenderResult,
	renderMermaidDiagram,
} from "../lib/mermaid.ts";
import { DiagramCard, type DiagramErrorInfo, type DiagramStatus } from "./diagram-viewer";

type RenderState =
	| { readonly status: "loading" }
	| { readonly status: "ready"; readonly svg: string }
	| {
			readonly status: "error";
			readonly reason: "too-large" | "load-error" | "syntax-error";
			readonly message?: string;
	  };

/** 内联 Mermaid 图表块：异步懒加载渲染 + 订阅三套主题重绘，展示交互委托给共享 DiagramCard。 */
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
	const [retryCount, setRetryCount] = useState(0);

	const [state, setState] = useState<RenderState>(() => {
		if (waitingForClose) return { status: "loading" };
		const hit = getCachedMermaidSvg(code, theme);
		return hit !== undefined ? { status: "ready", svg: hit } : { status: "loading" };
	});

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

	const status: DiagramStatus = waitingForClose ? "streaming" : state.status;
	let error: DiagramErrorInfo | null = null;
	if (!waitingForClose && state.status === "error") {
		error = {
			title:
				state.reason === "too-large"
					? t("mermaid.tooLarge", { limit: MERMAID_MAX_CHARS })
					: state.reason === "load-error"
						? t("mermaid.loadError")
						: t("mermaid.syntaxError"),
			detail: state.reason === "syntax-error" ? state.message : undefined,
			onRetry: state.reason === "load-error" ? () => setRetryCount((n) => n + 1) : undefined,
		};
	}

	return (
		<DiagramCard
			label={t("mermaid.label")}
			code={code}
			status={status}
			svg={state.status === "ready" ? state.svg : null}
			error={error}
			copyAriaLabel={t("mermaid.copySource")}
			modalTitle={t("mermaid.modalTitle")}
			canvasAriaLabel={t("mermaid.canvasAria")}
			downloadFileName="mermaid-diagram.svg"
			testIdPrefix="mermaid"
		/>
	);
}
