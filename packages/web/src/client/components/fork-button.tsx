import { useT } from "../lib/i18n/index.ts";
import { Icon } from "./primitives";

/** 消息操作行里的“从这里分叉”：名称带对象类型，并随名称一起说明只回退对话、不还原磁盘文件。 */
export function ForkButton({
	kind,
	disabled,
	onFork,
}: {
	kind: "user" | "assistant";
	disabled: boolean;
	onFork: () => void;
}) {
	const t = useT();
	const name = t("message.fork.label", {
		action: t(kind === "user" ? "message.fork.user" : "message.fork.assistant"),
		note: t("message.fork.note"),
	});
	return (
		<button
			type="button"
			className="copy-btn focus-neko disabled:opacity-50"
			aria-label={name}
			title={name}
			disabled={disabled}
			data-fork-button={kind}
			onClick={onFork}
		>
			<Icon name="fork" size={15} />
		</button>
	);
}
