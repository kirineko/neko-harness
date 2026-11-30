import { useMemo } from "react";
import { useT } from "../lib/i18n/index.ts";
import { prepareRawSvg, SVG_MAX_CHARS } from "../lib/svg-sanitize.ts";
import { DiagramCard, type DiagramErrorInfo, type DiagramStatus } from "./diagram-viewer";

/** 内联原始 SVG 矢量图块：同步严格消毒、自动补全 viewBox 与浅白画纸底展示。 */
export function SvgBlock({
	code,
	streaming = false,
	closed = true,
}: {
	code: string;
	streaming?: boolean;
	closed?: boolean;
}) {
	const t = useT();
	const waitingForClose = streaming && !closed;
	const prepared = useMemo(() => (waitingForClose ? null : prepareRawSvg(code)), [code, waitingForClose]);

	const status: DiagramStatus = waitingForClose ? "streaming" : prepared?.ok ? "ready" : "error";
	let error: DiagramErrorInfo | null = null;
	if (!waitingForClose && prepared && !prepared.ok) {
		error = {
			title: prepared.reason === "too-large" ? t("svg.tooLarge", { limit: SVG_MAX_CHARS }) : t("svg.invalidError"),
		};
	}

	return (
		<DiagramCard
			label={t("svg.label")}
			code={code}
			status={status}
			svg={prepared?.ok ? prepared.svg : null}
			error={error}
			paperCanvas
			copyAriaLabel={t("svg.copySource")}
			modalTitle={t("svg.modalTitle")}
			canvasAriaLabel={t("svg.canvasAria")}
			downloadFileName="diagram.svg"
			testIdPrefix="svg"
		/>
	);
}
