import { type ReactNode, useEffect, useRef, useState } from "react";
import { writeClipboard } from "../lib/clipboard";
import { useT } from "../lib/i18n/index.ts";
import { Icon } from "./primitives";

type CopyState = "idle" | "copied" | "failed";

const STATUS_MS = 1500;

/**
 * 气泡下方的复制按钮；状态文字放进 aria-live 区域，按钮名称保持稳定。`extra` 是同一操作行里的其他按钮（如分叉），没有可复制文字时它仍显示。
 * 操作行靠右贴齐时（`align="end"`，用户气泡）右边缘是固定锚点，状态文字出现只能向左撑宽整行并把按钮顶偏，
 * 所以样式把它视觉上排到按钮左侧；DOM 顺序不变，读屏与 Tab 顺序不受影响。
 */
export function CopyButton({
	text,
	label,
	extra,
	align = "start",
}: {
	text: string;
	label?: string;
	extra?: ReactNode;
	align?: "start" | "end";
}) {
	const t = useT();
	const name = label ?? t("copy.label");
	const [state, setState] = useState<CopyState>("idle");
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	if (text === "" && !extra) return null;
	const show = (next: CopyState) => {
		setState(next);
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setState("idle"), STATUS_MS);
	};
	return (
		<span className="copy-row" data-state={state} data-align={align}>
			{text !== "" && (
				<button
					type="button"
					className="copy-btn focus-neko"
					aria-label={name}
					title={name}
					onClick={() => {
						writeClipboard(text).then(
							() => show("copied"),
							() => show("failed"),
						);
					}}
				>
					<Icon name={state === "copied" ? "check" : "copy"} size={15} />
				</button>
			)}
			{extra}
			<output className="copy-status" aria-live="polite">
				{state === "copied" ? t("copy.copied") : state === "failed" ? t("copy.failed") : ""}
			</output>
		</span>
	);
}
